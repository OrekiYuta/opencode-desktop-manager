import test from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import tls from "node:tls"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ProviderProxyService, DEFAULT_PROXY_URL } from "../../../src/provider-proxy/server/service.ts"
import { parseProxyUrl, parseTarget, ProviderProxyRelay } from "../../../src/provider-proxy/server/relay.ts"
import { ProviderProxyRpc } from "../../../src/provider-proxy/server/rpc.ts"

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const close = (server) => new Promise((resolve) => server.close(resolve))

test("RPC contract exposes all state fields and connection/model test results", () => {
  assert.equal(ProviderProxyRpc.id, "provider-proxy")
  assert.deepEqual(Object.keys(ProviderProxyRpc.methods), ["getState", "configure", "reset", "testConnection", "testModels", "checkHealth"])
  assert.deepEqual(ProviderProxyRpc.methods.getState.output.required, ["recoveryRequired", "providersUnavailable", "proxyUrl", "selectedProviders", "providers", "testing", "lastTest"])
  assert.deepEqual(ProviderProxyRpc.methods.testConnection.output.required, ["ok", "at", "message"])
  assert.deepEqual(ProviderProxyRpc.methods.testModels.output.items.required, ["modelID", "ok", "at", "durationMs", "message"])
})
function harness(initial, { readError = false, writeError = false, providerError = false, modelError = false, writeGate, generateError = false, generateHook, removeError = false, interruptReturns = undefined, endpoint } = {}) {
  const hooks = new Map()
  let saved = initial
  let sessionCounter = 0
  const sessionCalls = { create: [], generate: [], interrupt: [], remove: [] }
  const ctx = {
    provider: { list: async () => { if (providerError) throw new Error("provider error"); return { data: [
      { id: "alpha", name: "Alpha", activation: "auto", settings: endpoint ? { baseURL: endpoint } : undefined }, { id: "off", name: "Off", activation: "disabled" },
      { id: "inactive", name: "Inactive", activation: "auto" }, { id: "enabled-no-model", name: "Empty", activation: "enabled" },
    ] } } },
    model: { list: async () => { if (modelError) throw new Error("model error"); return { data: [
      { id: "model-a", name: "Model A", providerID: "alpha", enabled: true },
      { id: "model-b", name: "Model B", providerID: "alpha", enabled: true },
      { id: "off-model", name: "Off Model", providerID: "off", enabled: true },
      { id: "inactive-model", name: "Inactive Model", providerID: "inactive", enabled: false },
    ] } } },
    storage: { get: async () => { if (readError) throw new Error("read failed"); return saved }, set: async (_, value) => { if (writeGate) await writeGate; if (writeError) throw new Error("write failed"); saved = value } },
    session: { hook: async (name, callback, { providerID } = {}) => {
      const key = providerID === undefined ? `*:${name}` : name === "model.request" ? providerID : `${providerID}:${name}`
      hooks.set(key, callback)
      return { dispose: async () => hooks.delete(key) }
    }, create: async (input) => {
      sessionCalls.create.push(input)
      return { id: `ses_probe_${++sessionCounter}` }
    }, generate: async ({ sessionID, prompt }) => {
      sessionCalls.generate.push({ sessionID, prompt })
      if (generateError) throw new Error("generate failed")
      if (generateHook) await generateHook({ sessionID, prompt })
      return { text: "PROVIDER_PROXY_OK" }
    }, interrupt: async ({ sessionID }) => { sessionCalls.interrupt.push({ sessionID }); return interruptReturns },
    remove: async ({ sessionID }) => { sessionCalls.remove.push({ sessionID }); if (removeError) throw new Error("remove failed") } },
  }
  return { hooks, service: new ProviderProxyService(ctx), getSaved: () => saved, setSaved: (value) => { saved = value }, sessionCalls }
}

test("state, dynamic selection, persistence, scoped hooks and fail closed", async () => {
  const { hooks, service, getSaved } = harness()
  const dispose = await service.setup()
  try {
    assert.deepEqual(await service.getState(), { recoveryRequired: false, providersUnavailable: false, proxyUrl: DEFAULT_PROXY_URL, selectedProviders: [], providers: [
      { id: "alpha", name: "Alpha", available: true, models: [{ id: "model-a", name: "Model A" }, { id: "model-b", name: "Model B" }] },
    ], testing: false, lastTest: null })
    await assert.rejects(service.reset({ confirm: true }), /not required/)
    await assert.rejects(service.configure({ proxyUrl: "http://secret:pass@proxy/", selectedProviders: ["alpha"] }))
    await service.configure({ proxyUrl: "http://127.0.0.1:12", selectedProviders: ["alpha", "alpha"] })
    assert.deepEqual(getSaved().selectedProviders, ["alpha"])
    const handler = hooks.get("*:model.request")
    assert.ok(handler)
    const blocked = { model: { providerID: "alpha" }, headers: {} }
    await handler(blocked)
    assert.match(blocked.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/blocked$/)
    assert.equal((await fetch(blocked.baseURL)).status, 403)
    const event = { model: { providerID: "alpha" }, headers: {}, baseURL: "https://example.com/v1" }
    await handler(event)
    assert.match(event.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/r\//)
    assert.ok(event.headers["x-provider-proxy-token"])
    const ws = { model: { providerID: "alpha" }, url: "wss://example.com/v1", headers: {} }
    await hooks.get("*:experimental.ws.handshake")(ws)
    assert.match(ws.url, /^ws:\/\/127\.0\.0\.1:\d+\/blocked$/)
    const result = await service.testConnection({ providerID: "alpha" })
    assert.equal(result.ok, false)
    assert.ok(!JSON.stringify(result).includes("example.com"))
    await service.configure({ proxyUrl: "http://127.0.0.1:12", selectedProviders: [] })
    assert.equal(hooks.size, 3)
    const unchanged = { model: { providerID: "alpha" }, headers: {}, baseURL: "https://example.com/v1" }
    await handler(unchanged)
    assert.equal(unchanged.baseURL, "https://example.com/v1")
  } finally { await dispose() }
})

test("invalid or unreadable saved settings block requests and cannot be overwritten by GUI defaults", async () => {
  for (const [initial, options] of [
    [null, {}],
    [{ proxyUrl: "broken", selectedProviders: ["alpha"] }, {}],
    [{ proxyUrl: "http://proxy", selectedProviders: "alpha" }, {}],
    [undefined, { readError: true }],
    [false, {}],
  ]) {
    const { hooks, service, getSaved } = harness(initial, options)
    const dispose = await service.setup()
    try {
      assert.equal(await service.blocksFusionDirect(), true)
      assert.equal((await service.getState()).recoveryRequired, true)
      const model = { model: { providerID: "alpha" }, headers: {}, baseURL: "https://example.com/v1" }
      await hooks.get("*:model.request")(model)
      assert.equal((await fetch(model.baseURL)).status, 403)
      await assert.rejects(Promise.resolve(hooks.get("*:http.request")({})), /settings are invalid/)
      const ws = { url: "wss://example.com", model: { providerID: "alpha" } }
      await hooks.get("*:experimental.ws.handshake")(ws)
      assert.match(ws.url, /^ws:\/\/127\.0\.0\.1:\d+\/blocked$/)
      await assert.rejects(service.configure({ proxyUrl: "invalid", selectedProviders: [] }))
      assert.equal((await service.getState()).recoveryRequired, true)
      await assert.rejects(service.configure({ proxyUrl: "http://proxy", selectedProviders: [] }), /explicit recovery/)
      await assert.rejects(service.configure({ proxyUrl: "http://proxy", selectedProviders: ["alpha"] }), /explicit recovery/)
      await assert.rejects(service.reset({ confirm: false }), /confirmation/)
      assert.equal((await service.testConnection({ providerID: "alpha" })).ok, false)
      assert.equal(getSaved(), initial)
      assert.equal((await service.getState()).recoveryRequired, true)
      await assert.rejects(Promise.resolve(hooks.get("*:http.request")({})), /settings are invalid/)
    } finally { await dispose() }
  }
})

test("confirmed reset persists before releasing guards, including when provider inventory is unavailable", async () => {
  for (const options of [{}, { providerError: true }, { modelError: true }]) {
    const { service, hooks, getSaved } = harness({ proxyUrl: "broken", selectedProviders: ["alpha"] }, options)
    const dispose = await service.setup()
    try {
      const before = await service.getState()
      assert.equal(before.recoveryRequired, true)
      assert.equal(before.providersUnavailable, Boolean(options.providerError || options.modelError))
      const result = await service.reset({ confirm: true })
      assert.equal(result.recoveryRequired, false)
      assert.deepEqual(result.selectedProviders, [])
      assert.deepEqual(getSaved(), { proxyUrl: DEFAULT_PROXY_URL, selectedProviders: [] })
      assert.equal(await service.blocksFusionDirect(), false)
      await hooks.get("*:http.request")({})
      await assert.rejects(service.reset({ confirm: true }), /not required/)
    } finally { await dispose() }
  }
})

test("reset write failure retains damaged configuration and all guards", async () => {
  const saved = { proxyUrl: "broken", selectedProviders: ["alpha"] }
  const { service, hooks, getSaved } = harness(saved, { writeError: true })
  const dispose = await service.setup()
  try {
    await assert.rejects(service.reset({ confirm: true }), /write failed/)
    assert.equal(getSaved(), saved)
    assert.equal(await service.blocksFusionDirect(), true)
    assert.equal((await service.getState()).recoveryRequired, true)
    await assert.rejects(Promise.resolve(hooks.get("*:http.request")({})), /settings are invalid/)
  } finally { await dispose() }
})

test("guard remains active during a pending reset write; repeated resets are serialized", async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const saved = { proxyUrl: "broken", selectedProviders: ["alpha"] }
  const { service, hooks, getSaved } = harness(saved, { writeGate: gate })
  const dispose = await service.setup()
  try {
    const reset = service.reset({ confirm: true })
    const second = service.reset({ confirm: true })
    await Promise.resolve()
    assert.equal(getSaved(), saved)
    let completed = false
    const request = hooks.get("*:http.request")({}).then(() => { completed = true })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(completed, false, "request must wait for pending recovery write")
    release()
    assert.equal((await reset).recoveryRequired, false)
    await request
    await assert.rejects(second, /not required/)
  } finally { release(); await dispose() }
})

test("failed save does not enable a new provider", async () => {
  const { hooks, service } = harness(undefined, { writeError: true })
  const dispose = await service.setup()
  try {
    await assert.rejects(service.configure({ proxyUrl: "http://proxy", selectedProviders: ["alpha"] }), /write failed/)
    assert.equal((await service.getState()).recoveryRequired, false)
    assert.equal(hooks.has("alpha"), false)
  } finally { await dispose() }
})

test("shared storage refresh is observed in every location instance", async () => {
  let shared = { proxyUrl: "http://proxy", selectedProviders: ["alpha"] }
  const sharedStorage = {
    get: async () => shared,
    set: async (_, value) => { shared = value },
  }
  const leftHooks = new Map()
  const rightHooks = new Map()
  const makeLocation = (hooks) => new ProviderProxyService({
    provider: { list: async () => ({ data: [{ id: "alpha", name: "Alpha", activation: "auto" }] }) },
    model: { list: async () => ({ data: [{ id: "model-a", name: "Model A", providerID: "alpha", enabled: true }] }) },
    storage: sharedStorage,
    session: { hook: async (name, callback, options) => {
      const key = `*:${name}`
      hooks.set(key, callback)
      return { dispose: async () => hooks.delete(key) }
    } },
  })
  const a = makeLocation(leftHooks)
  const b = makeLocation(rightHooks)
  const disposeA = await a.setup()
  const disposeB = await b.setup()
  try {
    await a.configure({ proxyUrl: "http://127.0.0.1:12", selectedProviders: [] })
    const aEvent = { model: { providerID: "alpha" }, headers: {}, baseURL: "https://example.com/v1", sessionID: "ordinary" }
    await leftHooks.get("*:model.request")(aEvent)
    assert.equal(aEvent.baseURL, "https://example.com/v1")
    const bEvent = { model: { providerID: "alpha" }, headers: {}, baseURL: "https://example.com/v1", sessionID: "ordinary" }
    await rightHooks.get("*:model.request")(bEvent)
    assert.equal(bEvent.baseURL, "https://example.com/v1")
    await a.configure({ proxyUrl: "http://127.0.0.1:12", selectedProviders: ["alpha", "github-copilot"] })
    assert.equal(await b.blocksFusionDirect(), true)
    const routed = { model: { providerID: "alpha" }, headers: {}, baseURL: "https://example.com/v1", sessionID: "ordinary" }
    await rightHooks.get("*:model.request")(routed)
    assert.match(routed.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/r\//)
    const ws = { sessionID: "ordinary", model: { providerID: "alpha" }, url: "wss://example.com" }
    await rightHooks.get("*:experimental.ws.handshake")(ws)
    assert.match(ws.url, /^ws:\/\/127\.0\.0\.1:\d+\/blocked$/)
    await sharedStorage.set("provider-proxy/config", { proxyUrl: "invalid", selectedProviders: [] })
    await assert.rejects(rightHooks.get("*:http.request")({}), /settings are invalid/)
  } finally { await disposeA(); await disposeB() }
})

test("model response marker without verified proxy routing fails closed", async () => {
  const { service, sessionCalls } = harness({ proxyUrl: "http://proxy", selectedProviders: ["alpha"] })
  const dispose = await service.setup()
  try {
    const [result] = await service.testModels({ providerID: "alpha", modelIDs: ["model-a"] })
    assert.equal(result.ok, false)
    assert.match(result.message, /could not be verified/)
    assert.deepEqual(sessionCalls.remove, [{ sessionID: "ses_probe_1" }])
  } finally { await dispose() }
})

test("provider and model inventory failures fail closed only for availability", async () => {
  for (const options of [{ providerError: true }, { modelError: true }]) {
    const { service, hooks } = harness({ proxyUrl: "http://proxy", selectedProviders: ["alpha"] }, options)
    const dispose = await service.setup()
    try {
      const state = await service.getState()
      assert.equal(state.providersUnavailable, true)
      assert.equal(state.recoveryRequired, false)
      const event = { model: { providerID: "alpha", id: "model-a" }, headers: {}, baseURL: "https://example.com/v1" }
      await hooks.get("*:model.request")(event)
      assert.match(event.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/r\//)
    } finally { await dispose() }
  }
})

test("model tests validate inputs fail closed and always clean up temporary sessions", async () => {
  let hooks
  let nextModelID = "model-a"
  let modelSequence = 0
  const harnessed = harness({ proxyUrl: "http://proxy", selectedProviders: ["alpha"] }, {
    generateHook: async ({ sessionID }) => {
      modelSequence++
      nextModelID = modelSequence === 1 ? "model-a" : "model-b"
      const model = { sessionID, model: { id: nextModelID, providerID: "alpha" }, headers: {}, baseURL: "https://example.com/v1" }
      await hooks.get("*:model.request")(model)
      const headers = new Map(Object.entries(model.headers).map(([name, value]) => [name.toLowerCase(), value]))
      await hooks.get("*:http.request")({ sessionID, model: model.model, request: { url: model.baseURL, headers } })
    },
  })
  hooks = harnessed.hooks
  const { service, sessionCalls } = harnessed
  const dispose = await service.setup()
  try {
    await assert.rejects(service.testModels({ providerID: "alpha", modelIDs: [] }), /between one and ten/)
    await assert.rejects(service.testModels({ providerID: "alpha", modelIDs: ["missing"] }), /unavailable/)

    const results = await service.testModels({ providerID: "alpha", modelIDs: ["model-a", "model-a", "model-b"] })
    assert.deepEqual(results.map((result) => result.modelID), ["model-a", "model-b"])
    assert.equal(results.every((result) => result.ok), true)
    assert.deepEqual(sessionCalls.create.map(({ title, model }) => ({ title, model })), [
      { title: "Provider Proxy model test", model: { id: "model-a", providerID: "alpha" } },
      { title: "Provider Proxy model test", model: { id: "model-b", providerID: "alpha" } },
    ])
    assert.equal(sessionCalls.generate.length, 2)
    assert.deepEqual(sessionCalls.remove.map(({ sessionID }) => sessionID), ["ses_probe_1", "ses_probe_2"])
  } finally { await dispose() }
})

test("failed model generation interrupts and removes a temporary test session", async () => {
  const { service, sessionCalls } = harness({ proxyUrl: "http://proxy", selectedProviders: ["alpha"] }, { generateError: true })
  const dispose = await service.setup()
  try {
    const results = await service.testModels({ providerID: "alpha", modelIDs: ["model-a"] })
    assert.equal(results[0].ok, false)
    assert.match(results[0].message, /failed|timed out|blocked/)
    assert.deepEqual(sessionCalls.interrupt.map(({ sessionID }) => sessionID), ["ses_probe_1"])
    assert.deepEqual(sessionCalls.remove.map(({ sessionID }) => sessionID), ["ses_probe_1"])
  } finally { await dispose() }
})

test("failed temporary session cleanup retains the guard and reports cleanup failure", async () => {
  const { service, hooks, sessionCalls } = harness({ proxyUrl: "http://proxy", selectedProviders: ["alpha"] }, { removeError: true })
  const dispose = await service.setup()
  try {
    const results = await service.testModels({ providerID: "alpha", modelIDs: ["model-a"] })
    assert.equal(results[0].ok, false)
    assert.match(results[0].message, /cleanup failed|session remains guarded/)
    assert.deepEqual(sessionCalls.remove.map(({ sessionID }) => sessionID), ["ses_probe_1"])
    await assert.rejects(hooks.get("*:http.request")({ sessionID: "ses_probe_1", model: { id: "model-a", providerID: "alpha" }, request: { url: "https://example.com", headers: new Headers() } }), /routing could not be verified/)
  } finally { await dispose() }
})

test("timed-out generation remains guarded after removal until late generation settles", async (t) => {
  let started
  let finish
  const generationStarted = new Promise((resolve) => { started = resolve })
  const generation = new Promise((resolve) => { finish = resolve })
  const { service, hooks, sessionCalls } = harness({ proxyUrl: "http://proxy", selectedProviders: ["alpha"] }, {
    interruptReturns: false,
    generateHook: async () => { started(); await generation },
  })
  const dispose = await service.setup()
  t.mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const result = service.testModels({ providerID: "alpha", modelIDs: ["model-a"] })
    await generationStarted
    await Promise.resolve()
    t.mock.timers.tick(30_000)
    assert.equal((await result)[0].ok, false)
    assert.deepEqual(sessionCalls.interrupt, [{ sessionID: "ses_probe_1" }])
    assert.deepEqual(sessionCalls.remove, [{ sessionID: "ses_probe_1" }])
    const event = { sessionID: "ses_probe_1", model: { id: "model-a", providerID: "alpha" }, request: { url: "https://example.com/v1", headers: new Headers() } }
    await assert.rejects(hooks.get("*:http.request")(event), /routing could not be verified/)
    finish()
    await new Promise((resolve) => setImmediate(resolve))
    await hooks.get("*:http.request")(event)
  } finally { finish(); t.mock.timers.reset(); await dispose() }
})

test("temporary model requests require exact route URL, route headers, provider, and model ID", async () => {
  let hooks
  const harnessed = harness({ proxyUrl: "http://proxy", selectedProviders: ["alpha"] }, {
    generateHook: async ({ sessionID }) => {
      const model = { sessionID, model: { id: "model-a", providerID: "alpha" }, headers: {}, baseURL: "https://example.com/v1" }
      await assert.rejects(hooks.get("*:http.request")({ sessionID, model: model.model, request: { url: "https://example.com/v1", headers: new Headers() } }), /routing could not be verified/)
      await hooks.get("*:model.request")(model)
      const headers = new Map(Object.entries(model.headers).map(([name, value]) => [name.toLowerCase(), value]))
      await assert.rejects(hooks.get("*:http.request")({
        sessionID, model: { id: "wrong", providerID: "alpha" },
        request: { url: model.baseURL, headers },
      }), /routing could not be verified/)
      await assert.rejects(hooks.get("*:http.request")({
        sessionID, model: model.model,
        request: { url: "https://example.com/v1", headers },
      }), /routing could not be verified/)
      await assert.rejects(hooks.get("*:http.request")({ sessionID, model: model.model, request: { url: model.baseURL + "-other", headers } }), /routing could not be verified/)
      await assert.rejects(hooks.get("*:http.request")({ sessionID, model: model.model, request: { url: model.baseURL, headers: new Headers() } }), /routing could not be verified/)
      await assert.rejects(hooks.get("*:http.request")({ sessionID, model: { id: "model-a", providerID: "other" }, request: { url: model.baseURL, headers } }), /routing could not be verified/)
      await hooks.get("*:http.request")({ sessionID, model: model.model, request: { url: model.baseURL + "/chat", headers } })
    },
  })
  hooks = harnessed.hooks
  const dispose = await harnessed.service.setup()
  try {
    const results = await harnessed.service.testModels({ providerID: "alpha", modelIDs: ["model-a"] })
    assert.equal(results[0].ok, true)
  } finally { await dispose() }
})

test("inactive and absent saved providers remain selected until explicitly removed", async () => {
  const { service, getSaved } = harness({ proxyUrl: "http://proxy", selectedProviders: ["off", "removed"] })
  const dispose = await service.setup()
  try {
    const state = await service.getState()
    assert.deepEqual(state.selectedProviders, ["off", "removed"])
    assert.deepEqual(state.providers.map((provider) => provider.id), ["alpha"])
    await service.configure({ proxyUrl: "http://proxy", selectedProviders: ["removed"] })
    assert.deepEqual(getSaved().selectedProviders, ["removed"])
  } finally { await dispose() }
})

test("strict proxy and provider URL validation", () => {
  for (const value of ["https://proxy", "http://proxy/path", "http://u:p@proxy", "http://proxy/?a=1", "garbage"]) assert.throws(() => parseProxyUrl(value))
  for (const value of ["http://example.com", "https://x/?key=secret", "https://a:b@x", "https://x/a%2fb"]) assert.throws(() => parseTarget(value))
  assert.equal(parseProxyUrl("http://example.com:8080").origin, "http://example.com:8080")
})

test("CONNECT relay streams requests, authenticates route, strips control headers and does not fall back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "provider-proxy-test-"))
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key"), "-out", join(dir, "cert"), "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "ignore" })
  const cert = readFileSync(join(dir, "cert"), "utf8")
  const oldCAs = tls.getCACertificates("default")
  tls.setDefaultCACertificates([...oldCAs, cert])
  let hits = 0
  let seenHeaders
  const origin = https.createServer({ key: readFileSync(join(dir, "key")), cert }, (req, res) => {
    hits++
    seenHeaders = req.headers
    if (req.url === "/v1/redirect") {
      res.writeHead(302, { location: "https://untrusted.example/" })
      return res.end()
    }
    assert.equal(req.url, "/v1/chat?key=private")
    res.writeHead(201, { "content-type": "text/event-stream", "x-upstream": "yes" })
    res.write("data: first\n\n")
    setTimeout(() => res.end("data: second\n\n"), 50)
  })
  const proxy = http.createServer()
  const proxySockets = new Set()
  proxy.on("connection", (socket) => { proxySockets.add(socket); socket.once("close", () => proxySockets.delete(socket)) })
  let connects = 0
  proxy.on("connect", (_req, client, head) => {
    connects++
    const upstream = net.connect(origin.address().port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
      if (head.length) upstream.write(head)
      client.pipe(upstream).pipe(client)
    })
    client.on("error", () => upstream.destroy())
    upstream.on("error", () => client.destroy())
  })
  await listen(origin)
  await listen(proxy)
  let selected = true
  const relay = new ProviderProxyRelay(() => new URL(`http://127.0.0.1:${proxy.address().port}`), () => selected)
  await relay.start()
  try {
    const route = relay.register("alpha", `https://localhost:${origin.address().port}/v1`)
    const url = `${route.baseURL}/chat?key=private`
    assert.equal((await fetch(url)).status, 403)
    assert.equal((await fetch(url, { headers: { ...route.headers, "x-provider-proxy-token": "wrong" } })).status, 403)
    const wrongHost = await new Promise((resolve, reject) => {
      const request = http.get(url, { headers: { ...route.headers, host: "example.com" } }, (response) => { response.resume(); resolve(response.statusCode) })
      request.on("error", reject)
    })
    assert.equal(wrongHost, 403)
    assert.equal((await fetch(url, { headers: { ...route.headers, "x-provider-proxy-target": "other" } })).status, 403)
    assert.equal((await fetch(`${route.baseURL}/%252e%252e/escape`, { headers: route.headers })).status, 403)
    const response = await fetch(url, { method: "POST", headers: { ...route.headers, authorization: "Bearer private" }, body: "hello" })
    assert.equal(response.status, 201)
    assert.equal(response.headers.get("x-upstream"), "yes")
    const reader = response.body.getReader()
    const first = await reader.read()
    assert.match(new TextDecoder().decode(first.value), /first/)
    assert.match(new TextDecoder().decode((await reader.read()).value), /second/)
    assert.equal(seenHeaders.authorization, "Bearer private")
    assert.equal(seenHeaders["x-provider-proxy-token"], undefined)
    assert.equal(connects, 1)
    const redirect = await fetch(`${route.baseURL}/redirect`, { headers: route.headers, redirect: "follow" })
    assert.equal(redirect.status, 302)
    assert.equal(redirect.headers.get("location"), null)
    const other = harness(undefined, { endpoint: `https://localhost:${origin.address().port}/v1` })
    const dispose = await other.service.setup()
    try {
      await other.service.configure({ proxyUrl: `http://127.0.0.1:${proxy.address().port}`, selectedProviders: ["alpha"] })
      const result = await other.service.testConnection({ providerID: "alpha" })
      assert.equal(result.ok, true)
      assert.equal(hits, 2, "connection test must not send an HTTP request")
      assert.equal(other.sessionCalls.create.length, 0)
      assert.equal(other.sessionCalls.generate.length, 0)
      const health = await other.service.checkHealth()
      assert.equal(health.status, "ok")
      assert.equal(typeof health.latencyMs, "number")
      assert.equal(hits, 2, "health check must not send an HTTP request")
    } finally { await dispose() }
    selected = false
    assert.equal((await fetch(url, { headers: route.headers })).status, 403)
    selected = true
    proxy.closeAllConnections()
    proxy.close()
    assert.equal((await fetch(url, { headers: route.headers })).status, 502)
    assert.equal(hits, 2)
  } finally {
    await relay.close()
    proxy.close()
    for (const socket of proxySockets) socket.destroy()
    origin.closeAllConnections()
    await close(origin)
    tls.setDefaultCACertificates(oldCAs)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("RPC contract exposes the background health check", () => {
  assert.ok(ProviderProxyRpc.methods.checkHealth)
  assert.deepEqual(ProviderProxyRpc.methods.checkHealth.output.required, ["status", "at", "latencyMs", "providers"])
})

test("health check is idle without selections and skips providers without a resolvable endpoint", async () => {
  const { service } = harness()
  assert.equal((await service.checkHealth()).status, "idle")
  await service.configure({ proxyUrl: "http://127.0.0.1:12", selectedProviders: ["alpha"] })
  const health = await service.checkHealth()
  assert.equal(health.status, "idle")
  assert.deepEqual(health.providers, [{ id: "alpha", name: "Alpha", ok: false, latencyMs: null, reason: "endpoint" }])
  const broken = harness(undefined, { readError: true })
  assert.equal((await broken.service.checkHealth()).status, "idle")
})

test("health check classifies proxy failures, shares in-flight checks and does not touch lastTest", async () => {
  const closed = http.createServer()
  await listen(closed)
  const deadPort = closed.address().port
  await close(closed)
  const rejecting = http.createServer()
  let connects = 0
  rejecting.on("connect", (_req, client) => { connects++; client.end("HTTP/1.1 403 Forbidden\r\n\r\n") })
  await listen(rejecting)
  try {
    const dead = harness(undefined, { endpoint: "https://localhost:9/v1" })
    await dead.service.configure({ proxyUrl: `http://127.0.0.1:${deadPort}`, selectedProviders: ["alpha"] })
    const down = await dead.service.checkHealth()
    assert.equal(down.status, "unreachable")
    assert.equal(down.providers[0].reason, "proxy")

    const denied = harness(undefined, { endpoint: "https://localhost:9/v1" })
    await denied.service.configure({ proxyUrl: `http://127.0.0.1:${rejecting.address().port}`, selectedProviders: ["alpha"] })
    const [first, second] = await Promise.all([denied.service.checkHealth(), denied.service.checkHealth()])
    assert.equal(first, second)
    assert.equal(connects, 1)
    assert.equal(first.status, "unreachable")
    assert.equal(first.providers[0].reason, "connect:403")
    assert.equal((await denied.service.getState()).lastTest, null)
    assert.equal(denied.sessionCalls.create.length, 0)
  } finally { await close(rejecting) }
})
