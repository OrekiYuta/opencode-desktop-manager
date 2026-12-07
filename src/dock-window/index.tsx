import { Command, TitlebarItem, type SetupContext } from "@opencode/plugin/gui"
import { DockWindowIpc } from "./ipc"

export const dockWindowMessages = {
  "command.dockWindow": "Dock Window",
  "command.dockWindowDescription": "Move this window to the top-left corner of the primary display",
  "action.dockWindow": "Dock Window",
  "toast.dockWindowFailed": "Could not move this window to the screen corner.",
}

export function setupDockWindow(ctx: SetupContext<{}>) {
  async function dock() {
    try {
      await ctx.main(DockWindowIpc).dock({ signal: ctx.signal })
    } catch {
      ctx.toast.show({ variant: "error", title: ctx.t("toast.dockWindowFailed") })
    }
  }

  if (ctx.desktop?.os !== "windows") return

  ctx.add(TitlebarItem, (): TitlebarItem => ({
    id: "dock-window",
    label: ctx.t("action.dockWindow"),
    title: `opencode-desktop-manager: ${ctx.t("command.dockWindowDescription")}`,
    icon: "arrow-up",
    run: () => void dock(),
  }))

  ctx.add(Command, () => ({
    id: "dock-window",
    title: ctx.t("command.dockWindow"),
    description: ctx.t("command.dockWindowDescription"),
    group: ctx.t("command.group"),
    run: () => void dock(),
  }))
}
