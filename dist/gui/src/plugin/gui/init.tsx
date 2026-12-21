import plugin from "@opencode/plugin"
import { createDialogHub } from "../../shared/gui/dialog-hub"
import { setupCopilotUsage } from "../../github-copilot-usage/gui/index"
import { setupDockWindow } from "../../dock-window/gui/index"
import { setupIcaUsage } from "../../ica-usage/gui/index"
import { setupModelTester } from "../../model-availability-tester/gui/index"
import { setupNewWindow } from "../../new-window/gui/index"
import { setupProviderProxy } from "../../provider-proxy/gui/index"
import { setupRequestDiagnostics } from "../../request-diagnostics/gui/index"
import { setupRightPhrase } from "../../right-phrase/gui/index"
import { setupSessionManager } from "../../session-manager/gui/index"
import { setupWorkBuddy } from "../../workbuddy/gui/index"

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
