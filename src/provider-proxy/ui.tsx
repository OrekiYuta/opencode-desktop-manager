import { For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { Command, TitlebarItem, type DialogHandle, type SetupContext } from "@opencode/plugin/gui"
import { ProviderProxyRpc, type ProviderProxyModelTestResult, type ProviderProxyState, type ProviderProxyTestResult } from "./rpc.js"
import { addableProviders, displayedProviders as selectionRows, updateSelection } from "./selection.js"

type ProviderProxyContext = SetupContext<any>

const DEFAULT_PROXY_URL = "http://proxy.emea.ibm.com:8080"
const GOOGLE_REGIONS_URL = "https://ai.google.dev/gemini-api/docs/available-regions"

export function setupProviderProxy(ctx: ProviderProxyContext) {
  const [open, setOpen] = createSignal(false)
  let dialog: DialogHandle | undefined

  function show() {
    if (open()) return
    setOpen(true)
    dialog = ctx.dialogs.open((handle) => {
      onCleanup(() => {
        dialog = undefined
        setOpen(false)
      })
      return <ProviderProxyDialog ctx={ctx} dialog={handle} />
    })
  }

  ctx.add(Command, (): Command => ({
    id: "open-provider-proxy",
    title: "Open Provider Proxy",
    description: "Choose which model providers use the HTTP proxy",
    group: "Provider Proxy",
    keywords: "proxy provider route network gemini google",
    run: show,
  }))

  // Match Session Manager's TitlebarItem entry so the feature is reachable from
  // the same desktop toolbar area without depending on private sidebar DOM.
  ctx.add(TitlebarItem, (): TitlebarItem => ({
    id: "provider-proxy",
    label: "Provider Proxy",
    title: "opencode-desktop-manager: Provider Proxy",
    icon: "globe",
    pressed: open(),
    run: () => {
      if (open()) dialog?.close()
      else show()
    },
  }))
}

function ProviderProxyDialog(props: { ctx: ProviderProxyContext; dialog: DialogHandle }) {
  const ctx = props.ctx
  const [state, setState] = createSignal<ProviderProxyState>()
  const [proxyUrl, setProxyUrl] = createSignal(DEFAULT_PROXY_URL)
  const [selected, setSelected] = createSignal<string[]>([])
  const [loading, setLoading] = createSignal(true)
  const [saving, setSaving] = createSignal(false)
  const [testing, setTesting] = createSignal<string[]>([])
  const [modelProviderID, setModelProviderID] = createSignal("")
  const [selectedModels, setSelectedModels] = createSignal<string[]>([])
  const [modelResults, setModelResults] = createSignal<ProviderProxyModelTestResult[]>([])
  const [modelTesting, setModelTesting] = createSignal(false)
  const [error, setError] = createSignal("")
  const [notice, setNotice] = createSignal("")
  const [urlError, setUrlError] = createSignal(false)
  const [confirmReset, setConfirmReset] = createSignal(false)
  const [resetting, setResetting] = createSignal(false)
  let urlInput: HTMLInputElement | undefined
  let reviewReset: HTMLButtonElement | undefined
  let cancelReset: HTMLButtonElement | undefined
  let disposed = false

  onCleanup(() => {
    disposed = true
  })

  async function load() {
    setLoading(true)
    setError("")
    try {
      const current = await ctx.client.rpc(ProviderProxyRpc).getState({})
      if (disposed) return
      applyState(current as ProviderProxyState)
    } catch {
      if (!disposed) setError("Could not load Provider Proxy settings. Check that the plugin server is connected and reopen this dialog.")
    } finally {
      if (!disposed) setLoading(false)
    }
  }

  function applyState(value: ProviderProxyState) {
    setState(value)
    setProxyUrl(value.proxyUrl || DEFAULT_PROXY_URL)
    setSelected([...value.selectedProviders])
  }

  onMount(() => void load())

  function updateSelected(providerID: string, enabled: boolean) {
    setSelected((current) => updateSelection(current, providerID, enabled))
    clearModelStage()
    setNotice("")
  }

  function clearModelStage() {
    setModelProviderID("")
    setSelectedModels([])
    setModelResults([])
  }

  function validProxyUrl(value: string) {
    try {
      const url = new URL(value)
      return url.protocol === "http:" &&
        !!url.hostname &&
        !url.username && !url.password &&
        url.pathname === "/" && !url.search && !url.hash
    } catch {
      return false
    }
  }

  async function save(): Promise<ProviderProxyState | undefined> {
    if (!state() || state()?.recoveryRequired || resetting()) return
    if (!validProxyUrl(proxyUrl().trim())) {
      setUrlError(true)
      urlInput?.focus()
      return
    }
    setUrlError(false)
    setSaving(true)
    setError("")
    setNotice("")
    try {
      const updated = await ctx.client.rpc(ProviderProxyRpc).configure({
        proxyUrl: proxyUrl().trim(),
        selectedProviders: selected(),
      })
      if (disposed) return
      applyState(updated as ProviderProxyState)
      setNotice("Provider routing saved. Changes apply to new model requests.")
      return updated as ProviderProxyState
    } catch (caught) {
      if (!disposed) setError(safeError(caught, "Could not save proxy settings."))
    } finally {
      if (!disposed) setSaving(false)
    }
  }

  async function testProvider(providerID: string) {
    if (state()?.recoveryRequired || !selected().includes(providerID)) return
    const saved = await save()
    if (!saved || disposed) return
    clearModelStage()
    setTesting((current) => current.includes(providerID) ? current : [...current, providerID])
    setError("")
    setNotice("")
    try {
      const result = await ctx.client.rpc(ProviderProxyRpc).testConnection({ providerID }) as unknown as ProviderProxyTestResult
      if (disposed) return
      if (result.ok) setNotice(`${providerLabel(providerID)}: ${result.message}`)
      else setError(result.message)
      const refreshed = await ctx.client.rpc(ProviderProxyRpc).getState({})
      if (!disposed) {
        applyState(refreshed as ProviderProxyState)
        if (result.ok) setModelProviderID(providerID)
      }
    } catch (caught) {
      if (!disposed) setError(safeError(caught, "Proxy connection test failed."))
    } finally {
      if (!disposed) setTesting((current) => current.filter((id) => id !== providerID))
    }
  }

  function toggleModel(modelID: string, enabled: boolean) {
    setSelectedModels((current) => {
      if (!enabled) return current.filter((id) => id !== modelID)
      if (current.includes(modelID) || current.length >= 10) return current
      return [...current, modelID]
    })
    setModelResults([])
    setNotice("")
  }

  async function testModels(providerID: string) {
    const modelIDs = selectedModels()
    if (providerID !== modelProviderID() || modelIDs.length < 1 || modelIDs.length > 10) return
    setModelTesting(true)
    setModelResults([])
    setError("")
    setNotice("")
    try {
      const results = await ctx.client.rpc(ProviderProxyRpc).testModels({ providerID, modelIDs }) as unknown as ProviderProxyModelTestResult[]
      if (disposed) return
      setModelResults(results)
      const passed = results.filter((result) => result.ok).length
      setNotice(`Model tests finished: ${passed} of ${results.length} passed. See each model for its result.`)
    } catch (caught) {
      if (!disposed) setError(safeError(caught, "Model tests could not be completed."))
    } finally {
      if (!disposed) setModelTesting(false)
    }
  }

  function providerLabel(providerID: string) {
    return state()?.providers.find((provider) => provider.id === providerID)?.name ?? providerID
  }

  async function reset() {
    if (!state()?.recoveryRequired || !confirmReset() || resetting()) return
    setResetting(true)
    setError("")
    try {
      const current = await ctx.client.rpc(ProviderProxyRpc).reset({ confirm: true })
      if (disposed) return
      applyState(current as ProviderProxyState)
      setConfirmReset(false)
      setNotice("Proxy settings reset. Provider Proxy no longer routes any provider; normal routing is restored.")
    } catch (caught) {
      if (!disposed) setError(safeError(caught, "Reset failed; the recovery guard remains active."))
    } finally { if (!disposed) setResetting(false) }
  }

  function openRegionsGuide() {
    void ctx.system.openExternal(GOOGLE_REGIONS_URL)
  }

  const googleAvailable = () => state()?.providers.some((provider) => provider.id === "google" && provider.available) ?? false
  const busy = () => saving() || resetting() || testing().length > 0 || modelTesting()
  const availableProviders = () => addableProviders(state(), selected())
  const displayedProviders = () => selectionRows(state(), selected())
  const modelProvider = () => state()?.providers.find((provider) => provider.id === modelProviderID())
  const modelProviderForTests = () => {
    const provider = modelProvider()
    return provider?.available ? provider : undefined
  }
  const hasChanges = () => {
    const saved = state()
    return !!saved && (proxyUrl().trim() !== saved.proxyUrl ||
      selected().length !== saved.selectedProviders.length ||
      selected().some((id) => !saved.selectedProviders.includes(id)))
  }
  const ui = ctx.ui

  return (
    <ui.Dialog
      title="Provider Proxy"
      description="Choose which model providers send requests through your HTTP proxy."
      size="x-large"
      footer={
        <>
          <ui.Button variant="ghost" onClick={() => props.dialog.close()}>Close</ui.Button>
          <ui.Button variant="contrast" busy={saving()} onClick={() => void save()} disabled={loading() || !state() || state()?.recoveryRequired || busy()}>
            Save changes
          </ui.Button>
        </>
      }
    >
      <div class="provider-proxy-container"><div class="provider-proxy-dialog">
        <Show when={state()?.recoveryRequired}>
          <div class="provider-proxy-region-note" role="alert">
            <strong>Provider Proxy settings require recovery</strong>
            <span>Saved settings are invalid or unavailable. The previous provider selection cannot be determined. Ordinary save and tests are disabled.</span>
            <span>Resetting removes every saved proxy selection. All providers return to normal routing, which may connect directly without this proxy.</span>
            <button type="button" ref={reviewReset} class="provider-proxy-action" disabled={confirmReset() || resetting()} aria-expanded={confirmReset()} aria-controls="provider-proxy-reset-confirm" onClick={() => { setConfirmReset(true); queueMicrotask(() => cancelReset?.focus()) }}>Review reset</button>
            <Show when={confirmReset()}>
              <div id="provider-proxy-reset-confirm" class="provider-proxy-reset-confirm">
                <p id="provider-proxy-reset-warning">Confirm reset: all provider selections will be erased and normal direct routing may resume.</p>
                <div class="provider-proxy-reset-actions">
                  <button type="button" ref={cancelReset} class="provider-proxy-action" disabled={resetting()} onClick={() => { setConfirmReset(false); queueMicrotask(() => reviewReset?.focus()) }}>Cancel</button>
                  <button type="button" class="provider-proxy-action" disabled={resetting()} aria-describedby="provider-proxy-reset-warning" onClick={() => void reset()}>{resetting() ? "Resetting…" : "Confirm reset and restore normal routing"}</button>
                </div>
              </div>
            </Show>
          </div>
        </Show>
        <Show when={!state()?.recoveryRequired}>
        <div class="provider-proxy-layout">
        <section class="provider-proxy-column provider-proxy-connection-column" aria-labelledby="provider-proxy-connection-title">
        <div class="provider-proxy-column-heading">
          <span class="provider-proxy-step-number" aria-hidden="true">1–3</span>
          <div><h2 id="provider-proxy-connection-title">Connection settings</h2><p>Proxy address, providers and connection tests</p></div>
        </div>
        <div class="provider-proxy-step-card">
        <div class="provider-proxy-step-title"><span aria-hidden="true">1</span> HTTP proxy address</div>
        <div class="provider-proxy-field">
          <label for="provider-proxy-url">HTTP proxy address</label>
          <p id="provider-proxy-url-help" class="provider-proxy-help">Use an HTTP proxy URL, for example <code>{DEFAULT_PROXY_URL}</code>. Credentials and paths are not accepted.</p>
          <input
            ref={urlInput}
            id="provider-proxy-url"
            type="url"
            required
            disabled={loading() || !state() || busy()}
            value={proxyUrl()}
            onInput={(event) => {
              setProxyUrl(event.currentTarget.value)
              clearModelStage()
              if (validProxyUrl(event.currentTarget.value.trim())) setUrlError(false)
              setNotice("")
            }}
            placeholder={DEFAULT_PROXY_URL}
            autocomplete="url"
            autocorrect="off"
            autocapitalize="none"
            spellcheck={false}
            aria-describedby={urlError() ? "provider-proxy-url-help provider-proxy-url-error" : "provider-proxy-url-help"}
            aria-invalid={urlError()}
          />
          <Show when={urlError()}><p id="provider-proxy-url-error" class="provider-proxy-message is-error">Enter a valid HTTP proxy URL without credentials or a path.</p></Show>
        </div>
        </div>

        <div class="provider-proxy-step-card">
        <div class="provider-proxy-step-title"><span aria-hidden="true">2</span> Select providers</div>
        <div class="provider-proxy-section-head">
          <div>
            <p>Select providers and save to apply routing. Compatibility depends on provider transports and plugins.</p>
          </div>
          <span class="provider-proxy-count">{selected().length} selected</span>
        </div>
        <Show when={hasChanges()}><p class="provider-proxy-unsaved">Unsaved changes — active routing remains unchanged until saved.</p></Show>
        <Show when={state()?.providersUnavailable}>
          <div class="provider-proxy-message is-error" role="alert">Provider inventory is unavailable. You can still remove saved selections; retry by reopening this dialog.</div>
        </Show>
        <div class="provider-proxy-field">
          <label for="provider-proxy-add">Add a configured provider</label>
          <p id="provider-proxy-add-help" class="provider-proxy-help">Providers with chat models in OpenCode's current inventory are listed; credentials may still be needed. Adding changes the draft until you save.</p>
          <select id="provider-proxy-add" aria-describedby="provider-proxy-add-help" disabled={loading() || !state() || busy() || availableProviders().length === 0} value="" onChange={(event) => {
            const id = event.currentTarget.value
            if (availableProviders().some((provider) => provider.id === id)) updateSelected(id, true)
            event.currentTarget.value = ""
          }}>
            <option value="">{availableProviders().length ? "Choose a provider…" : "No providers available to add"}</option>
            <For each={availableProviders()}>{(provider) => <option value={provider.id}>{provider.name} ({provider.id})</option>}</For>
          </select>
        </div>
        <div class="provider-proxy-step-title provider-proxy-test-heading"><span aria-hidden="true">3</span> Test proxy connection</div>
        <p class="provider-proxy-help">Tests check proxy CONNECT and TLS only; model requests are separate.</p>

        <Show when={loading()}>
          <div class="provider-proxy-loading" role="status">Loading configured providers…</div>
        </Show>

        <Show when={!loading()}>
          <div class="provider-proxy-list" role="group" aria-label="Selected providers">
            <For each={displayedProviders()}>
              {(provider) => {
                const checked = () => selected().includes(provider.id)
                const active = () => state()?.selectedProviders.includes(provider.id) ?? false
                const isTesting = () => testing().includes(provider.id)
                return (
                  <div class="provider-proxy-entry">
                    <div class={`provider-proxy-row${checked() ? " is-selected" : ""}${provider.available ? "" : " is-unavailable"}`}>
                      <div class="provider-proxy-choice">
                        <span class="provider-proxy-provider-name">{provider.name}</span>
                        <code>{provider.id}</code>
                      </div>
                      <div class="provider-proxy-row-actions">
                        <span class={`provider-proxy-route-state${active() ? " is-proxied" : ""}`}>
                          Active: {active() ? "Proxy selected" : "Not selected"}{!provider.available ? " (unavailable)" : ""}
                          <Show when={checked() !== active()}><br />Unsaved: {checked() ? "Select proxy" : "Remove proxy"}</Show>
                        </span>
                        <Show when={checked()}>
                          <ui.Button variant="ghost" size="small" busy={isTesting()} disabled={busy() || !provider.available} aria-label={`Test connection for ${provider.name}`} onClick={() => void testProvider(provider.id)}>
                            Test connection
                          </ui.Button>
                        </Show>
                        <ui.Button variant="ghost" size="small" disabled={busy()} aria-label={`${checked() ? "Remove" : "Restore"} ${provider.id}`} onClick={() => updateSelected(provider.id, !checked())}>
                          {checked() ? "Remove" : "Undo removal"}
                        </ui.Button>
                      </div>
                    </div>
                  </div>
                )
              }}
            </For>
            <Show when={displayedProviders().length === 0}>
              <div class="provider-proxy-empty">No providers selected.</div>
            </Show>
          </div>
        </Show>
        </div>

        <Show when={googleAvailable()}>
          <div class="provider-proxy-region-note">
            <strong>Google Gemini regional availability</strong>
            <Show when={!state()?.selectedProviders.includes("google")}>
              <span>Google Gemini currently uses its normal route, which may connect directly.</span>
            </Show>
            <span>Google may reject Gemini API requests from unsupported network locations. When using a proxy, its exit location matters.</span>
            <button type="button" class="provider-proxy-link" onClick={openRegionsGuide}>
              View Google’s official supported-regions list <span aria-hidden="true">↗</span>
            </button>
          </div>
        </Show>

        <p class="provider-proxy-fallback-note">
          Saving a removed provider restores its normal route. Provider support varies: some transports and third-party plugins may be incompatible or bypass these hooks.
        </p>
        </section>

        <section class="provider-proxy-column provider-proxy-model-column" aria-labelledby="provider-proxy-model-title">
          <div class="provider-proxy-column-heading">
            <span class="provider-proxy-step-number" aria-hidden="true">4</span>
            <div><h2 id="provider-proxy-model-title">Model tests</h2><p>Choose models after a successful connection test</p></div>
          </div>
          <Show when={modelProviderForTests()} fallback={<p class="provider-proxy-model-placeholder">Test a selected provider's connection to choose models here.</p>}>
            {(provider) => (
              <div class="provider-proxy-model-panel" role="group" aria-label={`${provider().name} models`}>
                <p class="provider-proxy-help">Connection succeeded for <strong>{provider().name}</strong> (<code>{provider().id}</code>). Select up to 10 chat models. Each gets one request with a fixed test prompt in a temporary session, which is cleaned up afterward.</p>
                <Show when={provider().models.length > 0} fallback={<p class="provider-proxy-empty">No chat models are available for this provider.</p>}>
                  <div class="provider-proxy-model-list" role="group" aria-label={`${provider().name} models`}>
                    <For each={provider().models}>{(model) => {
                      const checkedModel = () => selectedModels().includes(model.id)
                      const result = () => modelResults().find((item) => item.modelID === model.id)
                      const limitReached = () => selectedModels().length >= 10 && !checkedModel()
                      return (
                        <div class={`provider-proxy-model-item${checkedModel() ? " is-selected" : ""}`}>
                          <label class="provider-proxy-model-choice">
                            <input type="checkbox" checked={checkedModel()} disabled={busy() || limitReached()} onChange={(event) => toggleModel(model.id, event.currentTarget.checked)} />
                            <span class="provider-proxy-model-name">{model.name}</span>
                            <code>{model.id}</code>
                          </label>
                          <Show when={result()}>{(item) => <span class={`provider-proxy-model-result${item().ok ? " is-success" : " is-error"}`}>{item().ok ? "Passed" : "Failed"} · {item().durationMs} ms — {item().message}</span>}</Show>
                        </div>
                      )
                    }}</For>
                  </div>
                </Show>
                <p class="provider-proxy-model-count">{selectedModels().length} of 10 models selected</p>
                <div class="provider-proxy-model-test-action">
                  <ui.Button variant="contrast" size="small" busy={modelTesting()} disabled={busy() || selectedModels().length === 0} onClick={() => void testModels(provider().id)}>
                    Test selected models
                  </ui.Button>
                  <span class="provider-proxy-model-cost-note">Model tests send requests and may incur charges.</span>
                </div>
              </div>
            )}
          </Show>
        </section>
        </div>
        </Show>

        <Show when={error()}>
          <div class="provider-proxy-message is-error" role="alert">{error()}</div>
        </Show>
        <Show when={notice()}>
          <div class="provider-proxy-message is-success" role="status">{notice()}</div>
        </Show>
        <Show when={state()?.lastTest}>
          {(lastTest) => (
            <div class={`provider-proxy-last-test${lastTest().ok ? " is-success" : " is-error"}`}>
              Last test: {lastTest().message} · {new Date(lastTest().at).toLocaleString()}
            </div>
          )}
        </Show>
      </div></div>
    </ui.Dialog>
  )
}

function safeError(caught: unknown, fallback: string) {
  const message = caught instanceof Error ? caught.message : ""
  return message && message.length < 240 ? message : fallback
}
