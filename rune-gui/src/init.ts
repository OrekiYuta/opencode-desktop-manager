import { createDialogHub } from "./dialog-hub"
import { setupCopilotUsage } from "./copilot-usage"
import { setupSessionManager } from "./session-manager"
import { setupWorkBuddy } from "./workbuddy"

const plugin: PluginLibrary = require("@opencode/plugin")

module.exports = plugin.defineWindow((ctx: WindowContext) => {
  const hub = createDialogHub(ctx)
  // Registration order is titlebar order: session manager, Copilot usage, WorkBuddy usage.
  setupSessionManager(ctx, hub)
  setupCopilotUsage(ctx, hub)
  setupWorkBuddy(ctx, hub)
})
