import { Plugin } from "@opencode/plugin"
import { setupCopilotFusionServer } from "../../github-copilot-fusion/server/index.js"
import { setupCopilotUsageServer } from "../../github-copilot-usage/server/index.js"
import { setupIcaUsageServer } from "../../ica-usage/server/index.js"
import { setupModelTesterServer } from "../../model-availability-tester/server/index.js"
import { setupProviderProxyServer } from "../../provider-proxy/server/index.js"
import { setupRequestDiagnosticsServer } from "../../request-diagnostics/server/index.js"
import { setupRightPhraseServer } from "../../right-phrase/server/index.js"
import { setupWorkBuddyServer } from "../../workbuddy/server/index.js"

export default Plugin.define({
  id: "opencode-desktop-manager",
  async setup(ctx) {
    await setupCopilotUsageServer(ctx)
    const teardownIcaUsage = await setupIcaUsageServer(ctx)
    const teardownDiagnostics = await setupRequestDiagnosticsServer(ctx)
    const teardownWorkBuddy = await setupWorkBuddyServer(ctx)
    const proxy = await setupProviderProxyServer(ctx)
    const requiresSession = (providerID?: string) => proxy.gate.requiresSession(providerID)
    const teardownRightPhrase = await setupRightPhraseServer(ctx, requiresSession)
    const teardownModelTester = await setupModelTesterServer(ctx, requiresSession)
    const teardownFusion = await setupCopilotFusionServer(ctx, () => proxy.gate.blocksFusionDirect())

    return async () => {
      teardownRightPhrase()
      teardownModelTester()
      await teardownDiagnostics?.()
      await teardownIcaUsage()
      await proxy.teardown()
      await teardownWorkBuddy()
      await teardownFusion()
    }
  },
})
