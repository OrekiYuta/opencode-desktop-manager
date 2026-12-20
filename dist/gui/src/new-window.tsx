import { HANDOFF_TTL, canReceiveHandoff, type WindowHandoff } from "./shared/window-handoff"
import { currentServer } from "./util"

/**
 * Desktop does not let plugins open windows. Queue the session in process memory shared by every
 * window instead; the next window the user opens with the native New Window command opens it.
 */
export function setupNewWindow(ctx: WindowContext) {
  const { App, I18n, Servers, Sessions, Store, System, Tabs, Toast } = ctx.services
  if (App.Platform === "web") return
  const handoff = Store.Memory<WindowHandoff | null>("new-window-handoff", null)
  const t = (key: string) => I18n.T(`window.${key}`)
  const shortcut = App.Platform === "macos" ? "⇧⌘N" : "Ctrl+Shift+N"
  let windowStartedAt = System.Now()
  let queued: ToastHandle | undefined
  let sent: string | undefined

  function openInNewWindow(server: string, sessionId: string) {
    const token = System.RandomId()
    queued?.Dismiss()
    sent = token
    handoff.Set({ token, server, sessionId, requestedAt: System.Now(), windowCount: App.HostWindowCount() })
    queued = Toast.Show({
      title: t("queued"),
      description: I18n.T("window.nativeHint", { shortcut }),
      persistent: true,
      actions: [{ label: I18n.T("common.cancel"), run: () => { if (handoff.Get()?.token === token) handoff.Set(null) } }],
    })
    task.delay(HANDOFF_TTL / 1_000, () => {
      if (handoff.Get()?.token !== token) return
      handoff.Set(null)
      Toast.Info(t("expired"))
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
