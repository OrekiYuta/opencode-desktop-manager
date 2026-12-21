import type { Plugin } from "@opencode/plugin"
import { UsageRpc } from "./rpc.js"
import { UsageService } from "./service.js"

export async function setupCopilotUsageServer(ctx: Plugin.Context) {
  const usage = new UsageService(ctx.integration)
  await ctx.rpc.register(UsageRpc, {
    get: async (input) => usage.get(input as { refresh: boolean }),
  })
}
