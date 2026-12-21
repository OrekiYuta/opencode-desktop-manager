import { DEFAULT_KEYBIND, NEW_WINDOW_COMMAND, toSendKeys, windowsKeysScript } from "./keybind"
import { NEW_WINDOW_SCRIPT, runWindowScript } from "../../shared/gui/native-window/macos"
import { runWindowsScript } from "../../shared/gui/native-window/windows"

/** The app's keybind for File → New Window, or null when it has none. */
export function newWindowKeybind(ctx: WindowContext): string | null {
  try {
    return ctx.services.Commands.Keybind(NEW_WINDOW_COMMAND)
  } catch {
    return null
  }
}

/**
 * Opens a window as File → New Window does: through the app's command, or the platform's own way
 * of choosing it when the app refuses the command. True once another main window is open.
 */
export async function openNativeWindow(ctx: WindowContext): Promise<boolean> {
  const { App, Commands } = ctx.services
  const before = App.HostWindowCount()
  const opened = () => waitFor(() => App.HostWindowCount() > before)
  let ran = false
  try {
    ran = Commands.Run(NEW_WINDOW_COMMAND)
  } catch {
    ran = false
  }
  if (ran) return opened()
  if (App.Platform === "macos") return (await runWindowScript(ctx, NEW_WINDOW_SCRIPT)) && (await opened())
  if (App.Platform === "windows") {
    const keys = toSendKeys(newWindowKeybind(ctx) ?? DEFAULT_KEYBIND) ?? toSendKeys(DEFAULT_KEYBIND)!
    return (await runWindowsScript(ctx, windowsKeysScript(keys))) && (await opened())
  }
  return false
}

async function waitFor(check: () => boolean, seconds = 4): Promise<boolean> {
  for (let waited = 0; waited < seconds; waited += await task.wait(0.25)) {
    if (check()) return true
  }
  return check()
}
