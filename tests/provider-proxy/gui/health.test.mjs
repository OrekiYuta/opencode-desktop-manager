import assert from "node:assert/strict"
import { test } from "node:test"
import { runInNewContext } from "node:vm"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../../../src/provider-proxy/gui/index.tsx", import.meta.url))],
  bundle: true,
  write: false,
  format: "cjs",
  target: "es2019",
  jsxFactory: "__rune_jsx",
  jsxFragment: "__rune_frag",
  external: ["@opencode/ui"],
})

function signal() {
  let version = 0
  const listeners = []
  return {
    Connect: (listener) => listeners.push(listener),
    Fire: (...args) => {
      version++
      for (const listener of listeners) listener(...args)
    },
    Version: () => version,
  }
}

const healthy = { status: "ok", at: 1, latencyMs: 42, providers: [{ id: "google", name: "Google", ok: true, latencyMs: 42, reason: "" }] }

function fixture(responses) {
  const delays = []
  const calls = []
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    module,
    require: () => ({ hex: (value) => value }),
    __rune_jsx: (kind, props, ...children) => ({ kind, props, children: children.flat(Infinity) }),
    setInterval: () => 0,
    clearInterval() {},
    task: {
      spawn: (fn) => { fn() },
      delay: (seconds, fn) => {
        const handle = { seconds, fn, cancelled: false }
        delays.push(handle)
        return handle
      },
      cancel: (handle) => { handle.cancelled = true },
    },
  })
  const servers = signal()
  const services = {
    I18n: { T: (key, params = {}) => `${key}${JSON.stringify(params)}`, Number: String, Date: String, Changed: signal() },
    Servers: { Current: () => "local", Changed: servers },
    Server: {
      RpcAsync: async (_id, method) => {
        calls.push(method)
        return responses.shift() ?? { ok: false, status: 400, json: undefined }
      },
    },
    System: { RandomId: () => "load", Now: () => 0 },
    Layout: { Narrow: () => false, Focus() {} },
    Dialog: { AnyOpen: () => false, IsOpen: () => false },
    Composer: { Active: () => false },
  }
  const slots = new Map()
  const commands = new Map()
  const ctx = {
    services,
    GetService: (name) => services[name],
    CreateSignal: signal,
    CreateEditor: () => ({ Changed: signal(), Text: () => "", SetText() {} }),
    Disposing: signal(),
    AddCommand: (command) => commands.set(command.id, command),
    AddSlot: (slot) => slots.set(slot.id, slot),
  }
  module.exports.setupProviderProxy(ctx, { active: () => null, set() {}, onReplaced() {} })
  const action = () => {
    const node = slots.get("odm-actions").render({ Memo: (_key, _version, fn) => fn(), Handler: (fn) => fn })
    return JSON.stringify(node)
  }
  const pending = () => delays.filter((handle) => !handle.cancelled && !handle.ran)
  const fire = async (handle) => {
    handle.ran = true
    handle.fn()
    await new Promise(setImmediate)
  }
  const open = async () => { commands.get("open-provider-proxy").run(); await new Promise(setImmediate) }
  return { open, calls, delays, pending, fire, action, switchServer: async () => { servers.Fire(); await new Promise(setImmediate) } }
}

test("checks once on load, then every 15 minutes, and shows when the next check runs", async () => {
  const proxy = fixture([{ ok: false, status: 400 }, { ok: true, status: 200, json: { output: healthy } }])
  await new Promise(setImmediate)
  assert.equal(proxy.calls.length, 1)
  const [next] = proxy.pending()
  assert.equal(next.seconds, 15 * 60)
  assert.match(proxy.action(), /health\.failedNext/)
  assert.equal(proxy.pending().length, 1)

  await proxy.fire(next)
  assert.equal(proxy.calls.length, 2)
  assert.match(proxy.action(), /health\.okLatency/)
  assert.deepEqual(proxy.pending().map((handle) => handle.seconds), [15 * 60])
})

test("opening the dialog checks now and restarts the 15 minute wait", async () => {
  const proxy = fixture([{ ok: true, status: 200, json: { output: healthy } }])
  await new Promise(setImmediate)
  const before = proxy.calls.filter((method) => method === "checkHealth").length
  await proxy.open()
  assert.equal(proxy.calls.filter((method) => method === "checkHealth").length, before + 1)
  assert.equal(proxy.pending().length, 1)
})

test("a server switch rechecks immediately", async () => {
  const proxy = fixture([])
  await new Promise(setImmediate)
  const before = proxy.calls.length
  await proxy.switchServer()
  assert.equal(proxy.calls.length, before + 1)
  assert.equal(proxy.pending().length, 1)
})
