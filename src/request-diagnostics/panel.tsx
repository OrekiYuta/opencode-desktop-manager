import { For, Show, createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js"
import type { SessionRef } from "@opencode/plugin/gui"
import { clearDiagnostics, diagnosticsError, readDiagnostics } from "./client.js"
import type { RequestDiagnosticsAttempt, RequestDiagnosticsRecord, DiagnosticsSummaryResult } from "./types.js"

export interface DiagnosticsPanelProps {
  session: () => SessionRef
}

export function DiagnosticsPanel(props: DiagnosticsPanelProps) {
  const [summary, setSummary] = createSignal<DiagnosticsSummaryResult>()
  const [filter, setFilter] = createSignal<"all" | "fail" | "success">("all")
  const [selectedRecord, setSelectedRecord] = createSignal<RequestDiagnosticsRecord | null>(null)
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()

  const controller = new AbortController()
  let generation = 0

  function isCurrent(session: SessionRef, directory: string, version: number) {
    const current = props.session()
    return !controller.signal.aborted && version === generation && current.key === session.key && current.location?.directory === directory
  }

  async function loadData() {
    const session = props.session()
    const directory = session.location?.directory
    if (!directory || !session.id || controller.signal.aborted || loading()) return
    const version = ++generation
    try {
      setLoading(true)
      const res = await readDiagnostics(session, controller.signal)
      if (isCurrent(session, directory, version)) {
        setSummary(res)
        setError(undefined)
      }
    } catch (e) {
      if (isCurrent(session, directory, version)) {
        setError(diagnosticsError(e))
      }
    } finally {
      if (isCurrent(session, directory, version)) setLoading(false)
    }
  }

  async function clearData() {
    const session = props.session()
    const directory = session.location?.directory
    if (!directory || !session.id || controller.signal.aborted || loading()) return
    const version = ++generation
    try {
      setLoading(true)
      await clearDiagnostics(session, controller.signal)
      if (!isCurrent(session, directory, version)) return
      setSummary((current) => current && {
        ...current, records: [], failedCount: 0, successCount: 0, totalCount: 0,
      })
      setSelectedRecord(null)
      setError(undefined)
    } catch (e) {
      if (isCurrent(session, directory, version)) setError(diagnosticsError(e))
    } finally {
      if (isCurrent(session, directory, version)) setLoading(false)
    }
  }

  createEffect(() => {
    const session = props.session()
    const key = session.key
    const directory = session.location?.directory
    ++generation
    setSummary(undefined)
    setSelectedRecord(null)
    setLoading(false)
    setError(directory ? undefined : "Waiting for session location")
    if (key && directory) untrack(() => void loadData())
  })

  onMount(() => {
    const interval = setInterval(() => {
      void loadData()
    }, 3000)
    onCleanup(() => {
      clearInterval(interval)
      controller.abort()
    })
  })

  const visibleRecords = () => {
    const records = summary()?.records ?? []
    const f = filter()
    if (f === "all") return records
    return records.filter((r) => r.status === f)
  }

  function formatTime(ts: number) {
    const d = new Date(ts)
    const pad = (n: number) => n.toString().padStart(2, "0")
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }

  function formatDuration(ms?: number) {
    if (ms === undefined || ms === null) return "—"
    if (ms < 1000) return `${ms} ms`
    return `${(ms / 1000).toFixed(1)} s`
  }

  function formatSize(bytes?: number) {
    if (bytes === undefined || bytes === null) return "—"
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }

  function httpLabel(status?: number, statusText?: string) {
    if (status === undefined) return "—"
    return `${status}${statusText ? ` ${statusText}` : ""}`
  }

  function isRetrying(record: RequestDiagnosticsRecord) {
    return record.status === "pending" && record.retryDecision?.retry === true
  }

  function statusLabel(record: RequestDiagnosticsRecord) {
    if (record.status === "success") return "SUCCESS"
    if (record.status === "fail") return "FAILED"
    return isRetrying(record) ? "RETRYING" : "PENDING"
  }

  function statusClass(record: RequestDiagnosticsRecord) {
    if (record.status === "success") return "success"
    if (record.status === "fail") return "fail"
    return isRetrying(record) ? "retrying" : "pending"
  }

  function kindLabel(kind: RequestDiagnosticsRecord["kind"]) {
    switch (kind) {
      case "primary": return "Primary"
      case "compaction": return "Compaction"
      case "title": return "Title"
      case "generate": return "Generate"
    }
  }

  function requestAttempts(record: RequestDiagnosticsRecord): RequestDiagnosticsAttempt[] {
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

  function latestAttempt(record: RequestDiagnosticsRecord) {
    const attempts = requestAttempts(record)
    return attempts[attempts.length - 1]
  }

  function attemptValue(record: RequestDiagnosticsRecord, attempt: RequestDiagnosticsAttempt) {
    if (isRetrying(record)) return `${attempt.attempt} (retrying)`
    const total = Math.max(requestAttempts(record).length, attempt.attempt)
    return `${attempt.attempt} of ${total}`
  }

  function attemptStatusLabel(status: RequestDiagnosticsAttempt["status"]) {
    if (status === "success") return "SUCCESS"
    if (status === "fail") return "FAILED"
    return "IN PROGRESS"
  }

  function attemptTime(attempt: RequestDiagnosticsAttempt) {
    if (attempt.startTime === undefined) return "—"
    const start = formatTime(attempt.startTime)
    if (attempt.endTime === undefined) return `${start} → …`
    return `${start} → ${formatTime(attempt.endTime)}`
  }

  function outcomeText(record: RequestDiagnosticsRecord) {
    const attempts = requestAttempts(record)
    if (record.status === "fail") {
      const base = `Failed after ${attempts.length} ${attempts.length === 1 ? "attempt" : "attempts"} (${formatDuration(record.durationMs)}).`
      const wait = record.error?.retryAfterMs
      return wait !== undefined ? `${base} Provider suggested waiting ${formatDuration(wait)}.` : base
    }
    if (isRetrying(record)) {
      return `Attempt ${latestAttempt(record).attempt} failed; next attempt in ${formatDuration(record.retryDecision?.delay)}.`
    }
    if (record.status === "success" && attempts.length > 1) {
      return `Succeeded on attempt ${latestAttempt(record).attempt} of ${attempts.length}.`
    }
    return undefined
  }

  const cardFields = (record: RequestDiagnosticsRecord) => {
    const attempt = latestAttempt(record)
    return [
      ["Model", record.model.id],
      ["Provider", record.model.provider],
      ["Kind", kindLabel(record.kind)],
      ["Duration", formatDuration(record.durationMs ?? attempt.durationMs)],
      ["HTTP", httpLabel(attempt.http?.status, attempt.http?.statusText)],
      ["Size", formatSize(attempt.http?.requestSize)],
      ["Attempt", attemptValue(record, attempt)],
    ] as const
  }

  return (
    <div class="req-diag-panel">
      <div class="req-diag-scroll">
        <Show
          when={selectedRecord()}
          fallback={
            <div>
              <div class="req-diag-head">
                <div>
                  <h2 class="req-diag-title">Request timeline</h2>
                  <p class="req-diag-subtitle">Up to 50 requests kept in memory. HTTP success does not confirm the response stream completed.</p>
                </div>
                <div class="req-diag-actions">
                  <button
                    class="req-diag-action-btn"
                    onClick={() => void loadData()}
                    disabled={loading()}
                  >
                    Refresh
                  </button>
                  <button
                    class="req-diag-action-btn"
                    onClick={() => void clearData()}
                    disabled={loading()}
                  >
                    Clear
                  </button>
                </div>
              </div>
              <Show when={error()}>
                <div class="req-diag-error">Could not load diagnostics: {error()}</div>
              </Show>
              <Show when={summary()?.monitoring !== "active" && summary()?.monitoring}>
                <div class="req-diag-error">
                  {summary()?.monitoring === "unavailable" ? "Request monitoring is unavailable." : "Some request hooks are unavailable; records may be incomplete."}
                </div>
              </Show>

              <div class="req-diag-summary">
                <div class="req-diag-summary-item">
                  <span class="req-diag-summary-label">Total</span>
                  <span class="req-diag-summary-val">{summary()?.monitoring === "unavailable" ? "—" : summary()?.totalCount ?? "—"}</span>
                </div>
                <div class="req-diag-summary-item">
                  <span class="req-diag-summary-label">Succeeded</span>
                  <span class="req-diag-summary-val">{summary()?.monitoring === "unavailable" ? "—" : summary()?.successCount ?? "—"}</span>
                </div>
                <div class="req-diag-summary-item">
                  <span class="req-diag-summary-label">Failed</span>
                  <span class="req-diag-summary-val failed">{summary()?.monitoring === "unavailable" ? "—" : summary()?.failedCount ?? "—"}</span>
                </div>
              </div>

              <div class="req-diag-filters">
                <button
                  type="button"
                  class={`req-diag-filter-btn ${filter() === "all" ? "active" : ""}`}
                  aria-pressed={filter() === "all"}
                  onClick={() => setFilter("all")}
                >
                  All
                </button>
                <button
                  type="button"
                  class={`req-diag-filter-btn ${filter() === "fail" ? "active" : ""}`}
                  aria-pressed={filter() === "fail"}
                  onClick={() => setFilter("fail")}
                >
                  Failed
                </button>
                <button
                  type="button"
                  class={`req-diag-filter-btn ${filter() === "success" ? "active" : ""}`}
                  aria-pressed={filter() === "success"}
                  onClick={() => setFilter("success")}
                >
                  Succeeded
                </button>
              </div>

              <Show
                when={visibleRecords().length > 0}
                fallback={<div class="req-diag-empty">{summary() ? "No matching requests yet." : error() ? "Diagnostics are unavailable." : "Loading diagnostics…"}</div>}
              >
                <ol class="req-diag-timeline">
                  <For each={visibleRecords()}>
                    {(record) => {
                      return (
                        <li class={`req-diag-timeline-item ${statusClass(record)}`}>
                          <span class={`req-diag-marker ${statusClass(record)}`} aria-hidden="true" />
                          <button
                            class={`req-diag-card ${statusClass(record)}`}
                            onClick={() => setSelectedRecord(record)}
                            aria-label={`${statusLabel(record)} request at ${formatTime(record.startTime)}: ${record.model.id}`}
                          >
                            <div class="req-diag-card-top">
                              <span class="req-diag-time">{formatTime(record.startTime)}</span>
                              <span class={`req-diag-status-pill ${statusClass(record)}`}>
                                {statusLabel(record)}
                              </span>
                            </div>

                            <dl class="req-diag-fields">
                              <For each={cardFields(record)}>
                                {([label, value]) => (
                                  <div class="req-diag-field">
                                    <dt class="req-diag-field-label">{label}</dt>
                                    <dd class={`req-diag-field-value ${label === "Model" || label === "Provider" || label === "Kind" ? "" : "req-diag-mono"}`}>{value}</dd>
                                  </div>
                                )}
                              </For>
                            </dl>

                            <Show when={isRetrying(record)}>
                              <div class="req-diag-note">↻ Next attempt in {formatDuration(record.retryDecision?.delay)}</div>
                            </Show>
                            <Show when={record.status === "fail" && record.retryDecision?.retry === false}>
                              <div class="req-diag-note req-diag-note-muted">✕ No further retry</div>
                            </Show>
                            <Show when={record.error && (record.status === "fail" || isRetrying(record))}>
                              <div class="req-diag-error-note">
                                <span class="req-diag-mono">{record.error?.type}</span>
                                <span> — {record.error?.message}</span>
                              </div>
                            </Show>

                          </button>
                        </li>
                      )
                    }}
                  </For>
                </ol>
              </Show>
            </div>
          }
        >
          {(r) => (
            <div>
              <button class="req-diag-back-btn" onClick={() => setSelectedRecord(null)}>
                ← Back to timeline
              </button>

              <div class="req-diag-detail-head">
                <span class="req-diag-time">{formatTime(r().startTime)}</span>
                <span class={`req-diag-status-badge ${statusClass(r())}`}>{statusLabel(r())}</span>
              </div>

              <h2 class="req-diag-detail-title">
                {r().model.id}<span class="req-diag-identity-separator">·</span><span class="req-diag-detail-provider">{r().model.provider}</span>
              </h2>

              <section class="req-diag-section req-diag-section-first">
                <h3 class="req-diag-section-title">Request</h3>
                <dl class="req-diag-fields">
                  <div class="req-diag-field"><dt class="req-diag-field-label">Model</dt><dd class="req-diag-field-value">{r().model.id}</dd></div>
                  <div class="req-diag-field"><dt class="req-diag-field-label">Provider</dt><dd class="req-diag-field-value">{r().model.provider}</dd></div>
                  <div class="req-diag-field"><dt class="req-diag-field-label">Kind</dt><dd class="req-diag-field-value">{kindLabel(r().kind)}</dd></div>
                  <div class="req-diag-field"><dt class="req-diag-field-label">{requestAttempts(r()).length > 1 ? "Total time" : "Duration"}</dt><dd class="req-diag-field-value req-diag-mono">{formatDuration(r().durationMs ?? latestAttempt(r()).durationMs)}</dd></div>
                  <div class="req-diag-field"><dt class="req-diag-field-label">HTTP</dt><dd class="req-diag-field-value req-diag-mono">{httpLabel(latestAttempt(r()).http?.status, latestAttempt(r()).http?.statusText)}</dd></div>
                  <div class="req-diag-field"><dt class="req-diag-field-label">Size</dt><dd class="req-diag-field-value req-diag-mono">{formatSize(latestAttempt(r()).http?.requestSize)}</dd></div>
                  <div class="req-diag-field"><dt class="req-diag-field-label">Method</dt><dd class="req-diag-field-value req-diag-mono">{latestAttempt(r()).http?.method ?? "—"}</dd></div>
                  <div class="req-diag-field"><dt class="req-diag-field-label">Attempts</dt><dd class="req-diag-field-value req-diag-mono">{requestAttempts(r()).length}</dd></div>
                  <div class="req-diag-field"><dt class="req-diag-field-label">Agent</dt><dd class="req-diag-field-value">{r().agent ?? "—"}</dd></div>
                </dl>
              </section>

              <section class="req-diag-section">
                <h3 class="req-diag-section-title">Attempts</h3>
                <ol class="req-diag-attempt-list">
                  <For each={requestAttempts(r())}>
                    {(attempt) => (
                      <li class={`req-diag-attempt ${attempt.status}`}>
                        <div class="req-diag-attempt-head">
                          <span class="req-diag-attempt-number">{attempt.attempt}</span>
                          <span class={`req-diag-status-pill ${attempt.status}`}>{attemptStatusLabel(attempt.status)}</span>
                          <span class="req-diag-attempt-http req-diag-mono">
                            {httpLabel(attempt.http?.status, attempt.http?.statusText)}
                          </span>
                        </div>
                        <dl class="req-diag-fields req-diag-fields-compact">
                          <div class="req-diag-field"><dt class="req-diag-field-label">Duration</dt><dd class="req-diag-field-value req-diag-mono">{formatDuration(attempt.durationMs)}</dd></div>
                          <div class="req-diag-field"><dt class="req-diag-field-label">Size</dt><dd class="req-diag-field-value req-diag-mono">{formatSize(attempt.http?.requestSize)}</dd></div>
                          <div class="req-diag-field"><dt class="req-diag-field-label">Time</dt><dd class="req-diag-field-value req-diag-mono">{attemptTime(attempt)}</dd></div>
                        </dl>
                        <Show when={attempt.error}>
                          <div class="req-diag-error-note">
                            <span class="req-diag-mono">{attempt.error?.type}</span>
                            <span> — {attempt.error?.message}</span>
                          </div>
                        </Show>
                        <Show when={attempt.retry}>
                          <div class="req-diag-note">
                            ↻ {attempt.retry?.delay !== undefined ? `Retried after ${formatDuration(attempt.retry.delay)}` : "Retried"}
                          </div>
                        </Show>
                        <Show when={!attempt.retry && attempt.status === "fail" && attempt.attempt === requestAttempts(r()).length}>
                          <div class="req-diag-note req-diag-note-muted">✕ No further retry</div>
                        </Show>
                      </li>
                    )}
                  </For>
                </ol>
              </section>

              <Show when={outcomeText(r())}>
                <section class="req-diag-section">
                  <h3 class="req-diag-section-title">Outcome</h3>
                  <p class="req-diag-outcome">{outcomeText(r())}</p>
                </section>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </div>
  )
}
