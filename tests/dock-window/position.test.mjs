import { test } from "node:test"
import assert from "node:assert/strict"
import { dockWindowTopLeft } from "../../src/dock-window/position.ts"

function createWindow({
  destroyed = false,
  fullscreen = false,
  maximized = false,
  drift = 0,
  bounds = { x: 200, y: 120, width: 1200, height: 800 },
} = {}) {
  const calls = []
  let maximizedState = maximized
  let fullscreenState = fullscreen
  let current = bounds
  return {
    calls,
    isDestroyed: () => destroyed,
    isFullScreen: () => fullscreenState,
    setFullScreen: (value) => {
      calls.push(["setFullScreen", value])
      fullscreenState = value
    },
    isMaximized: () => maximizedState,
    unmaximize: () => calls.push(["unmaximize"]),
    getBounds: () => current,
    resize: (next) => {
      current = next
    },
    setBounds: (next, animate) => {
      calls.push(["setBounds", next, animate])
      current = { ...next, width: next.width + drift }
    },
    once: (event, listener) => {
      calls.push(["once", event])
      if (event === "unmaximize") maximizedState = false
      if (event === "leave-full-screen") fullscreenState = false
      queueMicrotask(listener)
    },
  }
}

test("moves the window to the display corner without resizing it", async () => {
  const window = createWindow()

  await dockWindowTopLeft(window, { x: -1920, y: -1080 })

  assert.deepEqual(window.calls, [
    ["setBounds", { x: -1920, y: -1080, width: 1200, height: 800 }, false],
  ])
})

test("leaves full screen and maximized modes before moving the window", async () => {
  const window = createWindow({ fullscreen: true, maximized: true })

  await dockWindowTopLeft(window, { x: 0, y: 0 })

  assert.deepEqual(window.calls, [
    ["setFullScreen", false],
    ["once", "leave-full-screen"],
    ["unmaximize"],
    ["once", "unmaximize"],
    ["setBounds", { x: 0, y: 0, width: 1200, height: 800 }, false],
  ])
})

test("compensates a window that grows when it takes an explicit size", async () => {
  const window = createWindow({ drift: 2 })

  await dockWindowTopLeft(window, { x: 0, y: 0 })

  assert.deepEqual(window.calls, [
    ["setBounds", { x: 0, y: 0, width: 1200, height: 800 }, false],
    ["setBounds", { x: 0, y: 0, width: 1198, height: 800 }, false],
  ])
  assert.deepEqual(window.getBounds(), { x: 0, y: 0, width: 1200, height: 800 })
})

test("repeated docking keeps the width and height the window started with", async () => {
  const window = createWindow({ drift: 2, maximized: true })

  await dockWindowTopLeft(window, { x: 0, y: 0 })
  const first = window.getBounds()
  await dockWindowTopLeft(window, { x: 0, y: 0 })
  await dockWindowTopLeft(window, { x: 0, y: 0 })

  assert.deepEqual(first, { x: 0, y: 0, width: 1200, height: 800 })
  assert.deepEqual(window.getBounds(), first)
})

test("docking keeps a size the window picked up after the previous docking", async () => {
  const window = createWindow({ drift: 2 })
  window.resize({ x: 300, y: 300, width: 900, height: 600 })

  await dockWindowTopLeft(window, { x: 40, y: 40 })

  assert.deepEqual(window.getBounds(), { x: 40, y: 40, width: 900, height: 600 })
})

test("does not attempt to move a destroyed window", async () => {
  const window = createWindow({ destroyed: true })

  await assert.rejects(() => dockWindowTopLeft(window, { x: 0, y: 0 }), /window is unavailable/)
  assert.deepEqual(window.calls, [])
})
