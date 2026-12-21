import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build } from "esbuild"
import { ProviderProxyService } from "../../../src/provider-proxy/server/service.ts"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")
const temp = await mkdtemp(path.join(tmpdir(), "proxy-fusion-test-"))
const bundle = path.join(temp, "fusion.mjs")
await build({ entryPoints: [path.join(root, "src/github-copilot-fusion/server/index.ts")], bundle: true, format: "esm", platform: "node", target: "es2022", outfile: bundle, logLevel: "silent" })
const { createFusionPlugin } = await import(pathToFileURL(bundle).href)
test.after(() => rm(temp, { recursive: true, force: true }))

function harness(initial) {
  let saved = initial
  const hooks = []
  const anchor = { id: "gpt-6-luna", modelID: "gpt-6-luna", providerID: "github-copilot", enabled: true }
  const ctx = {
    options: {},
    integration: { connection: {
      active: async () => ({ id: "connection" }),
      resolve: async () => ({ type: "oauth", refresh: "private-token" }),
    } },
    provider: { list: async () => ({ data: [{ id: "github-copilot", name: "Copilot", activation: "enabled" }] }) },
    model: { list: async () => ({ data: [anchor] }), transform: async (callback) => {
      callback({ get: () => anchor, list: () => [anchor], update: (_provider, _id, edit) => edit({}) })
      return { dispose: async () => {} }
    } },
    storage: { get: async () => saved, set: async (_, value) => { saved = value } },
    session: { hook: async (name, callback, options) => {
      const hook = { name, callback, providerID: options?.providerID }
      hooks.push(hook)
      return { dispose: async () => { const i = hooks.indexOf(hook); if (i !== -1) hooks.splice(i, 1) } }
    } },
  }
  async function run(name, event) {
    for (const hook of hooks) {
      if (hook.name === name && (!hook.providerID || hook.providerID === event.model.providerID)) await hook.callback(event)
    }
  }
  return { ctx, run, service: new ProviderProxyService(ctx) }
}

const config = (selectedProviders) => ({ proxyUrl: "http://127.0.0.1:12", selectedProviders })
const event = (id = "fusion") => ({
  sessionID: "session", kind: "primary", model: { providerID: "github-copilot", id, variant: "standard" },
  request: new Request("https://api.githubcopilot.com/responses", { method: "POST", body: JSON.stringify({ model: "anchor", input: [{ role: "user", content: "private prompt" }] }) }),
})

test("Fusion's direct metadata and prompt calls are blocked for persisted and dynamically selected Copilot", async () => {
  const originalFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), body: init?.body })
    if (String(url).endsWith("/meta")) return Response.json({ auto: { tiers: [{ id: "balance", type: "fusion", status: { enabled: true } }] } })
    if (String(url).endsWith("/auto")) return Response.json({ session_token: "session-token", selected_model: { id: "gpt-6-luna" } })
    if (String(url).endsWith("/models")) return Response.json({ data: [] })
    throw new Error("unexpected fetch")
  }
  const { ctx, run, service } = harness(config(["github-copilot"]))
  const dispose = await service.setup()
  try {
    await createFusionPlugin(() => service.blocksFusionDirect()).setup(ctx)
    assert.deepEqual(requests, [], "setup must not call /meta directly")
    const model = { model: { providerID: "github-copilot" }, headers: {}, baseURL: "https://api.githubcopilot.com" }
    await run("model.request", model)
    assert.match(model.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/r\//)
    await assert.rejects(run("http.request", event()), /Fusion is unavailable/)
    assert.deepEqual(requests, [], "selected Fusion must not send /meta, /auto or /models")
    await assert.doesNotReject(run("http.request", event("gpt-6-luna")))

    await service.configure(config([]))
    await run("http.request", event())
    assert.deepEqual(requests.map(({ url }) => new URL(url).pathname), ["/meta", "/auto", "/models"])
    assert.match(requests[1].body, /private prompt/)
    await service.configure(config(["github-copilot"]))
    await assert.rejects(run("http.request", event()), /Fusion is unavailable/)
    assert.equal(requests.length, 3)
  } finally { await dispose(); globalThis.fetch = originalFetch }
})

test("selection while Fusion is parsing a request prevents later direct calls and inference", async () => {
  const originalFetch = globalThis.fetch
  let hits = 0
  globalThis.fetch = async () => { hits++; return Response.json({}) }
  const { ctx, run, service } = harness(config([]))
  const dispose = await service.setup()
  try {
    await createFusionPlugin(() => service.blocksFusionDirect()).setup(ctx)
    const setupHits = hits
    let resume
    const paused = new Promise((resolve) => { resume = resolve })
    const input = event()
    input.request.clone = () => ({ json: async () => { await paused; return { input: [{ role: "user", content: "private prompt" }] } } })
    const pending = run("http.request", input)
    await service.configure(config(["github-copilot"]))
    resume()
    await assert.rejects(pending, /Fusion is unavailable/)
    assert.equal(hits, setupHits)
  } finally { await dispose(); globalThis.fetch = originalFetch }
})

test("selection while /meta is in flight stops the subsequent /auto prompt call", async () => {
  const originalFetch = globalThis.fetch
  let release, started
  const ready = new Promise((resolve) => { started = resolve })
  const held = new Promise((resolve) => { release = resolve })
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    started()
    await held
    return Response.json({ auto: { tiers: [] } })
  }
  const { ctx, run, service } = harness(config(["github-copilot"]))
  const dispose = await service.setup()
  try {
    await createFusionPlugin(() => service.blocksFusionDirect()).setup(ctx)
    await service.configure(config([]))
    const pending = run("http.request", event())
    await ready
    await service.configure(config(["github-copilot"]))
    release()
    await assert.rejects(pending, /Fusion is unavailable/)
    assert.deepEqual(calls.map((url) => new URL(url).pathname), ["/meta"])
  } finally { release?.(); await dispose(); globalThis.fetch = originalFetch }
})

test("selection while /auto is in flight prevents the follow-up /models call", async () => {
  const originalFetch = globalThis.fetch
  let release, started
  const ready = new Promise((resolve) => { started = resolve })
  const held = new Promise((resolve) => { release = resolve })
  const calls = []
  globalThis.fetch = async (url) => {
    const pathname = new URL(String(url)).pathname
    calls.push(pathname)
    if (pathname === "/meta") return Response.json({ auto: { tiers: [] } })
    if (pathname === "/auto") {
      started()
      await held
      return Response.json({ session_token: "session-token", selected_model: { id: "gpt-6-luna" } })
    }
    throw new Error("unexpected network call")
  }
  const { ctx, run, service } = harness(config(["github-copilot"]))
  const dispose = await service.setup()
  try {
    await createFusionPlugin(() => service.blocksFusionDirect()).setup(ctx)
    await service.configure(config([]))
    const pending = run("http.request", event())
    await ready
    await service.configure(config(["github-copilot"]))
    release()
    await assert.rejects(pending, /Fusion is unavailable/)
    assert.deepEqual(calls, ["/meta", "/auto"])
  } finally { release?.(); await dispose(); globalThis.fetch = originalFetch }
})

test("corrupted settings also suppress Fusion setup and model traffic", async () => {
  const originalFetch = globalThis.fetch
  let hits = 0
  globalThis.fetch = async () => { hits++; return Response.json({}) }
  const { ctx, run, service } = harness({ proxyUrl: "broken", selectedProviders: ["github-copilot"] })
  const dispose = await service.setup()
  try {
    await createFusionPlugin(() => service.blocksFusionDirect()).setup(ctx)
    await assert.rejects(run("http.request", event()), /settings are invalid/)
    assert.equal(hits, 0)
    await assert.rejects(service.configure(config([])), /explicit recovery/)
    assert.equal(await service.blocksFusionDirect(), true)
  } finally { await dispose(); globalThis.fetch = originalFetch }
})
