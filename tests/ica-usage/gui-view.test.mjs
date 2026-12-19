import test from "node:test"
import assert from "node:assert/strict"
import {
  APPROXIMATE_BASELINE_MS, displayedSpend, formatCredits, formatLocalDate, isApproximateWeek, statusKey, usageSummary, usedPercent,
} from "../../rune-gui/src/shared/ica-usage-view.ts"

const number = (value, maxFraction = 2) => `${Number(value.toFixed(maxFraction))}`
const date = (value) => `at:${value}`
const week = (used, basis = "carried", baselineAt = null, start = 0) => ({ start, nextReset: start, used, baselineAt, basis })
const usage = (keySpend, used, weeklyLimit = 500, extra = {}) => ({ keySpend, week: week(used), weeklyLimit, ...extra })

test("the GUI view formats with injected host formatters", () => {
  assert.equal(formatCredits(14.2149, number), "14.21")
  assert.equal(formatCredits(14.2149, number, 0), "14")
  assert.equal(formatCredits(null, number), undefined)
  assert.equal(formatCredits(Number.NaN, number), undefined)
  assert.equal(formatLocalDate(5, date), "at:5")
  assert.equal(formatLocalDate(undefined, date), undefined)
})

test("the GUI summary and percentage match the server view", () => {
  assert.equal(usageSummary([usage(14.21, null), usage(249.11, null)], number), "14 / 249")
  assert.equal(usageSummary([usage(14.21, 3.4), usage(null, null)], number), "3")
  assert.equal(usageSummary([], number), undefined)
  assert.equal(displayedSpend(usage(249, 61)), 61)
  assert.equal(usedPercent(usage(250, null)), 50)
  assert.equal(usedPercent(usage(250, 125, null)), undefined)
})

test("a carried baseline long before the reset is approximate", () => {
  const start = 10 * APPROXIMATE_BASELINE_MS
  assert.equal(isApproximateWeek({ week: week(3, "carried", start - APPROXIMATE_BASELINE_MS - 1, start) }), true)
  assert.equal(isApproximateWeek({ week: week(3, "carried", start - APPROXIMATE_BASELINE_MS, start) }), false)
  assert.equal(isApproximateWeek({ week: week(3, "reset", 0, start) }), false)
  assert.equal(isApproximateWeek({ week: week(null, "carried", 0, start) }), false)
})

test("every failure status has a message key", () => {
  assert.equal(statusKey("ok"), undefined)
  for (const status of ["no_data", "not_connected", "unauthorized", "forbidden", "rate_limited", "server_error", "network_error", "invalid_response", "no_probe_model"]) {
    assert.match(statusKey(status), /^icaUsage\.status\./)
  }
})
