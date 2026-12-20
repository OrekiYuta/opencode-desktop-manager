import type { DiagnosticsSummaryResult, RequestDiagnosticsRecord } from "../../server/request-diagnostics/types"
import { isRetrying, kindKey, latestAttempt, requestAttempts, requestState, type RequestState } from "./shared/request-diagnostics-view"
import { createStyle, type Accent } from "./style"
import { currentServer, unwrapResponse } from "./util"

const ID = "request-diagnostics"
type Filter = "all" | "success" | "fail"
type Target = { sessionID: string; server: string; directory: string }

export function setupRequestDiagnostics(ctx: WindowContext): void {
  const { Dialog, I18n, Layout, Server, Servers, Sessions } = ctx.services
  const changed = ctx.CreateSignal()
  const style = createStyle(ctx, changed)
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
    return ms < 1_000 ? `${I18n.Number(ms)} ms` : `${I18n.Number(ms / 1_000, { maxFraction: 1 })} s`
  }

  function size(bytes?: number) {
    if (bytes == null || !Number.isFinite(bytes)) return "—"
    if (bytes < 1_024) return `${I18n.Number(bytes)} B`
    if (bytes < 1_048_576) return `${I18n.Number(bytes / 1_024, { maxFraction: 1 })} KB`
    return `${I18n.Number(bytes / 1_048_576, { maxFraction: 2 })} MB`
  }

  function time(ms?: number) {
    return ms === undefined ? "—" : I18n.Date(ms, "time")
  }

  function http(info?: { status?: number; statusText?: string }) {
    return info?.status === undefined ? "—" : `${info.status}${info.statusText ? ` ${info.statusText}` : ""}`
  }

  function kind(record: RequestDiagnosticsRecord) {
    const key = kindKey(record.kind)
    return key ? t(key) : record.kind
  }

  const STATE: Record<RequestState, { badge: "success" | "danger" | "warning" | "neutral"; color: Color; accent?: Accent }> = {
    success: { badge: "success", color: "status-success", accent: "success" },
    fail: { badge: "danger", color: "status-danger", accent: "danger" },
    retrying: { badge: "warning", color: "status-warning", accent: "warning" },
    pending: { badge: "neutral", color: "text-weaker" },
  }

  function cardColors(state: RequestState): { fill: Color; border: Color } {
    const accent = STATE[state].accent
    return accent ? { fill: style.faint(accent), border: style.edge(accent) } : { fill: "surface-1", border: "border-weak" }
  }

  function stateBadge(state: RequestState, label = t(state)) {
    return <badge text={label.toUpperCase()} variant={STATE[state].badge} />
  }

  function field(label: string, value: string, mono = false) {
    return (
      <col key={label} minW={88} grow={1} gap={2}>
        <text size={11} color="text-weak" noWrap>{label}</text>
        <text size={12} mono={mono} tabular={mono} wrap selectable>{value}</text>
      </col>
    )
  }

  function fields(items: [string, string, boolean?][]) {
    return <row w="full" gap={10} wrap>{items.map(([label, value, mono]) => field(label, value, mono))}</row>
  }

  function errorNote(error?: { type: string; message: string }) {
    if (!error) return null
    return (
      <col w="full" gap={2} pad={8} radius={6} fill="status-danger-bg">
        <text size={12} mono color="status-danger-strong" wrap selectable>{error.type}</text>
        <text size={12} color="status-danger-strong" wrap selectable>{error.message}</text>
      </col>
    )
  }

  function note(icon: IconName, text: string, color: Color = "text-weak") {
    return (
      <row gap={6} align="center">
        <icon size={14} color={color}>{icon}</icon>
        <text size={12} color={color} wrap>{text}</text>
      </row>
    )
  }

  function attemptValue(record: RequestDiagnosticsRecord) {
    const attempt = latestAttempt(record).attempt
    if (isRetrying(record)) return t("attemptRetrying", { attempt })
    return t("attemptOf", { attempt, total: Math.max(requestAttempts(record).length, attempt) })
  }

  function timelineItem(view: View, record: RequestDiagnosticsRecord, last: boolean) {
    const state = requestState(record)
    const attempt = latestAttempt(record)
    return (
      <row key={record.id} w="full" gap={10} align="stretch">
        <col w={12} align="center">
          <frame w={12} h={12} mt={14} radius={6} fill={STATE[state].color} />
          {last ? null : <frame w={2} grow={1} mt={4} fill="border-weak" />}
        </col>
        <frame direction="col" grow={1} shrink minW={0} mb={10} gap={8} pad={10} radius={8}
          role="button" focusable {...cardColors(state)} borderWidth={1} hover="surface-hover" press="surface-press"
          label={t("requestLabel", { status: t(state), time: time(record.startTime), model: record.model.id })}
          onPress={view.Handler(() => { selected = record.id; changed.Fire() })}>
          <row w="full" gap={8} align="center" justify="between">
            <text size={12} mono tabular color="text-weak" noWrap>{time(record.startTime)}</text>
            {stateBadge(state)}
          </row>
          {fields([
            [t("field.model"), record.model.id],
            [t("field.provider"), record.model.provider],
            [t("field.kind"), kind(record)],
            [t("field.duration"), duration(record.durationMs ?? attempt.durationMs), true],
            [t("field.http"), http(attempt.http), true],
            [t("field.size"), size(attempt.http?.requestSize), true],
            [t("field.attempt"), attemptValue(record), true],
          ])}
          {isRetrying(record) ? note("refresh", t("nextAttempt", { duration: duration(record.retryDecision?.delay) }), "status-warning") : null}
          {record.status === "fail" && record.retryDecision?.retry === false ? note("close", t("noRetry")) : null}
          {record.status === "fail" || isRetrying(record) ? errorNote(record.error) : null}
        </frame>
      </row>
    )
  }

  function outcome(record: RequestDiagnosticsRecord) {
    const attempts = requestAttempts(record)
    if (record.status === "fail") {
      const failed = t("outcomeFailed", { count: attempts.length, duration: duration(record.durationMs) })
      const wait = record.error?.retryAfterMs
      return wait !== undefined ? `${failed} ${t("outcomeWait", { duration: duration(wait) })}` : failed
    }
    if (isRetrying(record)) return t("outcomeRetrying", { attempt: latestAttempt(record).attempt, duration: duration(record.retryDecision?.delay) })
    if (record.status === "success" && attempts.length > 1) {
      return t("outcomeRecovered", { attempt: latestAttempt(record).attempt, total: attempts.length })
    }
    return undefined
  }

  function section(title: string, body: UiNode) {
    return (
      <col key={title} w="full" gap={8}>
        <text size={13} color="text-weak">{title}</text>
        {body}
      </col>
    )
  }

  function details(view: View, record: RequestDiagnosticsRecord) {
    const state = requestState(record)
    const attempts = requestAttempts(record)
    const last = latestAttempt(record)
    const result = outcome(record)
    return (
      <col w="full" gap={14}>
        <row w="full" justify="start">
          <button text={t("back")} icon="chevron-left" size="small" variant="outline"
            onPress={view.Handler(() => { selected = undefined; changed.Fire() })} />
        </row>
        <col w="full" gap={4}>
          <row w="full" gap={8} align="center">
            <text size={12} mono tabular color="text-weak">{time(record.startTime)}</text>
            {stateBadge(state)}
          </row>
          <text size={15} weight="semibold" wrap selectable>{`${record.model.id} · ${record.model.provider}`}</text>
        </col>
        {section(t("section.request"), fields([
          [t("field.model"), record.model.id],
          [t("field.provider"), record.model.provider],
          [t("field.kind"), kind(record)],
          [t(attempts.length > 1 ? "field.totalTime" : "field.duration"), duration(record.durationMs ?? last.durationMs), true],
          [t("field.http"), http(last.http), true],
          [t("field.size"), size(last.http?.requestSize), true],
          [t("field.method"), last.http?.method ?? "—", true],
          [t("field.attempts"), I18n.Number(attempts.length), true],
          [t("field.agent"), record.agent ?? "—"],
        ]))}
        {section(t("section.attempts"), (
          <col w="full" gap={8}>
            {attempts.map((attempt, index) => {
              const status: RequestState = attempt.status
              return (
                <col key={`attempt:${attempt.attempt}`} w="full" gap={8} pad={10} radius={8} {...cardColors(status)}>
                  <row w="full" gap={8} align="center">
                    <text size={13} weight="semibold" mono tabular>{`#${attempt.attempt}`}</text>
                    {stateBadge(status, status === "pending" ? t("inProgress") : t(status))}
                    <spacer />
                    <text size={12} mono tabular color="text-weak">{http(attempt.http)}</text>
                  </row>
                  {fields([
                    [t("field.duration"), duration(attempt.durationMs), true],
                    [t("field.size"), size(attempt.http?.requestSize), true],
                    [t("field.time"), attempt.startTime === undefined ? "—" : `${time(attempt.startTime)} → ${attempt.endTime === undefined ? "…" : time(attempt.endTime)}`, true],
                  ])}
                  {errorNote(attempt.error)}
                  {attempt.retry ? note("refresh", attempt.retry.delay !== undefined
                    ? t("retriedAfter", { duration: duration(attempt.retry.delay) }) : t("retried")) : null}
                  {!attempt.retry && attempt.status === "fail" && index === attempts.length - 1 ? note("close", t("noRetry")) : null}
                </col>
              )
            })}
          </col>
        ))}
        {result ? section(t("section.outcome"), <text size={13} wrap selectable>{result}</text>) : null}
      </col>
    )
  }

  function count(label: string, value: number | undefined, accent: Accent) {
    return style.stat({ key: label, accent, label, value: value === undefined ? "—" : I18n.Number(value),
      valueColor: accent === "danger" && value ? style.color("danger") : undefined })
  }

  function panel(view: View, props: PanelProps) {
    const live = target?.sessionID === props.sessionId && target.server === currentServer(Servers)
    const data = live ? summary : undefined
    const records = data?.records.filter((record) => filter === "all" || record.status === filter) ?? []
    const record = data?.records.find((item) => item.id === selected)
    const counted = data && data.monitoring !== "unavailable"
    return (
      <col w="full" h="full" minH={0} gap={10} px={12} py={10}>
        {failed ? <text role="alert" color="status-danger" wrap>{t("loadError")}</text> : null}
        {record ? (
          <col w="full" grow={1} minH={0} scrollY>{details(view, record)}</col>
        ) : (
          <col w="full" grow={1} minH={0} gap={12}>
            <row w="full" justify="between" align="start" gap={8} wrap>
              <col grow={1} minW={180} gap={4}>
                <text size={16} weight="semibold">{t("timeline")}</text>
                <text size={12} color="text-weak" wrap>{t("note")}</text>
              </col>
              <row gap={6} wrap>
                <button text={I18n.T("common.refresh")} size="small" variant="outline" disabled={!live || busy || confirming} onPress={view.Handler(() => { void read() })} />
                <button text={t("clear")} size="small" variant="danger" disabled={!data?.records.length || busy || confirming} onPress={view.Handler(() => { void clear() })} />
              </row>
            </row>
            {!live ? <text color="text-weak" wrap>{t("waiting")}</text> : null}
            {data && data.monitoring !== "active" ? <text color="status-warning" wrap>{t(data.monitoring)}</text> : null}
            {style.tray("counts", 3, [
              count(t("total"), counted ? data.totalCount : undefined, "slate"),
              count(t("success"), counted ? data.successCount : undefined, "success"),
              count(t("fail"), counted ? data.failedCount : undefined, "danger"),
            ])}
            <segmented value={filter} showLabels items={(["all", "fail", "success"] as const).map((id) => ({ id, label: t(id) }))}
              onChange={view.Handler(({ value }) => {
                if (value === "all" || value === "fail" || value === "success") { filter = value; changed.Fire() }
              })} />
            <col w="full" grow={1} minH={0} scrollY>
              {live && busy && !data ? <loader size={16} /> : null}
              {data && !records.length ? <text color="text-weak" wrap>{t("empty")}</text> : null}
              {records.map((item, index) => timelineItem(view, item, index === records.length - 1))}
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
    order: 12,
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
