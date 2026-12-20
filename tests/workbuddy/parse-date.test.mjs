import test from "node:test"
import assert from "node:assert/strict"
import { parseDate } from "../../rune-gui/src/shared/parse-date.ts"

test("parses ISO 8601 dates like Date.parse", () => {
  for (const text of [
    "2027-01-10T00:00:00.000Z",
    "2026-12-20T15:16:35Z",
    "2024-02-29T23:59:59.999Z",
    "1999-12-31T12:00:00+08:00",
    "2026-06-01T08:30:00-0530",
    "1970-01-01T00:00:00Z",
  ]) assert.equal(parseDate(text), Date.parse(text), text)
  assert.equal(parseDate("2027-01-10"), Date.UTC(2027, 0, 10))
})

test("accepts timestamps and numeric strings", () => {
  assert.equal(parseDate(1_797_769_828_279), 1_797_769_828_279)
  assert.equal(parseDate(" 1797769828279 "), 1_797_769_828_279)
})

test("rejects empty and malformed values", () => {
  for (const value of [null, undefined, "", "  ", "soon", "2027-13-01", "2027-01-10T25:00:00Z", Number.NaN]) {
    assert.equal(parseDate(value), undefined, String(value))
  }
})
