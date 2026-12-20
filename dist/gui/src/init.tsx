import plugin from "@opencode/plugin"
import { createDialogHub } from "./dialog-hub"
import { setupCopilotUsage } from "./copilot-usage"
import { setupDockWindow } from "./dock-window"
import { setupIcaUsage } from "./ica-usage"
import { setupModelTester } from "./model-tester"
import { setupNewWindow } from "./new-window"
import { setupProviderProxy } from "./provider-proxy"
import { setupRequestDiagnostics } from "./request-diagnostics"
import { setupRightPhrase } from "./right-phrase"
import { setupSessionManager } from "./session-manager"
import { setupWorkBuddy } from "./workbuddy"

export default plugin.defineWindow((ctx) => {
  const hub = createDialogHub(ctx)
  setupSessionManager(ctx, hub)
  setupCopilotUsage(ctx, hub)
  setupWorkBuddy(ctx, hub)
  setupProviderProxy(ctx, hub)
  setupRequestDiagnostics(ctx)
  setupRightPhrase(ctx, hub)
  setupModelTester(ctx, hub)
  setupIcaUsage(ctx, hub)
  setupNewWindow(ctx, hub)
  setupDockWindow(ctx, hub)
})
