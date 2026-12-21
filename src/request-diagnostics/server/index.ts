import type { Plugin } from "@opencode/plugin"
import { DiagnosticsRpc } from "./rpc.js"
import { RequestDiagnosticsService } from "./service.js"

export async function setupRequestDiagnosticsServer(ctx: Plugin.Context) {
  const diagnostics = new RequestDiagnosticsService(ctx)
  const teardown = await diagnostics.setupHooks()
  await ctx.rpc.register(DiagnosticsRpc, {
    listBySession: async (input) => diagnostics.getBySession((input as { sessionID: string }).sessionID),
    clearBySession: async (input) => ({
      cleared: diagnostics.clearBySession((input as { sessionID: string }).sessionID),
    }),
  })
  return teardown
}
