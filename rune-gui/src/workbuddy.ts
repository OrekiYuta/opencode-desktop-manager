import type { DialogHub } from "./dialog-hub"
import { addSidebarAction } from "./sidebar-action"
import { parseDate, unwrapResponse } from "./util"
import { addWideDialog, type DialogControls } from "./wide-dialog"

interface CreditSummary {
  remaining: number | null
  total: number | null
  used: number | null
  nextRefresh: string | null
  earliestExpiry: string | null
}

interface CreditPackage {
  remaining: number | null
  used: number | null
  expiresAt: string | null
  source: string
}

interface Account {
  providerId: string
  nick: string | null
  phone: string | null
  uid: string | null
  modelsCount: number | null
  totalCredits: number | null
  baseCredits?: CreditSummary | null
  rewardCredits?: CreditSummary | null
  rewardCreditPackages?: { valid: CreditPackage[] | null; expired: CreditPackage[] | null } | null
  monthlyGrant: number | null
  bonusRewards: number | null
  streakDays: number | null
  checkedInToday: boolean | null
}

interface SummaryResult {
  accounts: Account[]
  combinedBalanceText: string
  lastUpdated: number
  stale?: boolean
}

interface CheckinPayload {
  accounts: Account[]
  combinedBalanceText: string
  claimedCount: number
  totalAdded: number
  results: { success: boolean }[]
}

const MIN_ACCOUNT_CARD_WIDTH = 390

export function setupWorkBuddy(ctx: WindowContext, hub: DialogHub): void {
  const ui: UiLibrary = require("@opencode/ui")
  const I18n = ctx.GetService("I18n")
  const Server = ctx.GetService("Server")
  const Layout = ctx.GetService("Layout")

  const changed = ctx.CreateSignal()
  let result: SummaryResult | undefined
  let loading = false
  let failed = false
  let checkingIn = false
  let batchStatus = ""
  let disposed = false
  const rewardTab: Record<string, "valid" | "expired"> = {}

  function credits(value: number | null | undefined): string {
    return typeof value === "number" && Number.isFinite(value)
      ? I18n.Number(value, { maxFraction: 6 })
      : "—"
  }

  function expiry(value: string | number | null | undefined): string {
    const ms = parseDate(I18n, value)
    return ms === undefined ? I18n.T("workbuddy.expiresUnavailable") : I18n.Date(ms, "dateTime")
  }

  function accountName(account: Account): string {
    const nick = account.nick?.trim()
    const phone = account.phone?.trim()
    if (nick && phone && !nick.includes(phone)) return `${nick} · ${phone}`
    return nick || phone || I18n.T("workbuddy.accountUnavailable")
  }

  function percentRemaining(
    remaining: number | null | undefined,
    total: number | null | undefined,
  ): number | null {
    return typeof remaining === "number" &&
      typeof total === "number" &&
      Number.isFinite(remaining) &&
      Number.isFinite(total) &&
      total > 0
      ? Math.min(100, Math.max(0, Math.round((remaining / total) * 100)))
      : null
  }

  function updateBatchStatus(accounts: Account[]): void {
    if (!accounts || accounts.length === 0) {
      batchStatus = I18n.T("workbuddy.noAccounts")
      return
    }
    const ready = accounts.filter((account) => account.checkedInToday === false).length
    const unknown = accounts.filter((account) => account.checkedInToday === null).length
    if (unknown > 0) {
      batchStatus = I18n.T("workbuddy.readyUnknown", { ready, unknown })
    } else if (ready === 0) {
      batchStatus = I18n.T("workbuddy.allClaimed")
    } else {
      batchStatus = I18n.T("workbuddy.readyCount", { ready, total: accounts.length })
    }
  }

  async function load(refresh: boolean): Promise<void> {
    if (loading || checkingIn) return
    loading = true
    failed = false
    changed.Fire()
    try {
      const response = await Server.RpcAsync("workbuddy-usage", "get", { refresh })
      const payload = unwrapResponse(response) as SummaryResult | undefined
      if (disposed) return
      if (response.ok && payload) {
        result = payload
        updateBatchStatus(payload.accounts)
      } else {
        failed = true
      }
    } catch {
      if (!disposed) {
        failed = true
        if (result) result = { ...result, stale: true }
      }
    } finally {
      if (!disposed) {
        loading = false
        changed.Fire()
      }
    }
  }

  async function checkinAll(): Promise<void> {
    if (checkingIn || loading || disposed) return
    checkingIn = true
    changed.Fire()
    let summary: string | undefined
    try {
      const response = await Server.RpcAsync("workbuddy-usage", "checkinAll", {})
      const payload = unwrapResponse(response) as CheckinPayload | undefined
      if (disposed) return
      if (response.ok && payload) {
        if (result) {
          result = {
            ...result,
            accounts: payload.accounts,
            combinedBalanceText: payload.combinedBalanceText,
            lastUpdated: Date.now(),
            stale: payload.claimedCount > 0,
          }
        }
        const failures = (payload.results || []).filter((item) => !item.success).length
        summary = I18n.T("workbuddy.claimSummary", {
          claimed: payload.claimedCount ?? 0,
          failed: failures,
          added: payload.totalAdded ?? 0,
        })
        batchStatus = summary
      }
    } catch {
      if (!disposed) batchStatus = I18n.T("workbuddy.checkinFailed")
    } finally {
      if (!disposed) {
        checkingIn = false
        changed.Fire()
      }
    }
    if (summary && !disposed) {
      await load(true)
      if (!disposed) {
        batchStatus = summary
        changed.Fire()
      }
    }
  }

  const timer = setInterval(() => {
    task.spawn(() => load(false))
  }, 5 * 60_000)
  ctx.Disposing.Connect(() => {
    disposed = true
    clearInterval(timer)
  })
  task.spawn(() => load(false))

  function openWorkBuddy(): void {
    showWorkBuddy()
    task.spawn(() => load(false))
  }

  function closeWorkBuddy(): void {
    if (hub.active() === "workbuddy-usage") hub.set(null)
  }

  function meter(percent: number): UiNode {
    const value = Math.max(0, Math.min(100, percent))
    return ui.box({ key: "meter", w: "full", h: 8, radius: 4, fill: "surface-3" }, [
      ui.box({ key: "meter-fill", h: 8, w: `${value}%`, radius: 4, fill: "accent" }),
    ])
  }

  function stat(key: string, label: string, value: string): UiNode {
    return ui.col({ key, grow: 1, w: 140, minW: 120, gap: 4 }, [
      ui.text(label, { size: 12, color: "text-weak", wrap: true }),
      ui.row({ key: "value", gap: 4, align: "end", wrap: true }, [
        ui.text(value, { size: 18, weight: "semibold", tabular: true, wrap: true, minW: 0 }),
        ui.text(I18n.T("workbuddy.credits"), { size: 11, color: "text-weak", pb: 2 }),
      ]),
    ])
  }

  function rewardRow(packageInfo: CreditPackage, selected: "valid" | "expired", index: number): UiNode {
    return ui.col({ key: `reward-row:${index}`, w: "full" }, [
      index > 0 ? ui.divider() : null,
      ui.row({ w: "full", py: 9, gap: 8, wrap: true, justify: "between", align: "center" }, [
        ui.col({ key: "copy", minW: 180, grow: 1, shrink: true, gap: 3 }, [
          ui.text(I18n.T("workbuddy.rewardName"), { size: 12, weight: "semibold", wrap: true }),
          ui.text(
            I18n.T("workbuddy.rewardMeta", {
              used: credits(packageInfo.used),
              expires: expiry(packageInfo.expiresAt),
              source: packageInfo.source,
            }),
            { size: 11, color: "text-weak", wrap: true },
          ),
        ]),
        ui.row({ key: "remaining", gap: 5, align: "center", wrap: true }, [
          ui.text(I18n.T(selected === "expired" ? "workbuddy.unusedAtExpiry" : "workbuddy.remaining"), {
            size: 11,
            color: "text-weak",
          }),
          ui.text(credits(packageInfo.remaining), { size: 14, weight: "semibold", tabular: true }),
        ]),
      ]),
    ])
  }

  function rewardDetails(view: View, account: Account): UiNode {
    const selected = rewardTab[account.providerId] ?? "valid"
    const list = account.rewardCreditPackages?.[selected] ?? null
    let content: UiNode
    if (list === null) {
      content = ui.text(I18n.T("workbuddy.rewardUnavailable"), {
        size: 11,
        color: "text-weak",
      })
    } else if (list.length === 0) {
      content = ui.text(
        I18n.T("workbuddy.noRewards", {
          kind: (selected === "valid" ? I18n.T("workbuddy.valid") : I18n.T("workbuddy.expired")).toLowerCase(),
        }),
        { size: 11, color: "text-weak" },
      )
    } else {
      content = ui.col(
        { key: "reward-list", w: "full" },
        list.map((packageInfo, index) => rewardRow(packageInfo, selected, index)),
      )
    }
    return ui.col(
      {
        key: `reward:${account.providerId}`,
        w: "full",
        gap: 8,
        mt: 4,
        px: 12,
        py: 10,
        radius: 8,
        fill: "bg-base",
        border: "border-base",
      },
      [
        ui.col({ key: "heading", gap: 3 }, [
          ui.text(I18n.T("workbuddy.rewardDetails"), { size: 13, weight: "semibold", role: "heading" }),
          ui.text(I18n.T("workbuddy.rewardDetailsDescription"), { size: 11, color: "text-weak", wrap: true }),
        ]),
        ui.row({
          key: `reward-tabs:${account.providerId}`,
          role: "group",
          label: I18n.T("workbuddy.creditValidity"),
          gap: 4,
          wrap: true,
          align: "center",
        }, (["valid", "expired"] as const).map((kind) =>
          ui.button({
            key: kind,
            text: I18n.T(kind === "valid" ? "workbuddy.valid" : "workbuddy.expired"),
            size: "small",
            variant: selected === kind ? "neutral" : "ghost",
            pressed: selected === kind,
            onPress: view.Handler(() => {
              if (selected === kind) return
              rewardTab[account.providerId] = kind
              changed.Fire()
            }),
          }),
        )),
        content,
      ],
    )
  }

  function category(
    view: View,
    account: Account,
    kind: "base" | "reward",
    label: string,
    summary: CreditSummary | null | undefined,
  ): UiNode {
    const percent = percentRemaining(summary?.remaining, summary?.total)
    const timing =
      kind === "base"
        ? summary?.nextRefresh
          ? I18n.T("workbuddy.nextRefresh", { date: expiry(summary.nextRefresh) })
          : I18n.T("workbuddy.nextRefreshUnavailable")
        : summary?.earliestExpiry
          ? I18n.T("workbuddy.nearestExpiry", { date: expiry(summary.earliestExpiry) })
          : I18n.T("workbuddy.nearestExpiryUnavailable")
    const usage = I18n.T("workbuddy.usedOf", { used: credits(summary?.used), total: credits(summary?.total) })
    const balance = percent !== null
      ? I18n.T("workbuddy.percentRemaining", { percent })
      : I18n.T("workbuddy.remainingUnavailable")
    return ui.col({ key: `category:${kind}`, w: "full", gap: 6 }, [
      ui.text(label, { size: 13, weight: "medium" }),
      ui.row({ key: "meta", w: "full", justify: "between", align: "center", gap: 6, wrap: true }, [
        ui.text(timing, { size: 12, color: "text-weak", shrink: true, minW: 0, wrap: true }),
        ui.text(`${usage} · ${balance}`, { size: 12, color: "text-weak", shrink: true, minW: 0, wrap: true }),
      ]),
      percent !== null
        ? meter(percent)
        : ui.text(I18n.T("workbuddy.usageUnavailable"), {
            size: 11,
            color: "text-weaker",
            wrap: true,
          }),
      kind === "reward" ? rewardDetails(view, account) : null,
    ])
  }

  function accountCard(view: View, account: Account, tiled: boolean): UiNode {
    const name = accountName(account)
    const status =
      account.checkedInToday === null
        ? I18n.T("workbuddy.statusUnavailable")
        : account.checkedInToday
          ? I18n.T("workbuddy.claimedToday")
          : I18n.T("workbuddy.readyToClaim")
    return ui.col(
      {
        key: account.providerId,
        w: tiled ? MIN_ACCOUNT_CARD_WIDTH : "full",
        minW: tiled ? MIN_ACCOUNT_CARD_WIDTH : 0,
        grow: tiled ? 1 : undefined,
        gap: 12,
        pad: 16,
        radius: 10,
        fill: "surface-1",
        border: "border-base",
        role: "group",
        label: name,
      },
      [
        ui.row({ key: "account-head", w: "full", gap: 10, align: "center", justify: "between", wrap: true }, [
          ui.row({ key: "identity", grow: 1, shrink: true, minW: 180, gap: 10, align: "center" }, [
            ui.box({ key: "avatar", w: 40, h: 40, radius: 10, fill: "bg-base", border: "border-base", center: true }, [
              ui.icon("brain", { size: 19, color: "accent" }),
            ]),
            ui.col({ key: "account-copy", grow: 1, minW: 0, shrink: true, gap: 3, align: "start" }, [
              ui.text(name, { size: 14, weight: "semibold", role: "heading", dir: "auto", wrap: true }),
              account.modelsCount === null ? null : ui.badge({
                key: "models",
                text: I18n.T("workbuddy.modelsReady", { count: account.modelsCount }),
              }),
            ]),
          ]),
          ui.row({ key: "gas", role: "group", label: I18n.T("workbuddy.status"), gap: 7, align: "center", wrap: true }, [
            ui.text(I18n.T("workbuddy.buddyGas"), { size: 12, weight: "medium" }),
            account.streakDays === null ? null : ui.badge({
              key: "streak",
              text: I18n.T("workbuddy.streak", { days: account.streakDays }),
            }),
            ui.text(status, {
              size: 12,
              color: account.checkedInToday === null ? "text-weak" : account.checkedInToday ? "status-success" : "status-warning",
            }),
          ]),
        ]),
        ui.divider({ key: "heading-divider" }),
        ui.row({ key: "hero", w: "full", gap: 8, align: "end", wrap: true }, [
          ui.text(credits(account.totalCredits), { size: 26, weight: "bold", lineHeight: 30, tabular: true }),
          ui.text(I18n.T("workbuddy.totalRemaining"), { size: 13, color: "text-weak", pb: 3 }),
        ]),
        ui.row({ key: "stats", w: "full", gap: 12, wrap: true }, [
          stat(
            "base",
            I18n.T("workbuddy.planBase"),
            credits(account.baseCredits?.remaining ?? account.monthlyGrant),
          ),
          stat(
            "reward",
            I18n.T("workbuddy.reward"),
            credits(account.rewardCredits?.remaining ?? account.bonusRewards),
          ),
        ]),
        ui.divider({ key: "overview-divider" }),
        ui.col({ key: "overview", w: "full", gap: 12 }, [
          ui.text(I18n.T("workbuddy.creditOverview"), { size: 14, weight: "semibold", role: "heading" }),
          category(view, account, "base", I18n.T("workbuddy.planBase"), account.baseCredits),
          category(view, account, "reward", I18n.T("workbuddy.reward"), account.rewardCredits),
        ]),
      ],
    )
  }

  function workBuddyDialog(view: View, narrow: boolean, controls: DialogControls): UiNode {
    const accounts = result?.accounts ?? []
    const allCheckedIn =
      accounts.length > 0 && accounts.every((account) => account.checkedInToday === true)
    const partial =
      result?.accounts.some(
        (account) => account.totalCredits === null || account.checkedInToday === null,
      ) ?? false

    const body: UiNode[] = []
    if (loading && !result) {
      body.push(
        ui.row({ key: "loading", w: "full", gap: 8, align: "center" }, [
          ui.loader({ size: 14 }),
          ui.text(I18n.T("workbuddy.loading"), { size: 12, color: "text-weak" }),
        ]),
      )
    }
    if (failed) {
      body.push(
        ui.text(I18n.T("workbuddy.failed"), {
          key: "error",
          size: 12,
          color: "status-danger",
          role: "status",
        }),
      )
    }
    if (result?.stale) {
      body.push(
        ui.text(I18n.T("workbuddy.stale"), {
          key: "stale",
          size: 12,
          color: "status-warning",
          role: "status",
        }),
      )
    }
    if (partial) {
      body.push(
        ui.text(I18n.T("workbuddy.partial"), {
          key: "partial",
          size: 12,
          color: "status-warning",
          role: "status",
        }),
      )
    }

    if (result && accounts.length === 0 && !loading && !failed) {
      body.push(
        ui.col({ key: "empty", w: "full", pad: 20, radius: 8, border: "border-base", fill: "surface-1" }, [
          ui.text(I18n.T("workbuddy.empty"), { size: 13, color: "text-weak", textAlign: "center", wrap: true }),
        ]),
      )
    }

    if (narrow || accounts.length < 2) {
      for (const account of accounts) body.push(accountCard(view, account, false))
    } else {
      // Two equal account cards per row, or one at a time when they no longer fit.
      for (let i = 0; i < accounts.length; i += 2) {
        const pair = accounts.slice(i, i + 2)
        body.push(ui.row({ key: `pair:${pair[0].providerId}`, w: "full", gap: 16, wrap: true, align: "stretch" },
          pair.map((account) => accountCard(view, account, true)),
        ))
      }
    }

    const checkin = ui.row({ key: "checkin", minW: 0, shrink: true, gap: 10, wrap: true, align: "center" }, [
      ui.col({ key: "checkin-copy", maxW: 280, minW: 0, shrink: true, gap: 2 }, [
        ui.text(I18n.T("workbuddy.checkinTitle"), { size: 13, weight: "semibold" }),
        batchStatus ? ui.text(batchStatus, { size: 12, color: "text-weak", role: "status", wrap: true }) : null,
      ]),
      ui.button({
        key: "checkin-all",
        text: checkingIn
          ? I18n.T("workbuddy.checkingIn")
          : allCheckedIn
            ? I18n.T("workbuddy.allCheckedIn")
            : I18n.T("workbuddy.checkinAll"),
        variant: "neutral",
        loading: checkingIn,
        disabled: checkingIn || loading || allCheckedIn || !accounts.some((account) => account.checkedInToday === false),
        onPress: view.Handler(() => {
          task.spawn(checkinAll)
        }),
      }),
      ui.button({
        key: "refresh",
        text: I18n.T("common.refresh"),
        variant: "ghost",
        loading,
        disabled: loading || checkingIn,
        onPress: view.Handler(() => {
          task.spawn(() => load(true))
        }),
      }),
    ])

    return ui.col({ key: "workbuddy-dialog", w: "full", h: "full", minH: 0 }, [
      controls.headerClose(),
      ui.row({ key: "header", w: "full", pl: 16, pr: 52, py: 16, gap: 12, wrap: true, align: "center" }, [
        ui.col({ key: "title-group", w: narrow ? "full" : undefined, grow: 1, shrink: true, minW: narrow ? 0 : 245, gap: 4 }, [
          ui.text(I18n.T("workbuddy.title"), { size: 15, weight: "semibold", lineHeight: 20, role: "heading", wrap: true }),
          ui.text(I18n.T("workbuddy.description"), { size: 13, color: "text-weak", wrap: true }),
        ]),
        checkin,
      ]),
      ui.divider({ key: "header-divider" }),
      ui.col(
        { key: "body", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, pad: 16, gap: 16 },
        body,
      ),
      ui.divider({ key: "footer-divider" }),
      ui.row(
        {
          key: "footer",
          w: "full",
          px: 16,
          py: 12,
          gap: 12,
          align: "center",
          justify: "between",
        },
        [
          ui.text(
            result
              ? I18n.T("workbuddy.lastChecked", {
                  date: I18n.Date(result.lastUpdated, "dateTime"),
                })
              : I18n.T("workbuddy.waiting"),
            { size: 12, color: "text-weak", shrink: true, minW: 0, wrap: true },
          ),
          controls.footerClose(),
        ],
      ),
    ])
  }

  const showWorkBuddy = addWideDialog(ctx, hub, {
    id: "workbuddy-usage",
    title: () => I18n.T("workbuddy.title"),
    closeLabel: () => I18n.T("common.close"),
    close: closeWorkBuddy,
    render: (view, controls) => {
      const narrow = Layout.Narrow()
      return view.Memo("workbuddy", `${changed.Version()}|${narrow}`, () => workBuddyDialog(view, narrow, controls))
    },
  })

  addSidebarAction(ctx, hub, {
    id: "workbuddy-usage",
    order: 30,
    icon: "brain",
    label: () => I18n.T("workbuddy.shortTitle"),
    summary: () => {
      changed.Version()
      return result?.combinedBalanceText
    },
    run: () => {
      if (hub.active() === "workbuddy-usage") closeWorkBuddy()
      else openWorkBuddy()
    },
  })

  ctx.AddCommand({
    id: "open-workbuddy-usage",
    title: I18n.T("workbuddy.open"),
    group: I18n.T("workbuddy.shortTitle"),
    slash: { name: "workbuddy" },
    run: openWorkBuddy,
  })
}
