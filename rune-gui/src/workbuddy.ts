import type { DialogHub } from "./dialog-hub"
import { parseDate, unwrapResponse } from "./util"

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

export function setupWorkBuddy(ctx: WindowContext, hub: DialogHub): void {
  const ui: UiLibrary = require("@opencode/ui")
  const I18n = ctx.GetService("I18n")
  const Server = ctx.GetService("Server")
  const Dialog = ctx.GetService("Dialog")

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
    hub.set("workbuddy-usage")
    Dialog.Open("workbuddy-usage")
    task.spawn(() => load(false))
  }

  function closeWorkBuddy(): void {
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
      { key, grow: 1, minW: 0, gap: 2, px: 12, py: 8, radius: 8, fill: "surface-2" },
      [
        ui.text(label, { size: 11, color: "text-weak" }),
        ui.text(`${value} ${I18n.T("workbuddy.credits")}`, {
          size: 15,
          weight: "semibold",
          truncate: true,
        }),
      ],
    )
  }

  function rewardRow(packageInfo: CreditPackage, selected: "valid" | "expired", index: number): UiNode {
    return ui.col(
      {
        key: `reward-row:${index}`,
        w: "full",
        gap: 2,
        px: 8,
        py: 6,
        radius: 6,
        fill: "surface-3",
      },
      [
        ui.text(I18n.T("workbuddy.rewardName"), { size: 11, weight: "medium" }),
        ui.text(
          `${selected === "expired" ? I18n.T("workbuddy.unusedAtExpiry") : I18n.T("workbuddy.remaining")} ${credits(packageInfo.remaining)}`,
          { size: 12, weight: "semibold" },
        ),
        ui.text(
          I18n.T("workbuddy.rewardMeta", {
            used: credits(packageInfo.used),
            expires: packageInfo.expiresAt
              ? expiry(packageInfo.expiresAt)
              : I18n.T("workbuddy.expiresUnavailable"),
            source: packageInfo.source,
          }),
          { size: 10, color: "text-weak", wrap: true },
        ),
      ],
    )
  }

  function rewardDetails(view: View, account: Account): UiNode {
    const selected = rewardTab[account.providerId] ?? "valid"
    const packages = account.rewardCreditPackages
    const list = packages ? packages[selected] : null
    const items: UiSegmentedItem[] = [
      { id: "valid", icon: "check", label: I18n.T("workbuddy.valid") },
      { id: "expired", icon: "clock", label: I18n.T("workbuddy.expired") },
    ]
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
        { key: `reward-list:${account.providerId}`, w: "full", gap: 6 },
        list.map((packageInfo, index) => rewardRow(packageInfo, selected, index)),
      )
    }
    return ui.col(
      {
        key: `reward:${account.providerId}`,
        w: "full",
        gap: 6,
        mt: 4,
        pad: 10,
        radius: 8,
        fill: "surface-2",
      },
      [
        ui.text(I18n.T("workbuddy.rewardDetails"), { size: 12, weight: "semibold" }),
        ui.text(I18n.T("workbuddy.rewardDetailsDescription"), {
          size: 11,
          color: "text-weak",
          wrap: true,
        }),
        ui.segmented({
          key: `reward-tabs:${account.providerId}`,
          items,
          value: selected,
          onChange: view.Handler((event) => {
            rewardTab[account.providerId] = event.value === "expired" ? "expired" : "valid"
            changed.Fire()
          }),
        }),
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
    return ui.col({ key: `category:${kind}:${account.providerId}`, w: "full", gap: 4 }, [
      ui.text(label, { size: 12, weight: "medium" }),
      ui.text(timing, { size: 11, color: "text-weak", wrap: true }),
      ui.text(
        `${I18n.T("workbuddy.usedOf", {
          used: credits(summary?.used),
          total: credits(summary?.total),
        })}${
          percent !== null
            ? ` · ${I18n.T("workbuddy.percentRemaining", { percent })}`
            : ` · ${I18n.T("workbuddy.remainingUnavailable")}`
        }`,
        { size: 11, color: "text-weak", wrap: true },
      ),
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

  function accountCard(view: View, account: Account): UiNode {
    const status =
      account.checkedInToday === null
        ? I18n.T("workbuddy.statusUnavailable")
        : account.checkedInToday
          ? I18n.T("workbuddy.claimedToday")
          : I18n.T("workbuddy.readyToClaim")
    return ui.col(
      {
        key: account.providerId,
        w: "full",
        gap: 10,
        pad: 12,
        radius: 10,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
      },
      [
        ui.row({ key: "account-head", w: "full", gap: 10, align: "start" }, [
          ui.box(
            {
              key: "avatar",
              w: 32,
              h: 32,
              radius: 16,
              fill: "accent-subtle",
              center: true,
            },
            [ui.icon("brain", { size: 16, color: "accent" })],
          ),
          ui.col({ key: "account-copy", grow: 1, minW: 0, gap: 3 }, [
            ui.row({ key: "name-row", gap: 8, align: "center", wrap: true }, [
              ui.text(accountName(account), { size: 14, weight: "semibold", truncate: true }),
              account.modelsCount !== null
                ? ui.pill({
                    key: "models",
                    text: I18n.T("workbuddy.modelsReady", { count: account.modelsCount }),
                    tone: "accent",
                  })
                : null,
            ]),
            ui.row({ key: "gas-row", gap: 8, align: "center", wrap: true }, [
              ui.text(I18n.T("workbuddy.buddyGas"), { size: 11, color: "text-weak" }),
              account.streakDays !== null
                ? ui.text(I18n.T("workbuddy.streak", { days: account.streakDays }), {
                    size: 11,
                    color: "status-warning",
                  })
                : null,
              ui.text(status, {
                size: 11,
                color:
                  account.checkedInToday === false
                    ? "status-warning"
                    : account.checkedInToday === null
                      ? "text-weaker"
                      : "status-success",
              }),
            ]),
          ]),
        ]),
        ui.col({ key: "hero", w: "full", gap: 2 }, [
          ui.text(credits(account.totalCredits), { size: 28, weight: "bold", lineHeight: 32 }),
          ui.text(I18n.T("workbuddy.totalRemaining"), { size: 11, color: "text-weak" }),
        ]),
        ui.row({ key: "stats", w: "full", gap: 8 }, [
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
        ui.col({ key: "overview", w: "full", gap: 8 }, [
          ui.text(I18n.T("workbuddy.creditOverview"), { size: 12, weight: "semibold" }),
          category(view, account, "base", I18n.T("workbuddy.planBase"), account.baseCredits),
          category(view, account, "reward", I18n.T("workbuddy.reward"), account.rewardCredits),
        ]),
      ],
    )
  }

  function workBuddyDialog(view: View): UiNode {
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

    body.push(
      ui.row(
        {
          key: "checkin",
          w: "full",
          gap: 12,
          align: "center",
          pad: 12,
          radius: 10,
          fill: "surface-1",
          border: "border-weak",
          borderWidth: 1,
          wrap: true,
        },
        [
          ui.col({ key: "checkin-copy", grow: 1, minW: 160, gap: 2 }, [
            ui.text(I18n.T("workbuddy.checkinTitle"), { size: 13, weight: "semibold" }),
            ui.text(batchStatus, {
              size: 11,
              color: "text-weak",
              role: "status",
              wrap: true,
            }),
          ]),
          ui.row({ key: "checkin-actions", gap: 8, align: "center" }, [
            ui.button({
              key: "checkin-all",
              text: checkingIn
                ? I18n.T("workbuddy.checkingIn")
                : allCheckedIn
                  ? I18n.T("workbuddy.allCheckedIn")
                  : I18n.T("workbuddy.checkinAll"),
              variant: "primary",
              size: "small",
              loading: checkingIn,
              disabled:
                checkingIn ||
                loading ||
                allCheckedIn ||
                !accounts.some((account) => account.checkedInToday === false),
              onPress: view.Handler(() => {
                task.spawn(checkinAll)
              }),
            }),
            ui.button({
              key: "refresh",
              text: I18n.T("common.refresh"),
              variant: "ghost",
              size: "small",
              loading,
              disabled: loading || checkingIn,
              onPress: view.Handler(() => {
                task.spawn(() => load(true))
              }),
            }),
          ]),
        ],
      ),
    )

    if (result && accounts.length === 0 && !loading && !failed) {
      body.push(
        ui.text(I18n.T("workbuddy.empty"), {
          key: "empty",
          size: 12,
          color: "text-weak",
          wrap: true,
        }),
      )
    }

    for (const account of accounts) body.push(accountCard(view, account))

    return ui.col({ key: "workbuddy-dialog", w: "full", h: "full", minH: 0 }, [
      ui.dialogHeader({
        key: "header",
        title: I18n.T("workbuddy.title"),
        description: I18n.T("workbuddy.description"),
        closeLabel: I18n.T("common.close"),
      }),
      ui.divider({ key: "header-divider" }),
      ui.col(
        { key: "body", w: "full", grow: 1, minH: 0, scrollY: true, px: 16, py: 12, gap: 12 },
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
            { size: 11, color: "text-weak", truncate: true },
          ),
          ui.button({
            key: "close",
            text: I18n.T("common.close"),
            variant: "neutral",
            onPress: view.Handler(closeWorkBuddy),
          }),
        ],
      ),
    ])
  }

  ctx.AddDialog({
    id: "workbuddy-usage",
    title: I18n.T("workbuddy.title"),
    size: "x-large",
    render: (view) =>
      view.Memo(
        "workbuddy",
        `${changed.Version()}|${result?.lastUpdated ?? 0}|${loading}|${failed}|${checkingIn}`,
        () => workBuddyDialog(view),
      ),
    onDismiss: () => {
      hub.set(null)
    },
  })

  ctx.AddTitlebarItem({
    id: "workbuddy-usage",
    show: () => ({
      label: result?.combinedBalanceText
        ? `${I18n.T("workbuddy.shortTitle")} (${result.combinedBalanceText})`
        : I18n.T("workbuddy.shortTitle"),
      title: `opencode-desktop-manager: ${I18n.T("workbuddy.open")}`,
      icon: "brain",
      pressed: hub.active() === "workbuddy-usage",
    }),
    run: () => {
      if (Dialog.IsOpen("workbuddy-usage")) closeWorkBuddy()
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
