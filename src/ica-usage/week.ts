import type { IcaObservedVia, IcaWeek, IcaWeekBasis } from "./rpc.js"

export const DAY_MS = 86_400_000
export const WEEK_MS = 7 * DAY_MS
/** A carried baseline older than this before the reset may include last week's spend. */
export const APPROXIMATE_BASELINE_MS = 12 * 3_600_000

export interface Observation {
  at: number
  spend: number
  via: IcaObservedVia
}

export interface WeekState {
  start: number
  baseline: number | null
  baselineAt: number | null
  basis: IcaWeekBasis
}

export interface ProviderState {
  fingerprint: string
  last: Observation | null
  week: WeekState | null
  /** True once the key's counter has been seen to drop, meaning the gateway clears it weekly. */
  resetsWeekly: true | null
  /** Probe models that reported a non-zero cost; never used again for this key. */
  billedModels: string[]
}

/** The most recent Monday 00:00 UTC at or before `t`. */
export function weekStart(t: number): number {
  const date = new Date(t)
  const sinceMonday = (date.getUTCDay() + 6) % 7
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - sinceMonday)
}

export function emptyState(fingerprint: string): ProviderState {
  return { fingerprint, last: null, week: null, resetsWeekly: null, billedModels: [] }
}

function openWeek(state: ProviderState, start: number): WeekState {
  if (state.resetsWeekly === true) return { start, baseline: 0, baselineAt: start, basis: "reset" }
  const last = state.last
  if (last && weekStart(last.at) === start - WEEK_MS) {
    return { start, baseline: last.spend, baselineAt: last.at, basis: "carried" }
  }
  return { start, baseline: null, baselineAt: null, basis: "unknown" }
}

/**
 * Fold one observation of the key's cumulative spend into the state. Returns the new state,
 * or `undefined` when the observation is older than the latest one and must be ignored.
 */
export function applyObservation(current: ProviderState | null, fingerprint: string, observation: Observation): ProviderState | undefined {
  let state = current && current.fingerprint === fingerprint ? current : emptyState(fingerprint)
  if (state.last && observation.at < state.last.at) return undefined
  state = { ...state, billedModels: [...state.billedModels] }
  const start = weekStart(observation.at)
  let week = state.week && state.week.start === start ? { ...state.week } : openWeek(state, start)
  const dropped = week.baseline !== null
    ? observation.spend < week.baseline
    // Without a baseline, a smaller value than an earlier week's is still a counter reset.
    : state.last !== null && weekStart(state.last.at) < start && observation.spend < state.last.spend
  if (dropped) {
    state.resetsWeekly = true
    week = { start, baseline: 0, baselineAt: start, basis: "reset" }
  }
  state.week = week
  state.last = { ...observation }
  return state
}

/** The week containing `now`, projected from the latest observation without mutating the state. */
export function currentWeek(state: ProviderState | null, now: number): IcaWeek {
  const start = weekStart(now)
  const nextReset = start + WEEK_MS
  const empty: IcaWeek = { start, nextReset, used: null, baselineAt: null, basis: "unknown" }
  if (!state?.last) return empty
  let week = state.week
  let spend = state.last.spend
  if (!week || week.start !== start) {
    // Nothing observed this week yet. Project the week as the next observation would open it:
    // a carried baseline equals the latest value, and a weekly-reset counter starts at zero.
    week = openWeek(state, start)
    if (week.basis === "reset") spend = 0
  }
  return {
    start,
    nextReset,
    used: week.baseline === null ? null : Math.max(0, spend - week.baseline),
    baselineAt: week.baselineAt,
    basis: week.basis,
  }
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

/** Strict validation of persisted state; anything unexpected is discarded. */
export function parseProviderState(value: unknown): ProviderState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const item = value as Record<string, unknown>
  if (typeof item.fingerprint !== "string" || !/^[0-9a-f]{16}$/.test(item.fingerprint)) return null
  let last: Observation | null = null
  if (item.last !== null && item.last !== undefined) {
    const raw = item.last as Record<string, unknown>
    if (!raw || typeof raw !== "object" || !finite(raw.at) || !finite(raw.spend) || raw.spend < 0 || (raw.via !== "request" && raw.via !== "probe")) return null
    last = { at: raw.at, spend: raw.spend, via: raw.via }
  }
  let week: WeekState | null = null
  if (item.week !== null && item.week !== undefined) {
    const raw = item.week as Record<string, unknown>
    if (!raw || typeof raw !== "object" || !finite(raw.start) || weekStart(raw.start) !== raw.start) return null
    if (!(raw.baseline === null || (finite(raw.baseline) && raw.baseline >= 0))) return null
    if (!(raw.baselineAt === null || finite(raw.baselineAt))) return null
    if (raw.basis !== "carried" && raw.basis !== "reset" && raw.basis !== "unknown") return null
    week = { start: raw.start, baseline: raw.baseline as number | null, baselineAt: raw.baselineAt as number | null, basis: raw.basis }
  }
  const billedModels = Array.isArray(item.billedModels)
    ? item.billedModels.filter((model): model is string => typeof model === "string" && model.length <= 200).slice(0, 50)
    : []
  return { fingerprint: item.fingerprint, last, week, resetsWeekly: item.resetsWeekly === true ? true : null, billedModels }
}
