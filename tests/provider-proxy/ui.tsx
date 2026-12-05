import { Show, createSignal, type JSX } from "solid-js"
import { render } from "solid-js/web"
import { setupProviderProxy } from "../../src/provider-proxy/ui"
import type { ProviderProxyState } from "../../src/provider-proxy/types"
import "../../src/provider-proxy/provider-proxy.css"

const styles = document.createElement("style")
styles.textContent = `
  :root { --text-base: #293546; --text-weak: #59697c; --border-base: #aab8ca; --border-focus: #4268bc; --surface-raised-base: #f2f5fa; --surface-base: white; --font-mono: monospace; }
  body { margin: 0; padding: 24px; color: var(--text-base); background: #e8edf5; font: 16px system-ui, sans-serif; }
  main { max-width: 760px; margin: auto; }
  h1 { font-size: 1.25rem; }
  .fixture-overlay { position: fixed; inset: 0; display: flex; align-items: flex-start; justify-content: center; padding: 0; background: #0004; }
  .fixture-dialog { min-width: 0; display: flex; flex-direction: column; box-sizing: border-box; padding: 24px; background: white; border: 1px solid var(--border-base); border-radius: 12px; }
  .fixture-content { flex: 1; min-height: 0; overflow: auto; }
  .fixture-dialog h2 { margin: 0; font-size: 1.2rem; }
  .fixture-description { color: var(--text-weak); font-size: .85rem; }
  .fixture-footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
  button { font: inherit; cursor: pointer; }
  .fixture-button { padding: .5rem .75rem; border: 1px solid var(--border-base); border-radius: .4rem; background: white; color: var(--text-base); font-size: .8rem; }
  .fixture-button:disabled { opacity: .5; cursor: default; }
  .fixture-button[data-variant="contrast"] { background: #293546; color: white; }
  output { display: block; margin-top: 1rem; color: var(--text-weak); font-size: .8rem; overflow-wrap: anywhere; }
  @media (max-width: 500px) { body { padding: 12px; } .fixture-dialog { padding: 16px; } }
`
document.head.append(styles)

function Fixture() {
  const [dialog, setDialog] = createSignal<(() => JSX.Element) | undefined>()
  const [external, setExternal] = createSignal("none")
  let open = () => {}
  const params = new URLSearchParams(location.search)
  let saved: ProviderProxyState = {
    recoveryRequired: params.has("recovery"),
    providersUnavailable: params.has("inventory-error"),
    proxyUrl: "http://proxy.emea.ibm.com:8080",
    selectedProviders: params.has("missing") ? ["anthropic", "disabled-provider", "removed-provider"] : ["anthropic"],
    providers: params.has("inventory-error") ? [] : [
      { id: "google", name: "Google Gemini", available: true, models: [{ id: "gemini-2.5-flash", name: "Gemini 2.5 Flash" }, { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }] },
      { id: "anthropic", name: "Anthropic", available: true, models: Array.from({ length: 12 }, (_, index) => ({ id: `claude-model-${index + 1}`, name: `Claude model ${index + 1}` })) },
      { id: "openai", name: "OpenAI", available: true, models: [{ id: "gpt-4.1", name: "GPT-4.1" }, { id: "gpt-4.1-mini", name: "GPT-4.1 mini" }] },
      { id: "disabled-provider", name: "Unavailable provider", available: false, models: [] },
    ],
    testing: false,
    lastTest: null,
  }
  const ctx = {
    add: (_registry: unknown, get: () => { id: string; run: () => void }) => {
      const item = get()
      if (item.id === "open-provider-proxy") open = item.run
    },
    dialogs: {
      open: (content: (handle: { close: () => void }) => JSX.Element) => {
        const handle = { close: () => setDialog(undefined) }
        setDialog(() => () => content(handle))
        return handle
      },
    },
    client: { rpc: () => ({
      getState: async () => structuredClone(saved),
      configure: async (config: Pick<ProviderProxyState, "proxyUrl" | "selectedProviders">) => {
        if (saved.recoveryRequired) throw new Error("Explicit recovery required")
        saved = { ...saved, ...structuredClone(config), lastTest: null }
        return structuredClone(saved)
      },
      reset: async ({ confirm }: { confirm: boolean }) => {
        if (!saved.recoveryRequired || !confirm) throw new Error("Reset not allowed")
        if (params.has("reset-error")) throw new Error("Mock reset failed")
        saved = { ...saved, recoveryRequired: false, proxyUrl: "http://proxy.emea.ibm.com:8080", selectedProviders: [], lastTest: null }
        return structuredClone(saved)
      },
      testConnection: async ({ providerID }: { providerID: string }) => {
        const result = { ok: true, at: Date.now(), message: `Mock connection for ${providerID}; no network request sent.` }
        saved = { ...saved, lastTest: result }
        return result
      },
      testModels: async ({ providerID, modelIDs }: { providerID: string; modelIDs: string[] }) => modelIDs.map((modelID, index) => ({
        modelID,
        ok: !params.has("model-error") || index > 0,
        at: Date.now(),
        durationMs: 120 + index * 35,
        message: !params.has("model-error") || index > 0 ? `Mock response for ${providerID} matched the fixed test prompt; no request sent.` : "Mock model test failed; no request sent.",
      })),
    }) },
    system: { openExternal: async (url: string) => setExternal(url) },
    ui: {
      Dialog: (props: { title: string; description: string; size: string; children: JSX.Element; footer: JSX.Element }) => (
        <div class="fixture-overlay" data-component="dialog-v2" data-size={props.size}>
          <div class="fixture-dialog" data-slot="dialog-container" role="dialog" aria-label={props.title}>
            <h2>{props.title}</h2><p class="fixture-description">{props.description}</p>
            <div class="fixture-content" data-slot="dialog-content">{props.children}</div><div class="fixture-footer">{props.footer}</div>
          </div>
        </div>
      ),
      Button: (props: { children: JSX.Element; variant?: string; disabled?: boolean; onClick?: () => void; "aria-label"?: string }) => (
        <button type="button" class="fixture-button" data-variant={props.variant} disabled={props.disabled} aria-label={props["aria-label"]} onClick={props.onClick}>{props.children}</button>
      ),
    },
  }
  setupProviderProxy(ctx as any)
  if (params.has("auto")) queueMicrotask(() => open())

  return (
    <main>
      <h1>Provider Proxy · isolated fixture</h1>
      <p>All settings and tests are mocked locally; model tests do not send requests. Resize the window to inspect the layout.</p>
      <button type="button" class="fixture-button" onClick={() => open()}>Open Provider Proxy</button>
      <Show when={dialog()}>{(content) => content()()}</Show>
      <output>External link requested (not opened): {external()}</output>
    </main>
  )
}

render(() => <Fixture />, document.getElementById("root")!)
