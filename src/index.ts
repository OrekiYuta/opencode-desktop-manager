import { Plugin } from "@opencode/plugin"
import fusionPlugin from "./github-copilot-fusion/index.js"
import { UsageRpc } from "./github-copilot-usage/rpc.js"
import { UsageService } from "./github-copilot-usage/service.js"
import { DiagnosticsRpc } from "./request-diagnostics/rpc.js"
import { RequestDiagnosticsService } from "./request-diagnostics/service.js"

export default Plugin.define({
  id: fusionPlugin.id,
  async setup(ctx) {
    const usage = new UsageService(ctx.integration)
    await ctx.rpc.register(UsageRpc, {
      get: async (input) => usage.get(input as { refresh: boolean }),
    })

    const diagnostics = new RequestDiagnosticsService(ctx)
    const teardownHooks = await diagnostics.setupHooks()

    await ctx.rpc.register(DiagnosticsRpc, {
      listBySession: async (input) => diagnostics.getBySession((input as { sessionID: string }).sessionID),
      clearBySession: async (input) => ({
        cleared: diagnostics.clearBySession((input as { sessionID: string }).sessionID),
      }),
    })

    const fusionTeardown = await fusionPlugin.setup(ctx)

    return async () => {
      await teardownHooks?.()
      if (typeof fusionTeardown === "function") {
        await fusionTeardown()
      }
    }
  },
})

