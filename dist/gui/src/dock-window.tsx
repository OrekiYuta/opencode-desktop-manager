import type { DialogHub } from "./dialog-hub"
import { DOCK_SCRIPT, runWindowScript } from "./macos-window"
import { addSidebarAction } from "./sidebar-action"

/** Moves the window to the top-left corner of the main display, as the legacy plugin did (macOS only). */
export function setupDockWindow(ctx: WindowContext, hub: DialogHub) {
  const { App, I18n, Toast } = ctx.services
  if (App.Platform !== "macos") return
  const t = (key: string) => I18n.T(`dock.${key}`)

  function dock() {
    task.spawn(async () => {
      if (!(await runWindowScript(ctx, DOCK_SCRIPT))) Toast.Error(t("failed"))
    })
  }

  ctx.AddCommand({ id: "dock-window", title: t("title"), description: t("description"), keywords: "move corner top left", run: dock })
  addSidebarAction(ctx, hub, { id: "dock-window", order: 1, icon: "arrow-up", label: () => t("title"), run: dock })
}
