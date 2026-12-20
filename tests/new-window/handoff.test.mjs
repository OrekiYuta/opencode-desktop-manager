import test from "node:test"
import assert from "node:assert/strict"
import { HANDOFF_TTL, canReceiveHandoff } from "../../rune-gui/src/shared/window-handoff.ts"

const request = { token: "token", server: "local", sessionId: "ses_a", requestedAt: 1_000, windowCount: 1 }

test("a window started after the request, with one more window open, takes it", () => {
  assert.equal(canReceiveHandoff(request, 1_300, 2, 1_400), true)
})

test("the requesting window and older windows ignore it", () => {
  assert.equal(canReceiveHandoff(request, 1_000, 2, 1_400), false)
  assert.equal(canReceiveHandoff(request, 500, 2, 1_400), false)
})

test("a window that replaced another one without adding a window ignores it", () => {
  assert.equal(canReceiveHandoff(request, 1_300, 1, 1_400), false)
})

test("an expired request or a clock that moved backwards opens nothing", () => {
  assert.equal(canReceiveHandoff(request, 1_300, 2, 1_000 + HANDOFF_TTL), false)
  assert.equal(canReceiveHandoff(request, 1_300, 2, 900), false)
  assert.equal(canReceiveHandoff(request, 1_300, 2, 1_200), false)
})
