import type { BrowserWindow, Menu, MenuItem } from "electron"

/** The built-in macOS File menu item has an accelerator but no stable id.
 * Check its neighboring built-in actions and refuse ambiguous matches. */
export function openNativeNewWindow(menu: Menu | null, window: BrowserWindow) {
  const matches: MenuItem[] = []
  for (const top of menu?.items ?? []) {
    const items = top.submenu?.items ?? []
    if (!items.some((item) => item.accelerator === "Cmd+N")) continue
    if (!items.some((item) => item.accelerator === "Shift+Cmd+W" && item.role === "close")) continue
    matches.push(...items.filter((item) => item.accelerator === "Cmd+Shift+N"))
  }
  const item = matches[0]
  if (matches.length !== 1 || !item.enabled || !item.visible || item.role || typeof item.click !== "function") {
    throw new Error("OpenCode's native New Window action is unavailable or ambiguous")
  }
  item.click({}, window, window.webContents)
}
