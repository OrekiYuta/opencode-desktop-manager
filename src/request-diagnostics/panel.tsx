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

  function statusLabel(record: RequestDiagnosticsRecord) {
    if (record.status === "fail") return "FAILED"
    if (record.status === "success") return "SUCCESS"
    return record.retryDecision?.retry ? "RETRYING" : "PENDING"
  }

  function statusClass(record: RequestDiagnosticsRecord) {
    return record.status === "pending" && record.retryDecision?.retry ? "retrying" : record.status
  }

  function kindLabel(kind: RequestDiagnosticsRecord["kind"]) {
    switch (kind) {
      case "primary": return "Primary"
      case "compaction": return "Compaction"
      case "title": return "Title"
      case "generate": return "Generate"
    }
  }

  function httpLabel(status?: number, statusText?: string) {
    if (status === undefined) return "—"
    return `${status}${statusText ? ` ${statusText}` : ""}`
  }

  function requestAttempts(record: RequestDiagnosticsRecord): RequestDiagnosticsAttempt[] {
    if (record.attempts?.length) return record.attempts
    return [{
      attempt: record.attempt,
      status: record.status,
      startTime: record.startTime,
      endTime: record.endTime,
      durationMs: record.durationMs,
      http: record.http,
      error: record.error,
    }]
  }

  function attemptStatusLabel(status: "pending" | "success" | "fail") {
    if (status === "success") return "SUCCESS"
    if (status === "fail") return "FAILED"
    return "IN PROGRESS"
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
                    {(record) => (
                      <li class="req-diag-timeline-item">
                        <span class={`req-diag-dot ${statusClass(record)}`} />
                        <button
                          class={`req-diag-item-btn ${statusClass(record)}`}
                          onClick={() => setSelectedRecord(record)}
                        >
                          <div class="req-diag-item-top">
                            <span class="req-diag-time">{formatTime(record.startTime)}</span>
                            <span class={`req-diag-status-pill ${statusClass(record)}`}>
                              {statusLabel(record)}
                            </span>
                          </div>
                          <div class="req-diag-identity">
                            <span class="req-diag-model">{record.model.id}</span>
                            <span class="req-diag-provider">{record.model.provider}</span>
                          </div>
                          <div class="req-diag-item-meta">
                            <span>{kindLabel(record.kind)}</span>
                            <span>{formatDuration(record.durationMs)}</span>
                            <span>{httpLabel(record.http?.status, record.http?.statusText)}</span>
                            <span>{formatSize(record.http?.requestSize)}</span>
                            <span>Attempt {record.attempt}</span>
                          </div>
                          <Show when={record.retryDecision?.retry}>
                            <div class="req-diag-retry-hint">↻ Retry in {formatDuration(record.retryDecision?.delay)}</div>
                          </Show>
                          <Show when={record.error && (record.status === "fail" || record.retryDecision?.retry)}>
                            <div class="req-diag-reason-short">
                              {record.error?.message || record.error?.type}
                            </div>
                          </Show>
                        </button>
                      </li>
                    )}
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

              <dl class="req-diag-compact-grid">
                <div><dt>Kind</dt><dd>{kindLabel(r().kind)}</dd></div>
                <div><dt>Duration</dt><dd>{formatDuration(r().durationMs)}</dd></div>
                <div><dt>HTTP status</dt><dd>{httpLabel(r().http?.status, r().http?.statusText)}</dd></div>
                <div><dt>Request size</dt><dd>{formatSize(r().http?.requestSize)}</dd></div>
                <div><dt>Attempt</dt><dd>{r().attempt}</dd></div>
                <div><dt>Method</dt><dd>{r().http?.method ?? "—"}</dd></div>
              </dl>

              <Show when={(r().attempts?.length ?? 0) > 1 || r().retryDecision || r().status === "fail"}>
                <section class="req-diag-section">
                  <h3 class="req-diag-section-title">Attempts</h3>
                  <ol class="req-diag-attempt-list">
                    <For each={requestAttempts(r())}>
                      {(attempt) => (
                        <li class={`req-diag-attempt ${attempt.status}`}>
                          <div class="req-diag-attempt-main">
                            <span class="req-diag-attempt-number">{attempt.attempt}</span>
                            <span class={`req-diag-status-pill ${attempt.status}`}>{attemptStatusLabel(attempt.status)}</span>
                            <span class="req-diag-attempt-metric">{httpLabel(attempt.http?.status, attempt.http?.statusText)}</span>
                            <span class="req-diag-attempt-metric">{formatSize(attempt.http?.requestSize)}</span>
                            <span class="req-diag-attempt-metric">{formatDuration(attempt.durationMs)}</span>
                          </div>
                          <Show when={attempt.error}>
                            <div class="req-diag-attempt-error">
                              <span class="req-diag-mono">{attempt.error?.type}</span>
                              <span>{attempt.error?.message}</span>
                            </div>
                          </Show>
                          <Show when={attempt.retry}>
                            <div class="req-diag-retry-hint">↻ Retried after {formatDuration(attempt.retry?.delay)}</div>
                          </Show>
                        </li>
                      )}
                    </For>
                  </ol>
                  <Show when={r().status === "pending" && r().retryDecision?.retry}>
                    <div class="req-diag-retry-hint req-diag-next-attempt">↻ Retry in {formatDuration(r().retryDecision?.delay)} · Attempt {r().attempt} next</div>
                  </Show>
                </section>
              </Show>

              <Show when={r().error && (r().status === "fail" || r().retryDecision?.retry)}>
                <section class="req-diag-section req-diag-error-section">
                  <h3 class="req-diag-section-title">Latest error</h3>
                  <div class="req-diag-error-line">
                    <span class="req-diag-mono">{r().error?.type}</span>
                    <span>{r().error?.message}</span>
                  </div>
                  <Show when={r().error?.retryAfterMs !== undefined}>
                    <div class="req-diag-retry-hint">Provider suggested waiting {formatDuration(r().error?.retryAfterMs)}</div>
                  </Show>
                </section>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </div>
  )
}
