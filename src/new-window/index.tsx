import { Schema } from "effect"
import { Show, createEffect, createSignal } from "solid-js"
import { Command, Slot, Store, TitlebarItem, type SetupContext, type MountedSession } from "@opencode/plugin/gui"
import { createNewWindowRequest, shouldOpenInNewWindow } from "./handoff"
import { NewWindowIpc } from "./ipc"
import { openNewWindowForPlatform } from "./platform"
import { pressNewWindowShortcut } from "./windows"

export const newWindowMessages = {
  "command.newWindow": "New Window",
  "command.newWindowDescription": "Open another window to use two sessions side by side",
  "toast.newWindowFailed": "Could not open a new window. Use File > New Window instead.",
  "action.openInNewWindow": "Open in new window",
  "action.openInNewWindowHint": "Open this session in a new window",
}

export const newWindowHandoff = Store.global(
  Schema.Struct({
    request: Schema.optional(
      Schema.Struct({
        token: Schema.String,
        server: Schema.String,
        session: Schema.String,
        createdAt: Schema.Number,
      }),
    ),
  }),
  {},
)

export function setupNewWindow(ctx: SetupContext<{ stores: { newWindowHandoff: typeof newWindowHandoff } }>) {
  const [newWindowBusy, setNewWindowBusy] = createSignal(false)
  const [boot] = ctx.storage.memory("window-boot", { initial: { at: Date.now() } })
  const bootedAt = boot.at

  function openNewWindow() {
    return openNewWindowForPlatform(ctx.desktop?.os, () => ctx.main(NewWindowIpc).open({ signal: ctx.signal }), pressNewWindowShortcut)
  }

  function showNewWindowError() {
    ctx.toast.show({ variant: "error", title: ctx.t("toast.newWindowFailed") })
  }

  /**
   * Opens a session in another desktop window. The app can only create a blank window,
   * so this window leaves a short-lived handoff in the app-wide store; the new window
   * sees that it booted after the request and opens the session itself. Existing
   * windows booted earlier ignore the request, so only the new window reacts.
   */
  function openSessionInNewWindow(session: MountedSession) {
    if (session.pending || newWindowBusy()) return
    setNewWindowBusy(true)
    const request = createNewWindowRequest({ server: session.server.id, session: session.id })
    ctx.stores.newWindowHandoff.update((draft) => {
      draft.request = request
    })
    // Let the handoff reach the app's storage before the new window loads it.
    setTimeout(async () => {
      try {
        await openNewWindow()
      } catch {
        ctx.stores.newWindowHandoff.update((draft) => {
          if (draft.request?.token === request.token) delete draft.request
        })
        showNewWindowError()
      } finally {
        setNewWindowBusy(false)
      }
    }, 300)
  }

  createEffect(() => {
    const request = ctx.stores.newWindowHandoff.value.request
    if (!shouldOpenInNewWindow(request, bootedAt)) return
    ctx.stores.newWindowHandoff.update((draft) => {
      delete draft.request
    })
    ctx.tabs.open({ server: request.server, id: request.session }, { focus: true })
  })

  ctx.add(TitlebarItem, (): TitlebarItem => ({
    id: "new-window",
    label: ctx.t("command.newWindow"),
    title: `opencode-desktop-manager: ${ctx.t("command.newWindowDescription")}`,
    icon: "monitor",
    run: () => void openNewWindow().catch(showNewWindowError),
  }))

  ctx.add(Command, () => ({
    id: "open-new-window",
    title: ctx.t("command.newWindow"),
    description: ctx.t("command.newWindowDescription"),
    group: ctx.t("command.group"),
    run: () => void openNewWindow().catch(showNewWindowError),
  }))

  ctx.add(Slot, {
    at: "session.header",
    render: (input) => (
      <div class="odm-session-header-actions">
        <button
          type="button"
          class="odm-favorite-button odm-new-window-button"
          aria-label={ctx.t("action.openInNewWindowHint")}
          title={ctx.t("action.openInNewWindowHint")}
          disabled={input.session.pending || newWindowBusy()}
          onClick={() => openSessionInNewWindow(input.session)}
        >
          <ctx.ui.Icon name="square-arrow-top-right" size="small" />
          <Show when={!input.compact}>
            <span>{ctx.t("action.openInNewWindow")}</span>
          </Show>
        </button>
      </div>
    ),
  })
}
