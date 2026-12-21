const JOB_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const CANCEL_TTL = 60_000
const MAX_PENDING_CANCELS = 64

/** Rune RPC options have no AbortSignal. A separate cancel call also covers reordered delivery. */
export function cancellableJobs(limit: number) {
  const running = new Map<string, AbortController>()
  const cancelled = new Map<string, number>()
  let disposed = false

  function cancel(id: string) {
    if (disposed || !JOB_ID.test(id)) return false
    const controller = running.get(id)
    if (controller) {
      controller.abort()
    } else {
      const now = Date.now()
      for (const [key, until] of cancelled) if (until <= now) cancelled.delete(key)
      if (cancelled.size >= MAX_PENDING_CANCELS) {
        const oldest = cancelled.keys().next().value
        if (oldest !== undefined) cancelled.delete(oldest)
      }
      cancelled.set(id, now + CANCEL_TTL)
    }
    return true
  }

  async function run<T>(id: string, signal: AbortSignal, operation: (signal: AbortSignal) => Promise<T>) {
    if (disposed || !JOB_ID.test(id) || running.has(id) || running.size >= limit) return { status: "busy" as const }
    const until = cancelled.get(id)
    cancelled.delete(id)
    if (signal.aborted || (until !== undefined && until > Date.now())) return { status: "cancelled" as const }

    const controller = new AbortController()
    running.set(id, controller)
    const combined = AbortSignal.any([controller.signal, signal])
    try {
      const value = await operation(combined)
      if (combined.aborted) return { status: "cancelled" as const }
      return { status: "ok" as const, value }
    } catch (error) {
      if (combined.aborted) return { status: "cancelled" as const }
      throw error
    } finally {
      running.delete(id)
    }
  }

  return { run, cancel, dispose() {
    disposed = true
    cancelled.clear()
    for (const controller of running.values()) controller.abort()
  } }
}
