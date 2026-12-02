import type { Plugin } from "@opencode/plugin"
import type { RequestDiagnosticsRecord, DiagnosticsSummaryResult } from "./types.js"

const MAX_RECORDS_PER_SESSION = 50

type PluginContext = Parameters<Plugin.Plugin["setup"]>[0]
type SessionHookResult = Awaited<ReturnType<PluginContext["session"]["hook"]>>

export class RequestDiagnosticsService {
  private recordsBySession = new Map<string, RequestDiagnosticsRecord[]>()
  private activeRequestBySession = new Map<string, RequestDiagnosticsRecord>()
  private ctx: PluginContext

  constructor(ctx: PluginContext) {
    this.ctx = ctx
  }

  public async setupHooks(): Promise<() => Promise<void>> {
    const unsubs: SessionHookResult[] = []

    // 1. model.request
    try {
      const unsubModelReq = await this.ctx.session.hook("model.request", async (event: any) => {
        const id = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
        const record: RequestDiagnosticsRecord = {
          id,
          sessionID: event.sessionID,
          status: "pending",
          startTime: Date.now(),
          model: {
            provider: event.model.provider,
            id: event.model.id,
          },
          agent: event.agent,
          kind: event.kind,
          attempt: 1,
        }
        this.activeRequestBySession.set(event.sessionID, record)
        this.addRecord(event.sessionID, record)
      })
      if (unsubModelReq) unsubs.push(unsubModelReq)
    } catch (e) {
      // Model request hook registration error
    }

    // 2. http.request
    try {
      const unsubHttpReq = await this.ctx.session.hook("http.request", async (event: any) => {
        let active = this.activeRequestBySession.get(event.sessionID)
        if (!active) {
          active = {
            id: `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            sessionID: event.sessionID,
            status: "pending",
            startTime: Date.now(),
            model: {
              provider: event.model.provider,
              id: event.model.id,
            },
            agent: event.agent,
            kind: event.kind,
            attempt: 1,
          }
          this.activeRequestBySession.set(event.sessionID, active)
          this.addRecord(event.sessionID, active)
        }

        let requestSize: number | undefined
        try {
          const cl = event.request.headers?.get("content-length")
          if (cl) requestSize = parseInt(cl, 10)
        } catch {}

        active.http = {
          method: event.request.method,
          url: event.request.url,
          requestSize,
        }
      })
      if (unsubHttpReq) unsubs.push(unsubHttpReq)
    } catch (e) {}

    // 3. http.response
    try {
      const unsubHttpRes = await this.ctx.session.hook("http.response", async (event: any) => {
        const active = this.activeRequestBySession.get(event.sessionID)
        if (active) {
          active.endTime = Date.now()
          active.durationMs = active.endTime - active.startTime
          if (!active.http) {
            active.http = {}
          }
          active.http.status = event.response.status
          active.http.statusText = event.response.statusText

          if (event.response.ok) {
            active.status = "success"
          } else {
            active.status = "fail"
          }
        }
      })
      if (unsubHttpRes) unsubs.push(unsubHttpRes)
    } catch (e) {}

    // 4. retry
    try {
      const unsubRetry = await this.ctx.session.hook("retry", async (event: any) => {
        const active = this.activeRequestBySession.get(event.sessionID)
        if (active) {
          active.status = "fail"
          active.endTime = Date.now()
          active.durationMs = active.endTime - active.startTime
          active.attempt = event.attempt
          active.error = {
            type: event.error.type,
            message: event.error.message,
            status: event.error.status,
            responseBody: event.error.response?.body,
            retryAfterMs: event.error.retryAfterMs,
          }
          active.retryDecision = {
            retry: event.decision.retry,
            delay: event.decision.retry ? event.decision.delay : undefined,
          }
        }
      })
      if (unsubRetry) unsubs.push(unsubRetry)
    } catch (e) {}

    return async () => {
      for (const unsub of unsubs) {
        try {
          await unsub.dispose()
        } catch {}
      }
    }
  }

  private addRecord(sessionID: string, record: RequestDiagnosticsRecord) {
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
    for (const r of records) {
      if (r.status === "fail") failedCount++
      else if (r.status === "success") successCount++
    }
    return {
      records,
      failedCount,
      successCount,
      totalCount: records.length,
    }
  }

  public clearBySession(sessionID: string): boolean {
    this.recordsBySession.delete(sessionID)
    this.activeRequestBySession.delete(sessionID)
    return true
  }
}
