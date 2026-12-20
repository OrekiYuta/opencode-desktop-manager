/**
 * OpenCode Desktop doesn't let plugins move its windows, so on Windows the GUI asks the Win32 API
 * to through PowerShell, as the macOS side asks System Events.
 */
import { encodePowerShell } from "./shared/powershell"

// Move the foreground window, the one whose button was pressed, to the top-left corner of the
// primary display's work area without resizing it. A maximized window is restored first. The
// window's invisible resize borders are left off screen so its visible frame meets the corner.
export const DOCK_SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -Namespace OdmDock -Name Win32 -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
[DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int command);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
[DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint action, uint param, out RECT rect, uint flags);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
[DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hWnd, int attribute, out RECT rect, int size);
'@
$api = [OdmDock.Win32]
[void]$api::SetProcessDPIAware()
$window = $api::GetForegroundWindow()
$owner = [uint32]0
[void]$api::GetWindowThreadProcessId($window, [ref]$owner)
if ((Get-Process -Id $owner).ProcessName -notmatch '^opencode') { throw 'OpenCode is not the foreground window' }
if ($api::IsZoomed($window)) {
  [void]$api::ShowWindow($window, 9)
  Start-Sleep -Milliseconds 300
}
$outer = New-Object OdmDock.Win32+RECT
[void]$api::GetWindowRect($window, [ref]$outer)
$frame = New-Object OdmDock.Win32+RECT
if ($api::DwmGetWindowAttribute($window, 9, [ref]$frame, 16) -ne 0) { $frame = $outer }
$work = New-Object OdmDock.Win32+RECT
[void]$api::SystemParametersInfo(0x30, 0, [ref]$work, 0)
$x = $work.Left - ($frame.Left - $outer.Left)
$y = $work.Top - ($frame.Top - $outer.Top)
# SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE
if (-not $api::SetWindowPos($window, [IntPtr]::Zero, $x, $y, 0, 0, 0x15)) { throw 'SetWindowPos failed' }
'ok'`

/** Runs a PowerShell script; false off Windows or when it fails. */
export async function runWindowsScript(ctx: WindowContext, script: string): Promise<boolean> {
  const { App, Process } = ctx.services
  if (App.Platform !== "windows") return false
  try {
    const result = await Process.RunAsync({
      program: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodePowerShell(script)],
      timeout: 15,
    })
    return result.ok && result.stdout.trim() === "ok"
  } catch {
    return false
  }
}
