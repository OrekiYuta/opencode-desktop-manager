/**
 * OpenCode Desktop doesn't let plugins open or move its windows, so on macOS the GUI asks
 * System Events to, as the legacy Electron plugin did through the app's own menu.
 */

const OPENCODE_PROCESS = `set procs to application processes whose bundle identifier is "ai.opencode.desktop"
  if procs is {} then error "OpenCode is not running"
  set p to item 1 of procs`

// Press the menu item with the ⇧⌘N shortcut, so a localized title still matches.
export const NEW_WINDOW_SCRIPT = `tell application "System Events"
  ${OPENCODE_PROCESS}
  repeat with top in menu bar items of menu bar 1 of p
    try
      repeat with m in menu items of menu 1 of top
        try
          if value of attribute "AXMenuItemCmdChar" of m is "N" and value of attribute "AXMenuItemCmdModifiers" of m is 1 then
            click m
            return "ok"
          end if
        end try
      end repeat
    end try
  end repeat
  error "New Window menu item not found"
end tell`

// Move the frontmost window, the one whose button was pressed, to the top-left corner of the main
// display without resizing it. macOS keeps it below the menu bar.
export const DOCK_SCRIPT = `tell application "System Events"
  ${OPENCODE_PROCESS}
  set w to window 1 of p
  if value of attribute "AXFullScreen" of w then
    set value of attribute "AXFullScreen" of w to false
    delay 1
  end if
  set position of w to {0, 0}
  return "ok"
end tell`

/** Runs one of the scripts above; false off macOS or when the user refuses automation. */
export async function runWindowScript(ctx: WindowContext, script: string): Promise<boolean> {
  const { App, Process } = ctx.services
  if (App.Platform !== "macos") return false
  try {
    const result = await Process.RunAsync({ program: "/usr/bin/osascript", args: ["-e", script], timeout: 10 })
    return result.ok
  } catch {
    return false
  }
}
