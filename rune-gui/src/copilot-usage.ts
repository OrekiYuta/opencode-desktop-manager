import type { DialogHub } from "./dialog-hub"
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

  function titlebarLabel(): string {
    const percent = usedPercentage(result?.data?.quotas.premiumInteractions)
    if (typeof percent === "number") {
      return `${I18n.T("usage.title")} (${I18n.Number(percent, { maxFraction: 1 })}%)`
    }
    return I18n.T("usage.title")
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
    return ui.box({ key: "meter", w: "full", h: 6, radius: 3, fill: "surface-3", clip: true }, [
      ui.box({ key: "meter-fill", h: 6, w: `${value}%`, radius: 3, fill: "accent" }),
    ])
  }

  function stat(key: string, label: string, value: string): UiNode {
    return ui.col(
      { key, grow: 1, minW: 0, gap: 2, px: 12, py: 8, radius: 8, fill: "surface-1" },
      [
        ui.text(label, { size: 11, color: "text-weak" }),
        ui.text(value, { size: 16, weight: "semibold", truncate: true }),
      ],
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
    if (!quota) return I18n.T("usage.unavailable")
    if (quota.unlimited === true) return I18n.T("usage.unlimited")
    if (quota.hasQuota === false) return I18n.T("usage.noQuota")
    if (quota.tokenBasedBilling === false) return I18n.T("usage.notTokenBilled")
    if (quota.tokenBasedBilling !== true) return I18n.T("usage.unknownBilling")
    return I18n.T("usage.unavailable")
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

    const body: UiNode[] = []
    if (data) {
      body.push(
        ui.row({ key: "account", w: "full", gap: 8, align: "center" }, [
          ui.icon("github", { size: 20, color: "icon-base" }),
          ui.col({ key: "account-copy", grow: 1, minW: 0, gap: 2 }, [
            ui.text(data.login ?? I18n.T("usage.usernameUnavailable"), {
              size: 14,
              weight: "semibold",
              truncate: true,
            }),
            ui.text(data.plan ?? I18n.T("common.unavailable"), {
              size: 12,
              color: "text-weak",
              truncate: true,
            }),
            data.login ? null : ui.text(profileError(data), {
              size: 11,
              color: "status-warning",
              wrap: true,
            }),
          ]),
          ui.button({
            key: "refresh",
            text: I18n.T("common.refresh"),
            variant: "ghost",
            size: "small",
            loading,
            disabled: loading,
            onPress: view.Handler(() => {
              task.spawn(() => load(true))
            }),
          }),
        ]),
      )
    }

    if (loading && !result) {
      body.push(
        ui.row({ key: "loading", w: "full", gap: 8, align: "center" }, [
          ui.loader({ size: 14 }),
          ui.text(I18n.T("usage.loading"), { size: 12, color: "text-weak" }),
        ]),
      )
    }

    const error = errorText()
    if (error) {
      body.push(ui.text(error, { key: "error", size: 12, color: "status-danger", role: "status" }))
    }
    if (result?.stale || (failed && result)) {
      body.push(
        ui.text(I18n.T("usage.stale"), {
          key: "stale",
          size: 12,
          color: "status-warning",
          role: "status",
        }),
      )
    }

    if (data) {
      if (typeof percent === "number") {
        body.push(
          ui.col({ key: "hero", w: "full", gap: 6 }, [
            ui.text(I18n.T("usage.usedPercent"), { size: 12, color: "text-weak" }),
            ui.row({ key: "hero-value", w: "full", gap: 12, align: "end" }, [
              ui.text(`${I18n.Number(percent, { maxFraction: 1 })}%`, {
                size: 32,
                weight: "bold",
                lineHeight: 36,
              }),
              ui.text(`${number(quota?.remaining)} ${I18n.T("usage.remaining")}`, {
                size: 12,
                color: "text-weak",
                pb: 4,
              }),
            ]),
            meter(percent),
          ]),
        )
      } else {
        body.push(
          ui.col({ key: "hero", w: "full", gap: 4 }, [
            ui.text(I18n.T("usage.usedPercent"), { size: 12, color: "text-weak" }),
            ui.text(quotaStatus(quota), { size: 14, weight: "medium", color: "text-weak" }),
          ]),
        )
      }

      body.push(
        ui.row({ key: "stats", w: "full", gap: 8 }, [
          stat("used", I18n.T("usage.used"), number(creditMode ? quota?.creditsUsed : null)),
          stat("remaining", I18n.T("usage.remaining"), number(creditMode ? quota?.remaining : null)),
          stat("total", I18n.T("usage.total"), number(creditMode ? quota?.entitlement : null)),
        ]),
      )

      body.push(
        ui.row({ key: "times", w: "full", gap: 8 }, [
          stat("reset", I18n.T("usage.reset"), date(data.resetDate)),
          stat("updated", I18n.T("usage.updated"), date(quota?.timestampUtc)),
        ]),
      )

      body.push(
        ui.text(I18n.T("usage.note"), {
          key: "note",
          size: 11,
          color: "text-weaker",
          wrap: true,
        }),
      )
    }

    return ui.col({ key: "usage-dialog", w: "full", h: "full", minH: 0 }, [
      ui.dialogHeader({
        key: "header",
        title: I18n.T("usage.title"),
        description: I18n.T("usage.description"),
        closeLabel: I18n.T("common.close"),
      }),
      ui.divider({ key: "header-divider" }),
      ui.col({ key: "body", w: "full", grow: 1, minH: 0, scrollY: true, px: 16, py: 12, gap: 12 }, body),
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
    size: "large",
    render: (view) =>
      view.Memo("usage", `${changed.Version()}|${result?.fetchedAt ?? 0}|${loading}|${failed}`, () =>
        usageDialog(view),
      ),
    onDismiss: () => {
      hub.set(null)
    },
  })

  ctx.AddTitlebarItem({
    id: "copilot-usage",
    show: () => ({
      label: titlebarLabel(),
      title: `opencode-desktop-manager: ${I18n.T("usage.open")}`,
      icon: "github",
      pressed: hub.active() === "copilot-usage",
    }),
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
