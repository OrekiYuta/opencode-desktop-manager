/** The app's own File → New Window command and its default keybind. */
export const NEW_WINDOW_COMMAND = "window.new"
export const DEFAULT_KEYBIND = "ctrl+shift+n"

/** A keybind such as `mod+shift+n` as SendKeys writes it (`^+n`), or null when it can't be sent. */
export function toSendKeys(keybind: string): string | null {
  const parts = keybind.toLowerCase().split("+").map((part) => part.trim())
  const key = parts.pop()
  if (!key || !/^[a-z0-9]$/.test(key)) return null
  let out = ""
  for (const part of parts) {
    if (part === "ctrl" || part === "control" || part === "mod") out += "^"
    else if (part === "shift") out += "+"
    else if (part === "alt") out += "%"
    else return null
  }
  return out + key
}

/** The keybind shown in hints, as the platform writes it. */
export function shortcutLabel(keybind: string | null, platform: string): string {
  const parts = (keybind || DEFAULT_KEYBIND).split("+").map((part) => part.trim().toLowerCase())
  if (platform === "macos") {
    const symbols: Record<string, string> = { mod: "⌘", cmd: "⌘", ctrl: "⌃", control: "⌃", shift: "⇧", alt: "⌥" }
    return parts.map((part) => symbols[part] ?? part.toUpperCase()).join("")
  }
  const names: Record<string, string> = { mod: "Ctrl", ctrl: "Ctrl", control: "Ctrl", shift: "Shift", alt: "Alt" }
  return parts.map((part) => names[part] ?? part.toUpperCase()).join("+")
}

/** Presses the keys in the foreground window, but only when it belongs to OpenCode. */
export function windowsKeysScript(keys: string): string {
  return `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace OdmNewWindow -Name Win32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
'@
$api = [OdmNewWindow.Win32]
$owner = [uint32]0
[void]$api::GetWindowThreadProcessId($api::GetForegroundWindow(), [ref]$owner)
if ((Get-Process -Id $owner).ProcessName -notmatch '^opencode') { throw 'OpenCode is not the foreground window' }
[System.Windows.Forms.SendKeys]::SendWait('${keys.replace(/'/g, "''")}')
'ok'`
}
