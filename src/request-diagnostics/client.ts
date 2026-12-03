import type { SessionRef } from "@opencode/plugin/gui"
import { DiagnosticsRpc } from "./rpc.ts"
import type { DiagnosticsSummaryResult } from "./types.js"

export async function readDiagnostics(session: SessionRef, signal: AbortSignal): Promise<DiagnosticsSummaryResult> {
  if (!session.location) throw new Error("Session location is not available yet")
  const result = await session.server.client.rpc(DiagnosticsRpc).listBySession(
    { sessionID: session.id },
    { signal, location: { directory: session.location.directory } },
  ) as DiagnosticsSummaryResult
  if (!result || !["active", "partial", "unavailable"].includes(result.monitoring)) {
    throw { type: "rpc.incompatible_version" }
  }
  return result
}

export async function clearDiagnostics(session: SessionRef, signal: AbortSignal): Promise<void> {
  if (!session.location) throw new Error("Session location is not available yet")
  await session.server.client.rpc(DiagnosticsRpc).clearBySession(
    { sessionID: session.id },
    { signal, location: { directory: session.location.directory } },
  )
}

// RPC errors may be plain objects. Never display arbitrary server error text or payloads.
export function diagnosticsError(error: unknown): string {
  if (typeof error === "object" && error !== null && "type" in error) {
    const type = error.type
    if (typeof type === "string" && /^rpc\.[a-z_]{1,60}$/.test(type)) return type
  }
  if (typeof error === "object" && error !== null && "_tag" in error) {
    switch (error._tag) {
      case "InvalidRequestError": return "Invalid request"
      case "UnauthorizedError": return "Authentication required"
      case "LocationNotFoundError": return "Session location not found"
      case "ServiceUnavailableError": return "Service unavailable"
    }
  }
  return "Service unavailable"
}
