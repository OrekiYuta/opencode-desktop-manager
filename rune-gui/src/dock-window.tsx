import type { DialogHub } from "./dialog-hub"
import { DOCK_SCRIPT, runWindowScript } from "./macos-window"
import { addSidebarAction } from "./sidebar-action"
import { DOCK_SCRIPT as WINDOWS_DOCK_SCRIPT, runWindowsScript } from "./windows-window"

/** Moves the window to the top-left corner of the main display, as the legacy plugin did (macOS and Windows). */
export function setupDockWindow(ctx: WindowContext, hub: DialogHub) {
  const { App, I18n, Toast } = ctx.services
  if (App.Platform !== "macos" && App.Platform !== "windows") return
  const t = (key: string) => I18n.T(`dock.${key}`)

  function dock() {
    task.spawn(async () => {
      const ok = App.Platform === "windows"
        ? await runWindowsScript(ctx, WINDOWS_DOCK_SCRIPT)
        : await runWindowScript(ctx, DOCK_SCRIPT)
      if (!ok) Toast.Error(t("failed"))
    })
  }

  ctx.AddCommand({ id: "dock-window", title: t("title"), description: t("description"), keywords: "move corner top left", run: dock })
  addSidebarAction(ctx, hub, { id: "dock-window", order: 1, icon: "arrow-up", accent: "slate", label: () => t("title"), run: dock })
}
