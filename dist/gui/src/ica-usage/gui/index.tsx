import type { IcaProviderUsage, IcaUsageMode, IcaUsageResult } from "../server/rpc"
import type { DialogHub } from "../../shared/gui/dialog-hub"
import { addSidebarAction, sidebarActionKey } from "../../shared/gui/sidebar-action"
import { createStyle } from "../../shared/gui/style"
import {
  dateFormatter, displayedSpend, formatCredits, formatLocalDate, isApproximateWeek, numberFormatter, statusKey, usageSummary, usedPercent,
} from "./view"
import { unwrapResponse } from "../../shared/gui/util"

const ID = "ica-usage"
const POLL_SECONDS = 60

export function setupIcaUsage(ctx: WindowContext, hub: DialogHub): void {
  const { Dialog, I18n, Server } = ctx.services
  const changed = ctx.CreateSignal()
  const style = createStyle(ctx, changed)
  const t = (key: string, args?: Record<string, string | number>) => I18n.T(`icaUsage.${key}`, args)
  const number = numberFormatter(I18n)
  const date = dateFormatter(I18n)
  I18n.Changed.Connect(() => changed.Fire())

  let result: IcaUsageResult | undefined
  let loading = false
  let failed = false
  let polling = false

  function accept(next: IcaUsageResult | undefined): boolean {
    if (!next || !Array.isArray(next.providers)) return false
    // A slower background read must not replace a newer refresh.
    if (!result || next.fetchedAt >= result.fetchedAt) result = next
    return true
  }

  async function fetchUsage(mode: IcaUsageMode): Promise<IcaUsageResult | undefined> {
    const response = await Server.RpcAsync(ID, "get", { mode })
    return response.ok ? unwrapResponse(response) as IcaUsageResult | undefined : undefined
  }

  // Reads the server cache only; it sends no gateway request once a value is known.
  async function poll(): Promise<void> {
    if (polling) return
    polling = true
    try {
      if (accept(await fetchUsage("cached"))) changed.Fire()
    } catch {
      // A background read stays silent; the dialog reports its own failures.
    } finally {
      polling = false
    }
  }

  async function load(mode: IcaUsageMode): Promise<void> {
    if (loading) return
    loading = true
    failed = false
    changed.Fire()
    try {
      if (!accept(await fetchUsage(mode))) failed = true
    } catch {
      // Error text may carry request details; show a generic message only.
      failed = true
    } finally {
      loading = false
      changed.Fire()
    }
  }

  const timer = setInterval(() => task.spawn(poll), POLL_SECONDS * 1000)
  ctx.Disposing.Connect(() => clearInterval(timer))
  task.spawn(poll)

  function open(): void {
    if (Dialog.IsOpen(ID)) return
    failed = false
    hub.set(ID)
    Dialog.Open(ID)
    task.spawn(() => load("open"))
  }

  function dismiss(): void {
    failed = false
    if (hub.active() === ID) hub.set(null)
  }

  function close(): void {
    Dialog.Close()
    dismiss()
  }

  function muted(key: string, text: string): UiNode {
    return <text key={key} size={12} color="text-weak" wrap>{text}</text>
  }

  function detail(key: string, label: string, value: string): UiNode {
    return (
      <row key={key} w="full" justify="between" align="start" gap={8}>
        <text size={12} color="text-weak" noWrap>{label}</text>
        <text size={12} tabular shrink minW={0} textAlign="end" wrap>{value}</text>
      </row>
    )
  }

  function providerColumn(usage: IcaProviderUsage): UiNode {
    const credits = (value: number | null | undefined) => formatCredits(value, number) ?? t("unavailable")
    const when = (value: number | null | undefined) => formatLocalDate(value, date) ?? t("unavailable")
    const percent = usedPercent(usage)
    const weekKnown = usage.week.used !== null
    const heroLabel = weekKnown ? t("thisWeek") : t("keyTotal")
    const status = statusKey(usage.status)
    const retry = usage.retryAfter ? t("retryAfter", { date: when(usage.retryAfter) }) : ""
    const basis = usage.week.basis === "unknown" ? t("basis.unknown")
      : usage.week.basis === "reset" ? t("basis.reset")
      : t("basis.carried", { date: when(usage.week.baselineAt) })
    const updated = usage.observedAt === null ? t("never")
      : `${when(usage.observedAt)} · ${usage.observedVia === "request" ? t("via.request") : t("via.probe")}`
    const spend = displayedSpend(usage)

    return (
      <col key={`provider-${usage.providerID}`} role="group" label={usage.name} grow={1} w="30%" minW={220}
        gap={14} pad={14} radius={10} border="border-weak">
        <col key="head" w="full" gap={2}>
          <row key="name" gap={7} align="center">
            <icon size={15} color={style.color("indigo")}>status</icon>
            <text size={14} weight="semibold" wrap>{usage.name}</text>
          </row>
          {muted("host", `${usage.instance} · ${usage.host}`)}
        </col>
        {status || usage.stale || usage.notice ? (
          <col key="status" role="status" w="full" gap={4} pad={10} radius={8} fill={style.tint(status ? "danger" : "warning")} border={style.edge(status ? "danger" : "warning")}>
            {status ? <text key="error" size={12} color="status-danger-strong" wrap>{[I18n.T(status), retry].filter(Boolean).join(" ")}</text> : null}
            {usage.stale ? muted("stale", t("stale")) : null}
            {usage.notice === "probe_model_billed" ? muted("billed", t("notice.billed")) : null}
          </col>
        ) : null}
        <col key="hero" w="full" gap={6} px={12} py={10} radius={9} fill={style.tint("indigo")} border={style.edge("indigo")}>
          <row key="hero-head" w="full" justify="between" gap={8}>
            <text size={12} color="text-weak">{heroLabel}</text>
            {percent !== undefined ? <text size={12} color="text-weak" tabular>{`${formatCredits(percent, number, 1)}%`}</text> : null}
          </row>
          <row key="number" w="full" align="end" gap={4} wrap>
            <text size={28} weight="semibold" lineHeight={32} tabular wrap>
              {`${isApproximateWeek(usage) ? "≈" : ""}${credits(spend)}`}
            </text>
            {usage.weeklyLimit !== null ? <text size={13} color="text-weak" tabular>{`/ ${credits(usage.weeklyLimit)}`}</text> : null}
          </row>
          {percent !== undefined ? (
            <progressBar key="bar" w="full" label={heroLabel} max={usage.weeklyLimit ?? 0}
              value={Math.max(0, Math.min(spend ?? 0, usage.weeklyLimit ?? 0))}
              tone={percent >= 100 ? "danger" : percent >= 80 ? "warning" : "accent"} height={8} />
          ) : null}
          {!weekKnown && usage.keySpend !== null ? muted("pending", t("weekPending")) : null}
        </col>
        <col key="details" w="full" gap={8}>
          <divider />
          {detail("key-total", t("keyTotal"), credits(usage.keySpend))}
          {detail("baseline", t("baseline"), basis)}
          {detail("resets", t("resets"), t("estimated", { date: when(usage.week.nextReset) }))}
          {detail("updated", t("updated"), updated)}
        </col>
        <col key="models" w="full" gap={6}>
          {muted("models-title", `${t("freeModels")} (${usage.freeModels.length})`)}
          {usage.freeModels.length > 0 ? (
            <row key="chips" w="full" gap={6} wrap>
              {usage.freeModels.map((model, index) => (
                <box key={`model-${index}`} px={7} py={2} radius={5} fill={style.tint("indigo")} border={style.edge("indigo")}>
                  <text size={11} weight="medium" color={style.color("indigo")} noWrap>{model}</text>
                </box>
              ))}
            </row>
          ) : muted("models-empty", t("unavailable"))}
        </col>
      </col>
    )
  }

  function render(view: View): UiNode {
    const providers = result?.providers ?? []
    return (
      <frame key="ica-usage" w="full" h="full" minH={0} direction="col" focusReturn={sidebarActionKey(ID)}>
        <dialogHeader key="header" title={t("title")} description={t("description")} closeLabel={t("close")} />
        <col key="body" w="full" grow={1} minH={0} shrink scrollY px={16} pb={16} gap={16}>
          <row key="top" w="full" justify="end">
            <button key="refresh" text={t("refresh")} variant="ghost" loading={loading} disabled={loading}
              onPress={view.Handler(() => task.spawn(() => load("refresh")))} />
          </row>
          {loading && !result ? (
            <row key="loading" w="full" gap={8} align="center">
              <loader size={14} />
              <text size={12} color="text-weak">{t("loading")}</text>
            </row>
          ) : null}
          {failed ? (
            <col key="failed" role="status" w="full" pad={10} radius={8} fill={style.tint("danger")} border={style.edge("danger")}>
              <text size={12} color="status-danger-strong" wrap>{t("error.generic")}</text>
            </col>
          ) : null}
          {result && providers.length === 0 ? (
            <col key="empty" role="status" w="full" pad={10} radius={8} fill="surface-1" border="border-weak">
              <text size={12} wrap>{t("empty")}</text>
            </col>
          ) : null}
          {providers.length ? (
            <row key="grid" w="full" gap={16} align="start" wrap>
              {providers.map(providerColumn)}
            </row>
          ) : null}
          {muted("note", t("note"))}
        </col>
        <divider key="footer-divider" />
        <row key="footer" w="full" px={16} py={12} justify="end">
          <button key="close" text={t("close")} variant="neutral" onPress={view.Handler(close)} />
        </row>
      </frame>
    )
  }

  ctx.AddDialog({
    id: ID,
    title: t("title"),
    size: "x-large",
    render: (view) => view.Memo(ID, `${changed.Version()}|${result?.fetchedAt ?? 0}|${loading}|${failed}|${style.version()}`, () => render(view)),
    onDismiss: dismiss,
  })
  hub.onReplaced(ID, dismiss)

  addSidebarAction(ctx, hub, {
    id: ID,
    order: 50,
    icon: "status", accent: "indigo",
    label: () => t("title"),
    summary: () => {
      changed.Version()
      return result ? usageSummary(result.providers, number) : undefined
    },
    run: () => {
      if (Dialog.IsOpen(ID)) close()
      else open()
    },
  })

  ctx.AddCommand({
    id: "open-ica-usage",
    title: t("open"),
    group: t("title"),
    slash: { name: "ica-usage" },
    run: open,
  })
}
