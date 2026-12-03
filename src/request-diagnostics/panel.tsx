import { For, Show, createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js"
import type { SessionRef } from "@opencode/plugin/gui"
import { clearDiagnostics, diagnosticsError, readDiagnostics } from "./client.js"
import type { RequestDiagnosticsRecord, DiagnosticsSummaryResult } from "./types.js"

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
    if (ms === undefined || ms === null) return "Unknown"
    if (ms < 1000) return `${ms} ms`
    return `${(ms / 1000).toFixed(1)} s`
  }

  function formatSize(bytes?: number) {
    if (bytes === undefined || bytes === null) return "Unavailable"
    if (bytes < 1024) return `${bytes} B`
    return `${(bytes / 1024).toFixed(1)} KB`
  }

  function statusLabel(status: RequestDiagnosticsRecord["status"]) {
    if (status === "fail") return "FAIL"
    if (status === "success") return "SUCCESS"
    return "PENDING"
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
                        <span class={`req-diag-dot ${record.status}`} />
                        <button
                          class={`req-diag-item-btn ${record.status}`}
                          onClick={() => setSelectedRecord(record)}
                        >
                          <div class="req-diag-item-top">
                            <span class={`req-diag-status-pill ${record.status}`}>
                              {statusLabel(record.status)}
                            </span>
                            <span class="req-diag-time">{formatTime(record.startTime)}</span>
                          </div>
                          <div class="req-diag-model">{record.model.id}</div>
                          <div class="req-diag-item-meta">
                            <span>{record.model.provider}</span>
                            <span>{formatDuration(record.durationMs)}</span>
                          </div>
                          <Show when={record.error}>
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
                <span class={`req-diag-status-badge ${r().status}`}>
                  {statusLabel(r().status)}
                </span>
                <span class="req-diag-time">{formatTime(r().startTime)}</span>
              </div>

              <h2 class="req-diag-detail-title">
                {r().status === "fail" ? r().error?.type || "HTTP request failed" : r().status === "pending" ? "Request pending" : "HTTP response received"}
              </h2>
              <div class="req-diag-detail-sub">
                {r().model.provider} / {r().model.id}
              </div>

              <div class="req-diag-section">
                <h3 class="req-diag-section-title">Request</h3>
                <dl class="req-diag-kv-list">
                  <dt class="req-diag-kv-label">Model</dt>
                  <dd class="req-diag-kv-val">{r().model.id}</dd>
                  <dt class="req-diag-kv-label">Provider</dt>
                  <dd class="req-diag-kv-val">{r().model.provider}</dd>
                  <dt class="req-diag-kv-label">Kind</dt>
                  <dd class="req-diag-kv-val">{r().kind}</dd>
                  <dt class="req-diag-kv-label">Duration</dt>
                  <dd class="req-diag-kv-val">{formatDuration(r().durationMs)}</dd>
                  <dt class="req-diag-kv-label">HTTP status</dt>
                  <dd class="req-diag-kv-val req-diag-mono">
                    {r().http?.status !== undefined
                      ? `${r().http?.status} ${r().http?.statusText || ""}`.trim()
                      : "Unavailable"}
                  </dd>
                  <dt class="req-diag-kv-label">Request size</dt>
                  <dd class="req-diag-kv-val">{formatSize(r().http?.requestSize)}</dd>
                  <dt class="req-diag-kv-label">Attempt</dt>
                  <dd class="req-diag-kv-val">Attempt {r().attempt}</dd>
                </dl>
              </div>

              <Show when={r().error}>
                <div class="req-diag-section">
                  <h3 class="req-diag-section-title">Error details</h3>
                  <dl class="req-diag-kv-list">
                    <dt class="req-diag-kv-label">Error type</dt>
                    <dd class="req-diag-kv-val req-diag-mono">{r().error?.type}</dd>
                    <Show when={r().error?.retryAfterMs}>
                      <dt class="req-diag-kv-label">Retry after</dt>
                      <dd class="req-diag-kv-val">{r().error?.retryAfterMs} ms</dd>
                    </Show>
                  </dl>
                  <div class="req-diag-box error" style={{ "margin-top": "8px" }}>
                    {r().error?.message}
                  </div>
                  <Show when={r().error?.responseBody}>
                    <div style={{ "margin-top": "8px" }}>
                      <div class="req-diag-kv-label" style={{ "margin-bottom": "4px" }}>
                        Upstream response body:
                      </div>
                      <div class="req-diag-box error">
                        {r().error?.responseBody}
                      </div>
                    </div>
                  </Show>
                </div>
              </Show>

              <Show when={r().retryDecision}>
                <div class="req-diag-section">
                  <h3 class="req-diag-section-title">Retry decision</h3>
                  <div class="req-diag-box">
                    {r().retryDecision?.retry
                      ? `OpenCode retried after ${r().retryDecision?.delay ?? 0} ms`
                      : "OpenCode did not retry"}
                  </div>
                </div>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </div>
  )
}
