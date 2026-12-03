import type { Plugin } from "@opencode/plugin"
import type { RequestDiagnosticsAttempt, RequestDiagnosticsRecord, DiagnosticsSummaryResult } from "./types.js"

const MAX_RECORDS_PER_SESSION = 50

type PluginContext = Parameters<Plugin.Plugin["setup"]>[0]
type SessionHookResult = Awaited<ReturnType<PluginContext["session"]["hook"]>>

type ModelRef = { providerID: string; id: string }
type RequestAssociation = { record: RequestDiagnosticsRecord; attempt: RequestDiagnosticsAttempt }

export class RequestDiagnosticsService {
  private recordsBySession = new Map<string, RequestDiagnosticsRecord[]>()
  private recordByRequest = new WeakMap<Request, RequestAssociation>()
  private requestAssociatedRecords = new WeakSet<RequestDiagnosticsRecord>()
  private hookCount = 0
  private ctx: PluginContext

  constructor(ctx: PluginContext) {
    this.ctx = ctx
  }

  public async setupHooks(): Promise<() => Promise<void>> {
    const unsubs: SessionHookResult[] = []

    try {
      const unsubModelReq = await this.ctx.session.hook("model.request", async (event) => {
        this.observe(() => {
          if (!this.isValidIdentity(event.sessionID, event.model, event.kind)) return
          const record = this.createRecord(event.sessionID, event.agent, event.model, event.kind)
          this.addRecord(event.sessionID, record)
        })
      })
      if (unsubModelReq) unsubs.push(unsubModelReq)
    } catch {
      // Diagnostics must not prevent the session from running if hook registration fails.
    }

    try {
      const unsubHttpReq = await this.ctx.session.hook("http.request", async (event) => {
        this.observe(() => {
          if (!this.isValidIdentity(event.sessionID, event.model, event.kind)) return
          const request = event.request
          if (!request || typeof request !== "object") return

          // model.request does not carry a request ID. Associate in hook order within the
          // full session/kind/model tuple rather than letting one kind consume another's record.
          const candidates = (this.recordsBySession.get(event.sessionID) ?? []).filter(
            (candidate) =>
              candidate.status === "pending" &&
              !this.requestAssociatedRecords.has(candidate) &&
              candidate.kind === event.kind &&
              candidate.model.provider === event.model.providerID &&
              candidate.model.id === event.model.id,
          )
          // Session records are newest-first; use the oldest unmatched record to preserve
          // model.request -> http.request hook order when same-kind calls overlap.
          const record = candidates[candidates.length - 1] ??
            this.createRecord(event.sessionID, event.agent, event.model, event.kind)

          if (!this.recordsBySession.get(event.sessionID)?.includes(record)) {
            this.addRecord(event.sessionID, record)
          }
          this.requestAssociatedRecords.add(record)
          let requestSize: number | undefined
          try {
            const value = request.headers?.get("content-length")
            if (value) {
              const parsed = Number(value)
              if (Number.isFinite(parsed) && parsed >= 0) requestSize = parsed
            }
          } catch {
            // Headers are optional diagnostic metadata.
          }

          record.http = {
            ...record.http,
            ...(typeof request.method === "string" ? { method: request.method } : {}),
            // Deliberately omit the raw URL: query strings and path segments can contain secrets.
            ...(requestSize !== undefined ? { requestSize } : {}),
          }

          let attempt = record.attempts?.find((entry) => entry.attempt === record.attempt)
          if (!attempt) {
            attempt = { attempt: record.attempt, status: "pending", startTime: Date.now() }
            record.attempts = [...(record.attempts ?? []), attempt]
          }
          attempt.status = "pending"
          attempt.startTime ??= Date.now()
          attempt.http = { ...record.http }
          this.recordByRequest.set(request, { record, attempt })
        })
      })
      if (unsubHttpReq) unsubs.push(unsubHttpReq)
    } catch {
      // Diagnostics must not prevent the session from running if hook registration fails.
    }

    try {
      const unsubHttpRes = await this.ctx.session.hook("http.response", async (event) => {
        this.observe(() => {
          if (!this.isValidIdentity(event.sessionID, event.model, event.kind) || !event.request || !event.response) return
          let association = this.recordByRequest.get(event.request)
          if (!association) {
            // A later hook can replace the Request object. Use identity fields only when
            // there is exactly one possible match; never guess between concurrent calls.
            const candidates = (this.recordsBySession.get(event.sessionID) ?? []).filter((candidate) =>
              candidate.status === "pending" &&
              this.requestAssociatedRecords.has(candidate) &&
              candidate.kind === event.kind &&
              candidate.model.provider === event.model.providerID &&
              candidate.model.id === event.model.id,
            )
            if (candidates.length === 1) {
              const record = candidates[0]
              let attempt = record.attempts?.find((entry) => entry.attempt === record.attempt)
              if (!attempt) {
                attempt = { attempt: record.attempt, status: "pending", startTime: Date.now() }
                record.attempts = [...(record.attempts ?? []), attempt]
              }
              association = { record, attempt }
              this.recordByRequest.set(event.request, association)
            }
          }
          if (!association || association.record.sessionID !== event.sessionID) return
          const { record, attempt } = association

          const status = event.response.status
          const ok = event.response.ok
          if (typeof status === "number" && Number.isFinite(status)) {
            record.http = {
              ...record.http,
              status,
              ...(typeof event.response.statusText === "string" ? { statusText: event.response.statusText } : {}),
            }
          }
          const endTime = Date.now()
          record.endTime = endTime
          record.durationMs = Math.max(0, endTime - record.startTime)
          // The hook observes the HTTP response, not whether the caller later accepts its body.
          // Preserve HTTP success/failure as observed, and let an unambiguous retry update it.
          record.status = ok === true ? "success" : "fail"
          if (ok === true) delete record.error
          attempt.status = record.status
          attempt.endTime = endTime
          attempt.durationMs = Math.max(0, endTime - (attempt.startTime ?? record.startTime))
          attempt.http = { ...attempt.http, ...record.http }
        })
      })
      if (unsubHttpRes) unsubs.push(unsubHttpRes)
    } catch {
      // Diagnostics must not prevent the session from running if hook registration fails.
    }

    try {
      const unsubRetry = await this.ctx.session.hook("retry", async (event) => {
        this.observe(() => {
          if (typeof event.sessionID !== "string" || !this.isModelRef(event.model)) return

          // retry has no kind or request identifier. Only update a record when exactly one
          // pending or failed record for this session/model can be the retry target.
          const candidates = (this.recordsBySession.get(event.sessionID) ?? []).filter(
            (record) =>
              (record.status === "pending" || record.status === "fail") &&
              record.model.provider === event.model.providerID &&
              record.model.id === event.model.id,
          )
          if (candidates.length !== 1) return

          const record = candidates[0]
          const decision = event.decision
          if (!decision || typeof decision.retry !== "boolean") return

          const eventAttempt = typeof event.attempt === "number" && Number.isFinite(event.attempt) && event.attempt > 0
            ? Math.floor(event.attempt)
            : record.attempt
          const completedAttemptNumber = decision.retry ? Math.max(1, eventAttempt - 1) : eventAttempt
          let attempt = record.attempts?.find((entry) => entry.attempt === completedAttemptNumber)
          if (!attempt) {
            attempt = { attempt: completedAttemptNumber, status: "pending", startTime: record.startTime }
            record.attempts = [...(record.attempts ?? []), attempt].sort((a, b) => a.attempt - b.attempt)
          }

          const error = event.error
          let diagnosticError: RequestDiagnosticsRecord["error"]
          if (error && typeof error.type === "string" && typeof error.message === "string") {
            diagnosticError = {
              type: error.type,
              message: error.message,
              ...(typeof error.status === "number" ? { status: error.status } : {}),
              ...(typeof error.retryAfterMs === "number" ? { retryAfterMs: error.retryAfterMs } : {}),
              // Never retain raw provider response bodies; they can contain prompts or credentials.
            }
          }

          if (typeof event.attempt === "number" && Number.isFinite(event.attempt) && event.attempt > 0) {
            record.attempt = event.attempt
          }
          if (diagnosticError) record.error = diagnosticError
          if (diagnosticError) attempt.error = diagnosticError
          record.retryDecision = {
            retry: decision.retry,
            ...(decision.retry && typeof decision.delay === "number"
              ? { delay: decision.delay }
              : {}),
          }
          if (decision.retry) {
            attempt.status = "fail"
            attempt.endTime ??= Date.now()
            attempt.durationMs ??= Math.max(0, attempt.endTime - (attempt.startTime ?? record.startTime))
            attempt.retry = typeof decision.delay === "number" ? { delay: decision.delay } : {}
          }

          if (decision.retry) {
            // A retry is still in progress, not a final failure.
            record.attempt = Math.max(eventAttempt, completedAttemptNumber + 1)
            record.status = "pending"
            delete record.endTime
            delete record.durationMs
            // Let the following http.request attempt reuse this logical model-call record.
            this.requestAssociatedRecords.delete(record)
          } else {
            attempt.status = "fail"
            attempt.endTime ??= Date.now()
            attempt.durationMs ??= Math.max(0, attempt.endTime - (attempt.startTime ?? record.startTime))
            record.attempt = eventAttempt
            record.status = "fail"
            record.endTime = Date.now()
            record.durationMs = Math.max(0, record.endTime - record.startTime)
          }
        })
      })
      if (unsubRetry) unsubs.push(unsubRetry)
    } catch {
      // Diagnostics must not prevent the session from running if hook registration fails.
    }

    this.hookCount = unsubs.length
    return async () => {
      this.hookCount = 0
      for (const unsub of unsubs) {
        try {
          await unsub.dispose()
        } catch {
          // Ignore teardown failures from the optional observer.
        }
      }
    }
  }

  private observe(callback: () => void): void {
    try {
      callback()
    } catch {
      // This service is observational only; malformed events must never affect requests/retries.
    }
  }

  private isModelRef(model: unknown): model is ModelRef {
    if (!model || typeof model !== "object") return false
    const candidate = model as ModelRef
    return typeof candidate.providerID === "string" && typeof candidate.id === "string"
  }

  private isValidIdentity(
    sessionID: unknown,
    model: unknown,
    kind: unknown,
  ): model is ModelRef {
    return (
      typeof sessionID === "string" &&
      sessionID.length > 0 &&
      this.isModelRef(model) &&
      typeof kind === "string" &&
      ["primary", "compaction", "title", "generate"].includes(kind)
    )
  }

  private createRecord(
    sessionID: string,
    agent: string,
    model: ModelRef,
    kind: RequestDiagnosticsRecord["kind"],
  ): RequestDiagnosticsRecord {
    return {
      id: `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      sessionID,
      status: "pending",
      startTime: Date.now(),
      model: { provider: model.providerID, id: model.id },
      ...(typeof agent === "string" ? { agent } : {}),
      kind,
      attempt: 1,
      attempts: [{ attempt: 1, status: "pending", startTime: Date.now() }],
    }
  }

  private addRecord(sessionID: string, record: RequestDiagnosticsRecord): void {
    let list = this.recordsBySession.get(sessionID)
    if (!list) {
      list = []
      this.recordsBySession.set(sessionID, list)
    }
    list.unshift(record)
    if (list.length > MAX_RECORDS_PER_SESSION) {
      list.length = MAX_RECORDS_PER_SESSION
    }
  }

  public getBySession(sessionID: string): DiagnosticsSummaryResult {
    const records = this.recordsBySession.get(sessionID) ?? []
    let failedCount = 0
    let successCount = 0
    for (const record of records) {
      if (record.status === "fail") failedCount++
      else if (record.status === "success") successCount++
    }
    return {
      monitoring: this.hookCount === 4 ? "active" : this.hookCount === 0 ? "unavailable" : "partial",
      records,
      failedCount,
      successCount,
      totalCount: records.length,
    }
  }

  public clearBySession(sessionID: string): boolean {
    this.recordsBySession.delete(sessionID)
    return true
  }
}
