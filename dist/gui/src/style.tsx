import ui from "@opencode/ui"

/** One accent per feature, plus the status colors that tinted cards share. */
export type Accent = "slate" | "blue" | "pink" | "gold" | "indigo" | "purple" | "orange" | "green" | "success" | "warning" | "danger"

const LIGHT: Record<Accent, string> = {
  slate: "#4D6A6D", blue: "#4A62D8", pink: "#C04D8A", gold: "#A8841F", indigo: "#5B5BD6",
  purple: "#7C5CD6", orange: "#D9693A", green: "#2F9E5B", success: "#2F9E5B", warning: "#C08A1E", danger: "#D14343",
}
const DARK: Record<Accent, string> = {
  slate: "#84A3A6", blue: "#7D90F0", pink: "#E07AB0", gold: "#D6B552", indigo: "#9494F2",
  purple: "#A68CF0", orange: "#F09A74", green: "#4CC27B", success: "#4CC27B", warning: "#E0AC45", danger: "#EF6B6B",
}

interface AccentButton {
  key: string
  text: string
  accent: Accent
  onPress: () => void
  disabled?: boolean
  loading?: boolean
  label?: string
  w?: UiSize
  grow?: number
  mt?: number
  small?: boolean
}

interface StatCard {
  key: string
  accent: Accent
  label: string
  value: string
  icon?: IconName
  unit?: string
  sub?: string
  valueColor?: Color
}

export interface Style {
  /** Changes with the color scheme; include it in memo versions that draw accents. */
  version(): string
  color(accent: Accent): Color
  tint(accent: Accent): Color
  /** A fainter tint for large areas such as a column. */
  faint(accent: Accent): Color
  edge(accent: Accent): Color
  /** A main action tinted in the feature color instead of a solid fill. */
  button(view: View, props: AccentButton): UiNode
  /** A key number on a lightly tinted card with a colored border. */
  stat(props: StatCard): UiNode
  /** A neutral tray that groups tinted cards. */
  tray(key: string, columns: number, children: UiNode[]): UiNode
  /** A thin bar split into colored parts; values are relative. */
  split(key: string, parts: { accent: Accent | "none"; value: number }[]): UiNode
  legend(key: string, items: { accent: Accent | "none"; text: string }[]): UiNode
}

export function createStyle(ctx: WindowContext, changed?: { Fire(): void }): Style {
  // Test fixtures may not provide the theme service; fall back to the light palette.
  const Theme = ctx.GetService("Theme") as ThemeService | undefined
  if (changed) Theme?.Changed.Connect(() => changed.Fire())
  const dark = () => Theme?.IsDark() ?? false
  const base = (accent: Accent) => (dark() ? DARK : LIGHT)[accent]
  const alpha = (accent: Accent, light: string, night: string) => ui.hex(`${base(accent)}${dark() ? night : light}`)

  const style: Style = {
    version: () => (dark() ? "dark" : "light"),
    color: (accent) => ui.hex(base(accent)),
    tint: (accent) => alpha(accent, "12", "1F"),
    faint: (accent) => alpha(accent, "08", "0F"),
    edge: (accent) => alpha(accent, "48", "57"),

    button(view, props) {
      const disabled = !!props.disabled || !!props.loading
      return (
        <row key={props.key} role="button" focusable={!disabled} disabled={disabled} label={props.label ?? props.text}
          w={props.w} grow={props.grow} mt={props.mt} minH={props.small ? 24 : 28} px={props.small ? 9 : 12} gap={6}
          align="center" justify="center" radius={7} opacity={props.disabled ? 0.5 : 1}
          fill={alpha(props.accent, "21", "2B")} border={alpha(props.accent, "73", "80")}
          hover={alpha(props.accent, "33", "3D")} press={alpha(props.accent, "47", "52")}
          cursor={disabled ? "default" : "pointer"} onPress={view.Handler(() => { if (!disabled) props.onPress() })}>
          {props.loading ? <loader size={12} /> : null}
          <text size={props.small ? 12 : 13} weight="semibold" color={style.color(props.accent)} noWrap>{props.text}</text>
        </row>
      )
    },

    stat(props) {
      return (
        <col key={props.key} minW={0} gap={8} px={12} py={10} radius={9} fill={style.tint(props.accent)} border={style.edge(props.accent)}>
          <row key="label" gap={6} align="center" minW={0}>
            {props.icon ? <icon size={14} color={style.color(props.accent)}>{props.icon}</icon> : null}
            <text size={12} weight="semibold" truncate>{props.label}</text>
          </row>
          <row key="value" gap={4} align="end" wrap>
            <text size={20} weight="semibold" lineHeight={24} tabular color={props.valueColor} wrap minW={0}>{props.value}</text>
            {props.unit ? <text size={11} color="text-weak" pb={3}>{props.unit}</text> : null}
          </row>
          {props.sub ? <text key="sub" size={11} color="text-weak" wrap>{props.sub}</text> : null}
        </col>
      )
    },

    tray(key, columns, children) {
      return (
        <box key={key} w="full" cols={Math.max(1, columns)} gap={6} pad={6} radius={11} fill="surface-1" border="border-weak">
          {children}
        </box>
      )
    },

    split(key, parts) {
      const total = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0)
      return (
        <row key={key} w="full" h={6} gap={2} radius={3} fill="surface-3" clip>
          {total > 0 ? parts.filter((part) => part.value > 0).map((part, index) => (
            <box key={`part-${index}`} h={6} w={`${(part.value / total) * 100}%`} radius={3}
              fill={part.accent === "none" ? "text-weaker" : style.color(part.accent)} />
          )) : null}
        </row>
      )
    },

    legend(key, items) {
      return (
        <row key={key} w="full" gap={12} wrap>
          {items.map((item, index) => (
            <row key={`item-${index}`} gap={5} align="center">
              <box w={8} h={8} radius={2} fill={item.accent === "none" ? "text-weaker" : style.color(item.accent)} />
              <text size={11} color="text-weak" tabular>{item.text}</text>
            </row>
          ))}
        </row>
      )
    },
  }
  return style
}
