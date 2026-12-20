import { Plugin } from "@opencode/plugin"
import fusionPlugin, { createFusionPlugin } from "./github-copilot-fusion/index.js"
import { UsageRpc } from "./github-copilot-usage/rpc.js"
import { UsageService } from "./github-copilot-usage/service.js"
import { DiagnosticsRpc } from "./request-diagnostics/rpc.js"
import { RequestDiagnosticsService } from "./request-diagnostics/service.js"
import { WorkBuddyRpc } from "./workbuddy/rpc.js"
import { WorkBuddyService } from "./workbuddy/service.js"
import { setupWorkBuddyAuth } from "./workbuddy/auth.js"
import { setupWorkBuddyProviders } from "./workbuddy/provider.js"
import { ProviderProxyRpc } from "./provider-proxy/rpc.js"
import { ProviderProxyService } from "./provider-proxy/service.js"
import { IcaUsageRpc } from "./ica-usage/rpc.js"
import { IcaUsageService, parseIcaUsageOptions } from "./ica-usage/service.js"
import { setupRightPhraseRpc } from "./right-phrase/rpc.js"
import { setupModelTesterRpc } from "./model-availability-tester/rpc.js"

export default Plugin.define({
  id: fusionPlugin.id,
  async setup(ctx) {
    const usage = new UsageService(ctx.integration)
    await ctx.rpc.register(UsageRpc, {
      get: async (input) => usage.get(input as { refresh: boolean }),
    })

    const icaUsage = new IcaUsageService(ctx, parseIcaUsageOptions(ctx.options))
    const teardownIcaUsage = await icaUsage.setup()
    await ctx.rpc.register(IcaUsageRpc, {
      get: async (input) => icaUsage.get(input as { mode: "cached" | "open" | "refresh" }),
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
    const providerProxy = new ProviderProxyService(ctx)
    const teardownProviderProxy = await providerProxy.setup()
    await ctx.rpc.register(ProviderProxyRpc, {
      getState: async () => providerProxy.getState(),
      configure: async (input) => providerProxy.configure(input as { proxyUrl: string; selectedProviders: string[] }),
      reset: async (input) => providerProxy.reset(input as { confirm: true }),
      testConnection: async (input) => providerProxy.testConnection(input as { providerID: string }),
      testModels: async (input) => providerProxy.testModels(input as { providerID: string; modelIDs: string[] }),
      checkHealth: async () => providerProxy.checkHealth(),
    })
    const workbuddy = new WorkBuddyService(ctx)
    await ctx.rpc.register(WorkBuddyRpc, {
      get: async (input) => workbuddy.get(input as { refresh?: boolean }),
      checkinAll: async () => workbuddy.checkinAll(),
    })
    const requiresSession = (providerID?: string) => providerProxy.requiresSession(providerID)
    const teardownRightPhrase = await setupRightPhraseRpc(ctx, requiresSession)
    const teardownModelTester = await setupModelTesterRpc(ctx, requiresSession)

    const fusionTeardown = await createFusionPlugin(() => providerProxy.blocksFusionDirect()).setup(ctx)

    return async () => {
      teardownRightPhrase()
      teardownModelTester()
      await teardownHooks?.()
      await teardownIcaUsage()
      await teardownProviderProxy()
      await teardownProviders?.()
      await teardownAuth?.()
      if (typeof fusionTeardown === "function") {
        await fusionTeardown()
      }
    }
  },
})
