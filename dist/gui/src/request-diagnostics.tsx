import type { DiagnosticsSummaryResult, RequestDiagnosticsRecord } from "../../src/request-diagnostics/types"
import { currentServer, unwrapResponse } from "./util"

const ID = "request-diagnostics"
type Filter = "all" | "success" | "fail"
type Target = { sessionID: string; server: string; directory: string }

export function setupRequestDiagnostics(ctx: WindowContext): void {
  const { Dialog, I18n, Layout, Server, Servers, Sessions } = ctx.services
  const changed = ctx.CreateSignal()
  const t = (key: string, args?: Record<string, string | number>) => I18n.T(`diagnostics.${key}`, args)
  I18n.Changed.Connect(() => changed.Fire())

  let target: Target | undefined
  let summary: DiagnosticsSummaryResult | undefined
  let filter: Filter = "all"
  let selected: string | undefined
  let busy = false
  let confirming = false
  let failed = false
  let active = false

  function updateTarget(sessionID?: string, directory?: string) {
    const server = currentServer(Servers)
    const routed = sessionID ? Sessions.Get(sessionID, server) : Sessions.Routed()
    const id = sessionID ?? routed?.id
    directory ||= routed?.directory
    const owner = routed?.serverId ?? server
    if (target && target.sessionID === id && target.server === owner && target.directory === directory) return
    target = id && directory ? { sessionID: id, server: owner, directory } : undefined
    summary = undefined
    selected = undefined
    busy = false
    failed = false
    changed.Fire()
  }

  async function read(clear = false) {
    const request = target
    if (!request || busy) return
    busy = true
    changed.Fire()
    const { sessionID, ...scope } = request
    try {
      const response = await Server.RpcAsync(ID, clear ? "clearBySession" : "listBySession", { sessionID }, { ...scope, timeout: 10 })
      if (request !== target) return
      if (!response.ok) throw new Error("Diagnostics unavailable")
      if (clear) {
        selected = undefined
        if (summary) summary = { ...summary, records: [], failedCount: 0, successCount: 0, totalCount: 0 }
      } else {
        const data: DiagnosticsSummaryResult | undefined = unwrapResponse(response)
        if (!data || !["active", "partial", "unavailable"].includes(data.monitoring) || !Array.isArray(data.records)) {
          throw new Error("Unexpected diagnostics response")
        }
        summary = data
      }
      failed = false
    } catch {
      if (request === target) failed = true
    } finally {
      if (request === target) {
        busy = false
        changed.Fire()
      }
    }
  }

  async function clear() {
    const request = target
    if (!request || busy || confirming) return
    confirming = true
    changed.Fire()
    try {
      const confirmed = await Dialog.ConfirmAsync({ title: t("clearConfirm"), body: t("clearBody"),
        confirmLabel: t("clear"), cancelLabel: I18n.T("common.cancel"), destructive: true })
      const routed = Sessions.Routed()
      if (confirmed && request === target && routed?.id === request.sessionID && routed.serverId === request.server) await read(true)
    } finally {
      confirming = false
      changed.Fire()
    }
  }

  function duration(ms?: number) {
    if (ms == null || !Number.isFinite(ms)) return "—"
    return ms < 1_000 ? `${I18n.Number(ms)} ms` : `${I18n.Number(ms / 1_000, { maxFraction: 2 })} s`
  }

  function status(record: RequestDiagnosticsRecord) {
    return t(record.status === "pending" && record.retryDecision?.retry ? "retrying" : record.status)
  }

  function details(record: RequestDiagnosticsRecord) {
    const attempts = record.attempts?.length ? record.attempts : [{
      attempt: record.attempt, status: record.status, startTime: record.startTime,
      durationMs: record.durationMs, error: record.error, http: record.http,
      retry: record.retryDecision?.retry ? { delay: record.retryDecision.delay } : undefined,
    }]
    return (
      <col w="full" gap={8} pad={10} radius={8} border="border-base">
        <text weight="semibold" wrap>{`${record.model.provider} / ${record.model.id}`}</text>
        <text color="text-weak" wrap>{`${t(record.kind === "title" ? "titleRequest" : record.kind)} · ${status(record)} · ${I18n.Date(record.startTime, "time")} · ${duration(record.durationMs)}`}</text>
        {attempts.map((attempt) => (
          <col key={`attempt:${attempt.attempt}`} w="full" gap={4} pad={8} fill="surface-1" radius={6}>
            <text weight="medium" wrap>{t("attempt", { count: attempt.attempt, status: t(attempt.status) })}</text>
            <text color="text-weak" wrap>{[
              attempt.startTime !== undefined ? I18n.Date(attempt.startTime, "time") : undefined,
              duration(attempt.durationMs),
              attempt.http?.status !== undefined ? `HTTP ${attempt.http.status}` : undefined,
              attempt.http?.requestSize !== undefined ? `${I18n.Number(attempt.http.requestSize)} B` : undefined,
            ].filter(Boolean).join(" · ")}</text>
            {attempt.error ? <text color="status-danger" selectable wrap>{attempt.error.message}</text> : null}
            {attempt.retry ? <text color="text-weak" wrap>{t("retryDelay", { duration: duration(attempt.retry.delay) })}</text> : null}
          </col>
        ))}
      </col>
    )
  }

  function panel(view: View, props: PanelProps) {
    const live = target?.sessionID === props.sessionId && target.server === currentServer(Servers)
    const data = live ? summary : undefined
    const records = data?.records.filter((record) => filter === "all" || record.status === filter) ?? []
    const record = data?.records.find((item) => item.id === selected)
    return (
      <col w="full" h="full" minH={0} gap={10} px={12} py={10}>
        <row w="full" justify="between" gap={6} wrap>
          <text size={14} weight="semibold">{t("title")}</text>
          <row gap={6} wrap>
            <button text={I18n.T("common.refresh")} size="small" disabled={!live || busy || confirming} onPress={view.Handler(() => { void read() })} />
            <button text={t("clear")} size="small" variant="danger" disabled={!data?.records.length || busy || confirming} onPress={view.Handler(() => { void clear() })} />
          </row>
        </row>
        <divider />
        {failed ? <text role="alert" color="status-danger" wrap>{t("loadError")}</text> : null}
        {!live ? <text color="text-weak" wrap>{t("waiting")}</text> : null}
        {live && busy && !data ? <loader size={16} /> : null}
        {data && data.monitoring !== "active" ? <text color="status-warning" wrap>{t(data.monitoring)}</text> : null}
        {data && data.monitoring !== "unavailable" ? (
          <text color="text-weak" wrap>{t("summary", { total: data.totalCount, success: data.successCount, failed: data.failedCount })}</text>
        ) : null}
        {record ? (
          <col w="full" grow={1} minH={0} scrollY gap={8}>
            <button text={t("back")} size="small" variant="ghost" onPress={view.Handler(() => { selected = undefined; changed.Fire() })} />
            {details(record)}
          </col>
        ) : (
          <col w="full" grow={1} minH={0} gap={8}>
            <segmented value={filter} showLabels items={(["all", "fail", "success"] as const).map((id) => ({ id, label: t(id) }))}
              onChange={view.Handler(({ value }) => {
                if (value === "all" || value === "fail" || value === "success") { filter = value; changed.Fire() }
              })} />
            <col w="full" grow={1} minH={0} gap={6} scrollY>
              {data && !records.length ? <text color="text-weak" wrap>{t("empty")}</text> : null}
              {records.map((item) => (
                <row key={item.id} role="button" focusable w="full" gap={8} pad={8} radius={6} fill="surface-1" hover="surface-hover" wrap
                  onPress={view.Handler(() => { selected = item.id; changed.Fire() })}>
                  <text grow={1} minW={80} wrap>{item.model.id}</text>
                  <text color={item.status === "fail" ? "status-danger" : item.status === "success" ? "status-success" : "text-weak"} wrap>
                    {`${status(item)} · ${duration(item.durationMs)}`}
                  </text>
                </row>
              ))}
            </col>
          </col>
        )}
      </col>
    )
  }

  ctx.AddPanel({ id: ID, title: t("title"), description: t("description"), icon: "window-analytics", width: 400,
    mobile: { title: t("title"), order: 80, kind: "drawer", icon: "window-analytics" },
    onFocus: (props) => {
      active = true
      updateTarget(props.sessionId, props.directory)
      task.spawn(() => read())
    },
    onClose: (props) => {
      if (target?.sessionID !== props.sessionId) return
      active = false
      target = undefined
      selected = undefined
      busy = false
      changed.Fire()
    },
    render: (view, props) => view.Memo(ID, `${props.sessionId}:${currentServer(Servers)}:${props.placement}:${changed.Version()}`,
      () => panel(view, props)),
  })
  ctx.AddCommand({ id: "open-request-diagnostics", title: t("open"), slash: { name: "request-diagnostics" }, requiresSession: true,
    run: () => Layout.OpenPanel(ID) })
  ctx.AddSlot({
    id: "request-diagnostics",
    at: "session.header",
    order: 20,
    render(view, props) {
      const sessionId = props.sessionId
      if (!sessionId) return null
      const label = t("header")
      const state = Layout.PanelState(ID, sessionId)
      const visible = state === "visible" || state === "selected"
      return view.Memo(
        "request-diagnostics",
        `${sessionId}|${props.compact ?? false}|${visible}|${changed.Version()}`,
        () => (
          <row
            key="request-diagnostics"
            role="button"
            label={label}
            help={t("open")}
            minH={28}
            align="center"
            gap={6}
            px={8}
            radius={6}
            fill={visible ? "surface-selected" : "bg-base"}
            border="border-base"
            hover={visible ? "surface-selected" : "surface-hover"}
            press="surface-press"
            focusable
            onPress={view.Handler(() => Layout.TogglePanel(ID, { sessionId }))}
          >
            <icon size={16} color="icon-base">
              outline-list-changelog
            </icon>
            {props.compact ? null : (
              <text size={12} weight="medium" noWrap>
                {label}
              </text>
            )}
          </row>
        ),
      )
    },
  })

  Sessions.RoutedChanged.Connect(() => {
    if (!active) return
    updateTarget()
    if (Layout.PanelState(ID) === "visible") task.spawn(() => read())
  })
  const refresh = setInterval(() => {
    if (active && !confirming && Layout.PanelState(ID) === "visible") {
      updateTarget()
      task.spawn(() => read())
    }
  }, 2_500)
  ctx.Disposing.Connect(() => { target = undefined; clearInterval(refresh) })
}
