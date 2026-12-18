import { createDialogHub } from "./dialog-hub"
import { setupCopilotUsage } from "./copilot-usage"
import { setupSessionManager } from "./session-manager"
import { setupWorkBuddy } from "./workbuddy"

const plugin: PluginLibrary = require("@opencode/plugin")

module.exports = plugin.defineWindow((ctx: WindowContext) => {
  const hub = createDialogHub(ctx)
  setupSessionManager(ctx, hub)
  setupCopilotUsage(ctx, hub)
  setupWorkBuddy(ctx, hub)
})
