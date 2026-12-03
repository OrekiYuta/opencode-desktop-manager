import { test } from "node:test"
import assert from "node:assert/strict"
import { openNativeNewWindow } from "../../src/new-window/macos.ts"

function item(overrides = {}) {
  return { accelerator: "Cmd+Shift+N", enabled: true, visible: true, click() {}, ...overrides }
}

function fileMenu(...items) {
  return { items: [{ submenu: { items: [item({ accelerator: "Cmd+N" }), ...items, item({ accelerator: "Shift+Cmd+W", role: "close" })] } }] }
}

test("invokes the native menu action with the requesting window", () => {
  const calls = []
  const target = item({ click: (...args) => calls.push(args) })
  const window = { webContents: {} }
  const menu = fileMenu(target)

  openNativeNewWindow(menu, window)

  assert.deepEqual(calls, [[{}, window, window.webContents]])
})

test("fails safely when the action is missing, disabled, hidden, a role, or ambiguous", () => {
  const window = { webContents: {} }
  const cases = [
    null,
    { items: [] },
    { items: [{ submenu: { items: [item()] } }] },
    fileMenu(item({ enabled: false })),
    fileMenu(item({ visible: false })),
    fileMenu(item({ role: "close" })),
    fileMenu(item({ click: undefined })),
    fileMenu(item(), item()),
  ]
  for (const menu of cases) assert.throws(() => openNativeNewWindow(menu, window), /unavailable or ambiguous/)
})
