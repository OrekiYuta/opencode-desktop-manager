import type { MainContext } from "@opencode/plugin/gui/main"
import { screen } from "electron"
import { DockWindowIpc } from "./ipc"
import { dockWindowTopLeft } from "./position"

export function setupDockWindowMain(ctx: MainContext) {
  ctx.provide(DockWindowIpc, {
    dock: async (_input, caller) => {
      const window = ctx.windows.get(caller.window)
      if (!window || window.isDestroyed()) throw new Error("The requesting window is unavailable")
      await dockWindowTopLeft(window, screen.getPrimaryDisplay().bounds)
    },
  })
}
