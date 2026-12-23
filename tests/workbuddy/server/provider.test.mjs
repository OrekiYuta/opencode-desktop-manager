import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { resetWorkBuddyInventoryCache, setupWorkBuddyProviders } from "../../../src/workbuddy/server/provider.ts"
import { assignWorkBuddyProviderIds, readWorkBuddyProviderIds } from "../../../src/workbuddy/server/identity.ts"

const origin = "https://workbuddy.invalid"
beforeEach(() => resetWorkBuddyInventoryCache())
const connection = (id) => ({ type: "credential", id, label: id, method: "key" })
const tick = () => new Promise((resolve) => setImmediate(resolve))
async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return
    await tick()
  }
  throw new Error("condition not reached")
}
async function waitFor(predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error("condition not reached")
}

function harness(initial, store = new Map(), existing = []) {
  let integrations = initial
  let transform
  let waiter
  const events = []
  const hooks = []
  const records = new Map()
  const tokens = new Map([["a", "token-a"], ["b", "token-b"]])
  let resolve = async (c) => ({ type: "key", key: tokens.get(c.id) })
  let reloadCount = 0
  let reloadAttempts = 0
  let reloadError
  const editor = {
    get: (id) => records.get(id),
    remove: (id) => records.delete(id),
    add: ({ info, models, sourceConnection }) => records.set(info.id, { provider: info, models, sourceConnection }),
  }
  const ctx = {
    integration: {
      list: async () => ({ data: integrations }),
      connection: { resolve: (c) => resolve(c) },
    },
    provider: {
      transform: async (cb) => { transform = cb; return { dispose: async () => {} } },
      reload: async () => {
        reloadAttempts++
        if (reloadError) throw reloadError
        records.clear()
        for (const id of existing) records.set(id, { provider: { id }, models: [] })
        transform(editor); reloadCount++
      },
    },
    session: {
      hook: async (name, callback, options) => {
        assert.ok(options?.providerID, "hook must be provider-scoped")
        const hook = { name, callback, id: options.providerID, disposed: false }
        hooks.push(hook)
        return { dispose: async () => { hook.disposed = true } }
      },
    },
    event: {
      subscribe: ({ signal }) => ({
        async *[Symbol.asyncIterator]() {
          while (!signal.aborted) {
            if (!events.length) await new Promise((r) => { waiter = r; signal.addEventListener("abort", r, { once: true }) })
            while (events.length) yield events.shift()
          }
        },
      }),
    },
    storage: {
      get: async (key) => store.get(key),
      set: async (key, value) => { store.set(key, structuredClone(value)) },
    },
  }
  return {
    ctx, hooks, records, tokens,
    set integrations(v) { integrations = v },
    set resolver(v) { resolve = v },
    set reloadError(v) { reloadError = v },
    get reloadCount() { return reloadCount },
    get reloadAttempts() { return reloadAttempts },
    emit(type = "credential.updated") { events.push({ type }); waiter?.(); waiter = undefined },
    hook(id, name) { return hooks.find((h) => h.id === id && h.name === name && !h.disposed) },
  }
}

const inventory = (...connections) => [{ id: "codebuddy", connections }]
const makeEvent = (id, model = "vendor/model") => ({
  model: { providerID: id, id: model },
  request: new Request(`${origin}/v2/chat/completions`, {
    method: "POST", headers: { authorization: "Bearer previous", "content-length": "1" },
    body: JSON.stringify({ model, messages: [] }),
  }),
})

test("same display names with distinct model IDs remain selectable and distinguishable", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ code: 0, data: {
    models: [
      { id: "hy4flash", name: "Hy4 flash", credits: "x0.03", descriptionZh: "source description" },
      { id: "hy4flash-free", name: "Hy4 flash", credits: "x0.03", descriptionZh: "source description" },
      { id: "other", name: "Other", credits: "x0.00" },
    ],
    agents: [{ name: "craft", models: ["hy4flash", "hy4flash-free", "other"] }],
  } })
  const h = harness(inventory(connection("a")))
  let dispose
  try {
    dispose = await setupWorkBuddyProviders(h.ctx, { serverUrl: origin, domain: "test.invalid" })
    const models = h.records.get("workbuddy-1").models
    assert.deepEqual(models.map((m) => [m.id, m.name]), [
      ["hy4flash", "Hy4 flash (x0.03) [hy4flash]"],
      ["hy4flash-free", "Hy4 flash (x0.03) [hy4flash-free]"],
      ["other", "Other (Free)"],
    ])
    assert.equal(models[1].settings.tui.name, models[1].name)
    assert.equal(models[1].settings.tui.descriptionZh, "source description")
    for (const model of models.slice(0, 2)) {
      const event = makeEvent("workbuddy-1", model.id)
      await h.hook("workbuddy-1", "http.request").callback(event)
      assert.equal((await event.request.json()).model, model.id)
    }
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
  }
})

test("provider identity is durable, reserves removed IDs, and supports environment connections", async () => {
  const env = { type: "env", name: "CODEBUDDY_TOKEN" }
  const data = new Map()
  const storage = { get: async (key) => data.get(key), set: async (key, value) => data.set(key, structuredClone(value)) }
  const first = { integrationID: "codebuddy", connection: env }
  const second = { integrationID: "workbuddy", connection: env }
  const third = { integrationID: "codebuddy", connection: connection("CODEBUDDY_TOKEN") }
  assert.deepEqual(await assignWorkBuddyProviderIds(storage, [first, second]), ["workbuddy-1", "workbuddy-2"])
  assert.deepEqual(await assignWorkBuddyProviderIds(storage, [second, third, first]), ["workbuddy-2", "workbuddy-3", "workbuddy-1"])
  assert.deepEqual(await readWorkBuddyProviderIds(storage, [first, third]), ["workbuddy-1", "workbuddy-3"])
  const fourth = { integrationID: "codebuddy", connection: connection("fourth") }
  const fifth = { integrationID: "codebuddy", connection: connection("fifth") }
  assert.deepEqual(await Promise.all([
    assignWorkBuddyProviderIds(storage, [fourth]),
    assignWorkBuddyProviderIds(storage, [fifth]),
  ]), [["workbuddy-4"], ["workbuddy-5"]])
  await assert.rejects(assignWorkBuddyProviderIds(storage, [{ integrationID: "codebuddy", connection: {} }]), /identity/)
  data.set("workbuddy/provider-identities/v1", { version: 1, entries: [["bad", 1]] })
  await assert.rejects(assignWorkBuddyProviderIds(storage, [first]), /Invalid/)
})

test("scoped routing, stable identities, refresh and disposal", async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization })
    return Response.json({ code: 0, data: { models: [], agents: [] } })
  }
  const h = harness(inventory(connection("a"), connection("b")))
  let dispose
  try {
    dispose = await setupWorkBuddyProviders(h.ctx, { serverUrl: origin, domain: "test.invalid" })
    assert.equal(h.records.size, 2)
    assert.deepEqual(calls.map((x) => x.auth).sort(), ["Bearer token-a", "Bearer token-b"])
    const ids = Object.fromEntries([...h.records].map(([id, record]) => [record.provider.name.match(/\((.*)\)/)[1], id]))
    assert.notEqual(ids.a, ids.b)
    assert.deepEqual(ids, { a: "workbuddy-1", b: "workbuddy-2" })
    assert.ok([...h.records.values()].every((record) => !record.sourceConnection))
    const a = h.hook(ids.a, "http.request")
    const b = h.hook(ids.b, "http.request")
    const event = makeEvent(ids.b)
    await a.callback(event) // even if the host incorrectly invokes another provider's hook
    assert.equal(event.request.headers.get("authorization"), "Bearer previous")
    await b.callback(event)
    assert.equal(event.request.headers.get("authorization"), "Bearer token-b")
    assert.equal(event.request.headers.get("content-length"), null)
    assert.equal((await event.request.json()).model, "vendor/model")
    const unrelated = makeEvent("openai")
    const response = new Response('data: {"choices":[{"delta":{"tool_calls":[]}}]}\n', { headers: { "content-type": "text/event-stream" } })
    const responseEvent = { ...unrelated, response }
    await h.hook(ids.b, "http.response").callback(responseEvent)
    assert.equal(responseEvent.response, response)
    responseEvent.model.providerID = ids.b
    await h.hook(ids.b, "http.response").callback(responseEvent)
    assert.doesNotMatch(await responseEvent.response.text(), /tool_calls/)
    const offsite = makeEvent(ids.b)
    offsite.request = new Request("https://other.invalid/v2/chat/completions", { method: "POST", body: "{}" })
    await assert.rejects(b.callback(offsite), /destination/)

    h.integrations = inventory(connection("b"), connection("a"))
    h.tokens.set("b", "rotated-b")
    h.emit()
    await until(() => h.reloadCount >= 2)
    assert.equal(h.records.get(ids.b).provider.name, "WorkBuddy (b)")
    const rotated = makeEvent(ids.b)
    await b.callback(rotated)
    assert.equal(rotated.request.headers.get("authorization"), "Bearer rotated-b")

    h.integrations = inventory(connection("b"))
    h.emit("integration.updated")
    await until(() => h.reloadCount >= 3 && a.disposed)
    assert.equal(h.records.has(ids.a), false)
    assert.equal(h.records.get(ids.b).provider.name, "WorkBuddy (b)")
    await assert.rejects(a.callback(makeEvent(ids.a)), /no longer available/)
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
  }
  assert.ok(h.hooks.every((hook) => hook.disposed))
})

test("credential changes during a request fail closed", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ code: 0, data: { models: [], agents: [] } })
  const h = harness(inventory(connection("a")))
  let dispose
  try {
    dispose = await setupWorkBuddyProviders(h.ctx, { serverUrl: origin, domain: "test.invalid" })
    const id = [...h.records.keys()][0]
    let release
    h.resolver = () => new Promise((r) => { release = r })
    const event = makeEvent(id)
    const pending = h.hook(id, "http.request").callback(event)
    await until(() => !!release)
    h.integrations = []
    h.emit()
    await until(() => h.reloadCount >= 2)
    release({ type: "key", key: "old-token" })
    await assert.rejects(pending, /changed/)
    assert.equal(event.request.headers.get("authorization"), "Bearer previous")
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
  }
})

test("requests use the last published account while a refresh is in flight", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ code: 0, data: { models: [], agents: [] } })
  const h = harness(inventory(connection("a")))
  let dispose
  try {
    dispose = await setupWorkBuddyProviders(h.ctx, { serverUrl: origin, domain: "test.invalid" })
    const id = [...h.records.keys()][0]
    let release
    let block = true
    h.resolver = async (c) => {
      if (block) { block = false; await new Promise((r) => { release = r }) }
      return { type: "key", key: `token-${c.id}` }
    }
    h.emit()
    await until(() => !!release)

    const event = makeEvent(id)
    await h.hook(id, "http.request").callback(event)
    assert.equal(event.request.headers.get("authorization"), "Bearer token-a")

    release()
    await until(() => h.reloadCount >= 2)
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
  }
})

test("a removed account stays blocked while its inventory refreshes", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ code: 0, data: { models: [], agents: [] } })
  const h = harness(inventory(connection("a")))
  let dispose
  try {
    dispose = await setupWorkBuddyProviders(h.ctx, { serverUrl: origin, domain: "test.invalid" })
    const id = [...h.records.keys()][0]
    let release
    let block = true
    h.resolver = async (c) => {
      if (block) { block = false; await new Promise((r) => { release = r }) }
      return { type: "key", key: `token-${c.id}` }
    }
    h.emit()
    await until(() => !!release)

    h.integrations = []
    h.emit("integration.updated")
    const event = makeEvent(id)
    await assert.rejects(h.hook(id, "http.request").callback(event), /no longer available/)
    assert.equal(event.request.headers.get("authorization"), "Bearer previous")

    release()
    await until(() => h.reloadCount >= 2)
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
  }
})

test("a failed refresh does not strand the last published account", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ code: 0, data: { models: [], agents: [] } })
  const h = harness(inventory(connection("a")))
  let dispose
  const originalConsoleError = console.error
  const refreshErrors = []
  console.error = (...args) => refreshErrors.push(args)
  try {
    dispose = await setupWorkBuddyProviders(h.ctx, { serverUrl: origin, domain: "test.invalid" })
    const id = [...h.records.keys()][0]
    h.reloadError = new Error("simulated provider reload failure")
    h.emit("integration.updated")
    await until(() => h.reloadAttempts >= 2)

    const event = makeEvent(id)
    await h.hook(id, "http.request").callback(event)
    assert.equal(event.request.headers.get("authorization"), "Bearer token-a")

    h.reloadError = undefined
    h.emit("integration.updated")
    await until(() => h.reloadCount >= 2)
    assert.equal(refreshErrors.length, 1)
    assert.match(refreshErrors[0][0], /\[workbuddy\] inventory refresh failed:/)
  } finally {
    await dispose?.()
    console.error = originalConsoleError
    globalThis.fetch = originalFetch
  }
})

test("newer refresh replaces an in-flight inventory and never publishes stale results", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ code: 0, data: { models: [], agents: [] } })
  const h = harness(inventory(connection("a")))
  let dispose
  try {
    dispose = await setupWorkBuddyProviders(h.ctx, { serverUrl: origin, domain: "test.invalid" })
    let release
    let block = true
    h.resolver = async (c) => {
      if (block) { block = false; await new Promise((r) => { release = r }) }
      return { type: "key", key: `token-${c.id}` }
    }
    h.emit()
    await until(() => !!release)
    h.integrations = inventory(connection("b"))
    h.emit()
    await tick()
    release()
    await until(() => h.reloadCount >= 2)
    assert.deepEqual([...h.records.values()].map((record) => record.provider.name), ["WorkBuddy (b)"])
    assert.equal(h.reloadCount, 2)
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
  }
})

test("restart keeps IDs and a colliding provider is not intercepted", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ code: 0, data: { models: [], agents: [] } })
  const store = new Map()
  const first = harness(inventory(connection("a"), connection("b")), store)
  let dispose
  try {
    dispose = await setupWorkBuddyProviders(first.ctx, { serverUrl: origin, domain: "test.invalid" })
    await dispose()
    dispose = undefined
    const second = harness(inventory(connection("b"), connection("a")), store, ["workbuddy-1"])
    dispose = await setupWorkBuddyProviders(second.ctx, { serverUrl: origin, domain: "test.invalid" })
    assert.equal(second.records.get("workbuddy-2").provider.name, "WorkBuddy (b)")
    const other = makeEvent("workbuddy-1")
    await second.hook("workbuddy-1", "http.request").callback(other)
    assert.equal(other.request.headers.get("authorization"), "Bearer previous")
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
  }
})

test("request fails closed if persistent mapping is changed or corrupt", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ code: 0, data: { models: [], agents: [] } })
  const store = new Map()
  const h = harness(inventory(connection("a")), store)
  let dispose
  try {
    dispose = await setupWorkBuddyProviders(h.ctx, { serverUrl: origin, domain: "test.invalid" })
    const mapping = structuredClone(store.get("workbuddy/provider-identities/v1"))
    mapping.entries[0][1] = 2
    store.set("workbuddy/provider-identities/v1", mapping)
    const event = makeEvent("workbuddy-1")
    await assert.rejects(h.hook("workbuddy-1", "http.request").callback(event), /mapping changed/)
    assert.equal(event.request.headers.get("authorization"), "Bearer previous")
    store.set("workbuddy/provider-identities/v1", { version: 1, entries: [["bad", 1]] })
    await assert.rejects(h.hook("workbuddy-1", "http.request").callback(event), /Invalid/)
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
  }
})

test("a failed inventory refresh preserves the last published models", async () => {
  const originalFetch = globalThis.fetch
  let fail = false
  globalThis.fetch = async () => fail
    ? new Response("unavailable", { status: 401 })
    : Response.json({ code: 0, data: {
      models: [{ id: "hy4flash", name: "Hy4 flash" }],
      agents: [{ name: "craft", models: ["hy4flash"] }],
    } })
  const h = harness(inventory(connection("a")))
  let dispose
  try {
    dispose = await setupWorkBuddyProviders(h.ctx, { serverUrl: origin, domain: "test.invalid" })
    assert.deepEqual(h.records.get("workbuddy-1").models.map((model) => model.id), ["hy4flash"])
    fail = true
    h.emit("integration.updated")
    await until(() => h.reloadCount >= 2)
    assert.deepEqual(h.records.get("workbuddy-1").models.map((model) => model.id), ["hy4flash"])
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
  }
})

test("a transient inventory failure is retried before falling back to Auto", async () => {
  const originalFetch = globalThis.fetch
  let attempts = 0
  globalThis.fetch = async () => {
    attempts++
    if (attempts === 1) throw new TypeError("fetch failed")
    return Response.json({ code: 0, data: {
      models: [{ id: "hy4flash", name: "Hy4 flash" }],
      agents: [{ name: "craft", models: ["hy4flash"] }],
    } })
  }
  const h = harness(inventory(connection("a")))
  let dispose
  try {
    dispose = await setupWorkBuddyProviders(h.ctx, { serverUrl: origin, domain: "test.invalid" })
    assert.equal(attempts, 2)
    assert.deepEqual(h.records.get("workbuddy-1").models.map((model) => model.id), ["hy4flash"])
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
  }
})

test("a failed initial inventory schedules a delayed retry", async () => {
  const originalFetch = globalThis.fetch
  let fail = true
  globalThis.fetch = async () => fail
    ? new Response("unavailable", { status: 401 })
    : Response.json({ code: 0, data: {
      models: [{ id: "hy4flash", name: "Hy4 flash" }],
      agents: [{ name: "craft", models: ["hy4flash"] }],
    } })
  const h = harness(inventory(connection("a")))
  let dispose
  try {
    dispose = await setupWorkBuddyProviders(h.ctx, { serverUrl: origin, domain: "test.invalid" })
    assert.deepEqual(h.records.get("workbuddy-1").models.map((model) => model.id), ["auto"])
    fail = false
    await waitFor(() => h.reloadCount >= 2, 3_000)
    assert.deepEqual(h.records.get("workbuddy-1").models.map((model) => model.id), ["hy4flash"])
  } finally {
    await dispose?.()
    globalThis.fetch = originalFetch
  }
})

test("concurrent workspace instances share one inventory request and cache", async () => {
  const originalFetch = globalThis.fetch
  let requests = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  globalThis.fetch = async () => {
    requests++
    await gate
    return Response.json({ code: 0, data: {
      models: [{ id: "hy4flash", name: "Hy4 flash" }],
      agents: [{ name: "craft", models: ["hy4flash"] }],
    } })
  }
  const first = harness(inventory(connection("a")))
  const second = harness(inventory(connection("a")))
  let disposeFirst, disposeSecond, disposeThird
  try {
    const pending = Promise.all([
      setupWorkBuddyProviders(first.ctx, { serverUrl: origin, domain: "test.invalid" }),
      setupWorkBuddyProviders(second.ctx, { serverUrl: origin, domain: "test.invalid" }),
    ])
    await until(() => requests === 1)
    await new Promise((resolve) => setTimeout(resolve, 20))
    release()
    ;[disposeFirst, disposeSecond] = await pending
    assert.equal(requests, 1)
    assert.deepEqual(first.records.get("workbuddy-1").models.map((model) => model.id), ["hy4flash"])
    assert.deepEqual(second.records.get("workbuddy-1").models.map((model) => model.id), ["hy4flash"])

    const third = harness(inventory(connection("a")))
    disposeThird = await setupWorkBuddyProviders(third.ctx, { serverUrl: origin, domain: "test.invalid" })
    assert.equal(requests, 1)
    assert.deepEqual(third.records.get("workbuddy-1").models.map((model) => model.id), ["hy4flash"])
  } finally {
    await disposeThird?.()
    await disposeFirst?.()
    await disposeSecond?.()
    globalThis.fetch = originalFetch
  }
})
