import test from "node:test"
import assert from "node:assert/strict"
import {
  IcaUsageService, chooseProbeModel, fingerprint, icaEndpoint, parseIcaUsageOptions, parseModelInfo, parseModelList,
  parseSpend, shortLabels, PROBE_INTERVAL_MS, OPEN_MAX_AGE_MS, STATE_KEY, MODELS_KEY,
} from "../../../src/ica-usage/server/service.ts"
import { IcaUsageRpc } from "../../../src/ica-usage/server/rpc.ts"

const KEY_A = "sk-ica-secret-key-a-000000"
const KEY_B = "sk-ica-secret-key-b-111111"
const NOW = Date.UTC(2026, 11, 18, 6) // Fri 2026-12-18

const PROVIDERS = [
  { id: "IBM-ICA 2.0", name: "IBM ICA 2.0 Elias", settings: { baseURL: "https://api.servicesessentials.ibm.com/v1" } },
  { id: "ibm-ica-cpa-ctl", name: "IBM ICA 2.0 CPA CTL", settings: { baseURL: "https://api.remea.ica.ibm.com/ica/v1" } },
  { id: "openai", name: "OpenAI", settings: {} },
]

const MODEL_INFO = { data: [
  { model_name: "ibm/granite-4-h-small", model_info: { input_cost_per_token: 0, output_cost_per_token: 0, mode: "chat", x_ica_name: "Granite 4 Small" } },
  { model_name: "gpt-5.4", model_info: { input_cost_per_token: 0.000002, output_cost_per_token: 0.00001, mode: "chat" } },
] }
const MODEL_LIST = { data: [{ id: "ibm/granite-4-h-small" }, { id: "gpt-5.4" }] }

function headers(values) { return new Headers(values) }
function spendResponse(spend, extra = {}) {
  return new Response(JSON.stringify({ choices: [] }), { status: 200, headers: { "x-litellm-key-spend": String(spend), "x-litellm-response-cost-original": "0.0", ...extra } })
}

function fixture(options = {}) {
  let time = options.now ?? NOW
  const keys = { "IBM-ICA 2.0": KEY_A, "ibm-ica-cpa-ctl": KEY_B, ...options.keys }
  const store = new Map(Object.entries(options.storage ?? {}))
  const calls = []
  const spends = { "api.servicesessentials.ibm.com": 13.9533, "api.remea.ica.ibm.com": 215.25 }
  let hook
  const fetcher = options.fetcher ?? (async (url, init) => {
    calls.push({ url, init })
    const target = new URL(url)
    if (target.pathname.endsWith("/model/info")) return new Response(JSON.stringify(MODEL_INFO), { status: 200 })
    if (target.pathname.endsWith("/models")) return new Response(JSON.stringify(MODEL_LIST), { status: 200 })
    return spendResponse(spends[target.hostname])
  })
  const ctx = {
    provider: { list: async () => ({ data: options.providers ?? PROVIDERS }) },
    integration: { connection: {
      active: async (id) => keys[id] ? { id } : undefined,
      resolve: async (connection) => keys[connection.id] ? { type: "key", key: keys[connection.id] } : undefined,
    } },
    storage: { get: async (key) => store.get(key), set: async (key, value) => { store.set(key, JSON.parse(JSON.stringify(value))) } },
    session: { hook: async (name, callback) => { hook = callback; return { dispose: async () => { hook = undefined } } } },
  }
  const service = new IcaUsageService(ctx, options.options ?? {}, { fetcher: (...args) => fetcher(...args, calls), now: () => time })
  return {
    service, ctx, store, calls, keys, spends,
    hook: () => hook,
    advance: (ms) => { time += ms },
    chats: () => calls.filter((call) => String(call.url).endsWith("/chat/completions")),
  }
}

test("RPC contract is strict", () => {
  assert.equal(IcaUsageRpc.id, "ica-usage")
  assert.deepEqual(IcaUsageRpc.methods.get.input.properties.mode.enum, ["cached", "open", "refresh"])
  const item = IcaUsageRpc.methods.get.output.properties.providers.items
  assert.equal(item.additionalProperties, false)
  assert.equal(item.properties.week.additionalProperties, false)
  assert.deepEqual(new Set(item.required), new Set(Object.keys(item.properties)))
})

test("parses the spend header strictly", () => {
  assert.equal(parseSpend("13.9533"), 13.9533)
  assert.equal(parseSpend(" 0 "), 0)
  assert.equal(parseSpend("1e2"), 100)
  for (const bad of [null, undefined, "", "abc", "-1", "NaN", "Infinity", "1,5", "0x10"]) assert.equal(parseSpend(bad), null, String(bad))
})

test("accepts only HTTPS ICA hosts without credentials, query or hash", () => {
  assert.deepEqual(icaEndpoint({ baseURL: "https://api.servicesessentials.ibm.com/v1" }), { baseURL: "https://api.servicesessentials.ibm.com/v1", host: "api.servicesessentials.ibm.com", instance: "Global" })
  assert.equal(icaEndpoint({ baseURL: "https://api.remea.ica.ibm.com/ica/v1/" }).instance, "REMEA")
  for (const baseURL of [
    "http://api.remea.ica.ibm.com/ica/v1",
    "https://user:pass@api.remea.ica.ibm.com/ica/v1",
    "https://api.remea.ica.ibm.com/ica/v1?x=1",
    "https://api.remea.ica.ibm.com/ica/v1#x",
    "https://api.remea.ica.ibm.com:8443/ica/v1",
    "https://evil.example.com/v1",
    "https://api.remea.ica.ibm.com.evil.example/v1",
    "https://api.a.b.ica.ibm.com/v1",
    "https://servicesessentials.ibm.com/v1",
  ]) assert.equal(icaEndpoint({ baseURL }), undefined, baseURL)
  assert.equal(icaEndpoint({}), undefined)
})

test("rejected providers never receive a request", async () => {
  const f = fixture({ providers: [
    { id: "a", name: "A", settings: { baseURL: "http://api.remea.ica.ibm.com/ica/v1" } },
    { id: "b", name: "B", settings: { baseURL: "https://u:p@api.remea.ica.ibm.com/ica/v1" } },
    { id: "c", name: "C", settings: { baseURL: "https://api.remea.ica.ibm.com/ica/v1?k=1" } },
    { id: "d", name: "D", settings: { baseURL: "https://example.com/v1" } },
  ], keys: { a: KEY_A, b: KEY_A, c: KEY_A, d: KEY_A } })
  const result = await f.service.get({ mode: "refresh" })
  assert.deepEqual(result.providers, [])
  assert.equal(f.calls.length, 0)
})

test("short labels drop the shared prefix", () => {
  assert.deepEqual(shortLabels(["IBM ICA 2.0 Elias", "IBM ICA 2.0 CPA CTL"]), ["Elias", "CPA CTL"])
  assert.deepEqual(shortLabels(["Same", "Same"]), ["Same", "Same"])
  assert.deepEqual(shortLabels(["Solo"]), ["Solo"])
})

test("parses plugin options", () => {
  assert.deepEqual(parseIcaUsageOptions({ timeoutMs: 1, icaUsage: { weeklyLimit: 500, providers: ["x", "x", 3] } }), { weeklyLimit: 500, providers: ["x"] })
  assert.deepEqual(parseIcaUsageOptions({ icaUsage: { weeklyLimit: { a: 500, b: -1, c: "x" } } }), { weeklyLimit: { a: 500 } })
  assert.deepEqual(parseIcaUsageOptions({}), {})
})

test("free models require every entry to be zero and the probe model must be available", () => {
  const models = parseModelInfo({ data: [
    { model_name: "dup", model_info: { input_cost_per_token: 0, output_cost_per_token: 0, mode: "chat" } },
    { model_name: "dup", model_info: { input_cost_per_token: 0.1, output_cost_per_token: 0, mode: "chat" } },
    { model_name: "partial", model_info: { input_cost_per_token: 0, output_cost_per_token: 0.2, mode: "chat" } },
    { model_name: "missing", model_info: { input_cost_per_token: 0 } },
    { model_name: "free-chat", model_info: { input_cost_per_token: 0, output_cost_per_token: 0, mode: "chat", x_ica_name: "Free Chat" } },
    { model_name: "free-embed", model_info: { input_cost_per_token: 0, output_cost_per_token: 0, mode: "embedding" } },
    { model_name: "not-listed", model_info: { input_cost_per_token: 0, output_cost_per_token: 0, mode: "chat" } },
    { model_name: 3 },
  ] })
  const free = Object.fromEntries(models.map((model) => [model.name, model.free]))
  assert.deepEqual(free, { dup: false, partial: false, missing: false, "free-chat": true, "free-embed": true, "not-listed": true })
  const available = parseModelList({ data: [{ id: "dup" }, { id: "partial" }, { id: "free-embed" }, { id: "free-chat" }, { id: 4 }] })
  assert.deepEqual(available, ["dup", "partial", "free-embed", "free-chat"])
  assert.equal(chooseProbeModel({ models, available }, []), "free-chat")
  assert.equal(chooseProbeModel({ models, available }, ["free-chat"]), undefined)
  assert.equal(chooseProbeModel({ models, available: ["not-listed-elsewhere"] }, []), undefined)
  assert.equal(chooseProbeModel(null, []), "ibm/granite-4-h-small")
  assert.equal(chooseProbeModel(null, ["ibm/granite-4-h-small"]), undefined)
  const withGranite = parseModelInfo(MODEL_INFO)
  assert.equal(chooseProbeModel({ models: withGranite, available: parseModelList(MODEL_LIST) }, []), "ibm/granite-4-h-small")
  assert.equal(chooseProbeModel({ models: withGranite, available: ["gpt-5.4"] }, []), undefined)
})

test("refresh probes both providers with a free request to the configured base URL", async () => {
  const f = fixture({ options: { weeklyLimit: { "ibm-ica-cpa-ctl": 500 } } })
  const result = await f.service.get({ mode: "refresh" })
  assert.deepEqual(result.providers.map((p) => [p.providerID, p.label, p.instance, p.host, p.status, p.keySpend, p.observedVia, p.weeklyLimit]), [
    ["IBM-ICA 2.0", "Elias", "Global", "api.servicesessentials.ibm.com", "ok", 13.9533, "probe", null],
    ["ibm-ica-cpa-ctl", "CPA CTL", "REMEA", "api.remea.ica.ibm.com", "ok", 215.25, "probe", 500],
  ])
  const chats = f.chats()
  assert.deepEqual(chats.map((call) => call.url).sort(), [
    "https://api.remea.ica.ibm.com/ica/v1/chat/completions",
    "https://api.servicesessentials.ibm.com/v1/chat/completions",
  ])
  for (const call of f.calls) {
    assert.equal(call.init.redirect, "error")
    assert.ok(call.init.signal instanceof AbortSignal)
    assert.equal(call.init.headers["User-Agent"], undefined)
  }
  const global = chats.find((call) => call.url.includes("servicesessentials"))
  assert.equal(global.init.headers.Authorization, `Bearer ${KEY_A}`)
  assert.deepEqual(JSON.parse(global.init.body), { model: "ibm/granite-4-h-small", messages: [{ role: "user", content: "hi" }], max_tokens: 1 })
  assert.deepEqual(result.providers[0].freeModels, ["Granite 4 Small"])
  assert.equal(result.providers[0].week.basis, "unknown")
  assert.equal(result.providers[0].week.used, null)
  assert.equal(result.providers[0].week.nextReset, Date.UTC(2026, 11, 21))
})

test("configured provider order and selection is respected", async () => {
  const f = fixture({ options: { providers: ["ibm-ica-cpa-ctl", "openai", "missing"] } })
  const result = await f.service.get({ mode: "cached" })
  assert.deepEqual(result.providers.map((p) => [p.providerID, p.label]), [["ibm-ica-cpa-ctl", "IBM ICA 2.0 CPA CTL"]])
})

test("refreshing again within 30 seconds returns the cache with retryAfter", async () => {
  const f = fixture()
  await f.service.get({ mode: "refresh" })
  f.advance(5_000)
  const second = await f.service.get({ mode: "refresh" })
  assert.equal(f.chats().length, 2)
  assert.equal(second.providers[0].retryAfter, NOW + PROBE_INTERVAL_MS)
  assert.equal(second.providers[0].keySpend, 13.9533)
  f.advance(PROBE_INTERVAL_MS)
  await f.service.get({ mode: "refresh" })
  assert.equal(f.chats().length, 4)
})

test("concurrent calls share one in-flight probe per provider", async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const calls = []
  const f = fixture({ fetcher: async (url, init) => {
    calls.push(url)
    if (url.endsWith("/model/info")) return new Response(JSON.stringify(MODEL_INFO))
    if (url.endsWith("/models")) return new Response(JSON.stringify(MODEL_LIST))
    await gate
    return spendResponse(1)
  } })
  const pending = [f.service.get({ mode: "refresh" }), f.service.get({ mode: "refresh" }), f.service.get({ mode: "open" })]
  await new Promise((resolve) => setTimeout(resolve, 20))
  release()
  const results = await Promise.all(pending)
  assert.equal(calls.filter((url) => url.endsWith("/chat/completions")).length, 2)
  for (const result of results) assert.equal(result.providers[0].keySpend, 1)
})

test("cached mode probes only when nothing was ever observed", async () => {
  const f = fixture()
  await f.service.get({ mode: "cached" })
  assert.equal(f.chats().length, 2)
  f.advance(OPEN_MAX_AGE_MS * 4)
  await f.service.get({ mode: "cached" })
  assert.equal(f.chats().length, 2)

  // A restarted service with persisted observations does not probe in cached mode.
  await f.service.flush()
  const restarted = fixture({ storage: Object.fromEntries(f.store), now: NOW + 3_600_000 })
  const result = await restarted.service.get({ mode: "cached" })
  assert.equal(restarted.calls.length, 0)
  assert.equal(result.providers[1].keySpend, 215.25)
  assert.equal(result.providers[1].observedVia, "probe")
})

test("open mode probes only when the latest observation is older than 30 minutes", async () => {
  const f = fixture()
  await f.service.get({ mode: "refresh" })
  f.advance(10 * 60_000)
  await f.service.get({ mode: "open" })
  assert.equal(f.chats().length, 2)
  f.advance(OPEN_MAX_AGE_MS)
  await f.service.get({ mode: "open" })
  assert.equal(f.chats().length, 4)
})

test("a billed probe marks the model and shows a notice", async () => {
  const seen = []
  const f = fixture({ fetcher: async (url, init) => {
    if (url.endsWith("/model/info")) return new Response(JSON.stringify({ data: [
      ...MODEL_INFO.data,
      { model_name: "backup", model_info: { input_cost_per_token: 0, output_cost_per_token: 0, mode: "chat" } },
    ] }))
    if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [...MODEL_LIST.data, { id: "backup" }] }))
    seen.push(JSON.parse(init.body).model)
    return spendResponse(2, { "x-litellm-response-cost-original": "0.0004" })
  } })
  const first = await f.service.get({ mode: "refresh" })
  assert.equal(first.providers[0].notice, "probe_model_billed")
  assert.equal(first.providers[0].keySpend, 2)
  f.advance(PROBE_INTERVAL_MS)
  await f.service.get({ mode: "refresh" })
  f.advance(PROBE_INTERVAL_MS)
  const third = await f.service.get({ mode: "refresh" })
  assert.deepEqual(seen.slice(0, 2), ["ibm/granite-4-h-small", "ibm/granite-4-h-small"])
  assert.deepEqual(seen.slice(2, 4), ["backup", "backup"])
  assert.equal(third.providers[0].status, "no_probe_model")
  assert.equal(third.providers[0].stale, true)
})

for (const [status, expected, extra] of [
  [401, "unauthorized"], [403, "forbidden"], [429, "rate_limited", { "retry-after": "120" }],
  [500, "server_error"], [503, "server_error"], [404, "invalid_response"],
]) {
  test(`maps HTTP ${status} to ${expected} and keeps the last good data`, async () => {
    let fail = false
    const f = fixture({ fetcher: async (url) => {
      if (!url.endsWith("/chat/completions")) return new Response(JSON.stringify(url.endsWith("/models") ? MODEL_LIST : MODEL_INFO))
      if (!fail) return spendResponse(7)
      return new Response(`{"error":"bad key ${KEY_A} hash abc"}`, { status, headers: extra })
    } })
    await f.service.get({ mode: "refresh" })
    fail = true
    f.advance(PROBE_INTERVAL_MS)
    const result = await f.service.get({ mode: "refresh" })
    const provider = result.providers[0]
    assert.equal(provider.status, expected)
    assert.equal(provider.keySpend, 7)
    assert.equal(provider.stale, true)
    assert.ok(!JSON.stringify(result).includes(KEY_A))
    assert.ok(!JSON.stringify(result).includes("bad key"))
    if (status === 429) {
      assert.equal(provider.retryAfter, NOW + PROBE_INTERVAL_MS + 120_000)
      f.advance(60_000)
      const blocked = await f.service.get({ mode: "refresh" })
      assert.equal(blocked.providers[0].retryAfter, NOW + PROBE_INTERVAL_MS + 120_000)
    }
  })
}

test("a 200 response without a valid spend header is invalid", async () => {
  for (const value of [undefined, "abc", "-3"]) {
    const f = fixture({ fetcher: async (url) => {
      if (!url.endsWith("/chat/completions")) return new Response(JSON.stringify(url.endsWith("/models") ? MODEL_LIST : MODEL_INFO))
      return new Response("{}", { status: 200, headers: value === undefined ? {} : { "x-litellm-key-spend": value } })
    } })
    const result = await f.service.get({ mode: "refresh" })
    assert.equal(result.providers[0].status, "invalid_response")
    assert.equal(result.providers[0].keySpend, null)
    assert.equal(result.providers[0].stale, false)
  }
})

test("timeouts and network failures map to network_error", async () => {
  const f = fixture({ fetcher: async (url) => {
    if (!url.endsWith("/chat/completions")) throw new TypeError("fetch failed")
    throw new DOMException("The operation timed out.", "TimeoutError")
  } })
  const result = await f.service.get({ mode: "refresh" })
  assert.deepEqual(result.providers.map((p) => p.status), ["network_error", "network_error"])
})

test("missing keys report not_connected without a request", async () => {
  const f = fixture({ keys: { "IBM-ICA 2.0": undefined, "ibm-ica-cpa-ctl": undefined } })
  const result = await f.service.get({ mode: "refresh" })
  assert.deepEqual(result.providers.map((p) => p.status), ["not_connected", "not_connected"])
  assert.equal(f.calls.length, 0)
})

test("the response hook records request observations", async () => {
  const f = fixture()
  await f.service.setup()
  await f.service.get({ mode: "cached" })
  f.advance(60_000)
  let bodyRead = false
  const response = { headers: headers({ "x-litellm-key-spend": "20.5" }), get body() { bodyRead = true; return null }, json() { bodyRead = true } }
  const event = { model: { providerID: "IBM-ICA 2.0", id: "gpt" }, request: { headers: headers({ authorization: `Bearer ${KEY_A}` }) }, response }
  await f.hook()(event)
  await f.service.idle()
  assert.equal(bodyRead, false)
  assert.equal(event.response, response)
  const result = await f.service.get({ mode: "cached" })
  assert.equal(result.providers[0].keySpend, 20.5)
  assert.equal(result.providers[0].observedVia, "request")
  assert.equal(result.providers[0].observedAt, NOW + 60_000)
  // The first observation of a key this week has no baseline yet.
  assert.equal(result.providers[0].week.used, null)
})

test("the response hook ignores other keys, other providers and bad headers", async () => {
  const f = fixture()
  await f.service.setup()
  await f.service.get({ mode: "refresh" })
  const fire = async (providerID, auth, spend) => {
    await f.hook()({ model: { providerID }, request: { headers: headers(auth ? { authorization: auth } : {}) }, response: { headers: headers(spend === undefined ? {} : { "x-litellm-key-spend": spend }) } })
    await f.service.idle()
  }
  f.advance(1000)
  await fire("IBM-ICA 2.0", `Bearer ${KEY_B}`, "99")
  await fire("openai", `Bearer ${KEY_A}`, "99")
  await fire("IBM-ICA 2.0", `Bearer ${KEY_A}`, "nope")
  await fire("IBM-ICA 2.0", `Bearer ${KEY_A}`, undefined)
  const result = await f.service.get({ mode: "cached" })
  assert.equal(result.providers[0].keySpend, 13.9533)
  assert.equal(result.providers[0].observedVia, "probe")
})

test("exceptions inside the hook never reach the request", async () => {
  const f = fixture()
  await f.service.setup()
  const hostile = { get model() { throw new Error("boom") } }
  assert.doesNotThrow(() => f.hook()(hostile))
  const throwingHeaders = { model: { providerID: "IBM-ICA 2.0" }, request: { headers: { get() { throw new Error("x") } } }, response: { headers: { get() { throw new Error("y") } } } }
  assert.doesNotThrow(() => f.hook()(throwingHeaders))
  f.ctx.provider.list = async () => { throw new Error("down") }
  assert.doesNotThrow(() => f.hook()({ model: { providerID: "IBM-ICA 2.0" }, request: { headers: headers({}) }, response: { headers: headers({ "x-litellm-key-spend": "1" }) } }))
  await f.service.idle()
})

test("a key change clears the state", async () => {
  const f = fixture()
  await f.service.get({ mode: "refresh" })
  f.keys["IBM-ICA 2.0"] = "sk-ica-new-key"
  f.spends["api.servicesessentials.ibm.com"] = 0.5
  f.advance(PROBE_INTERVAL_MS)
  // Nothing was observed for the new key yet, so cached mode probes once.
  const result = await f.service.get({ mode: "cached" })
  assert.equal(f.chats().length, 3)
  assert.equal(result.providers[0].keySpend, 0.5)
  assert.equal(result.providers[0].week.basis, "unknown")
  assert.equal(result.providers[0].week.used, null)
  const stored = await f.service.flush().then(() => f.store.get(STATE_KEY).providers["IBM-ICA 2.0"])
  assert.equal(stored.fingerprint, fingerprint("sk-ica-new-key"))
  assert.equal(stored.last.spend, 0.5)
})

test("keys never appear in output or storage", async () => {
  const f = fixture()
  await f.service.setup()
  const result = await f.service.get({ mode: "refresh" })
  await f.service.dispose()
  const stored = JSON.stringify([...f.store.entries()])
  for (const text of [JSON.stringify(result), stored]) {
    assert.ok(!text.includes(KEY_A))
    assert.ok(!text.includes(KEY_B))
  }
  assert.ok(stored.includes(fingerprint(KEY_A)))
  assert.ok(f.store.has(STATE_KEY))
  assert.ok(f.store.has(MODELS_KEY))
  assert.equal(f.hook(), undefined)
})

test("persists at most every 30 seconds and once more on dispose", async () => {
  const f = fixture()
  let writes = 0
  const set = f.ctx.storage.set
  f.ctx.storage.set = async (key, value) => { if (key === STATE_KEY) writes++; return set(key, value) }
  await f.service.setup()
  await f.service.get({ mode: "refresh" })
  await f.service.flush()
  const afterFirst = writes
  for (let i = 0; i < 5; i++) {
    f.advance(1000)
    await f.hook()({ model: { providerID: "IBM-ICA 2.0" }, request: { headers: headers({}) }, response: { headers: headers({ "x-litellm-key-spend": String(14 + i) }) } })
    await f.service.idle()
  }
  assert.equal(writes, afterFirst)
  await f.service.dispose()
  assert.equal(writes, afterFirst + 1)
  assert.equal(JSON.parse(JSON.stringify(f.store.get(STATE_KEY))).providers["IBM-ICA 2.0"].last.spend, 18)
})
