import type { MainContext } from "@opencode/plugin/gui/main"
import { Menu } from "electron"
import { NewWindowIpc } from "./ipc"
import { openNativeNewWindow } from "./macos"

export function setupNewWindowMain(ctx: MainContext) {
  ctx.provide(NewWindowIpc, {
    open: (_input, caller) => {
      const window = ctx.windows.get(caller.window)
      if (!window || window.isDestroyed()) throw new Error("The requesting window is unavailable")
      openNativeNewWindow(Menu.getApplicationMenu(), window)
    },
  })
}
