import type { ProviderProxyHealth, ProviderProxyState, ProviderProxyTestResult, ProviderProxyModelTestResult } from "../server/types"
import type { DialogHub } from "../../shared/gui/dialog-hub"
import { createStyle } from "../../shared/gui/style"
import { addSidebarAction } from "../../shared/gui/sidebar-action"
import { addWideDialog, type DialogControls } from "../../shared/gui/wide-dialog"
import { addableProviders, displayedProviders, updateSelection } from "./selection"
import { currentServer, unwrapResponse } from "../../shared/gui/util"

const ID = "provider-proxy"
const URL_FIELD = "odm-proxy-url"
const REVIEW_RESET = "odm-proxy-review-reset"
const CANCEL_RESET = "odm-proxy-cancel-reset"
const MAX_MODELS = 10
const EXAMPLE_PROXY_URL = "http://proxy.emea.ibm.com:8080"
const GOOGLE_REGIONS_URL = "https://ai.google.dev/gemini-api/docs/available-regions"
const HEALTH_INTERVAL_SECONDS = 15 * 60
const PROXY_URL = /^http:\/\/(?:\[[\da-f:.]+\]|[^\s\/:@?#]+)(?::\d{1,5})?\/?$/i

type Operation = "save" | "connection" | "models" | "reset" | "load"

export function setupProviderProxy(ctx: WindowContext, hub: DialogHub): void {
  const { Composer, I18n, Layout, Server, Servers, System } = ctx.services
  // A hot reload keeps memoized nodes, and the old script's handlers, when their version is unchanged.
  const load = System.RandomId()
  const url = ctx.CreateEditor("")
  const changed = ctx.CreateSignal()
  const style = createStyle(ctx, changed)
  const t = (key: string, args?: Record<string, string | number>) => I18n.T(`proxy.${key}`, args)
  I18n.Changed.Connect(() => changed.Fire())
  url.Changed.Connect(() => {
    // Editing the address invalidates a passed connection test, as in the legacy dialog.
    if (state && url.Text() !== shownUrl) {
      shownUrl = url.Text()
      clearModelStage()
      notice = ""
      if (urlError && PROXY_URL.test(url.Text().trim())) urlError = false
    }
    changed.Fire()
  })

  let state: ProviderProxyState | undefined
  let scope: ServerRequestOptions | undefined
  let shownUrl = ""
  let selected: string[] = []
  let modelProvider = ""
  let models: string[] = []
  let results: ProviderProxyModelTestResult[] = []
  let error = ""
  let notice = ""
  let urlError = false
  let running: Operation | undefined
  let testingProvider = ""
  let confirmReset = false
  let revision = 0

  function clearModelStage() {
    modelProvider = ""
    models = []
    results = []
  }

  function apply(next: ProviderProxyState) {
    state = next
    selected = [...next.selectedProviders]
    shownUrl = next.proxyUrl || EXAMPLE_PROXY_URL
    url.SetText(shownUrl)
  }

  async function rpc<T>(target: ServerRequestOptions, method: string, input: object = {}): Promise<T> {
    const response = await Server.RpcAsync(ID, method, input, target)
    if (!response.ok) throw new Error(method)
    return unwrapResponse(response) as T
  }

  function operation(kind: Operation, failure: string, run: (target: ServerRequestOptions, current: () => boolean) => Promise<void>) {
    if (running || !scope) return
    const target = scope
    const token = revision
    const current = () => revision === token && isOpen()
    running = kind
    error = ""
    notice = ""
    changed.Fire()
    task.spawn(async () => {
      try {
        await run(target, current)
      } catch {
        if (current()) error = t(failure)
      } finally {
        if (current()) {
          running = undefined
          testingProvider = ""
          changed.Fire()
        }
      }
    })
  }

  function isOpen() {
    return hub.active() === ID
  }

  function open() {
    if (isOpen()) return
    revision++
    running = undefined
    testingProvider = ""
    confirmReset = false
    urlError = false
    error = ""
    notice = ""
    state = undefined
    clearModelStage()
    const directory = Composer.Active() ? Composer.Directory() : undefined
    scope = { server: currentServer(Servers), directory: directory || undefined, timeout: 55 }
    show()
    operation("load", "loadError", async (target, current) => {
      const next = await rpc<ProviderProxyState>(target, "getState")
      if (current()) apply(next)
    })
    task.spawn(checkHealth)
  }

  function dismiss() {
    revision++
    scope = undefined
    running = undefined
  }

  function close() {
    if (!isOpen()) return
    hub.set(null)
    dismiss()
  }

  function changeSelection(id: string, enabled: boolean) {
    if (running || !state || state.recoveryRequired) return
    selected = updateSelection(selected, id, enabled)
    clearModelStage()
    notice = ""
    changed.Fire()
  }

  function proxyUrl(): string | undefined {
    const value = url.Text().trim()
    if (PROXY_URL.test(value)) {
      urlError = false
      return value
    }
    urlError = true
    Layout.Focus(URL_FIELD)
    changed.Fire()
    return undefined
  }

  function providerName(id: string) {
    return state?.providers.find((provider) => provider.id === id)?.name ?? id
  }

  async function configure(target: ServerRequestOptions, address: string, current: () => boolean) {
    const next = await rpc<ProviderProxyState>(target, "configure", { proxyUrl: address, selectedProviders: [...selected] })
    if (current()) apply(next)
    return next
  }

  function save() {
    if (!state || state.recoveryRequired || running) return
    const address = proxyUrl()
    if (!address) return
    operation("save", "saveError", async (target, current) => {
      await configure(target, address, current)
      if (current()) notice = t("saved")
      task.spawn(checkHealth)
    })
  }

  // As in the legacy dialog, a connection test saves the draft first and tests the saved route.
  function testConnection(providerID: string) {
    if (!state || state.recoveryRequired || running || !selected.includes(providerID)) return
    const address = proxyUrl()
    if (!address) return
    clearModelStage()
    testingProvider = providerID
    operation("connection", "connectionError", async (target, current) => {
      let failure = "saveError"
      try {
        const saved = await configure(target, address, current)
        if (!current() || saved.recoveryRequired) return
        failure = "connectionError"
        const result = await rpc<ProviderProxyTestResult>(target, "testConnection", { providerID })
        if (!current()) return
        if (result.ok) notice = t("connectionNotice", { name: providerName(providerID), message: result.message })
        else error = result.message
        const refreshed = await rpc<ProviderProxyState>(target, "getState").catch(() => undefined)
        if (!current()) return
        state = refreshed ?? { ...saved, lastTest: result }
        if (result.ok) modelProvider = providerID
      } catch {
        if (current()) error = t(failure)
      }
    })
  }

  function toggleModel(id: string, enabled: boolean) {
    if (running) return
    if (enabled && (models.includes(id) || models.length >= MAX_MODELS)) return
    models = updateSelection(models, id, enabled)
    results = []
    notice = ""
    changed.Fire()
  }

  function testModels() {
    if (running || !modelProvider || !models.length || models.length > MAX_MODELS || state?.recoveryRequired) return
    const providerID = modelProvider
    const modelIDs = [...models]
    results = []
    operation("models", "testError", async (target, current) => {
      // The RPC runs the models one after another; use its maximum request timeout.
      const next = await rpc<ProviderProxyModelTestResult[]>({ ...target, timeout: 300 }, "testModels", { providerID, modelIDs })
      if (!current()) return
      results = next
      notice = t("modelsDone", { passed: next.filter((result) => result.ok).length, total: next.length })
    })
  }

  function reset() {
    if (!state?.recoveryRequired || !confirmReset || running) return
    operation("reset", "resetError", async (target, current) => {
      const next = await rpc<ProviderProxyState>(target, "reset", { confirm: true })
      if (!current()) return
      clearModelStage()
      apply(next)
      confirmReset = false
      notice = t("resetDone")
    })
  }

  function hasChanges() {
    return !!state && (url.Text().trim() !== state.proxyUrl ||
      selected.length !== state.selectedProviders.length ||
      selected.some((id) => !state!.selectedProviders.includes(id)))
  }

  function weak(key: string, text: string, size = 12): UiNode {
    return <text key={key} size={size} color="text-weak" lineHeight={size + 6} wrap>{text}</text>
  }

  function stepTitle(key: string, step: string, title: string): UiNode {
    return (
      <row key={key} gap={8} align="center">
        <box w={22} h={22} center radius={6} fill={style.tint("gold")}>
          <text size={11} weight="semibold">{step}</text>
        </box>
        <text size={13} weight="semibold" wrap>{title}</text>
      </row>
    )
  }

  function columnHeading(key: string, step: string, title: string, subtitle: string): UiNode {
    return (
      <row key={key} w="full" gap={10} align="center">
        <box w={29} h={29} center radius={15} fill={style.tint("gold")} border={style.edge("gold")}>
          <text size={11} weight="bold">{step}</text>
        </box>
        <col grow={1} shrink minW={0} gap={2}>
          <text size={15} weight="semibold" wrap>{title}</text>
          {weak("subtitle", subtitle)}
        </col>
      </row>
    )
  }

  function card(key: string, children: (UiNode | null)[]): UiNode {
    return <col key={key} w="full" gap={10} pad={13} radius={10} border="border-base" fill="surface-1">{children}</col>
  }

  function note(key: string, children: (UiNode | null)[], role?: "alert"): UiNode {
    return <col key={key} role={role} w="full" gap={6} px={14} py={12} radius={9} border={style.edge("warning")} fill={style.tint("warning")}>{children}</col>
  }

  function recovery(view: View): UiNode {
    const resetting = running === "reset"
    return note("recovery", [
      <text key="title" size={13} weight="semibold" wrap>{t("recovery")}</text>,
      weak("body", t("recoveryBody"), 13),
      weak("reset", t("recoveryReset"), 13),
      <button key={REVIEW_RESET} text={t("reviewReset")} variant="outline" disabled={confirmReset || resetting}
        help={confirmReset ? t("resetWarning") : undefined}
        onPress={view.Handler(() => {
          confirmReset = true
          changed.Fire()
          Layout.Focus(CANCEL_RESET)
        })} />,
      confirmReset ? (
        <col key="confirm" w="full" gap={8} pt={4}>
          <text key="warning" size={13} wrap>{t("resetWarning")}</text>
          <row key="actions" gap={8} wrap>
            <button key={CANCEL_RESET} text={I18n.T("common.cancel")} variant="outline" disabled={resetting} onPress={view.Handler(() => {
              confirmReset = false
              changed.Fire()
              Layout.Focus(REVIEW_RESET)
            })} />
            <button key="confirm-reset" text={resetting ? t("resetting") : t("resetConfirm")} variant="outline"
              label={`${t("resetConfirm")}. ${t("resetWarning")}`} disabled={resetting} onPress={view.Handler(reset)} />
          </row>
        </col>
      ) : null,
    ], "alert")
  }

  function providerRow(view: View, entry: { id: string; name: string; available: boolean }, index: number): UiNode {
    const busy = !!running
    const checked = selected.includes(entry.id)
    const active = state?.selectedProviders.includes(entry.id) ?? false
    const routeState = `${active ? t("activeSelected") : t("activeNone")}${entry.available ? "" : t("unavailableSuffix")}`
    return (
      <frame key={`provider-${entry.id}`} direction="row" w="full" minH={50} px={12} py={7} gap={12} align="center" justify="between" wrap
        fill={checked ? style.faint("gold") : undefined} border="border-base" borderSides={[index === 0 ? 0 : 1, 0, 0, 0]}
        opacity={entry.available ? 1 : 0.75}>
        <row key="choice" grow={1} shrink minW={0} gap={10} align="center" wrap>
          <text size={13} truncate>{entry.name}</text>
          <text size={12} mono color="text-weak" truncate>{entry.id}</text>
        </row>
        <row key="actions" gap={5} align="center" wrap shrink minW={0}>
          <col key="state" gap={1}>
            <text size={12} color={active ? "status-success" : "text-weak"} wrap>{routeState}</text>
            {checked !== active ? <text size={12} color="text-weak" wrap>{checked ? t("unsavedSelect") : t("unsavedRemove")}</text> : null}
          </col>
          {checked ? (
            <button key="test" text={t("testConnection")} variant="ghost" size="small" label={t("testConnectionFor", { name: entry.name })}
              loading={running === "connection" && testingProvider === entry.id} disabled={busy || !entry.available}
              onPress={view.Handler(() => testConnection(entry.id))} />
          ) : null}
          <button key="toggle" text={checked ? t("remove") : t("undoRemoval")} variant="ghost" size="small"
            label={checked ? t("removeLabel", { id: entry.id }) : t("restoreLabel", { id: entry.id })} disabled={busy}
            onPress={view.Handler(() => changeSelection(entry.id, !checked))} />
        </row>
      </frame>
    )
  }

  function connectionColumn(view: View, current: ProviderProxyState): UiNode {
    const busy = !!running
    const loading = running === "load"
    const addable = addableProviders(current, selected)
    const rows = displayedProviders(current, selected)
    const google = current.providers.some((provider) => provider.id === "google" && provider.available)
    return (
      <col key="connection" w="full" gap={11}>
        {columnHeading("heading", "1–3", t("connectionTitle"), t("connectionSubtitle"))}
        {card("address", [
          stepTitle("title", "1", t("address")),
          <col key="field" w="full" gap={7}>
            <text key="label" size={13} weight="semibold">{t("address")}</text>
            {weak("help", t("addressHelp", { example: EXAMPLE_PROXY_URL }), 13)}
            <field key={URL_FIELD} editor={url} w="full" label={t("address")} placeholder={EXAMPLE_PROXY_URL}
              help={t("addressHelp", { example: EXAMPLE_PROXY_URL })} invalid={urlError} disabled={loading || busy} />
            {urlError ? <text key="error" role="alert" size={13} color="status-danger" wrap>{t("invalidUrl")}</text> : null}
          </col>,
        ])}
        {card("providers", [
          stepTitle("title", "2", t("selectProviders")),
          <row key="head" w="full" gap={16} align="end" justify="between">
            <col grow={1} shrink minW={0}>{weak("help", t("selectHelp"), 13)}</col>
            <text size={12} color="text-weak" noWrap>{t("selectedCount", { count: selected.length })}</text>
          </row>,
          hasChanges() ? <text key="unsaved" size={13} color="status-warning" wrap>{t("unsaved")}</text> : null,
          current.providersUnavailable ? <text key="inventory" role="alert" size={13} color="status-danger" wrap>{t("providersUnavailable")}</text> : null,
          <col key="add" w="full" gap={7}>
            <text key="label" size={13} weight="semibold">{t("addProvider")}</text>
            {weak("help", t("addHelp"), 13)}
            <select key="odm-proxy-add" w="full" value="" label={t("addProvider")} help={t("addHelp")}
              placeholder={addable.length ? t("choose") : t("noneToAdd")} disabled={loading || busy || !addable.length}
              options={addable.map(({ id, name }) => ({ value: id, label: `${name} (${id})` }))}
              onChange={view.Handler(({ value }) => {
                if (value && addable.some(({ id }) => id === value)) changeSelection(value, true)
              })} />
          </col>,
          <box key="test-gap" h={2} />,
          stepTitle("test-title", "3", t("testTitle")),
          weak("test-help", t("testHelp"), 13),
          loading ? (
            <row key="loading" role="status" w="full" pad={18} gap={8} center>
              <loader size={14} />
              <text size={13} color="text-weak">{t("loading")}</text>
            </row>
          ) : (
            <col key="list" role="group" label={t("selectedProviders")} w="full" radius={9} border="border-base" clip>
              {rows.length ? rows.map((entry, index) => providerRow(view, entry, index))
                : <text key="empty" w="full" pad={18} size={13} color="text-weak" textAlign="center" wrap>{t("noneSelected")}</text>}
            </col>
          ),
        ])}
        {google ? note("google", [
          <text key="title" size={13} weight="semibold" wrap>{t("googleTitle")}</text>,
          !current.selectedProviders.includes("google") ? weak("direct", t("googleDirect"), 13) : null,
          weak("regions", t("googleRegions"), 13),
          <button key="link" text={t("googleLink")} variant="ghost" size="small" onPress={view.Handler(() => System.OpenExternal(GOOGLE_REGIONS_URL))} />,
        ]) : null}
        {weak("fallback", t("fallbackNote"))}
      </col>
    )
  }

  function modelColumn(view: View, current: ProviderProxyState): UiNode {
    const busy = !!running
    const provider = current.providers.find((entry) => entry.id === modelProvider && entry.available)
    return (
      <col key="models" w="full" gap={12}>
        {columnHeading("heading", "4", t("modelTests"), t("modelSubtitle"))}
        {provider ? (
          <col key="panel" role="group" label={t("modelsLabel", { name: provider.name })} w="full" gap={10}>
            {weak("help", t("modelHelp", { name: provider.name, id: provider.id }), 13)}
            {provider.models.length ? (
              <row key="list" role="group" label={t("modelsLabel", { name: provider.name })} w="full" gap={6} wrap align="start">
                {provider.models.map((model) => {
                  const checked = models.includes(model.id)
                  const result = results.find((item) => item.modelID === model.id)
                  return (
                    <col key={`model-${model.id}`} grow={1} shrink w={narrow() ? "full" : "45%"} minW={narrow() ? 0 : 180} gap={4} clip pad={9} radius={7}
                      border={checked ? style.edge("gold") : "border-base"} fill={checked ? style.tint("gold") : "bg-base"}>
                      <checkbox key="check" w="full" shrink minW={0} text={model.name} description={model.id} help={`${model.name} · ${model.id}`} checked={checked}
                        disabled={busy || (models.length >= MAX_MODELS && !checked)}
                        onChange={view.Handler(({ checked }) => toggleModel(model.id, checked === true))} />
                      {result ? (
                        <text key="result" pl={26} size={12} lineHeight={17} color={result.ok ? "status-success" : "status-danger"} wrap>
                          {t("modelResult", { status: result.ok ? t("passed") : t("failed"), duration: I18n.Number(result.durationMs), message: result.message })}
                        </text>
                      ) : null}
                    </col>
                  )
                })}
              </row>
            ) : <text key="empty" w="full" pad={18} size={13} color="text-weak" textAlign="center" wrap>{t("noModels")}</text>}
            {weak("count", t("modelCount", { count: models.length }))}
            <row key="action" w="full" gap={10} align="center" wrap>
              {style.button(view, { key: "test", text: t("testModels"), accent: "gold", small: true, loading: running === "models",
                disabled: busy || !models.length, onPress: testModels })}
              <text size={13} color="text-weak" shrink minW={0} wrap>{t("costNote")}</text>
            </row>
          </col>
        ) : (
          <col key="placeholder" w="full" pad={16} radius={9} border="border-base">
            {weak("text", t("modelPlaceholder"), 13)}
          </col>
        )}
      </col>
    )
  }

  function narrow() {
    return Layout.Narrow()
  }

  function render(view: View, controls: DialogControls): UiNode {
    const current = state
    const loading = running === "load"
    const stacked = narrow()
    const lastTest = current?.lastTest
    return (
      <col key="proxy-dialog" w="full" h="full" minH={0}>
        {controls.headerClose()}
        <col key="header" w="full" pr={24}>
          <dialogHeader title={t("title")} description={t("description")} hideClose />
        </col>
        <col w="full" grow={1} minH={0} shrink scrollY px={16} pb={16} pt={4} gap={18}>
          {loading && !current ? (
            <row key="loading" role="status" w="full" pad={18} gap={8} center>
              <loader size={14} />
              <text size={13} color="text-weak">{t("loading")}</text>
            </row>
          ) : null}
          {current?.recoveryRequired ? recovery(view) : null}
          {current && !current.recoveryRequired ? (
            <frame key="layout" direction={stacked ? "col" : "row"} w="full" radius={11} border="border-base" fill="bg-base" clip>
              <col key="connection-column" w={stacked ? "full" : "41%"} grow={stacked ? undefined : 82} minW={0} shrink px={stacked ? 14 : 18} py={stacked ? 14 : 16}>
                {connectionColumn(view, current)}
              </col>
              <frame key="model-column" direction="col" w={stacked ? "full" : "59%"} grow={stacked ? undefined : 118} minW={0} shrink
                px={stacked ? 14 : 18} py={stacked ? 14 : 16} fill={style.faint("gold")} border="border-base"
                borderSides={stacked ? [1, 0, 0, 0] : [0, 0, 0, 1]}>
                {modelColumn(view, current)}
              </frame>
            </frame>
          ) : null}
          {error ? <text key="error" role="alert" size={13} color="status-danger" wrap>{error}</text> : null}
          {notice ? <text key="notice" role="status" size={13} color="status-success" wrap>{notice}</text> : null}
          {lastTest ? (
            <text key="last-test" size={12} color={lastTest.ok ? "status-success" : "status-danger"} wrap>
              {t("lastTest", { message: lastTest.message, date: I18n.Date(lastTest.at, "dateTime") })}
            </text>
          ) : null}
        </col>
        <divider />
        <row key="footer" justify="end" gap={8} px={16} py={10}>
          {style.button(view, { key: "save", text: t("save"), accent: "gold", loading: running === "save",
            disabled: loading || !current || !!current.recoveryRequired || !!running, onPress: save })}
          {controls.footerClose()}
        </row>
      </col>
    )
  }

  async function checkHealth() {
    if (checking) return
    checking = true
    changed.Fire()
    try {
      const response = await Server.RpcAsync(ID, "checkHealth", {}, { server: currentServer(Servers), timeout: 55 })
      const payload = unwrapResponse(response) as ProviderProxyHealth | undefined
      // Keep the last result on a failed RPC rather than reporting the proxy as down.
      if (response.ok && payload) {
        health = payload
        failed = false
      } else failed = true
    } catch {
      failed = true
    } finally {
      checking = false
      scheduleHealth()
      changed.Fire()
    }
  }

  // One check every interval, counted from the last one, so an extra check on open does not
  // add another soon after.
  function scheduleHealth() {
    if (nextCheck) task.cancel(nextCheck)
    nextAt = System.Now() + HEALTH_INTERVAL_SECONDS * 1000
    nextCheck = task.delay(HEALTH_INTERVAL_SECONDS, () => {
      nextCheck = undefined
      task.spawn(checkHealth)
    })
  }

  function healthSummary(): string | undefined {
    changed.Version()
    if (checking && !health) return t("health.checking")
    // Without a result yet, say when the next check runs so the action does not look broken.
    if (!health) return nextAt ? t(failed ? "health.failedNext" : "health.waiting", { time: I18n.Date(nextAt, "time") }) : undefined
    switch (health.status) {
      case "idle": return t("health.idle")
      case "ok": return health.latencyMs === null ? t("health.ok") : t("health.okLatency", { ms: I18n.Number(health.latencyMs) })
      case "partial": return t("health.partial")
      case "unreachable": return t("health.unreachable")
    }
  }

  function failureReason(reason: string) {
    const [stage, status] = reason.split(":")
    if (stage === "connect") return status ? t("health.reasonConnectStatus", { status }) : t("health.reasonConnect")
    return t(`health.reason.${stage}`)
  }

  function healthDetail(): string | undefined {
    changed.Version()
    if (!health) return nextAt ? t("health.detailNext", { title: t("title"), time: I18n.Date(nextAt, "time") }) : undefined
    if (health.status === "idle") return undefined
    const failed = health.providers.filter((provider) => !provider.ok && provider.reason !== "endpoint")
    const parts = failed.length
      ? failed.map((provider) => t("health.failedProvider", { name: provider.name, reason: failureReason(provider.reason) }))
      : [healthSummary() ?? ""]
    return t("health.detail", { title: t("title"), status: parts.join("; "), date: I18n.Date(health.at, "time") })
  }

  let health: ProviderProxyHealth | undefined
  let checking = false
  let failed = false
  let nextAt = 0
  let nextCheck: TaskHandle | undefined
  task.spawn(checkHealth)
  ctx.Disposing.Connect(() => {
    if (nextCheck) task.cancel(nextCheck)
  })
  // Health belongs to the current server's saved settings.
  Servers.Changed.Connect(() => {
    health = undefined
    failed = false
    changed.Fire()
    task.spawn(checkHealth)
  })

  const show = addWideDialog(ctx, hub, {
    id: ID,
    title: () => t("title"),
    closeLabel: () => I18n.T("common.close"),
    close,
    render: (view, controls) =>
      view.Memo(ID, `${load}:${revision}:${changed.Version()}:${url.Version()}:${Layout.Narrow()}:${style.version()}`, () => render(view, controls)),
  })
  hub.onReplaced(ID, dismiss)
  ctx.AddCommand({ id: "open-provider-proxy", title: t("open"), slash: { name: "provider-proxy" }, run: open })
  addSidebarAction(ctx, hub, { id: ID, order: 40, icon: "globe", accent: "gold", label: () => t("title"), summary: healthSummary, help: healthDetail,
    run: () => {
      if (isOpen()) close()
      else open()
    } })
}
