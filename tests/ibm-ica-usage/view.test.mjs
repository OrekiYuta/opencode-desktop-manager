import test from "node:test"
import assert from "node:assert/strict"
import { displayedSpend, usageSummary, usedPercent } from "../../src/ibm-ica-usage/view.ts"

const week = (used) => ({ start: 0, nextReset: 0, used, baselineAt: null, basis: used === null ? "unknown" : "carried" })
const usage = (label, keySpend, used, weeklyLimit = 500) => ({ label, keySpend, week: week(used), weeklyLimit })

test("the titlebar summary lists values in provider order", () => {
  assert.equal(usageSummary([usage("Elias", 14.21, null), usage("CPA CTL", 249.11, null)]), "14 / 249")
  assert.equal(usageSummary([usage("Elias", 14.21, 3.4), usage("CPA CTL", null, null)]), "3")
  assert.equal(usageSummary([]), undefined)
})

test("the progress bar uses the week value, or the key total until it is known", () => {
  assert.equal(displayedSpend(usage("A", 249, null)), 249)
  assert.equal(displayedSpend(usage("A", 249, 61)), 61)
  assert.equal(usedPercent(usage("A", 250, null)), 50)
  assert.equal(usedPercent(usage("A", 250, 125)), 25)
  assert.equal(usedPercent(usage("A", 250, 125, null)), undefined)
  assert.equal(usedPercent(usage("A", null, null)), undefined)
})
