import type { DialogHub } from "../../shared/gui/dialog-hub"
import { addSidebarAction } from "../../shared/gui/sidebar-action"
import { createStyle, type Accent } from "../../shared/gui/style"
import { formatDate, formatNumber, parseDate, unwrapResponse } from "../../shared/gui/util"

interface UsageQuota {
  entitlement: number | null
  remaining: number | null
  percentRemaining: number | null
  unlimited: boolean | null
  creditsUsed: number | null
  timestampUtc: string | null
  tokenBasedBilling: boolean | null
  hasQuota: boolean | null
}

interface UsageData {
  login: string | null
  loginStatus: string
  plan: string | null
  resetDate: string | null
  tokenBasedBilling: boolean | null
  quotas: { premiumInteractions: UsageQuota | null }
}

interface UsageResult {
  status: string
  data: UsageData | null
  stale: boolean
  fetchedAt: number | null
  retryAfter: number | null
}

function isCreditQuota(quota: UsageQuota | null | undefined): boolean {
  return quota?.tokenBasedBilling === true && quota.unlimited === false && quota.hasQuota === true
}

function usedPercentage(quota: UsageQuota | null | undefined): number | undefined {
  const remaining = quota?.percentRemaining
  return isCreditQuota(quota) &&
    typeof remaining === "number" &&
    Number.isFinite(remaining) &&
    remaining >= 0 &&
    remaining <= 100
    ? 100 - remaining
    : undefined
}

export function setupCopilotUsage(ctx: WindowContext, hub: DialogHub): void {
  const I18n = ctx.GetService("I18n")
  const Server = ctx.GetService("Server")
  const Dialog = ctx.GetService("Dialog")

  const changed = ctx.CreateSignal()
  const style = createStyle(ctx, changed)
  let result: UsageResult | undefined
  let loading = false
  let failed = false

  async function load(refresh: boolean): Promise<void> {
    if (loading) return
    loading = true
    failed = false
    changed.Fire()
    try {
      const response = await Server.RpcAsync("copilot-usage", "get", { refresh })
      const payload = unwrapResponse(response) as UsageResult | undefined
      if (response.ok && payload) result = payload
      else failed = true
    } catch {
      failed = true
    } finally {
      loading = false
      changed.Fire()
    }
  }

  const timer = setInterval(() => {
    task.spawn(() => load(false))
  }, 5 * 60_000)
  ctx.Disposing.Connect(() => clearInterval(timer))
  task.spawn(() => load(false))

  function usageSummary(): string | undefined {
    changed.Version()
    const percent = usedPercentage(result?.data?.quotas.premiumInteractions)
    if (typeof percent === "number") {
      return `${I18n.Number(percent, { maxFraction: 1 })}%`
    }
  }

  function openUsage(): void {
    hub.set("copilot-usage")
    Dialog.Open("copilot-usage")
    task.spawn(() => load(false))
  }

  function closeUsage(): void {
    Dialog.Close()
    if (hub.active() === "copilot-usage") hub.set(null)
  }

  function meter(percent: number): UiNode {
    const value = Math.max(0, Math.min(100, percent))
    return (
      <box key="meter" w="full" h={10} radius={5} fill="surface-3">
        <box key="meter-fill" h={10} w={`${value}%`} radius={5} fill={style.color(value >= 100 ? "danger" : value >= 80 ? "warning" : "purple")} />
      </box>
    )
  }

  function stat(key: string, label: string, value: string, accent: Accent): UiNode {
    return style.stat({ key, accent, label, value })
  }

  function timeRow(key: string, label: string, value: string): UiNode {
    return (
      <row key={key} w="full" justify="between" align="center" wrap gap={6}>
        <text size={12} color="text-weak">
          {label}
        </text>
        <text size={12} tabular shrink minW={0} wrap>
          {value}
        </text>
      </row>
    )
  }

  function profileError(data: UsageData): string {
    switch (data.loginStatus) {
      case "unauthorized":
        return I18n.T("usage.profile.unauthorized")
      case "forbidden":
        return I18n.T("usage.profile.forbidden")
      case "rate_limited":
        return I18n.T("usage.profile.rateLimited")
      case "network_error":
        return I18n.T("usage.profile.network")
      case "invalid_response":
        return I18n.T("usage.profile.invalid")
      default:
        return ""
    }
  }

  function errorText(): string {
    if (failed) return I18n.T("usage.error.generic")
    switch (result?.status) {
      case "not_authenticated":
        return I18n.T("usage.error.connection")
      case "unauthorized":
        return I18n.T("usage.error.unauthorized")
      case "forbidden":
        return I18n.T("usage.error.forbidden")
      case "network_error":
        return I18n.T("usage.error.network")
      case "invalid_response":
        return I18n.T("usage.error.response")
      case "rate_limited":
        return I18n.T("usage.error.rateLimited")
      default:
        return ""
    }
  }

  function quotaStatus(quota: UsageQuota | null | undefined): string {
    if (!quota) return I18n.T("common.unavailable")
    if (quota.unlimited === true) return I18n.T("usage.unlimited")
    if (quota.hasQuota === false) return I18n.T("usage.noQuota")
    if (quota.tokenBasedBilling === false) return I18n.T("usage.notTokenBilled")
    if (quota.tokenBasedBilling !== true) return I18n.T("usage.unknownBilling")
    return I18n.T("common.unavailable")
  }

  function usageDialog(view: View): UiNode {
    const data = result?.data
    const quota = data?.quotas.premiumInteractions
    const creditMode = isCreditQuota(quota)
    const percent = usedPercentage(quota)
    const number = (value: number | null | undefined) => formatNumber(I18n, value, 2)
    const date = (value: string | null | undefined) => {
      const ms = parseDate(value)
      return ms === undefined ? I18n.T("common.unavailable") : formatDate(I18n, ms)
    }

    const profileStatus = data && !data.login ? profileError(data) : ""
    const body: UiNode[] = [
      <row key="account" w="full" gap={12} align="center" justify="end" wrap>
        {data ? (
          <row key="identity" grow={1} shrink minW={160} gap={12} align="center">
            <box key="avatar" w={36} h={36} center radius={9} fill={style.tint("purple")} border={style.edge("purple")}>
              <icon size={18} color={style.color("purple")}>
                {"github"}
              </icon>
            </box>
            <col key="account-copy" grow={1} shrink minW={0} gap={2}>
              <text size={14} weight="semibold" wrap>
                {data.login ?? I18n.T("usage.usernameUnavailable")}
              </text>
              <text size={12} color="text-weak" wrap>
                {data.plan ?? I18n.T("common.unavailable")}
              </text>
              {profileStatus ? (
                <text size={11} color="text-weak" wrap>
                  {profileStatus}
                </text>
              ) : null}
            </col>
          </row>
        ) : null}
        <button
          key="refresh"
          text={I18n.T("common.refresh")}
          variant="ghost"
          loading={loading}
          disabled={loading}
          onPress={view.Handler(() => {
            task.spawn(() => load(true))
          })}
        />
      </row>,
    ]

    if (loading && !result) {
      body.push(
        <row key="loading" w="full" gap={8} align="center">
          <loader size={14} />
          <text size={12} color="text-weak">
            {I18n.T("usage.loading")}
          </text>
        </row>,
      )
    }

    const error = errorText()
    const stale = result?.stale || (failed && result?.data)
    if (error || stale) {
      body.push(
        <col key="feedback" role="status" gap={4} pad={10} radius={8} border={style.edge(error ? "danger" : "warning")} fill={style.tint(error ? "danger" : "warning")}>
          {error ? (
            <text size={12} color="status-danger-strong" wrap>
              {error}
            </text>
          ) : null}
          {stale ? (
            <text size={12} color="text-weak" wrap>
              {I18n.T("usage.stale")}
            </text>
          ) : null}
        </col>,
      )
    }

    if (data) {
      body.push(
        <col key="hero" w="full" gap={8}>
          <text size={12} color="text-weak">
            {I18n.T("usage.usedPercent")}
          </text>
          {typeof percent === "number" ? (
            <text size={32} weight="semibold" lineHeight={36} tabular>
              {`${I18n.Number(percent, { maxFraction: 1 })}%`}
            </text>
          ) : (
            <text size={13} color="text-weak" wrap>
              {quotaStatus(quota)}
            </text>
          )}
          {typeof percent === "number" ? meter(percent) : null}
        </col>,
        style.tray("stats", 3, [
          stat("used", I18n.T("usage.used"), number(creditMode ? quota?.creditsUsed : null), "purple"),
          stat("remaining", I18n.T("usage.remaining"), number(creditMode ? quota?.remaining : null), "success"),
          stat("total", I18n.T("usage.total"), number(creditMode ? quota?.entitlement : null), "slate"),
        ]),
        <col key="times" w="full" gap={12}>
          <divider />
          <col key="rows" w="full" gap={8}>
            {timeRow("reset", I18n.T("usage.reset"), date(data.resetDate))}
            {timeRow("updated", I18n.T("usage.updated"), date(quota?.timestampUtc))}
          </col>
        </col>,
        <text key="note" size={12} color="text-weak" wrap>
          {I18n.T("usage.note")}
        </text>,
      )
    }

    return (
      <col key="usage-dialog" w="full">
        <dialogHeader
          key="header"
          title={I18n.T("usage.title")}
          description={I18n.T("usage.description")}
          closeLabel={I18n.T("common.close")}
        />
        <col key="body" w="full" px={16} pb={16} gap={16}>
          {body}
        </col>
        <divider key="footer-divider" />
        <row key="footer" w="full" px={16} py={12} justify="end">
          <button
            key="close"
            text={I18n.T("common.close")}
            variant="neutral"
            onPress={view.Handler(closeUsage)}
          />
        </row>
      </col>
    )
  }

  ctx.AddDialog({
    id: "copilot-usage",
    title: I18n.T("usage.title"),
    size: "normal",
    render: (view) =>
      view.Memo("usage", `${changed.Version()}|${result?.fetchedAt ?? 0}|${loading}|${failed}|${style.version()}`, () =>
        usageDialog(view),
      ),
    onDismiss: () => {
      if (hub.active() === "copilot-usage") hub.set(null)
    },
  })

  addSidebarAction(ctx, hub, {
    id: "copilot-usage",
    order: 60,
    icon: "github", accent: "purple",
    label: () => I18n.T("usage.title"),
    summary: usageSummary,
    run: () => {
      if (Dialog.IsOpen("copilot-usage")) closeUsage()
      else openUsage()
    },
  })

  ctx.AddCommand({
    id: "open-copilot-usage",
    title: I18n.T("usage.open"),
    group: I18n.T("usage.title"),
    slash: { name: "copilot-usage" },
    run: openUsage,
  })
}
