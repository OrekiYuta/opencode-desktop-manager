import type { DialogHub } from "./dialog-hub"
import { addSidebarAction } from "./sidebar-action"

// Move the frontmost OpenCode window, the one whose button was pressed, to the top-left corner of
// the main display without resizing it. macOS keeps it below the menu bar.
const DOCK_SCRIPT = `tell application "System Events"
  set procs to application processes whose bundle identifier is "ai.opencode.desktop"
  if procs is {} then error "OpenCode is not running"
  set w to window 1 of item 1 of procs
  if value of attribute "AXFullScreen" of w then
    set value of attribute "AXFullScreen" of w to false
    delay 1
  end if
  set position of w to {0, 0}
  return "ok"
end tell`

/** Plugins cannot move app windows, so ask System Events to, as the legacy GUI did with Electron. */
export function setupDockWindow(ctx: WindowContext, hub: DialogHub) {
  const { App, I18n, Process, Toast } = ctx.services
  if (App.Platform !== "macos") return
  const t = (key: string) => I18n.T(`dock.${key}`)

  function dock() {
    task.spawn(async () => {
      try {
        const result = await Process.RunAsync({ program: "/usr/bin/osascript", args: ["-e", DOCK_SCRIPT], timeout: 10 })
        if (result.ok) return
      } catch {
        // Reported below.
      }
      Toast.Error(t("failed"))
    })
  }

  ctx.AddCommand({ id: "dock-window", title: t("title"), description: t("description"), keywords: "move corner top left", run: dock })
  addSidebarAction(ctx, hub, { id: "dock-window", order: 1, icon: "arrow-up", label: () => t("title"), run: dock })
}
