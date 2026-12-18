import type { DialogHub } from "./dialog-hub"
import { sidebarActionKey } from "./sidebar-action"

export interface DialogControls {
  headerClose(): UiNode
  footerClose(): UiNode
}

interface WideDialog {
  id: string
  title: () => string
  closeLabel: () => string
  initialFocus?: string
  close: () => void
  render: (view: View, controls: DialogControls) => UiNode | null
}

/** DialogSpec only accepts fixed presets. Size the two large cards in a full-window slot instead. */
export function addWideDialog(ctx: WindowContext, hub: DialogHub, spec: WideDialog): () => void {
  const ui: UiLibrary = require("@opencode/ui")
  const Dialog = ctx.GetService("Dialog")
  const Layout = ctx.GetService("Layout")
  const prefix = `odm-dialog-${spec.id}`
  const first = `${prefix}-top-close`
  const last = `${prefix}-bottom-close`

  ctx.AddSlot({
    id: prefix,
    at: "window.overlay",
    render(view) {
      // Native prompts (including delete confirmations) keep their own focus and backdrop.
      if (hub.active() !== spec.id || Dialog.AnyOpen()) return null
      const content = spec.render(view, {
        headerClose: () => ui.frame({
          key: `${first}-edge`,
          pin: { right: 16, top: 16 },
          raise: true,
          keys: ["shift+Tab"],
          onKey: view.Handler(() => Layout.Focus(last)),
        }, [ui.iconButton({
          key: first, icon: "close-small", label: spec.closeLabel(), size: "small", onPress: view.Handler(spec.close),
        })]),
        footerClose: () => ui.frame({
          key: `${last}-edge`,
          keys: ["Tab"],
          onKey: view.Handler(() => Layout.Focus(first)),
        }, [ui.button({
          key: last, text: spec.closeLabel(), variant: "neutral", onPress: view.Handler(spec.close),
        })]),
      })
      const close = view.Handler(spec.close)
      return ui.col({ key: `${prefix}-layer`, w: "full", h: "full", center: true }, [
        ui.box({
          key: `${prefix}-backdrop`,
          pin: { top: 0, right: 0, bottom: 0, left: 0 },
          fill: ui.hex("#00000055"),
          onPress: close,
        }),
        ui.frame({
          key: `${prefix}-card`,
          // The runtime supports the dialog role; the 2.6.3 declaration omits it.
          role: "dialog" as Role,
          label: spec.title(),
          w: "90%",
          h: "90%",
          minH: 0,
          radius: 12,
          clip: true,
          fill: "bg-base",
          shadow: "overlay",
          focusReturn: sidebarActionKey(spec.id),
          keys: ["Escape"],
          onKey: close,
          // A press on the card's empty space should not reach the backdrop.
          onPress: () => {},
        }, [content]),
      ])
    },
  })

  return () => {
    if (Dialog.IsOpen("copilot-usage")) Dialog.Close()
    hub.set(spec.id)
    // Request focus by node key. Focusing an unattached editor can prevent the overlay from mounting.
    Layout.Focus(spec.initialFocus ?? first)
  }
}
