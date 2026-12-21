/** The fields the manager shows; the API's session objects carry far more that the GUI never reads. */
export interface SessionSummary {
  id: string
  title: string
  projectID?: string
  directory?: string
  updated?: number
}

export interface SessionPage {
  sessions: SessionSummary[]
  /** The cursor of the next page, or undefined on the last page. */
  next?: string
}

export function summarize(raw: unknown): SessionSummary | undefined {
  if (!raw || typeof raw !== "object") return undefined
  // Some endpoints wrap the session as `{ data: session }`.
  const inner = (raw as { id?: unknown; data?: unknown }).id === undefined ? (raw as { data?: unknown }).data : raw
  if (!inner || typeof inner !== "object") return undefined
  const value = inner as {
    id?: unknown
    title?: unknown
    projectID?: unknown
    location?: { directory?: unknown }
    time?: { updated?: unknown }
  }
  if (typeof value.id !== "string" || !value.id) return undefined
  const summary: SessionSummary = { id: value.id, title: typeof value.title === "string" ? value.title : "" }
  if (typeof value.projectID === "string") summary.projectID = value.projectID
  if (typeof value.location?.directory === "string") summary.directory = value.location.directory
  if (typeof value.time?.updated === "number") summary.updated = value.time.updated
  return summary
}

/** Reads one page of `GET /api/session`. A page without sessions, or a cursor seen before, ends the list. */
export function readPage(json: unknown, seenCursors: ReadonlySet<string> = new Set()): SessionPage {
  const page = (json ?? {}) as { data?: unknown; cursor?: { next?: unknown } }
  const sessions: SessionSummary[] = []
  if (Array.isArray(page.data)) {
    for (const item of page.data) {
      const summary = summarize(item)
      if (summary) sessions.push(summary)
    }
  }
  const next = page.cursor?.next
  return {
    sessions,
    next: sessions.length > 0 && typeof next === "string" && next && !seenCursors.has(next) ? next : undefined,
  }
}

/** Appends a page, skipping sessions already listed. */
export function appendSessions(list: readonly SessionSummary[], page: readonly SessionSummary[]): SessionSummary[] {
  const seen = new Set(list.map((session) => session.id))
  const next = list.slice()
  for (const session of page) {
    if (seen.has(session.id)) continue
    seen.add(session.id)
    next.push(session)
  }
  return next
}
