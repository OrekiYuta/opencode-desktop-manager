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
  target: "es2022",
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

const PAGE = 100
const session = (index) => ({
  id: `s${index}`,
  title: `Session ${index}`,
  projectID: "p",
  location: { directory: "C:\\work\\app" },
  time: { updated: 1_000_000 - index },
})

function fixture(total, pins = []) {
  const all = Array.from({ length: total }, (_, index) => session(index))
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    module,
    require: () => ({ hex: (value) => value }),
    __rune_jsx: (kind, props, ...children) => ({ kind, props, children: children.flat(Infinity) }),
    task: { defer() {}, delay: () => ({}), cancel() {} },
  })
  let active = null
  const pages = []
  const slots = new Map()
  const commands = new Map()
  const services = {
    I18n: { T: (key, params) => (params ? `${key}${JSON.stringify(params)}` : key), Number: String, Date: String },
    Servers: { Current: () => "local", List: () => [], Changed: signal() },
    Sessions: { RoutedChanged: signal(), Routed: () => undefined },
    System: { RandomId: () => "load" },
    Store: { Value: () => ({ Get: () => pins, Version: () => 0, Set() {} }) },
    Dialog: { AnyOpen: () => false, IsOpen: () => false },
    Toast: {},
    Tabs: {},
    Layout: { Focus() {}, Narrow: () => false },
    Server: {
      OnEvent: () => signal(),
      EncodeUri: encodeURIComponent,
      RequestAsync: async (_method, path) => {
        if (path.startsWith("/api/session?")) {
          const cursor = new URL(`http://host${path}`).searchParams.get("cursor")
          const start = cursor ? Number(cursor) : 0
          pages.push(start)
          const next = start + PAGE < all.length ? String(start + PAGE) : undefined
          return { ok: true, status: 200, json: { data: all.slice(start, start + PAGE), cursor: { next } } }
        }
        if (path === "/api/project") return { ok: true, status: 200, json: [] }
        const id = decodeURIComponent(path.split("/").at(-1))
        const found = all.find((item) => item.id === id)
        return found ? { ok: true, status: 200, json: found } : { ok: false, status: 404 }
      },
    },
  }
  module.exports.setupSessionManager(
    {
      GetService: (name) => services[name],
      CreateSignal: signal,
      Disposing: signal(),
      CreateEditor: () => ({
        Changed: signal(), KeyPressed: signal(), Version: () => 0, Focus() {}, Blur() {}, SetText() {},
      }),
      AddCommand: (command) => commands.set(command.id, command),
      AddSlot: (slot) => slots.set(slot.id, slot),
    },
    { active: () => active, set: (id) => { active = id }, onReplaced() {} },
  )
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise(setImmediate)
  }
  const render = () =>
    slots.get("odm-dialog-session-manager").render({ Handler: (fn) => fn, Memo: (_, __, buildNode) => buildNode() })
  return {
    pages,
    async open() {
      commands.get("open-manager").run()
      await settle()
    },
    render,
    find(key, node = render()) {
      if (!node || typeof node !== "object") return undefined
      if (node.props?.key === key) return node
      for (const child of node.children ?? []) {
        const found = this.find(key, child)
        if (found) return found
      }
    },
    cards(node = render()) {
      if (!node || typeof node !== "object") return 0
      const own = /^recent:local:/.test(node.props?.key ?? "") ? 1 : 0
      return own + (node.children ?? []).reduce((sum, child) => sum + this.cards(child), 0)
    },
    settle,
  }
}

const expandRecent = (app) => {
  const head = app.find("toolbar")
  const expand = app.find("expand", head)
  expand.props.onPress()
}

test("the manager loads one page and appends the next on Load more", async () => {
  const app = fixture(250)
  await app.open()
  assert.deepEqual(app.pages, [0])
  expandRecent(app)
  assert.equal(app.cards(), 100)
  assert.match(app.find("more-note").children.join(""), /manager\.loadedCount\{"count":100\}/)

  app.find("load-more").props.onPress()
  await app.settle()
  assert.deepEqual(app.pages, [0, 100])
  expandRecent(app)
  assert.equal(app.cards(), 200)

  app.find("load-more").props.onPress()
  await app.settle()
  assert.deepEqual(app.pages, [0, 100, 200])
  expandRecent(app)
  assert.equal(app.cards(), 250)
  assert.equal(app.find("load-more"), undefined)
})

test("a single page shows no Load more button", async () => {
  const app = fixture(40)
  await app.open()
  assert.deepEqual(app.pages, [0])
  assert.equal(app.find("load-more"), undefined)
})

test("favorites outside the first page still show their details", async () => {
  const app = fixture(250, [{ id: "s220", title: "Saved" }])
  await app.open()
  assert.deepEqual(app.pages, [0])
  const card = app.find("favorites:local:s220")
  assert.ok(card)
  assert.match(JSON.stringify(card), /Session 220/)
  assert.doesNotMatch(JSON.stringify(card), /manager\.notLoaded/)
})
