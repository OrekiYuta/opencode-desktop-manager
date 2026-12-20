import type { RequestDiagnosticsAttempt, RequestDiagnosticsRecord } from "../../../server/request-diagnostics/types"

export type RequestState = "success" | "fail" | "retrying" | "pending"

const KIND_KEYS: Record<string, string> = { primary: "primary", compaction: "compaction", title: "titleRequest", generate: "generate" }

/** The locale key under `diagnostics.` for a request kind, or undefined for a kind added later. */
export function kindKey(kind: string): string | undefined {
  return KIND_KEYS[kind]
}

export function isRetrying(record: RequestDiagnosticsRecord): boolean {
  return record.status === "pending" && record.retryDecision?.retry === true
}

export function requestState(record: RequestDiagnosticsRecord): RequestState {
  return isRetrying(record) ? "retrying" : record.status
}

/** Attempts in order; records from older servers carry only their latest attempt inline. */
export function requestAttempts(record: RequestDiagnosticsRecord): RequestDiagnosticsAttempt[] {
  if (record.attempts?.length) return [...record.attempts].sort((a, b) => a.attempt - b.attempt)
  return [{
    attempt: record.attempt,
    status: record.status,
    startTime: record.startTime,
    endTime: record.endTime,
    durationMs: record.durationMs,
    http: record.http,
    error: record.error,
    retry: record.retryDecision?.retry ? { delay: record.retryDecision.delay } : undefined,
  }]
}

export function latestAttempt(record: RequestDiagnosticsRecord): RequestDiagnosticsAttempt {
  const attempts = requestAttempts(record)
  return attempts[attempts.length - 1]
}
