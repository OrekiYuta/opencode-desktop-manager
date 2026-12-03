import { For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { DiagnosticsRpc } from "./rpc.js"
import type { RequestDiagnosticsRecord, DiagnosticsSummaryResult } from "./types.js"

export interface DiagnosticsPanelProps {
  client: () => any
  sessionID: () => string
}

export function DiagnosticsPanel(props: DiagnosticsPanelProps) {
  const [summary, setSummary] = createSignal<DiagnosticsSummaryResult>({
    records: [],
    failedCount: 0,
    successCount: 0,
    totalCount: 0,
  })
  const [filter, setFilter] = createSignal<"all" | "fail" | "success">("all")
  const [selectedRecord, setSelectedRecord] = createSignal<RequestDiagnosticsRecord | null>(null)
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()

  const controller = new AbortController()

  async function loadData() {
    const sessionID = props.sessionID()
    if (!sessionID || controller.signal.aborted) return
    try {
      setLoading(true)
      const res = (await props.client().rpc(DiagnosticsRpc).listBySession(
        { sessionID },
        { signal: controller.signal },
      )) as DiagnosticsSummaryResult
      if (res) {
        setSummary(res)
        setError(undefined)
      }
    } catch (e) {
      // Keep the previous snapshot; surface why the refresh failed.
      if (!controller.signal.aborted) {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setLoading(false)
    }
  }

  async function clearData() {
    const sessionID = props.sessionID()
    if (!sessionID || controller.signal.aborted) return
    try {
      await props.client().rpc(DiagnosticsRpc).clearBySession(
        { sessionID },
        { signal: controller.signal },
      )
      setSummary({
        records: [],
        failedCount: 0,
        successCount: 0,
        totalCount: 0,
      })
      setSelectedRecord(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  onMount(() => {
    void loadData()
    const interval = setInterval(() => {
      void loadData()
    }, 3000)
    onCleanup(() => {
      clearInterval(interval)
      controller.abort()
    })
  })

  const visibleRecords = () => {
    const records = summary().records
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
                  <p class="req-diag-subtitle">Model requests and diagnostics for this session</p>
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
                  >
                    Clear
                  </button>
                </div>
              </div>
              <Show when={error()}>
                <div class="req-diag-error">Could not load diagnostics: {error()}</div>
              </Show>

              <div class="req-diag-summary">
                <div class="req-diag-summary-item">
                  <span class="req-diag-summary-label">Total</span>
                  <span class="req-diag-summary-val">{summary().totalCount}</span>
                </div>
                <div class="req-diag-summary-item">
                  <span class="req-diag-summary-label">Succeeded</span>
                  <span class="req-diag-summary-val">{summary().successCount}</span>
                </div>
                <div class="req-diag-summary-item">
                  <span class="req-diag-summary-label">Failed</span>
                  <span class="req-diag-summary-val failed">{summary().failedCount}</span>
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
                fallback={<div class="req-diag-empty">No matching requests yet.</div>}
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
                {r().status === "fail" ? r().error?.type || "Request failed" : "Request completed"}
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
