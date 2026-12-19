import type { ProviderProxyState, ProviderProxyTestResult, ProviderProxyModelTestResult } from "../../src/provider-proxy/types"
import type { DialogHub } from "./dialog-hub"
import { addSidebarAction, sidebarActionKey } from "./sidebar-action"
import { addableProviders, displayedProviders, updateSelection } from "./shared/proxy-selection"
import { currentServer, unwrapResponse } from "./util"

const ID = "provider-proxy"
const URL_FIELD = "odm-proxy-url"
const MAX_MODELS = 10

export function setupProviderProxy(ctx: WindowContext, hub: DialogHub): void {
  const { Composer, Dialog, I18n, Layout, Server, Servers } = ctx.services
  const url = ctx.CreateEditor("")
  const changed = ctx.CreateSignal()
  const t = (key: string) => I18n.T(`proxy.${key}`)
  I18n.Changed.Connect(() => changed.Fire())
  url.Changed.Connect(() => changed.Fire())

  let state: ProviderProxyState | undefined
  let scope: ServerRequestOptions | undefined
  let selected: string[] = []
  let modelProvider = ""
  let models: string[] = []
  let results: ProviderProxyModelTestResult[] = []
  let error = ""
  let notice = ""
  let busy = false
  let confirmReset = false
  let revision = 0

  function clearTests() {
    modelProvider = ""
    models = []
    results = []
    notice = ""
  }

  function apply(next: ProviderProxyState) {
    state = next
    selected = [...next.selectedProviders]
    url.SetText(next.proxyUrl)
  }

  async function rpc<T>(target: ServerRequestOptions, method: string, input: object = {}): Promise<T> {
    const response = await Server.RpcAsync(ID, method, input, target)
    if (!response.ok) throw new Error(method)
    return unwrapResponse(response) as T
  }

  function operation(failure: string, run: (target: ServerRequestOptions, current: () => boolean) => Promise<void>) {
    if (busy || !scope) return
    const target = scope
    const token = revision
    const current = () => revision === token && Dialog.IsOpen(ID)
    busy = true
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
          busy = false
          changed.Fire()
        }
      }
    })
  }

  function open() {
    if (Dialog.IsOpen(ID)) return
    revision++
    busy = false
    confirmReset = false
    state = undefined
    clearTests()
    const directory = Composer.Active() ? Composer.Directory() : undefined
    scope = { server: currentServer(Servers), directory: directory || undefined, timeout: 55 }
    hub.set(ID)
    Dialog.Open(ID)
    operation("loadError", async (target, current) => {
      const next = await rpc<ProviderProxyState>(target, "getState")
      if (current()) apply(next)
    })
  }

  function dismiss() {
    revision++
    scope = undefined
    if (hub.active() === ID) hub.set(null)
  }

  function close() {
    dismiss()
    Dialog.Close()
  }

  function changeSelection(id: string, checked: boolean) {
    if (busy || !state || state.recoveryRequired) return
    selected = updateSelection(selected, id, checked)
    clearTests()
    changed.Fire()
  }

  function save(testProvider?: string) {
    if (!state || state.recoveryRequired || busy) return
    const proxyUrl = url.Text().trim()
    if (!/^http:\/\/(?:\[[\da-f:.]+\]|[^\s\/:@?#]+)(?::\d{1,5})?\/?$/i.test(proxyUrl)) {
      error = t("invalidUrl")
      Layout.Focus(URL_FIELD)
      changed.Fire()
      return
    }
    const selectedProviders = [...selected]
    if (testProvider && !selectedProviders.includes(testProvider)) return
    clearTests()
    operation(testProvider ? "connectionError" : "saveError", async (target, current) => {
      const next = await rpc<ProviderProxyState>(target, "configure", { proxyUrl, selectedProviders })
      if (!current()) return
      apply(next)
      if (!testProvider) {
        notice = t("saved")
        return
      }
      if (next.recoveryRequired) return
      const result = await rpc<ProviderProxyTestResult>(target, "testConnection", { providerID: testProvider })
      if (!current()) return
      state = { ...next, lastTest: result }
      if (result.ok) modelProvider = testProvider
    })
  }

  function testModels() {
    if (busy || !modelProvider || !models.length || state?.recoveryRequired) return
    const providerID = modelProvider
    const modelIDs = [...models]
    results = []
    operation("testError", async (target, current) => {
      // The existing RPC runs tests sequentially; use its maximum request timeout.
      const next = await rpc<ProviderProxyModelTestResult[]>({ ...target, timeout: 300 }, "testModels", { providerID, modelIDs })
      if (current()) results = next
    })
  }

  function reset() {
    if (!state?.recoveryRequired || !confirmReset) return
    operation("resetError", async (target, current) => {
      const next = await rpc<ProviderProxyState>(target, "reset", { confirm: true })
      if (!current()) return
      clearTests()
      apply(next)
      confirmReset = false
      notice = t("resetDone")
    })
  }

  function render(view: View): UiNode {
    const addable = addableProviders(state, selected)
    const provider = state && url.Text().trim() === state.proxyUrl
      ? state.providers.find((entry) => entry.id === modelProvider)
      : undefined
    const staleSelection = (id: string) => !selected.includes(id) && state?.selectedProviders.includes(id)
    return (
      <frame direction="col" w="full" h="full" minH={0} focusReturn={sidebarActionKey(ID)}>
        <dialogHeader title={t("title")} description={t("description")} closeLabel={I18n.T("common.close")} />
        <col w="full" grow={1} minH={0} shrink scrollY px={16} pb={16} gap={12}>
          {busy && !state ? <loader size={16} /> : null}
          {error ? <text role="alert" color="status-danger" wrap>{error}</text> : null}
          {notice ? <text role="status" color="status-success" wrap>{notice}</text> : null}
          {state?.recoveryRequired ? (
            <col gap={8} pad={12} radius={8} fill="status-warning-bg">
              <text weight="semibold">{t("recovery")}</text>
              <text wrap>{t("recoveryBody")}</text>
              {confirmReset ? (
                <row gap={8} wrap>
                  <button key="odm-proxy-cancel-reset" text={I18n.T("common.cancel")} disabled={busy} onPress={view.Handler(() => {
                    confirmReset = false
                    changed.Fire()
                    Layout.Focus("odm-proxy-review-reset")
                  })} />
                  <button text={t("resetConfirm")} variant="danger" disabled={busy} onPress={view.Handler(reset)} />
                </row>
              ) : <button key="odm-proxy-review-reset" text={t("reviewReset")} disabled={busy} onPress={view.Handler(() => {
                confirmReset = true
                changed.Fire()
                Layout.Focus("odm-proxy-cancel-reset")
              })} />}
            </col>
          ) : state ? (
            <col gap={10} w="full">
              <text weight="semibold">{t("address")}</text>
              <field key={URL_FIELD} editor={url} w="full" label={t("address")} placeholder="http://proxy.example:8080" disabled={busy} />
              <text size={12} color="text-weak" wrap>{t("connectionHint")}</text>
              {state.providersUnavailable ? <text color="status-warning" wrap>{t("providersUnavailable")}</text> : null}
              {addable.length ? (
                <select key="add-provider" label={t("addProvider")} placeholder={t("addProvider")} disabled={busy}
                  options={addable.map(({ id, name }) => ({ value: id, label: name }))}
                  onChange={view.Handler(({ value }) => { if (value && addable.some(({ id }) => id === value)) changeSelection(value, true) })} />
              ) : null}
              {displayedProviders(state, selected).map(({ id, name, available }) => (
                <row key={id} gap={10} align="center" wrap w="full" justify="between">
                  <checkbox text={name} checked={selected.includes(id)} disabled={busy}
                    description={available ? staleSelection(id) ? t("removedPending") : undefined : t("unavailable")}
                    onChange={view.Handler(({ checked }) => changeSelection(id, checked === true))} />
                  <button size="small" text={t("testConnection")} disabled={busy || !available || !selected.includes(id)}
                    onPress={view.Handler(() => save(id))} />
                </row>
              ))}
              {state.lastTest ? <text role="status" color={state.lastTest.ok ? "status-success" : "status-danger"} wrap>{state.lastTest.message}</text> : null}
              {provider ? (
                <col gap={8} w="full">
                  <divider />
                  <text weight="semibold" wrap>{t("modelTests")} · {provider.name}</text>
                  <text size={12} color="text-weak" wrap>{t("modelHint")}</text>
                  {provider.models.map(({ id, name }) => (
                    <checkbox key={id} text={name} checked={models.includes(id)} disabled={busy || (models.length >= MAX_MODELS && !models.includes(id))}
                      onChange={view.Handler(({ checked }) => {
                        if (checked && models.length >= MAX_MODELS) return
                        models = updateSelection(models, id, checked === true)
                        results = []
                        changed.Fire()
                      })} />
                  ))}
                  <button text={t("testModels")} variant="contrast" disabled={busy || !models.length} onPress={view.Handler(testModels)} />
                  {results.map((result) => (
                    <text key={result.modelID} color={result.ok ? "status-success" : "status-danger"} wrap>
                      {`${result.modelID} · ${I18n.Number(result.durationMs)} ms · ${result.message}`}
                    </text>
                  ))}
                </col>
              ) : null}
            </col>
          ) : null}
        </col>
        <divider />
        <row justify="end" gap={8} px={16} py={10}>
          <button text={t("save")} variant="contrast" loading={busy} disabled={busy || !state || state.recoveryRequired} onPress={view.Handler(() => save())} />
          <button text={I18n.T("common.close")} onPress={view.Handler(close)} />
        </row>
      </frame>
    )
  }

  hub.onReplaced(ID, dismiss)
  ctx.AddDialog({ id: ID, title: t("title"), size: "large", onDismiss: dismiss,
    render: (view) => view.Memo(ID, `${revision}:${changed.Version()}:${url.Version()}`, () => render(view)) })
  ctx.AddCommand({ id: "open-provider-proxy", title: t("open"), slash: { name: "provider-proxy" }, run: open })
  addSidebarAction(ctx, hub, { id: ID, order: 40, icon: "globe", label: () => t("title"), run: () => {
    if (Dialog.IsOpen(ID)) close()
    else open()
  } })
}
