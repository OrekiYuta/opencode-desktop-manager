import { APPROXIMATE_BASELINE_MS } from "./week.ts"
import type { IcaProviderUsage, IcaUsageStatus } from "./rpc.js"

export function formatCredits(value: number | null | undefined, maxFraction = 2): string | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? new Intl.NumberFormat(undefined, { maximumFractionDigits: maxFraction }).format(value)
    : undefined
}

/** Render an instant in local time with a locale-independent layout. */
export function formatLocalDate(value: number | null | undefined, timeZone?: string): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined
  const parts = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
    ...(timeZone ? { timeZone } : {}),
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(value))
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value
  const [year, month, day, hour, minute] = [part("year"), part("month"), part("day"), part("hour"), part("minute")]
  return year && month && day && hour && minute ? `${year}-${month}-${day} ${hour}:${minute}` : undefined
}

/** A carried baseline taken long before the reset also counts last week's tail. */
export function isApproximateWeek(usage: Pick<IcaProviderUsage, "week">): boolean {
  const week = usage.week
  return week.used !== null && week.basis === "carried" && week.baselineAt !== null && week.start - week.baselineAt > APPROXIMATE_BASELINE_MS
}


/** The value the progress bar shows: this week's spend, or the key total until the week is known. */
export function displayedSpend(usage: Pick<IcaProviderUsage, "week" | "keySpend">): number | null {
  return usage.week.used ?? usage.keySpend
}

export function usedPercent(usage: Pick<IcaProviderUsage, "week" | "keySpend" | "weeklyLimit">): number | undefined {
  const value = displayedSpend(usage)
  const limit = usage.weeklyLimit
  return value !== null && limit !== null && limit > 0 ? (value / limit) * 100 : undefined
}

/** Titlebar summary such as `14 / 249`, in provider order; falls back to the key total. */
export function usageSummary(providers: readonly IcaProviderUsage[]): string | undefined {
  const parts = providers.flatMap((usage) => {
    const value = displayedSpend(usage)
    const text = formatCredits(value === null ? null : Math.round(value), 0)
    return text === undefined ? [] : [text]
  })
  return parts.length ? parts.join(" / ") : undefined
}

export function statusKey(status: IcaUsageStatus): string | undefined {
  switch (status) {
    case "ok": return undefined
    case "no_data": return "icaUsage.status.noData"
    case "not_connected": return "icaUsage.status.notConnected"
    case "unauthorized": return "icaUsage.status.unauthorized"
    case "forbidden": return "icaUsage.status.forbidden"
    case "rate_limited": return "icaUsage.status.rateLimited"
    case "server_error": return "icaUsage.status.serverError"
    case "network_error": return "icaUsage.status.network"
    case "invalid_response": return "icaUsage.status.invalid"
    case "no_probe_model": return "icaUsage.status.noProbeModel"
  }
}
