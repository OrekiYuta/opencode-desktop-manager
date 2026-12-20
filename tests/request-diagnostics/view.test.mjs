import test from "node:test"
import assert from "node:assert/strict"
import { kindKey, latestAttempt, requestAttempts, requestState } from "../../rune-gui/src/shared/request-diagnostics-view.ts"

const base = { id: "r1", sessionID: "s1", startTime: 1_000, model: { provider: "p", id: "m" }, kind: "primary", attempt: 1 }

test("maps every request kind to a locale key", () => {
  assert.equal(kindKey("primary"), "primary")
  assert.equal(kindKey("compaction"), "compaction")
  assert.equal(kindKey("title"), "titleRequest")
  assert.equal(kindKey("generate"), "generate")
  assert.equal(kindKey("future"), undefined)
})

test("treats a pending request with a retry decision as retrying", () => {
  assert.equal(requestState({ ...base, status: "pending", retryDecision: { retry: true, delay: 500 } }), "retrying")
  assert.equal(requestState({ ...base, status: "pending" }), "pending")
  assert.equal(requestState({ ...base, status: "fail", retryDecision: { retry: false } }), "fail")
})

test("orders attempts and falls back to the inline attempt", () => {
  const record = { ...base, status: "success", attempts: [
    { attempt: 2, status: "success" },
    { attempt: 1, status: "fail" },
  ] }
  assert.deepEqual(requestAttempts(record).map((a) => a.attempt), [1, 2])
  assert.equal(latestAttempt(record).attempt, 2)
  const inline = requestAttempts({ ...base, status: "pending", attempt: 3, retryDecision: { retry: true, delay: 200 } })
  assert.deepEqual(inline.map((a) => [a.attempt, a.retry?.delay]), [[3, 200]])
})
