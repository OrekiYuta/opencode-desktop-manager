import type { IcaProviderUsage, IcaUsageStatus } from "../../../src/ica-usage/rpc"

/** A carried baseline older than this before the reset may include last week's spend. */
export const APPROXIMATE_BASELINE_MS = 12 * 3_600_000

/** Minimal host I18n surface used by the ICA Usage view; tests can pass a stub. */
export interface IcaUsageI18n {
  Number(value: number, format?: { maxFraction?: number }): string
  Date(ms: number, style: "dateTime"): string
}

export type IcaNumberFormatter = (value: number, maxFraction?: number) => string
export type IcaDateFormatter = (value: number) => string

export function numberFormatter(I18n: IcaUsageI18n): IcaNumberFormatter {
  return (value, maxFraction = 2) => I18n.Number(value, { maxFraction })
}

export function dateFormatter(I18n: IcaUsageI18n): IcaDateFormatter {
  return (value) => I18n.Date(value, "dateTime")
}

export function formatCredits(
  value: number | null | undefined,
  formatNumber: IcaNumberFormatter,
  maxFraction = 2,
): string | undefined {
  return typeof value === "number" && Number.isFinite(value) ? formatNumber(value, maxFraction) : undefined
}

export function formatLocalDate(
  value: number | null | undefined,
  formatDate: IcaDateFormatter,
): string | undefined {
  return typeof value === "number" && Number.isFinite(value) ? formatDate(value) : undefined
}

/** A carried baseline taken long before the reset also counts last week's tail. */
export function isApproximateWeek(usage: Pick<IcaProviderUsage, "week">): boolean {
  const week = usage.week
  return week.used !== null &&
    week.basis === "carried" &&
    week.baselineAt !== null &&
    week.start - week.baselineAt > APPROXIMATE_BASELINE_MS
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
export function usageSummary(
  providers: readonly Pick<IcaProviderUsage, "week" | "keySpend">[],
  formatNumber: IcaNumberFormatter,
): string | undefined {
  const parts = providers.flatMap((usage) => {
    const value = displayedSpend(usage)
    const text = formatCredits(value === null ? null : Math.round(value), formatNumber, 0)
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
    default: return undefined
  }
}
