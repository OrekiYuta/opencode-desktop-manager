import ui from "@opencode/ui"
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
        headerClose: () => (
          <frame
            key={`${first}-edge`}
            pin={{ right: 16, top: 16 }}
            raise
            keys={["shift+Tab"]}
            onKey={view.Handler(() => Layout.Focus(last))}
          >
            <iconButton
              key={first}
              icon="close-small"
              label={spec.closeLabel()}
              size="small"
              onPress={view.Handler(spec.close)}
            />
          </frame>
        ),
        footerClose: () => (
          <frame key={`${last}-edge`} keys={["Tab"]} onKey={view.Handler(() => Layout.Focus(first))}>
            <button
              key={last}
              text={spec.closeLabel()}
              variant="neutral"
              onPress={view.Handler(spec.close)}
            />
          </frame>
        ),
      })
      const close = view.Handler(spec.close)
      return (
        <col key={`${prefix}-layer`} w="full" h="full" center>
          <box
            key={`${prefix}-backdrop`}
            pin={{ top: 0, right: 0, bottom: 0, left: 0 }}
            fill={ui.hex("#00000055")}
            onPress={close}
          />
          <frame
            key={`${prefix}-card`}
            role={"dialog" as Role}
            label={spec.title()}
            w="90%"
            h="90%"
            minH={0}
            radius={12}
            clip
            fill="bg-base"
            shadow="overlay"
            focusReturn={sidebarActionKey(spec.id)}
            keys={["Escape"]}
            onKey={close}
            onPress={() => {}}
          >
            {content}
          </frame>
        </col>
      )
    },
  })

  return () => {
    const active = hub.active()
    if (active && Dialog.IsOpen(active)) Dialog.Close()
    hub.set(spec.id)
    // Request focus by node key. Focusing an unattached editor can prevent the overlay from mounting.
    Layout.Focus(spec.initialFocus ?? first)
  }
}
