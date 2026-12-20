/** Settle even when a provider ignores the signal, while still passing it to the transport. */
export async function withAbort<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation()
  const error = () => new DOMException("Generation aborted", "AbortError")
  if (signal.aborted) throw error()
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort)
      reject(error())
    }
    signal.addEventListener("abort", abort, { once: true })
    Promise.resolve().then(() => {
      if (signal.aborted) throw error()
      return operation()
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

function errorMessage(error: unknown, depth = 0): string | undefined {
  if (typeof error === "string") return error
  if (!error || typeof error !== "object" || depth > 3) return undefined
  const value = error as { message?: unknown; error?: unknown; data?: unknown }
  return errorMessage(value.message, depth + 1)
    ?? errorMessage(value.error, depth + 1)
    ?? errorMessage(value.data, depth + 1)
}

export function isFreeUsageLimitError(error: unknown): boolean {
  return /free usage limit/i.test(errorMessage(error) ?? "")
}

/** Never print a provider's raw response, header values, URLs, or credential-bearing errors. */
export function safeGenerationError(error: unknown): string {
  return (errorMessage(error) || "Model request failed")
    .replace(/\b(Bearer|Basic)\s+[^\s,;"']+/gi, "$1 [redacted]")
    .replace(/\b((?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|token|authorization|password|secret)["']?\s*[=:]\s*["']?)[^\s,;"'}]+/gi, "$1[redacted]")
    .replace(/\b(sk|key|token)-[a-z0-9_-]{8,}/gi, "[redacted]")
    .replace(/https?:\/\/[^\s"']+/gi, "[url redacted]")
    .slice(0, 500)
}
