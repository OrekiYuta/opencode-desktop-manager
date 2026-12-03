import { Plugin } from "@opencode/plugin"
import fusionPlugin from "./github-copilot-fusion/index.js"
import { UsageRpc } from "./github-copilot-usage/rpc.js"
import { UsageService } from "./github-copilot-usage/service.js"
import { DiagnosticsRpc } from "./request-diagnostics/rpc.js"
import { RequestDiagnosticsService } from "./request-diagnostics/service.js"
import { WorkBuddyRpc } from "./workbuddy/rpc.js"
import { WorkBuddyService } from "./workbuddy/service.js"
import { setupWorkBuddyAuth } from "./workbuddy/auth.js"
import { setupWorkBuddyProviders } from "./workbuddy/provider.js"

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

    const teardownAuth = await setupWorkBuddyAuth(ctx)
    const teardownProviders = await setupWorkBuddyProviders(ctx)
    const workbuddy = new WorkBuddyService(ctx)
    await ctx.rpc.register(WorkBuddyRpc, {
      get: async (input) => workbuddy.get(input as { refresh?: boolean }),
      checkinAll: async () => workbuddy.checkinAll(),
    })

    const fusionTeardown = await fusionPlugin.setup(ctx)

    return async () => {
      await teardownHooks?.()
      await teardownProviders?.()
      await teardownAuth?.()
      if (typeof fusionTeardown === "function") {
        await fusionTeardown()
      }
    }
  },
})
