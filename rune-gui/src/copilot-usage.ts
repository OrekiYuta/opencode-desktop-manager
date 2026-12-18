import type { DialogHub } from "./dialog-hub"
import { addSidebarAction } from "./sidebar-action"
import { formatDate, formatNumber, parseDate, unwrapResponse } from "./util"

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
  const ui: UiLibrary = require("@opencode/ui")
  const I18n = ctx.GetService("I18n")
  const Server = ctx.GetService("Server")
  const Dialog = ctx.GetService("Dialog")

  const changed = ctx.CreateSignal()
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
    hub.set(null)
  }

  function meter(percent: number): UiNode {
    const value = Math.max(0, Math.min(100, percent))
    return ui.box({ key: "meter", w: "full", h: 10, radius: 5, fill: "surface-3" }, [
      ui.box({ key: "meter-fill", h: 10, w: `${value}%`, radius: 5, fill: "accent" }),
    ])
  }

  function stat(key: string, label: string, value: string): UiNode {
    return ui.col({ key, grow: 1, w: "30%", minW: 96, gap: 4 }, [
      ui.text(label, { size: 12, color: "text-weak", wrap: true }),
      ui.text(value, { size: 16, weight: "semibold", tabular: true, wrap: true }),
    ])
  }

  function timeRow(key: string, label: string, value: string): UiNode {
    return ui.row({ key, w: "full", justify: "between", align: "center", wrap: true, gap: 6 }, [
      ui.text(label, { size: 12, color: "text-weak" }),
      ui.text(value, { size: 12, tabular: true, shrink: true, minW: 0, wrap: true }),
    ])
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
      const ms = parseDate(I18n, value)
      return ms === undefined ? I18n.T("common.unavailable") : formatDate(I18n, ms)
    }

    const profileStatus = data && !data.login ? profileError(data) : ""
    const body: UiNode[] = [
      ui.row({ key: "account", w: "full", gap: 12, align: "center", justify: "end", wrap: true }, [
        data
          ? ui.row({ key: "identity", grow: 1, shrink: true, minW: 160, gap: 12, align: "center" }, [
              ui.box({ key: "avatar", w: 36, h: 36, center: true, radius: 9, fill: "bg-base", border: "border-base" }, [
                ui.icon("github", { size: 18, color: "icon-base" }),
              ]),
              ui.col({ key: "account-copy", grow: 1, shrink: true, minW: 0, gap: 2 }, [
                ui.text(data.login ?? I18n.T("usage.usernameUnavailable"), { size: 14, weight: "semibold", wrap: true }),
                ui.text(data.plan ?? I18n.T("common.unavailable"), { size: 12, color: "text-weak", wrap: true }),
                profileStatus
                  ? ui.text(profileStatus, { size: 11, color: "text-weak", wrap: true })
                  : null,
              ]),
            ])
          : null,
        ui.button({
          key: "refresh",
          text: I18n.T("common.refresh"),
          variant: "ghost",
          loading,
          disabled: loading,
          onPress: view.Handler(() => {
            task.spawn(() => load(true))
          }),
        }),
      ]),
    ]

    if (loading && !result) {
      body.push(
        ui.row({ key: "loading", w: "full", gap: 8, align: "center" }, [
          ui.loader({ size: 14 }),
          ui.text(I18n.T("usage.loading"), { size: 12, color: "text-weak" }),
        ]),
      )
    }

    const error = errorText()
    const stale = result?.stale || (failed && result?.data)
    if (error || stale) {
      body.push(
        ui.col({ key: "feedback", role: "status", gap: 4, pad: 10, radius: 6, border: "border-base", fill: "bg-base" }, [
          error ? ui.text(error, { size: 12, color: "status-danger-strong", wrap: true }) : null,
          stale ? ui.text(I18n.T("usage.stale"), { size: 12, color: "text-weak", wrap: true }) : null,
        ]),
      )
    }

    if (data) {
      body.push(
        ui.col({ key: "hero", w: "full", gap: 8 }, [
          ui.text(I18n.T("usage.usedPercent"), { size: 12, color: "text-weak" }),
          typeof percent === "number"
            ? ui.text(`${I18n.Number(percent, { maxFraction: 1 })}%`, {
                size: 32,
                weight: "semibold",
                lineHeight: 36,
                tabular: true,
              })
            : ui.text(quotaStatus(quota), { size: 13, color: "text-weak", wrap: true }),
          typeof percent === "number" ? meter(percent) : null,
        ]),
        ui.row({ key: "stats", w: "full", gap: 12, wrap: true }, [
          stat("used", I18n.T("usage.used"), number(creditMode ? quota?.creditsUsed : null)),
          stat("remaining", I18n.T("usage.remaining"), number(creditMode ? quota?.remaining : null)),
          stat("total", I18n.T("usage.total"), number(creditMode ? quota?.entitlement : null)),
        ]),
        ui.col({ key: "times", w: "full", gap: 12 }, [
          ui.divider(),
          ui.col({ key: "rows", w: "full", gap: 8 }, [
            timeRow("reset", I18n.T("usage.reset"), date(data.resetDate)),
            timeRow("updated", I18n.T("usage.updated"), date(quota?.timestampUtc)),
          ]),
        ]),
        ui.text(I18n.T("usage.note"), {
          key: "note",
          size: 12,
          color: "text-weak",
          wrap: true,
        }),
      )
    }

    return ui.col({ key: "usage-dialog", w: "full" }, [
      ui.dialogHeader({
        key: "header",
        title: I18n.T("usage.title"),
        description: I18n.T("usage.description"),
        closeLabel: I18n.T("common.close"),
      }),
      ui.col({ key: "body", w: "full", px: 16, pb: 16, gap: 16 }, body),
      ui.divider({ key: "footer-divider" }),
      ui.row({ key: "footer", w: "full", px: 16, py: 12, justify: "end" }, [
        ui.button({
          key: "close",
          text: I18n.T("common.close"),
          variant: "neutral",
          onPress: view.Handler(closeUsage),
        }),
      ]),
    ])
  }

  ctx.AddDialog({
    id: "copilot-usage",
    title: I18n.T("usage.title"),
    size: "normal",
    render: (view) =>
      view.Memo("usage", `${changed.Version()}|${result?.fetchedAt ?? 0}|${loading}|${failed}`, () =>
        usageDialog(view),
      ),
    onDismiss: () => {
      hub.set(null)
    },
  })

  addSidebarAction(ctx, hub, {
    id: "copilot-usage",
    order: 20,
    icon: "github",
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
