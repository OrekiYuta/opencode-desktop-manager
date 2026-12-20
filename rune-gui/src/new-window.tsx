import type { DialogHub } from "./dialog-hub"
import { HANDOFF_TTL, canReceiveHandoff, type WindowHandoff } from "./shared/window-handoff"
import { addSidebarAction } from "./sidebar-action"
import { currentServer } from "./util"

// Press the menu item with the ⇧⌘N shortcut, so a localized title still matches.
const NEW_WINDOW_SCRIPT = `tell application "System Events"
  set procs to application processes whose bundle identifier is "ai.opencode.desktop"
  if procs is {} then error "OpenCode is not running"
  set p to item 1 of procs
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

/**
 * Queue the session in process memory shared by every window, then open a window with the app's
 * native New Window menu item. The new window opens the queued session.
 */
export function setupNewWindow(ctx: WindowContext, hub: DialogHub) {
  const { App, I18n, Process, Servers, Sessions, Store, System, Tabs, Toast } = ctx.services
  if (App.Platform === "web") return
  const handoff = Store.Memory<WindowHandoff | null>("new-window-handoff", null)
  const t = (key: string) => I18n.T(`window.${key}`)
  const shortcut = App.Platform === "macos" ? "⇧⌘N" : "Ctrl+Shift+N"
  let windowStartedAt = System.Now()
  let queued: ToastHandle | undefined
  let sent: string | undefined

  /** Plugins cannot open app windows, so press the app's own File → New Window item, as the legacy GUI did. */
  async function clickNewWindow(): Promise<boolean> {
    if (App.Platform !== "macos") return false
    try {
      const result = await Process.RunAsync({ program: "/usr/bin/osascript", args: ["-e", NEW_WINDOW_SCRIPT], timeout: 10 })
      return result.ok
    } catch {
      return false
    }
  }

  function openInNewWindow(server: string, sessionId: string) {
    const token = System.RandomId()
    queued?.Dismiss()
    sent = token
    handoff.Set({ token, server, sessionId, requestedAt: System.Now(), windowCount: App.HostWindowCount() })
    task.spawn(async () => {
      if (await clickNewWindow()) return
      if (handoff.Get()?.token !== token) return
      queued = Toast.Show({
        title: t("queued"),
        description: I18n.T("window.nativeHint", { shortcut }),
        persistent: true,
        actions: [{ label: I18n.T("common.cancel"), run: () => { if (handoff.Get()?.token === token) handoff.Set(null) } }],
      })
    })
    task.delay(HANDOFF_TTL / 1_000, () => {
      if (handoff.Get()?.token !== token) return
      handoff.Set(null)
      Toast.Info(t("expired"))
    })
  }

  /** A blank window, like the app's File → New Window. */
  function openBlankWindow() {
    task.spawn(async () => {
      if (!(await clickNewWindow())) Toast.Info(I18n.T("window.nativeHint", { shortcut }))
    })
  }

  // A hot reload is not a new window: keep the original start time.
  ctx.BindHotState(() => windowStartedAt, (saved: unknown) => {
    if (typeof saved === "number") windowStartedAt = saved
  })
  handoff.Changed.Connect((request) => {
    if (request?.token === sent || !queued) return
    queued.Dismiss()
    queued = undefined
  })

  function receive(token: string) {
    const request = handoff.Get()
    if (request?.token !== token || System.Now() - request.requestedAt >= HANDOFF_TTL) return
    if (canReceiveHandoff(request, windowStartedAt, App.HostWindowCount(), System.Now())) {
      // Windows share one thread, so consuming the request right after opening the tab claims it.
      if (Tabs.Open({ server: request.server, sessionId: request.sessionId, focus: true })) {
        handoff.Set(null)
        return
      }
    }
    task.delay(0.25, () => receive(token))
  }

  // Only a window that starts while a request is pending may take it; existing windows never do.
  const initial = handoff.Get()
  if (initial) task.delay(0.1, () => {
    if (initial.requestedAt < windowStartedAt) receive(initial.token)
  })

  ctx.AddCommand({
    id: "open-session-in-new-window",
    title: t("session"),
    description: I18n.T("window.nativeHint", { shortcut }),
    keywords: "new window side by side",
    requiresSession: true,
    run: () => {
      const session = Sessions.Routed()
      if (session) openInNewWindow(session.serverId ?? currentServer(Servers), session.id)
    },
  })
  ctx.AddCommand({
    id: "new-window",
    title: t("new"),
    description: t("newDescription"),
    keywords: "new window side by side",
    run: openBlankWindow,
  })
  addSidebarAction(ctx, hub, { id: "new-window", order: 2, icon: "grid-plus", label: () => t("new"), run: openBlankWindow })
  ctx.AddSlot({
    id: "new-window",
    at: "session.header",
    order: 30,
    render(view, props) {
      const { sessionId } = props
      if (!sessionId) return null
      const server = props.server ?? currentServer(Servers)
      const label = t("session")
      return view.Memo("open-session-in-new-window", `${server}:${sessionId}:${label}`, () => (
        <iconButton key="odm-new-window" icon="square-arrow-top-right" label={label} help={label} size="small"
          onPress={view.Handler(() => openInNewWindow(server, sessionId))} />
      ))
    },
  })
}
