import { For, Show, createSignal, onCleanup, onMount } from "solid-js"
import type { DialogHandle } from "@opencode/plugin/gui"
import { IcaUsageRpc, type IcaProviderUsage, type IcaUsageMode, type IcaUsageResult } from "./rpc.js"
import { displayedSpend, formatCredits, formatLocalDate, isApproximateWeek, statusKey, usedPercent } from "./view.js"

type Translate = (key: string, params?: Record<string, string | number>) => string

function ProviderColumn(props: { usage: IcaProviderUsage; t: Translate }) {
  const t = props.t
  const usage = () => props.usage
  const number = (value: number | null | undefined) => formatCredits(value) ?? t("icaUsage.unavailable")
  const date = (value: number | null | undefined) => formatLocalDate(value) ?? t("icaUsage.unavailable")
  const percent = () => usedPercent(usage())
  const weekKnown = () => usage().week.used !== null
  const status = () => {
    const key = statusKey(usage().status)
    return key ? t(key) : ""
  }
  const retry = () => {
    const at = usage().retryAfter
    return at ? t("icaUsage.retryAfter", { date: date(at) }) : ""
  }
  const basis = () => {
    const week = usage().week
    if (week.basis === "unknown") return t("icaUsage.basis.unknown")
    if (week.basis === "reset") return t("icaUsage.basis.reset")
    return t("icaUsage.basis.carried", { date: date(week.baselineAt) })
  }
  const updated = () => {
    const at = usage().observedAt
    if (at === null) return t("icaUsage.never")
    const via = usage().observedVia === "request" ? t("icaUsage.via.request") : t("icaUsage.via.probe")
    return `${date(at)} · ${via}`
  }
  return (
    <section class="odm-ica-usage-column" aria-label={usage().name}>
      <header class="odm-ica-usage-head">
        <div class="odm-ica-usage-name">{usage().name}</div>
        <div class="odm-ica-usage-muted">{usage().instance} · {usage().host}</div>
      </header>

      <Show when={status() || usage().stale || usage().notice}>
        <div role="status" class="odm-ica-usage-status">
          <Show when={status()}><div class="odm-ica-usage-error">{status()} {retry()}</div></Show>
          <Show when={usage().stale}><div>{t("icaUsage.stale")}</div></Show>
          <Show when={usage().notice === "probe_model_billed"}><div>{t("icaUsage.notice.billed")}</div></Show>
        </div>
      </Show>

      <div class="odm-ica-usage-hero">
        <div class="odm-ica-usage-hero-head">
          <span class="odm-ica-usage-muted">{weekKnown() ? t("icaUsage.thisWeek") : t("icaUsage.keyTotal")}</span>
          <Show when={percent() !== undefined}>
            <span class="odm-ica-usage-muted">{formatCredits(percent(), 1)}%</span>
          </Show>
        </div>
        <div class="odm-ica-usage-number">
          {isApproximateWeek(usage()) ? "≈" : ""}{number(displayedSpend(usage()))}
          <Show when={usage().weeklyLimit !== null}>
            <span class="odm-ica-usage-limit"> / {number(usage().weeklyLimit)}</span>
          </Show>
        </div>
        <Show when={percent() !== undefined}>
          <div
            class="odm-ica-usage-bar"
            classList={{ "odm-ica-usage-bar-warn": percent()! >= 80, "odm-ica-usage-bar-over": percent()! >= 100 }}
            role="progressbar"
            aria-valuemin="0"
            aria-valuemax={usage().weeklyLimit ?? 0}
            aria-valuenow={displayedSpend(usage()) ?? 0}
            aria-label={weekKnown() ? t("icaUsage.thisWeek") : t("icaUsage.keyTotal")}
          >
            <div class="odm-ica-usage-bar-fill" style={{ width: `${Math.min(100, Math.max(0, percent()!))}%` }} />
          </div>
        </Show>
        <Show when={!weekKnown() && usage().keySpend !== null}>
          <div class="odm-ica-usage-muted">{t("icaUsage.weekPending")}</div>
        </Show>
      </div>

      <dl class="odm-ica-usage-rows">
        <div><dt>{t("icaUsage.keyTotal")}</dt><dd>{number(usage().keySpend)}</dd></div>
        <div><dt>{t("icaUsage.baseline")}</dt><dd>{basis()}</dd></div>
        <div><dt>{t("icaUsage.resets")}</dt><dd>{t("icaUsage.estimated", { date: date(usage().week.nextReset) })}</dd></div>
        <div><dt>{t("icaUsage.updated")}</dt><dd>{updated()}</dd></div>
      </dl>

      <div class="odm-ica-usage-models">
        <div class="odm-ica-usage-muted">{t("icaUsage.freeModels")} ({usage().freeModels.length})</div>
        <Show when={usage().freeModels.length > 0} fallback={<div class="odm-ica-usage-muted">{t("icaUsage.unavailable")}</div>}>
          <ul class="odm-ica-usage-chips">
            <For each={usage().freeModels}>{(model) => <li>{model}</li>}</For>
          </ul>
        </Show>
      </div>
    </section>
  )
}

export function IcaUsageDialog(props: {
  dialog: DialogHandle
  ui: any
  client: { rpc(definition: typeof IcaUsageRpc): { get(input: { mode: IcaUsageMode }, options?: { signal?: AbortSignal }): Promise<unknown> } }
  t: Translate
  initialResult?: IcaUsageResult
  onResultChange?: (result: IcaUsageResult) => void
}) {
  const ui = props.ui
  const t = props.t
  const [result, setResult] = createSignal<IcaUsageResult | undefined>(props.initialResult)
  const [loading, setLoading] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const controller = new AbortController()
  let disposed = false
  onCleanup(() => {
    disposed = true
    controller.abort()
  })

  async function load(mode: IcaUsageMode) {
    if (loading()) return
    setLoading(true)
    setFailed(false)
    try {
      const response = await props.client.rpc(IcaUsageRpc).get({ mode }, { signal: controller.signal }) as IcaUsageResult
      if (!disposed) {
        setResult(response)
        props.onResultChange?.(response)
      }
    } catch {
      // Exception text may carry request details; show a generic message only.
      if (!disposed) setFailed(true)
    } finally {
      if (!disposed) setLoading(false)
    }
  }

  onMount(() => void load("open"))

  return (
    <ui.Dialog
      title={t("icaUsage.title")}
      description={t("icaUsage.description")}
      size="x-large"
      footer={<ui.Button variant="neutral" onClick={() => props.dialog.close()}>{t("icaUsage.close")}</ui.Button>}
    >
      <div class="odm-ica-usage">
        <div class="odm-ica-usage-top">
          <ui.Button variant="ghost" onClick={() => void load("refresh")} disabled={loading()} busy={loading()}>
            {t("icaUsage.refresh")}
          </ui.Button>
        </div>
        <Show when={loading() && !result()}><div class="odm-ica-usage-muted">{t("icaUsage.loading")}</div></Show>
        <Show when={failed()}>
          <div role="status" class="odm-ica-usage-status odm-ica-usage-error">{t("icaUsage.error.generic")}</div>
        </Show>
        <Show when={result() && result()!.providers.length === 0}>
          <div class="odm-ica-usage-status">{t("icaUsage.empty")}</div>
        </Show>
        <div class="odm-ica-usage-grid">
          <For each={result()?.providers ?? []}>{(usage) => <ProviderColumn usage={usage} t={t} />}</For>
        </div>
        <div class="odm-ica-usage-muted odm-ica-usage-note">{t("icaUsage.note")}</div>
      </div>
    </ui.Dialog>
  )
}
