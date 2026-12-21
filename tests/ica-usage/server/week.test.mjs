import test from "node:test"
import assert from "node:assert/strict"
import { applyObservation, currentWeek, parseProviderState, weekStart, WEEK_MS } from "../../../src/ica-usage/server/week.ts"

const FP = "0123456789abcdef"
const MONDAY = Date.UTC(2026, 11, 14) // Mon 2026-12-14 00:00Z
const at = (days, hours = 0) => MONDAY + days * 86_400_000 + hours * 3_600_000
const obs = (time, spend) => ({ at: time, spend, via: "request" })

test("weekStart is the latest Monday 00:00 UTC", () => {
  assert.equal(weekStart(MONDAY), MONDAY)
  assert.equal(weekStart(at(6, 23)), MONDAY)
  assert.equal(weekStart(at(7)), MONDAY + WEEK_MS)
  assert.equal(weekStart(MONDAY - 1), MONDAY - WEEK_MS)
  // Beijing Monday 07:59 is still Sunday in UTC.
  assert.equal(weekStart(Date.UTC(2026, 11, 20, 23, 59)), MONDAY)
  assert.equal(new Date(weekStart(Date.UTC(2026, 11, 19))).toISOString(), "2026-12-14T00:00:00.000Z")
})

test("the first observation has an unknown baseline", () => {
  const state = applyObservation(null, FP, obs(at(2), 10))
  assert.deepEqual(state.week, { start: MONDAY, baseline: null, baselineAt: null, basis: "unknown" })
  assert.equal(currentWeek(state, at(2)).used, null)
  assert.equal(currentWeek(state, at(2)).nextReset, MONDAY + WEEK_MS)
})

test("observations in the same week keep the baseline", () => {
  let state = applyObservation(null, FP, obs(at(-1), 5))
  state = applyObservation(state, FP, obs(at(1), 7))
  state = applyObservation(state, FP, obs(at(3), 12.5))
  assert.equal(state.week.basis, "carried")
  assert.equal(state.week.baseline, 5)
  assert.equal(currentWeek(state, at(3)).used, 7.5)
})

test("last week's final observation carries into the new week", () => {
  let state = applyObservation(null, FP, obs(at(-2), 13.9))
  state = applyObservation(state, FP, obs(at(4), 14))
  assert.deepEqual(state.week, { start: MONDAY, baseline: 13.9, baselineAt: at(-2), basis: "carried" })
  assert.ok(Math.abs(currentWeek(state, at(4)).used - 0.1) < 1e-9)
  // Before any observation of a new week, the projected week starts at zero.
  const projected = currentWeek(state, at(8))
  assert.equal(projected.start, MONDAY + WEEK_MS)
  assert.equal(projected.used, 0)
  assert.equal(projected.basis, "carried")
})

test("a gap of several weeks leaves the baseline unknown", () => {
  let state = applyObservation(null, FP, obs(at(-15), 3))
  state = applyObservation(state, FP, obs(at(2), 9))
  assert.equal(state.week.basis, "unknown")
  assert.equal(state.week.baseline, null)
  assert.equal(currentWeek(state, at(2)).used, null)
  assert.equal(currentWeek(state, at(2)).basis, "unknown")
})

test("a counter that drops is recognised as a weekly reset", () => {
  let state = applyObservation(null, FP, obs(at(-1), 40))
  state = applyObservation(state, FP, obs(at(1), 2))
  assert.equal(state.resetsWeekly, true)
  assert.deepEqual(state.week, { start: MONDAY, baseline: 0, baselineAt: MONDAY, basis: "reset" })
  assert.equal(currentWeek(state, at(1)).used, 2)
  // Without a baseline, a lower value than an earlier week's is also a reset.
  let unknown = applyObservation(null, FP, obs(at(-20), 40))
  unknown = applyObservation(unknown, FP, obs(at(1), 3))
  assert.equal(unknown.resetsWeekly, true)
  assert.equal(currentWeek(unknown, at(1)).used, 3)
})

test("once a key resets weekly, a new week starts at zero", () => {
  let state = applyObservation(null, FP, obs(at(-1), 40))
  state = applyObservation(state, FP, obs(at(1), 2))
  state = applyObservation(state, FP, obs(at(9), 4))
  assert.deepEqual(state.week, { start: MONDAY + WEEK_MS, baseline: 0, baselineAt: MONDAY + WEEK_MS, basis: "reset" })
  assert.equal(currentWeek(state, at(9)).used, 4)
  assert.equal(currentWeek(state, at(15)).used, 0)
})

test("a new key fingerprint clears the state", () => {
  let state = applyObservation(null, FP, obs(at(-1), 40))
  state = applyObservation(state, FP, obs(at(1), 41))
  const other = "fedcba9876543210"
  state = applyObservation(state, other, obs(at(2), 1))
  assert.equal(state.fingerprint, other)
  assert.equal(state.week.basis, "unknown")
  assert.equal(state.resetsWeekly, null)
  assert.equal(state.last.spend, 1)
})

test("observations older than the latest one are ignored", () => {
  let state = applyObservation(null, FP, obs(at(2), 10))
  assert.equal(applyObservation(state, FP, obs(at(1), 9)), undefined)
  state = applyObservation(state, FP, obs(at(2), 10))
  assert.equal(state.last.spend, 10)
})

test("persisted state is strictly validated", () => {
  const state = applyObservation(null, FP, obs(at(2), 10))
  assert.deepEqual(parseProviderState(JSON.parse(JSON.stringify(state))), state)
  assert.equal(parseProviderState({ ...state, fingerprint: "sk-secret" }), null)
  assert.equal(parseProviderState({ ...state, last: { ...state.last, spend: -1 } }), null)
  assert.equal(parseProviderState({ ...state, week: { ...state.week, start: MONDAY + 1 } }), null)
  assert.equal(parseProviderState("x"), null)
})
