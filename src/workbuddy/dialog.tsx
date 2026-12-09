import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { Portal } from "solid-js/web"
import type { DialogHandle } from "@opencode/plugin/gui"
import { WorkBuddyRpc } from "./rpc.js"
import type { WorkBuddyAccount, WorkBuddyCreditPackage, WorkBuddySummaryResult } from "./types.js"
import { formatCredits } from "./view.js"

function accountDisplayName(acc: WorkBuddyAccount): string {
  const name = acc.nick?.trim()
  const phone = acc.phone?.trim()
  if (name && phone && !name.includes(phone)) return `${name} · ${phone}`
  return name || phone || "Account information unavailable"
}

function RewardCreditDetails(props: { providerId: string; packages: { valid: WorkBuddyCreditPackage[] | null; expired: WorkBuddyCreditPackage[] | null } | null | undefined }) {
  const [selected, setSelected] = createSignal<"valid" | "expired">("valid")
  const id = `wb-${props.providerId}-reward`
  const visiblePackages = () => {
    return props.packages?.[selected()] ?? null
  }
  const formatExpiry = (value: string) => new Date(value).toLocaleString("en-US", {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  })
  const selectTab = (next: "valid" | "expired", focus = false) => {
    setSelected(next)
    if (focus) document.getElementById(`${id}-${next}-tab`)?.focus()
  }

  return (
    <section class="wb-reward-details" aria-labelledby={`${id}-title`}>
      <header class="wb-reward-details-head">
        <div>
          <h4 id={`${id}-title`}>Platform reward credit details</h4>
          <p>Review remaining balances and expiry dates by reward.</p>
        </div>
      </header>
      <div class="wb-reward-tabs" role="tablist" aria-label="Credit validity">
        <button
          id={`${id}-valid-tab`}
          class="wb-reward-tab"
          type="button"
          role="tab"
          aria-selected={selected() === "valid"}
          tabIndex={selected() === "valid" ? 0 : -1}
          onClick={() => selectTab("valid")}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
              event.preventDefault()
              selectTab(selected() === "valid" ? "expired" : "valid", true)
            } else if (event.key === "Home" || event.key === "End") {
              event.preventDefault()
              selectTab(event.key === "Home" ? "valid" : "expired", true)
            }
          }}
        >Valid</button>
        <button
          id={`${id}-expired-tab`}
          class="wb-reward-tab"
          type="button"
          role="tab"
          aria-selected={selected() === "expired"}
          tabIndex={selected() === "expired" ? 0 : -1}
          onClick={() => selectTab("expired")}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
              event.preventDefault()
              selectTab(selected() === "valid" ? "expired" : "valid", true)
            } else if (event.key === "Home" || event.key === "End") {
              event.preventDefault()
              selectTab(event.key === "Home" ? "valid" : "expired", true)
            }
          }}
        >Expired</button>
      </div>
      <div
        class="wb-reward-panel"
        role="tabpanel"
        id={`${id}-${selected()}-panel`}
        aria-labelledby={`${id}-${selected()}-tab`}
        tabIndex={0}
      >
        <Show when={visiblePackages() !== null} fallback={<div class="wb-reward-empty">Reward details are unavailable.</div>}>
          <Show when={visiblePackages()!.length > 0} fallback={<div class="wb-reward-empty">No {selected()} reward records.</div>}>
            <ul class="wb-reward-list" role="list">
              <For each={visiblePackages() ?? []}>
                {(pkg) => (
                  <li class="wb-reward-record">
                    <strong class="wb-reward-name">Platform reward credits</strong>
                    <span class="wb-reward-remaining">
                      {selected() === "expired" ? "Unused at expiry" : "Remaining"} <strong>{formatCredits(pkg.remaining)}</strong>
                    </span>
                    <span class="wb-reward-meta">
                      Used {formatCredits(pkg.used)} · Expires {pkg.expiresAt ? formatExpiry(pkg.expiresAt) : "unavailable"} · {pkg.source}
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>
      </div>
    </section>
  )
}

export interface WorkBuddyDialogProps {
  dialog: DialogHandle
  ui: any
  client: any
  signal: AbortSignal
  initialResult?: WorkBuddySummaryResult
  onResultChange?: (result: WorkBuddySummaryResult) => void
}

export function WorkBuddyDialog(props: WorkBuddyDialogProps) {
  const ui = props.ui
  const [result, setResult] = createSignal<WorkBuddySummaryResult | undefined>(props.initialResult)
  const [loading, setLoading] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [checkingIn, setCheckingIn] = createSignal(false)
  const [batchStatusText, setBatchStatusText] = createSignal("")
  const [header, setHeader] = createSignal<HTMLElement | null>(null)
  let body: HTMLDivElement | undefined

  let disposed = false
  const controller = new AbortController()
  let timer: ReturnType<typeof setInterval> | undefined

  const abort = () => controller.abort()
  if (props.signal.aborted) abort()
  else props.signal.addEventListener("abort", abort, { once: true })

  onCleanup(() => {
    disposed = true
    controller.abort()
    props.signal.removeEventListener("abort", abort)
    if (timer !== undefined) clearInterval(timer)
  })

  async function loadData(refresh = false) {
    if (loading() || checkingIn() || controller.signal.aborted) return
    setLoading(true)
    setFailed(false)
    try {
      const res = (await props.client.rpc(WorkBuddyRpc).get({ refresh }, { signal: controller.signal })) as WorkBuddySummaryResult
      if (!disposed && res) {
        setResult(res)
        props.onResultChange?.(res)
        updateBatchStatusFromAccounts(res.accounts)
      }
    } catch {
      // RPC exceptions may contain credentials or request details.
      if (!disposed && !controller.signal.aborted) {
        setFailed(true)
        const previous = result()
        if (previous) {
          const stale = { ...previous, stale: true }
          setResult(stale)
          props.onResultChange?.(stale)
        }
      }
    } finally {
      if (!disposed) setLoading(false)
    }
  }

  function updateBatchStatusFromAccounts(accounts: WorkBuddyAccount[]) {
    if (!accounts || accounts.length === 0) {
      setBatchStatusText("No accounts connected")
      return
    }
    const ready = accounts.filter((a) => a.checkedInToday === false).length
    const unknown = accounts.filter((a) => a.checkedInToday === null).length
    if (unknown > 0) {
      setBatchStatusText(`${ready} ready · ${unknown} status unavailable`)
    } else if (ready === 0) {
      setBatchStatusText("All accounts have already claimed rewards today")
    } else {
      setBatchStatusText(`${ready} of ${accounts.length} accounts ready to claim`)
    }
  }

  async function handleCheckinAll() {
    if (checkingIn() || loading() || controller.signal.aborted) return
    setCheckingIn(true)
    let claimSummary: string | undefined
    try {
      const res = (await props.client.rpc(WorkBuddyRpc).checkinAll({}, { signal: controller.signal })) as any
      if (!disposed && res) {
        if (result()) {
          const updated: WorkBuddySummaryResult = {
            ...result()!,
            accounts: res.accounts,
            combinedBalanceText: res.combinedBalanceText,
            lastUpdated: Date.now(),
            stale: res.claimedCount > 0,
          }
          setResult(updated)
          props.onResultChange?.(updated)
        }
        const failures = res.results.filter((item: { success: boolean }) => !item.success).length
        claimSummary = `Claimed: ${res.claimedCount} · Failed or unavailable: ${failures} · Credits received: ${res.totalAdded}`
        setBatchStatusText(claimSummary)
      }
    } catch {
      if (!disposed) {
        setBatchStatusText("Check-in request failed. Try again shortly.")
      }
    } finally {
      if (!disposed) setCheckingIn(false)
    }
    if (claimSummary && !disposed) {
      await loadData(true)
      if (!disposed) setBatchStatusText(claimSummary)
    }
  }

  onMount(() => {
    const hostHeader = body?.closest('[data-slot="dialog-content"]')?.querySelector<HTMLElement>('[data-slot="dialog-header"]')
    if (hostHeader) {
      const mount = document.createElement("div")
      mount.className = "wb-header-actions"
      hostHeader.insertBefore(mount, hostHeader.querySelector('[data-slot="dialog-close-button"]'))
      setHeader(mount)
      onCleanup(() => mount.remove())
    }
    if (result()) updateBatchStatusFromAccounts(result()!.accounts)
    void loadData(false)
    timer = setInterval(() => void loadData(false), 5 * 60_000)
  })

  const accounts = () => result()?.accounts || []
  const percentRemaining = (remaining: number | null | undefined, total: number | null | undefined) =>
    remaining !== null && remaining !== undefined && total !== null && total !== undefined && total > 0
      ? Math.min(100, Math.max(0, Math.round((remaining / total) * 100)))
      : null
  const allCheckedIn = createMemo(() => {
    const list = accounts()
    return list.length > 0 && list.every((a) => a.checkedInToday)
  })

  const checkinBanner = () => (
    <div class="wb-checkin-banner">
      <div>
        <div class="wb-checkin-banner-title">Daily Check-in</div>
        <div class="wb-checkin-banner-desc" role="status">{batchStatusText()}</div>
      </div>
      <div class="wb-checkin-actions">
        <button
          type="button"
          class="wb-batch-btn"
          disabled={allCheckedIn() || checkingIn() || loading() || !accounts().some((a) => a.checkedInToday === false)}
          onClick={handleCheckinAll}
        >
          <span class="wb-icon" style={{ width: "14px", height: "14px" }} aria-hidden="true" />
          <span>{checkingIn() ? "Claiming..." : allCheckedIn() ? "All Accounts Checked In" : "Check In All Accounts"}</span>
        </button>
        <ui.Button variant="ghost" onClick={() => void loadData(true)} disabled={loading() || checkingIn()} busy={loading()}>
          Refresh
        </ui.Button>
      </div>
    </div>
  )

  return (
    <ui.Dialog
      title="WorkBuddy Usage & Daily Check-in"
      description="Check available account balances and daily rewards."
      size="x-large"
      footer={
        <div class="wb-dialog-footer">
          <span>
            {result() ? `Last checked: ${new Date(result()!.lastUpdated).toLocaleString()}` : "Waiting for account data"}
          </span>
          <ui.Button variant="neutral" onClick={() => props.dialog.close()}>
            Close
          </ui.Button>
        </div>
      }
    >
      <div class="wb-dialog-body" ref={body}>
        <Show when={loading() && !result()}><p>Loading WorkBuddy usage…</p></Show>
        <div role="status">
          <Show when={failed()}><p>Could not load WorkBuddy usage. Try again.</p></Show>
          <Show when={result()?.stale}><p>Balances may be out of date. Refresh to retrieve current values.</p></Show>
          <Show when={result()?.accounts.some((account) => account.totalCredits === null || account.checkedInToday === null)}>
            <p>Some account balances or check-in statuses are unavailable. Try refreshing.</p>
          </Show>
        </div>
        <Show when={header()} fallback={checkinBanner()}>
          {(target) => <Portal mount={target()}>{checkinBanner()}</Portal>}
        </Show>

        {/* Empty state if no accounts */}
        <Show when={result() && accounts().length === 0 && !loading() && !failed()}>
          <div class="wb-empty-state">
            No WorkBuddy accounts connected yet. Run <code>/connect</code> in OpenCode to link an account.
          </div>
        </Show>

        {/* Tiled account cards */}
        <div class="wb-accounts-stack">
          <For each={accounts()}>
            {(acc) => {
              return (
                <article class="wb-account-card" aria-label={`Account ${accountDisplayName(acc)}`}>
                  {/* Card Header */}
                  <div class="wb-card-header" title={acc.uid ? `UID: ${acc.uid}` : undefined}>
                    <div class="wb-avatar">
                      <span class="wb-icon" aria-hidden="true" />
                    </div>
                    <div class="wb-account-info">
                      <div class="wb-name-row">
                        <span class="wb-account-title">{accountDisplayName(acc)}</span>
                        <Show when={acc.modelsCount !== null}><span class="wb-models-pill">{acc.modelsCount} Models Ready</span></Show>
                      </div>
                    </div>
                    <div class="wb-gas-header" role="group" aria-label="Buddy Gas Station check-in status">
                      <span class="wb-gas-title">⛽ Buddy Gas Station</span>
                      <Show when={acc.streakDays !== null}><span class="wb-streak-pill">🔥 {acc.streakDays}-day streak</span></Show>
                      <span class={`wb-gas-status-text ${acc.checkedInToday === false ? "pending" : ""}`}>
                        {acc.checkedInToday === null ? "Status unavailable" : acc.checkedInToday ? "✓ Claimed today" : "Ready to claim"}
                      </span>
                    </div>
                  </div>

                  {/* Hero Quota Section */}
                  <div class="wb-quota-hero">
                    <div class="wb-quota-top">
                      <div>
                        <span class="wb-quota-amount">{formatCredits(acc.totalCredits)}</span>
                        <span class="wb-quota-unit">Total remaining credits</span>
                      </div>
                    </div>
                  </div>

                  {/* The named credit categories come from the official billing package map. */}
                  <dl class="wb-stats-grid">
                    <div class="wb-stat-box">
                      <dt>Plan base credits</dt>
                      <dd>
                        {formatCredits(acc.baseCredits?.remaining ?? acc.monthlyGrant)} <small>Credits</small>
                      </dd>
                    </div>
                    <div class="wb-stat-box">
                      <dt>Platform reward credits</dt>
                      <dd>
                        {formatCredits(acc.rewardCredits?.remaining ?? acc.bonusRewards)} <small>Credits</small>
                      </dd>
                    </div>
                  </dl>

                  <section class="wb-credit-overview" aria-label="Credit overview">
                    <h3>Credit overview</h3>
                    <For each={[
                      { label: "Plan base credits", value: acc.baseCredits },
                      { label: "Platform reward credits", value: acc.rewardCredits },
                    ]}>
                      {(category) => {
                        const percent = () => percentRemaining(category.value?.remaining, category.value?.total)
                        return (
                          <div class="wb-credit-category">
                            <strong>{category.label}</strong>
                            <div class="wb-credit-category-meta">
                              <span>
                                {category.label === "Plan base credits"
                                  ? category.value?.nextRefresh
                                    ? `Next refresh ${new Date(category.value.nextRefresh).toLocaleString()}`
                                    : "Next refresh unavailable"
                                  : category.value?.earliestExpiry
                                    ? `Nearest expiry ${new Date(category.value.earliestExpiry).toLocaleString()}`
                                    : "Nearest expiry unavailable"}
                              </span>
                              <span>
                                Used {formatCredits(category.value?.used)} / {formatCredits(category.value?.total)}
                                {percent() !== null ? ` · ${percent()}% remaining` : " · remaining percentage unavailable"}
                              </span>
                            </div>
                            <Show when={percent() !== null}>
                              <progress
                                class="wb-credit-progress"
                                max="100"
                                value={percent()!}
                                aria-label={`${category.label}: ${percent()}% remaining`}
                              />
                            </Show>
                            <Show when={percent() === null}>
                              <span class="wb-credit-unavailable">Usage overview unavailable for this category.</span>
                            </Show>
                            <Show when={category.label === "Platform reward credits"}>
                              <RewardCreditDetails providerId={acc.providerId} packages={acc.rewardCreditPackages} />
                            </Show>
                          </div>
                        )
                      }}
                    </For>
                  </section>

                </article>
              )
            }}
          </For>
        </div>
      </div>
    </ui.Dialog>
  )
}
