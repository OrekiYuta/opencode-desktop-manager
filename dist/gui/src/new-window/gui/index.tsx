import type { DialogHub } from "../../shared/gui/dialog-hub"
import { HANDOFF_TTL, canReceiveHandoff, type WindowHandoff } from "./handoff"
import { shortcutLabel } from "./keybind"
import { newWindowKeybind, openNativeWindow } from "./open-window"
import { addSidebarAction } from "../../shared/gui/sidebar-action"
import { currentServer } from "../../shared/gui/util"

/**
 * Queue the session in process memory shared by every window, then open a window with the app's
 * New Window command. The new window opens the queued session.
 */
export function setupNewWindow(ctx: WindowContext, hub: DialogHub) {
  const { App, I18n, Servers, Sessions, Store, System, Tabs, Toast } = ctx.services
  if (App.Platform === "web") return
  const handoff = Store.Memory<WindowHandoff | null>("new-window-handoff", null)
  const t = (key: string) => I18n.T(`window.${key}`)
  const shortcut = () => shortcutLabel(newWindowKeybind(ctx), App.Platform)
  const load = System.RandomId()
  let windowStartedAt = System.Now()
  let queued: ToastHandle | undefined
  let sent: string | undefined

  function openInNewWindow(server: string, sessionId: string) {
    const token = System.RandomId()
    queued?.Dismiss()
    sent = token
    handoff.Set({ token, server, sessionId, requestedAt: System.Now(), windowCount: App.HostWindowCount() })
    task.spawn(async () => {
      if (await openNativeWindow(ctx)) return
      if (handoff.Get()?.token !== token) return
      queued = Toast.Show({
        title: t("queued"),
        description: I18n.T("window.nativeHint", { shortcut: shortcut() }),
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
      if (!(await openNativeWindow(ctx))) Toast.Info(I18n.T("window.nativeHint", { shortcut: shortcut() }))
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
    description: I18n.T("window.nativeHint", { shortcut: shortcut() }),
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
  addSidebarAction(ctx, hub, { id: "new-window", order: 2, icon: "grid-plus", accent: "slate", label: () => t("new"), run: openBlankWindow })
  ctx.AddSlot({
    id: "new-window",
    at: "session.header",
    order: 10,
    render(view, props) {
      const { sessionId } = props
      if (!sessionId) return null
      const server = props.server ?? currentServer(Servers)
      const label = t("new")
      const hint = t("session")
      return view.Memo("open-session-in-new-window", `${load}|${server}|${sessionId}|${props.compact ?? false}|${label}|${hint}`, () => (
        <row
          key="odm-new-window"
          role="button"
          label={hint}
          help={hint}
          minH={28}
          align="center"
          gap={6}
          px={8}
          radius={6}
          fill="bg-base"
          border="border-base"
          hover="surface-hover"
          press="surface-press"
          focusable
          onPress={view.Handler(() => openInNewWindow(server, sessionId))}
        >
          <icon size={16} color="icon-base">
            square-arrow-top-right
          </icon>
          {props.compact ? null : (
            <text size={12} weight="medium" noWrap>
              {label}
            </text>
          )}
        </row>
      ))
    },
  })
}
