// The Rune runtime has no `Date`, so ISO 8601 timestamps from the server are parsed here.
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i

/** Days from 1970-01-01 to a proleptic Gregorian date. */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year
  const era = Math.floor(y / 400)
  const yoe = y - era * 400
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  return era * 146_097 + doe - 719_468
}

/**
 * Milliseconds since the epoch for a timestamp, a numeric string, or an ISO 8601 date. A date
 * without an offset is read as UTC.
 */
export function parseDate(value: string | number | null | undefined): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  const text = value?.trim()
  if (!text) return undefined
  if (/^\d+$/.test(text)) return Number(text)
  const match = ISO.exec(text)
  if (!match) return undefined
  const [, y, mo, d, h = "0", mi = "0", s = "0", ms = "0", zone] = match
  const month = Number(mo)
  const day = Number(d)
  if (month < 1 || month > 12 || day < 1 || day > 31 || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return undefined
  let offset = 0
  if (zone && zone.toUpperCase() !== "Z") {
    const digits = zone.replace(":", "")
    offset = (digits[0] === "-" ? -1 : 1) * (Number(digits.slice(1, 3)) * 60 + Number(digits.slice(3, 5)))
  }
  const minutes = (daysFromCivil(Number(y), month, day) * 24 + Number(h)) * 60 + Number(mi) - offset
  return (minutes * 60 + Number(s)) * 1_000 + Number(ms.padEnd(3, "0"))
}
