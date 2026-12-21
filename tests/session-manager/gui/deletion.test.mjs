import assert from "node:assert/strict"
import { test } from "node:test"
import { runInNewContext } from "node:vm"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../../../src/session-manager/gui/index.tsx", import.meta.url))],
  bundle: true,
  write: false,
  format: "cjs",
  target: "es2019",
  jsxFactory: "__rune_jsx",
  jsxFragment: "__rune_frag",
  external: ["@opencode/ui"],
})

const LOCAL = "local"
const REMOTE = "https://remote.example"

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

const ok = (json) => ({ ok: true, status: 200, json })
const session = (id) => ({ id, title: id, projectID: "project" })
const pin = (id, server) => ({ id, title: id, server })

function fixture({
  current = LOCAL, roots = [], details = {}, pins = [], confirm = () => true, onDelete = () => {},
} = {}) {
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    module,
    require: (name) => {
      assert.equal(name, "@opencode/ui")
      return { hex: (value) => value }
    },
    __rune_jsx: (kind, props, ...children) => ({ kind, props, children: children.flat(Infinity) }),
    // The sidebar session count is scheduled work; these tests cover deletion only.
    task: { defer() {}, delay: () => ({}), cancel() {}, wait: () => Promise.resolve() },
  })

  let active = null
  let pinVersion = 0
  const requests = []
  const confirmations = []
  const errors = []
  const commands = new Map()
  const slots = new Map()
  const services = {
    I18n: { T: (key, params = {}) => `${key}${JSON.stringify(params)}`, Number: String },
    Servers: {
      Current: () => current,
      List: () => [{ key: REMOTE, name: "Remote workspace" }],
      Changed: signal(),
    },
    Sessions: { RoutedChanged: signal() },
    System: { RandomId: () => "load" },
    Store: {
      Value: () => ({
        Get: () => pins,
        Version: () => pinVersion,
        Set: (next) => {
          pins = next
          pinVersion++
        },
      }),
    },
    Dialog: {
      ConfirmAsync: async (spec) => {
        confirmations.push(spec)
        return confirm()
      },
      AnyOpen: () => false,
      IsOpen: () => false,
    },
    Toast: { Show: () => ({ Dismiss() {} }), Success() {}, Error: (message) => errors.push(message) },
    Layout: { Focus() {}, Narrow: () => false },
    Server: {
      OnEvent: () => signal(),
      EncodeUri: encodeURIComponent,
      RequestAsync: async (method, path, _, { server }) => {
        requests.push({ method, path, server })
        if (method === "DELETE") {
          onDelete()
          return ok(undefined)
        }
        if (path.startsWith("/api/session?")) return ok({ data: roots, cursor: {} })
        if (path === "/api/project") return ok([])
        const id = decodeURIComponent(path.split("/").at(-1))
        return details[id] ?? { ok: false, status: 404 }
      },
    },
  }
  module.exports.setupSessionManager({
    GetService: (name) => services[name],
    CreateSignal: signal,
    Disposing: signal(),
    CreateEditor: () => ({
      Changed: signal(), KeyPressed: signal(), Version: () => 0, Focus() {}, Blur() {}, SetText() {},
    }),
    AddCommand: (command) => commands.set(command.id, command),
    AddSlot: (slot) => slots.set(slot.id, slot),
  }, {
    active: () => active,
    set: (id) => { active = id },
    onReplaced() {},
  })

  return {
    clear: commands.get("clear-unpinned"), requests, confirmations, errors,
    deletions: () => requests.filter((request) => request.method === "DELETE"),
    setPins: (next) => services.Store.Value().Set(next),
    switchServer(server) {
      current = server
      services.Servers.Changed.Fire()
    },
    async openManager() {
      await commands.get("open-manager").run()
      await new Promise(setImmediate)
    },
    manager() {
      return slots.get("odm-dialog-session-manager").render({
        Handler: (fn) => fn,
        Memo: (_, __, buildNode) => buildNode(),
      })
    },
  }
}

function control(node, key) {
  if (!node) return undefined
  if (node.props?.key === key) return node.props
  for (const child of node.children ?? []) {
    const found = control(child, key)
    if (found) return found
  }
}

test("neither the clear command nor the toolbar can clear a remote server", async () => {
  const app = fixture({ current: REMOTE, roots: [session("ordinary-root")] })
  assert.equal(app.clear.enabled(), false)
  await app.clear.run()
  assert.deepEqual(app.requests, [])
  assert.deepEqual(app.confirmations, [])

  await app.openManager()
  assert.equal(control(app.manager(), "clear").disabled, true)
  assert.deepEqual(app.deletions(), [])
})

test("bulk cleanup protects local favorites and ancestors, rechecking after confirmation", async () => {
  const app = fixture({
    roots: ["saved-root", "parent-root", "just-saved", "ordinary-root"].map(session),
    details: {
      child: ok({ id: "child", parentID: "intermediate" }),
      intermediate: ok({ id: "intermediate", parentID: "parent-root" }),
    },
    pins: [pin("saved-root"), pin("child"), pin("ordinary-root", REMOTE)],
    confirm: () => {
      app.setPins([pin("saved-root"), pin("child"), pin("just-saved", LOCAL), pin("ordinary-root", REMOTE)])
      return true
    },
  })

  await app.clear.run()
  assert.equal(app.confirmations.length, 1)
  assert.equal(app.confirmations[0].body, 'manager.clearBody{"count":2}')
  assert.ok(app.requests.every((request) => request.server === LOCAL))
  assert.deepEqual(app.deletions(), [{ method: "DELETE", path: "/api/session/ordinary-root", server: LOCAL }])
})

test("bulk cleanup stops if it cannot verify a local favorite's ancestry", async () => {
  const app = fixture({
    roots: [session("root")], pins: [pin("child")],
    details: { child: { ok: false, status: 500 } },
  })
  await app.clear.run()
  assert.equal(app.errors.length, 1)
  assert.deepEqual(app.confirmations, [])
  assert.deepEqual(app.deletions(), [])
})

test("bulk cleanup skips a session favorited while an earlier batch is being deleted", async () => {
  const roots = Array.from({ length: 9 }, (_, index) => session(`root-${index}`))
  let updated = false
  const app = fixture({
    roots,
    onDelete: () => {
      if (updated) return
      updated = true
      app.setPins([pin("root-8", LOCAL)])
    },
  })

  await app.clear.run()
  assert.deepEqual(app.deletions().map((request) => request.path), roots.slice(0, 8).map(({ id }) => `/api/session/${id}`))
})

test("single deletion names the remote server and keeps the confirmed target after routing changes", async () => {
  const app = fixture({
    current: REMOTE,
    roots: [session("remote-root")],
    confirm: () => {
      app.switchServer(LOCAL)
      return true
    },
  })

  await app.openManager()
  control(app.manager(), "expand").onPress()
  control(app.manager(), "remote-root-delete").onPress()
  await new Promise(setImmediate)

  assert.equal(app.confirmations.length, 1)
  assert.equal(app.confirmations[0].body, 'manager.deleteBody{"title":"remote-root","server":"Remote workspace"}')
  assert.deepEqual(app.deletions(), [{ method: "DELETE", path: "/api/session/remote-root", server: REMOTE }])
})

test("bulk cleanup does not delete when cancelled or the user changes server during confirmation", async (t) => {
  await t.test("cancelled", async () => {
    const app = fixture({ roots: [session("root")], confirm: () => false })
    await app.clear.run()
    assert.equal(app.confirmations.length, 1)
    assert.deepEqual(app.deletions(), [])
  })
  await t.test("switched to a remote server", async () => {
    const app = fixture({
      roots: [session("root")], confirm: () => {
        app.switchServer(REMOTE)
        return true
      },
    })
    await app.clear.run()
    assert.equal(app.confirmations.length, 1)
    assert.deepEqual(app.deletions(), [])
  })
})
