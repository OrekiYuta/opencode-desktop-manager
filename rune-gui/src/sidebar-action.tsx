import type { DialogHub } from "./dialog-hub"
import { createStyle, type Accent } from "./style"

export function sidebarActionKey(id: string): string {
  return `odm-action-${id}`
}

interface SidebarAction {
  id: string
  order: number
  icon: string
  /** The feature color of the icon. */
  accent: Accent
  label: () => string
  summary?: () => string | undefined
  /** Hover text; defaults to the label. */
  help?: () => string | undefined
  run: () => void
}

const COLUMNS = 2
const registries = new WeakMap<WindowContext, SidebarAction[]>()

/**
 * The host's titlebar pills only expand on hover or focus. Footer actions can always show their labels.
 * All actions share one footer slot so they can be laid out in a grid.
 */
export function addSidebarAction(ctx: WindowContext, hub: DialogHub, action: SidebarAction): void {
  const existing = registries.get(ctx)
  if (existing) {
    existing.push(action)
    return
  }
  const actions = [action]
  registries.set(ctx, actions)
  // A hot reload keeps memoized nodes whose version is unchanged, along with the old script's handlers.
  const load = ctx.GetService("System").RandomId()
  const theme = ctx.CreateSignal()
  const style = createStyle(ctx, theme)
  ctx.AddSlot({
    id: "odm-actions",
    at: "sidebar.footer",
    order: 10,
    render(view) {
      const items = actions.slice().sort((a, b) => a.order - b.order).map((item) => ({
        item,
        label: item.label(),
        summary: item.summary?.(),
        help: item.help?.(),
        active: hub.active() === item.id,
      }))
      const version = `${style.version()}|${theme.Version()}\n` + items.map(({ item, label, summary, help, active }) => `${item.id}|${label}|${summary ?? ""}|${help ?? ""}|${active}`).join("\n")
      return view.Memo("odm-actions", `${load}\n${version}`, () => (
        <box key="odm-actions" w="full" cols={COLUMNS} gap={4}>
          {items.map(({ item, label, summary, help, active }) => {
            const key = sidebarActionKey(item.id)
            return (
              <row
                key={key}
                role="button"
                label={summary ? `${label}: ${summary}` : label}
                help={help ?? label}
                focusable
                minW={0}
                h={36}
                px={8}
                gap={7}
                align="center"
                radius={7}
                fill={active ? "surface-selected" : "surface-1"}
                hover="surface-hover"
                press="surface-press"
                onPress={view.Handler(item.run)}
              >
                <icon size={15} color={style.color(item.accent)}>
                  {item.icon}
                </icon>
                <col grow={1} minW={0} shrink gap={0}>
                  <text size={12} weight="medium" lineHeight={15} truncate>
                    {label}
                  </text>
                  {summary ? (
                    <text size={11} color="text-weak" lineHeight={14} tabular truncate>
                      {summary}
                    </text>
                  ) : null}
                </col>
              </row>
            )
          })}
        </box>
      ))
    },
  })
}
