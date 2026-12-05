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
import { ProviderProxyService, DEFAULT_PROXY_URL } from "../../src/provider-proxy/service.ts"
import { parseProxyUrl, parseTarget, ProviderProxyRelay } from "../../src/provider-proxy/relay.ts"
import { ProviderProxyRpc } from "../../src/provider-proxy/rpc.ts"

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const close = (server) => new Promise((resolve) => server.close(resolve))

test("RPC contract exposes all state fields and connection results", () => {
  assert.equal(ProviderProxyRpc.id, "provider-proxy")
  assert.deepEqual(Object.keys(ProviderProxyRpc.methods), ["getState", "configure", "reset", "testConnection"])
  assert.deepEqual(ProviderProxyRpc.methods.getState.output.required, ["recoveryRequired", "providersUnavailable", "proxyUrl", "selectedProviders", "providers", "testing", "lastTest"])
  assert.deepEqual(ProviderProxyRpc.methods.testConnection.output.required, ["ok", "at", "message"])
})
function harness(initial, { readError = false, writeError = false, providerError = false, modelError = false, writeGate } = {}) {
  const hooks = new Map()
  let saved = initial
  const ctx = {
    provider: { list: async () => { if (providerError) throw new Error("provider error"); return { data: [
      { id: "alpha", name: "Alpha", activation: "auto" }, { id: "off", name: "Off", activation: "disabled" },
      { id: "inactive", name: "Inactive", activation: "auto" }, { id: "enabled-no-model", name: "Empty", activation: "enabled" },
    ] } } },
    model: { list: async () => { if (modelError) throw new Error("model error"); return { data: [
      { providerID: "alpha", enabled: true }, { providerID: "off", enabled: true }, { providerID: "inactive", enabled: false },
    ] } } },
    storage: { get: async () => { if (readError) throw new Error("read failed"); return saved }, set: async (_, value) => { if (writeGate) await writeGate; if (writeError) throw new Error("write failed"); saved = value } },
    session: { hook: async (name, callback, { providerID } = {}) => {
      const key = providerID === undefined ? `*:${name}` : name === "model.request" ? providerID : `${providerID}:${name}`
      hooks.set(key, callback)
      return { dispose: async () => hooks.delete(key) }
    } },
  }
  return { hooks, service: new ProviderProxyService(ctx), getSaved: () => saved }
}

test("state, dynamic selection, persistence, scoped hooks and fail closed", async () => {
  const { hooks, service, getSaved } = harness()
  const dispose = await service.setup()
  try {
    assert.deepEqual(await service.getState(), { recoveryRequired: false, providersUnavailable: false, proxyUrl: DEFAULT_PROXY_URL, selectedProviders: [], providers: [
      { id: "alpha", name: "Alpha", available: true },
    ], testing: false, lastTest: null })
    await assert.rejects(service.reset({ confirm: true }), /not required/)
    await assert.rejects(service.configure({ proxyUrl: "http://secret:pass@proxy/", selectedProviders: ["alpha"] }))
    await service.configure({ proxyUrl: "http://127.0.0.1:12", selectedProviders: ["alpha", "alpha"] })
    assert.deepEqual(getSaved().selectedProviders, ["alpha"])
    const handler = hooks.get("alpha")
    assert.ok(handler)
    const blocked = { model: { providerID: "alpha" }, headers: {} }
    handler(blocked)
    assert.match(blocked.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/blocked$/)
    assert.equal((await fetch(blocked.baseURL)).status, 403)
    const event = { model: { providerID: "alpha" }, headers: {}, baseURL: "https://example.com/v1" }
    handler(event)
    assert.match(event.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/r\//)
    assert.ok(event.headers["x-provider-proxy-token"])
    const ws = { model: { providerID: "alpha" }, url: "wss://example.com/v1", headers: {} }
    hooks.get("alpha:experimental.ws.handshake")(ws)
    assert.match(ws.url, /^ws:\/\/127\.0\.0\.1:\d+\/blocked$/)
    const result = await service.testConnection({ providerID: "alpha" })
    assert.equal(result.ok, false)
    assert.ok(!JSON.stringify(result).includes("example.com"))
    await service.configure({ proxyUrl: "http://127.0.0.1:12", selectedProviders: [] })
    assert.equal(hooks.size, 3)
    const unchanged = { model: { providerID: "alpha" }, headers: {}, baseURL: "https://example.com/v1" }
    handler(unchanged)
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
      assert.equal(service.blocksFusionDirect(), true)
      assert.equal((await service.getState()).recoveryRequired, true)
      const model = { model: { providerID: "alpha" }, headers: {}, baseURL: "https://example.com/v1" }
      hooks.get("*:model.request")(model)
      assert.equal((await fetch(model.baseURL)).status, 403)
      assert.throws(() => hooks.get("*:http.request")({}), /settings are invalid/)
      const ws = { url: "wss://example.com", model: { providerID: "alpha" } }
      hooks.get("*:experimental.ws.handshake")(ws)
      assert.match(ws.url, /^ws:\/\/127\.0\.0\.1:\d+\/blocked$/)
      await assert.rejects(service.configure({ proxyUrl: "invalid", selectedProviders: [] }))
      assert.equal(service.blocksFusionDirect(), true)
      await assert.rejects(service.configure({ proxyUrl: "http://proxy", selectedProviders: [] }), /explicit recovery/)
      await assert.rejects(service.configure({ proxyUrl: "http://proxy", selectedProviders: ["alpha"] }), /explicit recovery/)
      await assert.rejects(service.reset({ confirm: false }), /confirmation/)
      assert.equal((await service.testConnection({ providerID: "alpha" })).ok, false)
      assert.equal(getSaved(), initial)
      assert.equal(service.blocksFusionDirect(), true)
      assert.throws(() => hooks.get("*:http.request")({}), /settings are invalid/)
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
      assert.equal(service.blocksFusionDirect(), false)
      assert.doesNotThrow(() => hooks.get("*:http.request")({}))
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
    assert.equal((await service.getState()).recoveryRequired, true)
    assert.equal(service.blocksFusionDirect(), true)
    assert.throws(() => hooks.get("*:http.request")({}), /settings are invalid/)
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
    assert.equal((await service.getState()).recoveryRequired, true)
    assert.throws(() => hooks.get("*:http.request")({}), /settings are invalid/)
    release()
    assert.equal((await reset).recoveryRequired, false)
    await assert.rejects(second, /not required/)
  } finally { release(); await dispose() }
})

test("failed save does not enable a new provider", async () => {
  const { hooks, service } = harness(undefined, { writeError: true })
  const dispose = await service.setup()
  try {
    await assert.rejects(service.configure({ proxyUrl: "http://proxy", selectedProviders: ["alpha"] }), /write failed/)
    assert.equal(service.blocksFusionDirect(), false)
    assert.equal(hooks.has("alpha"), false)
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
    const other = harness()
    const dispose = await other.service.setup()
    try {
      await other.service.configure({ proxyUrl: `http://127.0.0.1:${proxy.address().port}`, selectedProviders: ["alpha"] })
      other.hooks.get("alpha")({ model: { providerID: "alpha" }, headers: {}, baseURL: `https://localhost:${origin.address().port}/v1` })
      const result = await other.service.testConnection({ providerID: "alpha" })
      assert.equal(result.ok, true)
      assert.equal(hits, 2, "connection test must not send an HTTP request")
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
