import { test } from "node:test"
import assert from "node:assert/strict"
import {
  NEW_WINDOW_REQUEST_TTL,
  createNewWindowRequest,
  shouldOpenInNewWindow,
} from "../../src/session-manager/new-window.ts"

test("creates a request for the session and its server", () => {
  const request = createNewWindowRequest({ server: "sidecar", session: "session-a" }, 1000, "token")

  assert.deepEqual(request, {
    token: "token",
    server: "sidecar",
    session: "session-a",
    createdAt: 1000,
  })
})

test("a window that booted after the request opens the session", () => {
  const request = createNewWindowRequest({ server: "sidecar", session: "session-a" }, 1000)

  assert.equal(shouldOpenInNewWindow(request, 1300, 1300), true)
})

test("the requesting window and older windows ignore the request", () => {
  const request = createNewWindowRequest({ server: "sidecar", session: "session-a" }, 1000)

  assert.equal(shouldOpenInNewWindow(request, 1000, 1300), false)
  assert.equal(shouldOpenInNewWindow(request, 500, 1300), false)
})

test("a stale or missing request opens nothing", () => {
  const request = createNewWindowRequest({ server: "sidecar", session: "session-a" }, 1000)

  assert.equal(shouldOpenInNewWindow(undefined, 1300, 1300), false)
  assert.equal(shouldOpenInNewWindow(request, 1300, 1000 + NEW_WINDOW_REQUEST_TTL + 1), false)
})

test("a clock that moved backwards opens nothing", () => {
  const request = createNewWindowRequest({ server: "sidecar", session: "session-a" }, 1000)

  assert.equal(shouldOpenInNewWindow(request, 1300, 900), false)
})
