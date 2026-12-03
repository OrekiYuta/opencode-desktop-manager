export interface RequestDiagnosticsRecord {
  id: string
  sessionID: string
  status: "pending" | "success" | "fail"
  startTime: number
  endTime?: number
  durationMs?: number
  model: {
    provider: string
    id: string
  }
  agent?: string
  kind: "primary" | "compaction" | "title" | "generate"
  http?: {
    method?: string
    url?: string
    status?: number
    statusText?: string
    requestSize?: number
  }
  error?: {
    type: string
    message: string
    status?: number
    responseBody?: string
    retryAfterMs?: number
  }
  attempt: number
  retryDecision?: {
    retry: boolean
    delay?: number
  }
  attempts?: RequestDiagnosticsAttempt[]
}

export interface RequestDiagnosticsAttempt {
  attempt: number
  status: "pending" | "success" | "fail"
  startTime?: number
  endTime?: number
  durationMs?: number
  http?: {
    method?: string
    status?: number
    statusText?: string
    requestSize?: number
  }
  error?: {
    type: string
    message: string
    status?: number
    retryAfterMs?: number
  }
  retry?: {
    delay?: number
  }
}

export interface DiagnosticsSummaryResult {
  monitoring: "active" | "partial" | "unavailable"
  records: RequestDiagnosticsRecord[]
  failedCount: number
  successCount: number
  totalCount: number
}
