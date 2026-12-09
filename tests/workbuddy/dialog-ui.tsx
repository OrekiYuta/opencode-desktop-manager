import { render } from "solid-js/web"
import type { JSX } from "solid-js"
import { WorkBuddyDialog } from "../../src/workbuddy/dialog"
import type { WorkBuddyAccount, WorkBuddySummaryResult } from "../../src/workbuddy/types"
import "../../src/workbuddy/workbuddy.css"

const root = document.getElementById("root")!

const fixtureStyles = `
  :root { color-scheme: dark; font: 13px/1.5 "Segoe UI", system-ui, sans-serif; background: #11151c; color: #e8edf5; }
  * { box-sizing: border-box; }
  body { margin: 0; min-inline-size: 0; background: #11151c; }
  button { font: inherit; }
  .fixture-page { min-inline-size: 0; padding: 14px; }
  .fixture-dialog { inline-size: min(100%, 980px); max-block-size: calc(100dvh - 28px); margin-inline: auto; display: flex; flex-direction: column; border: 1px solid #343b48; border-radius: 12px; background: #1a1f28; box-shadow: 0 16px 48px #0007; }
  .fixture-dialog-header { flex: none; padding: 16px 20px; border-bottom: 1px solid #343b48; }
  .fixture-dialog-header h1 { margin: 0; font-size: 17px; }
  .fixture-dialog-header p { margin: 3px 0 0; color: #9aa5b5; font-size: 12px; }
  .fixture-dialog-content { min-block-size: 0; padding: 12px 16px; overflow: auto; }
  .fixture-dialog-footer { flex: none; padding: 10px 16px; border-top: 1px solid #343b48; }
  .fixture-dialog-footer > div { gap: 12px; flex-wrap: wrap; }
  .fixture-dialog-footer button, .fixture-button { min-block-size: 34px; padding: 6px 12px; border: 1px solid #465061; border-radius: 7px; background: #262d38; color: #edf2f8; cursor: pointer; }
  .fixture-dialog-footer button:hover, .fixture-button:hover { background: #343d4b; }
  .fixture-dialog-footer button:focus-visible, .fixture-button:focus-visible { outline: 2px solid #f5a623; outline-offset: 2px; }
  .fixture-dialog-footer button:disabled, .fixture-button:disabled { cursor: not-allowed; opacity: .6; }
  .fixture-frame-note { margin: 0 0 10px; color: #aab4c2; font-size: 11px; }
  .fixture-runner { padding: 18px; }
  .fixture-runner h1 { margin: 0; font-size: 20px; }
  .fixture-runner > p { max-inline-size: 72ch; color: #aab4c2; }
  .fixture-controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-block: 14px; }
  .fixture-preview { max-inline-size: 100%; overflow: auto; border: 1px solid #414a59; border-radius: 10px; background: #0c0f14; }
  .fixture-preview iframe { display: block; block-size: 820px; border: 0; background: #11151c; }
  .fixture-readiness { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: 8px; margin-block: 12px; }
  .fixture-check { padding: 10px 12px; border: 1px solid #343b48; border-radius: 8px; background: #1a1f28; }
  .fixture-check[data-state="ready"] { border-color: #18764f; color: #a7f3d0; }
  .fixture-check[data-state="failed"] { border-color: #a83939; color: #fecaca; }
  .fixture-log { margin: 8px 0 0; color: #aab4c2; font-size: 12px; }
  :root[data-theme="light"] { color-scheme: light; background: #e8ebef; color: #202630; --text-base: #202630; --text-weak: #515c69; --border-base: #aab2bd; --surface-raised-base: #f5f6f8; }
  :root[data-theme="light"] body { background: #e8ebef; }
  :root[data-theme="light"] .fixture-dialog { background: #fff; border-color: #b7c0ca; box-shadow: 0 16px 48px #0002; }
  :root[data-theme="light"] .fixture-dialog-header, :root[data-theme="light"] .fixture-dialog-footer { border-color: #b7c0ca; }
  :root[data-theme="light"] .fixture-dialog-header p, :root[data-theme="light"] .fixture-frame-note { color: #515c69; }
  :root[data-theme="light"] .fixture-button { background: #fff; border-color: #aab2bd; color: #202630; }
  @media (max-width: 520px) {
    .fixture-page { padding: 8px; }
    .fixture-dialog { max-block-size: calc(100dvh - 16px); }
    .fixture-dialog-header { padding: 12px; }
    .fixture-dialog-content { padding: 8px; }
    .fixture-dialog-footer { padding: 8px; }
    .fixture-runner { padding: 12px; }
  }
`

const style = document.createElement("style")
style.textContent = fixtureStyles
document.head.append(style)

const syntheticAccounts: WorkBuddyAccount[] = [
  {
    providerId: "workbuddy-1", connectionId: "fixture-connection-1", nick: "Mina Chen", phone: "16600001001",
    uid: "wb-demo-001", domain: "workbuddy.example", modelsCount: 8, sampleModel: "wb-pro",
    totalCredits: 12800,
    baseCredits: { remaining: 393.93, total: 500, used: 106.07, nextRefresh: "2027-01-01T00:00:00Z", earliestExpiry: null },
    rewardCredits: { remaining: 1760, total: 2160, used: 400, nextRefresh: null, earliestExpiry: "2026-12-09T09:54:31Z" },
    rewardCreditPackages: {
      valid: [{ remaining: 1760, used: 400, expiresAt: "2099-01-31T12:00:00Z", source: "Registration reward" }],
      expired: [{ remaining: 0, used: 300, expiresAt: "2020-12-09T13:11:52Z", source: "Growth plan reward" }],
    },
    overviewCredits: { remaining: 12800, total: 18000, used: 5200, nextRefresh: null, earliestExpiry: null },
    monthlyGrant: null, bonusRewards: null, recentUsed: 200,
    earliestExpiry: "2027-01-31", streakDays: 6, checkedInToday: false,
  },
  {
    providerId: "workbuddy-2", connectionId: "fixture-connection-2", nick: "Noah Park", phone: "16600001002",
    uid: "wb-demo-002", domain: "workbuddy.example", modelsCount: 5, sampleModel: "wb-code",
    totalCredits: 6240,
    baseCredits: { remaining: 6240, total: 7000, used: 760, nextRefresh: null, earliestExpiry: null },
    rewardCredits: null, overviewCredits: null,
    monthlyGrant: null, bonusRewards: null, recentUsed: 260,
    earliestExpiry: "2026-12-31", streakDays: 12, checkedInToday: true,
  },
  {
    providerId: "workbuddy-3", connectionId: "fixture-connection-3", nick: null, phone: null,
    uid: null, domain: "workbuddy.example", modelsCount: null, sampleModel: null,
    totalCredits: null, overviewCredits: null, baseCredits: null, rewardCredits: null,
    monthlyGrant: null, bonusRewards: null, recentUsed: null,
    earliestExpiry: null, streakDays: null, checkedInToday: null,
  },
]

function copyAccounts(accounts: WorkBuddyAccount[]) {
  return accounts.map((account) => ({ ...account }))
}

function FakeDialog(props: { title: string; description: string; footer: JSX.Element; children: JSX.Element }) {
  return (
    <section class="fixture-dialog" data-slot="dialog-content" role="dialog" aria-modal="false" aria-label={props.title}>
      <header class="fixture-dialog-header" data-slot="dialog-header">
        <div data-slot="dialog-title-group"><h1>{props.title}</h1><p>{props.description}</p></div>
      </header>
      <div class="fixture-dialog-content">{props.children}</div>
      <footer class="fixture-dialog-footer">{props.footer}</footer>
    </section>
  )
}

function FakeButton(props: { variant?: string; disabled?: boolean; busy?: boolean; onClick?: () => void; children: JSX.Element }) {
  return (
    <button class="fixture-button" type="button" data-variant={props.variant} disabled={props.disabled} aria-busy={props.busy} onClick={props.onClick}>
      {props.children}
    </button>
  )
}

function FixtureDialog() {
  let accounts = copyAccounts(syntheticAccounts)
  let closeCount = 0
  const calls: string[] = []
  const callLog = document.createElement("output")
  callLog.className = "fixture-log"
  callLog.setAttribute("aria-live", "polite")

  const updateLog = () => {
    callLog.textContent = `Mock RPC calls: ${calls.length ? calls.join(" → ") : "none yet"} · Close requests: ${closeCount}`
  }
  updateLog()

  const client = {
    rpc: (_definition: unknown) => ({
      get: async (_input: { refresh: boolean }, _options?: { signal?: AbortSignal }): Promise<WorkBuddySummaryResult> => {
        calls.push("get (local fixture)")
        updateLog()
        return { accounts: copyAccounts(accounts), combinedBalanceText: "Synthetic account balances", lastUpdated: Date.now(), stale: false }
      },
      checkinAll: async (_input: Record<string, never>, _options?: { signal?: AbortSignal }) => {
        calls.push("checkinAll (simulated; no request sent)")
        const results = accounts.map((account) => {
          const canClaim = account.checkedInToday === false
          if (canClaim) account.checkedInToday = true
          return {
            providerId: account.providerId,
            success: canClaim,
            creditAdded: canClaim ? 125 : 0,
            streakDays: account.streakDays ?? 0,
            ...(!canClaim && account.checkedInToday === null ? { message: "Fixture status unavailable" } : {}),
          }
        })
        updateLog()
        return {
          results,
          claimedCount: results.filter((result) => result.success).length,
          totalAdded: results.reduce((sum, result) => sum + result.creditAdded, 0),
          accounts: copyAccounts(accounts),
          combinedBalanceText: "Synthetic account balances",
        }
      },
    }),
  }

  const ui = { Dialog: FakeDialog, Button: FakeButton }

  return (
    <div class="fixture-page">
      <p class="fixture-frame-note">Standalone component fixture · synthetic data · all RPC methods are local mocks; no network or check-in service is contacted.</p>
      <WorkBuddyDialog
        dialog={{ close: () => { closeCount++; updateLog() } } as never}
        ui={ui}
        client={client}
        signal={new AbortController().signal}
      />
      {callLog}
    </div>
  )
}

type FixtureWindow = Window & { workbuddyFixtureFrame?: true }
type Readiness = { name: string; state: "ready" | "failed"; detail: string }

function FixtureRunner() {
  let frame!: HTMLIFrameElement
  let readiness!: HTMLOutputElement
  let wideCard!: HTMLOutputElement
  let narrowCard!: HTMLOutputElement
  let summary!: HTMLOutputElement

  const paintFrame = () => new Promise<void>((resolve) => {
    const child = frame.contentWindow!
    child.requestAnimationFrame(() => child.requestAnimationFrame(() => resolve()))
  })

  const setViewport = async (width: number) => {
    frame.style.inlineSize = `${width}px`
    await paintFrame()
  }

  const inspectViewport = (name: string, width: number): Readiness => {
    const child = frame.contentWindow as FixtureWindow | null
    const doc = child?.document
    const cards = doc?.querySelectorAll(".wb-account-card")
    const stats = doc?.querySelector<HTMLElement>(".wb-stats-grid")
    if (!child || !doc || !stats || !cards) return { name, state: "failed", detail: "Fixture frame has not mounted." }

    const actualWidth = child.innerWidth
    const noHorizontalOverflow = doc.documentElement.scrollWidth <= actualWidth
    const hasThreeAccounts = cards.length === syntheticAccounts.length
    const columns = child.getComputedStyle(stats).gridTemplateColumns.trim().split(/\s+/).length
    const expectedColumns = width <= 520 ? 1 : 2
    const passes = noHorizontalOverflow && hasThreeAccounts && columns === expectedColumns
    return {
      name,
      state: passes ? "ready" : "failed",
      detail: `${actualWidth}px viewport · ${cards.length} cards · ${columns} stats column${columns === 1 ? "" : "s"} · ${noHorizontalOverflow ? "no horizontal overflow" : "horizontal overflow detected"}`,
    }
  }

  const showResults = (results: Readiness[]) => {
    const card = (target: HTMLElement, result: Readiness) => {
      target.dataset.state = result.state
      target.textContent = `${result.state === "ready" ? "READY" : "CHECK"} · ${result.name}: ${result.detail}`
    }
    const wide = results.find((result) => result.name === "Wide")
    const narrow = results.find((result) => result.name === "Narrow")
    if (wide) card(wideCard, wide)
    if (narrow) card(narrowCard, narrow)
    readiness.textContent = results.every((result) => result.state === "ready") ? "Both responsive previews are ready." : "One or more responsive checks need attention."
    summary.textContent = readiness.textContent
  }

  const checkBoth = async () => {
    await setViewport(1160)
    const wide = inspectViewport("Wide", 1160)
    await setViewport(390)
    const narrow = inspectViewport("Narrow", 390)
    showResults([wide, narrow])
  }

  return (
    <main class="fixture-runner">
      <h1>WorkBuddy · Standalone Dialog Fixture</h1>
      <p>Renders the real <code>src/workbuddy/dialog.tsx</code> with fake host UI components and synthetic accounts. The client exposes only local mock RPC methods—there is no network access or real check-in.</p>
      <div class="fixture-controls" aria-label="Responsive preview controls">
        <button class="fixture-button" type="button" onClick={() => void setViewport(1160)}>Wide preview · 1160px</button>
        <button class="fixture-button" type="button" onClick={() => void setViewport(390)}>Narrow preview · 390px</button>
        <button class="fixture-button" type="button" onClick={() => { frame.contentDocument!.documentElement.dataset.theme = "light" }}>Light theme</button>
        <button class="fixture-button" type="button" onClick={() => { frame.contentDocument!.documentElement.dataset.theme = "dark" }}>Dark theme</button>
        <button class="fixture-button" type="button" onClick={() => void checkBoth()}>Check wide + narrow readiness</button>
      </div>
      <output ref={readiness} class="fixture-log" role="status">Choose a preview size or run both readiness checks.</output>
      <div class="fixture-readiness" aria-label="Responsive readiness results">
        <output ref={wideCard} class="fixture-check" data-state="pending">Wide: not checked</output>
        <output ref={narrowCard} class="fixture-check" data-state="pending">Narrow: not checked</output>
      </div>
      <output ref={summary} class="fixture-log" aria-live="polite">Ready when checked.</output>
      <div class="fixture-preview">
        <iframe
          ref={frame!}
          title="WorkBuddy dialog using synthetic account data"
          src="/tests/workbuddy/dialog.html?frame=1&theme=light"
          style={{ "inline-size": "1160px" }}
        />
      </div>
    </main>
  )
}

if (new URLSearchParams(location.search).has("frame")) {
  document.documentElement.dataset.fixture = "frame"
  document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") ?? "light"
  render(() => <FixtureDialog />, root)
  Object.assign(window, { workbuddyFixtureFrame: true })
} else {
  render(() => <FixtureRunner />, root)
}
