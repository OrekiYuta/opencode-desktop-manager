import type { DialogHub } from "./dialog-hub"

export function sidebarActionKey(id: string): string {
  return `odm-action-${id}`
}

interface SidebarAction {
  id: string
  order: number
  icon: string
  label: () => string
  summary?: () => string | undefined
  run: () => void
}

/** The host's titlebar pills only expand on hover or focus. Footer actions can always show their labels. */
export function addSidebarAction(ctx: WindowContext, hub: DialogHub, action: SidebarAction): void {
  const key = sidebarActionKey(action.id)
  // A hot reload keeps memoized nodes whose version is unchanged, along with the old script's handlers.
  const load = ctx.GetService("System").RandomId()
  ctx.AddSlot({
    id: key,
    at: "sidebar.footer",
    order: action.order,
    render(view) {
      const label = action.label()
      const summary = action.summary?.()
      const active = hub.active() === action.id
      return view.Memo(key, `${load}|${label}|${summary ?? ""}|${active}`, () => (
        <row
          key={key}
          role="button"
          label={summary ? `${label}: ${summary}` : label}
          focusable
          w="full"
          minH={30}
          px={10}
          py={5}
          gap={8}
          align="center"
          radius={7}
          fill={active ? "surface-selected" : "surface-1"}
          hover="surface-hover"
          press="surface-press"
          onPress={view.Handler(action.run)}
        >
          <icon size={16} color="icon-base">
            {action.icon}
          </icon>
          <col grow={1} minW={0} shrink gap={1}>
            <text size={12} weight="medium" wrap>
              {label}
            </text>
            {summary ? (
              <text size={11} color="text-weak" tabular wrap>
                {summary}
              </text>
            ) : null}
          </col>
        </row>
      ))
    },
  })
}
