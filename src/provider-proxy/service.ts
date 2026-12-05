import type { Plugin } from "@opencode/plugin"
import { connectTunnel, parseProxyUrl, parseTarget, ProviderProxyRelay } from "./relay.ts"
import type { ProviderProxyConfig, ProviderProxyState, ProviderProxyTestResult } from "./types.js"

export const DEFAULT_PROXY_URL = "http://proxy.emea.ibm.com:8080"
const STORAGE_KEY = "provider-proxy/config"
type Context = Parameters<Plugin.Plugin["setup"]>[0]
type Registration = Awaited<ReturnType<Context["session"]["hook"]>>

function validate(input: ProviderProxyConfig): ProviderProxyConfig {
  if (!input || typeof input.proxyUrl !== "string" || !Array.isArray(input.selectedProviders) ||
      input.selectedProviders.some((id) => typeof id !== "string" || !id || id.length > 256) || input.selectedProviders.length > 512) {
    throw new Error("Invalid provider proxy configuration")
  }
  const url = parseProxyUrl(input.proxyUrl)
  return { proxyUrl: url.origin, selectedProviders: [...new Set(input.selectedProviders)] }
}

export class ProviderProxyService {
  private ctx: Context
  private config: ProviderProxyConfig = { proxyUrl: DEFAULT_PROXY_URL, selectedProviders: [] }
  private hooks = new Map<string, Registration[]>()
  private guards: Registration[] = []
  private configError = false
  private targets = new Map<string, string>()
  private testing = false
  private lastTest: ProviderProxyTestResult | null = null
  private relay = new ProviderProxyRelay(() => parseProxyUrl(this.config.proxyUrl), (id) => this.config.selectedProviders.includes(id))
  private pending: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context) { this.ctx = ctx }

  // Fusion's /meta, /models and /auto calls do not pass through session hooks.
  blocksFusionDirect(): boolean {
    return this.configError || this.config.selectedProviders.includes("github-copilot")
  }

  async setup(): Promise<() => Promise<void>> {
    try {
      const saved = await this.ctx.storage.get(STORAGE_KEY)
      if (saved !== undefined) this.config = validate(saved as unknown as ProviderProxyConfig)
    } catch {
      // The selected providers cannot be trusted; require explicit recovery.
      this.configError = true
      console.error("[provider-proxy] Saved configuration is invalid or unavailable. Explicit recovery is required before sending model requests.")
    }
    await this.relay.start()
    try {
      this.guards.push(await this.ctx.session.hook("model.request", (event) => {
        if (this.configError) event.baseURL = this.relay.blockedURL()
      }))
      this.guards.push(await this.ctx.session.hook("http.request", () => {
        if (this.configError) throw new Error("Provider Proxy settings are invalid or unavailable; explicit recovery is required")
      }))
      this.guards.push(await this.ctx.session.hook("experimental.ws.handshake", (event) => {
        if (this.configError) event.url = this.relay.blockedURL().replace(/^http:/, "ws:")
      }))
      await this.addHooks(this.config.selectedProviders)
    } catch (error) { await this.dispose(); throw error }
    return () => this.dispose()
  }

  async dispose(): Promise<void> {
    const hooks = [...this.hooks.values()].flat().concat(this.guards)
    this.hooks.clear()
    this.guards = []
    for (const hook of hooks) await hook.dispose().catch(() => {})
    this.targets.clear()
    await this.relay.close()
  }

  private async addHooks(ids: string[]): Promise<void> {
    for (const id of ids) {
      if (this.hooks.has(id)) continue
      const hook = await this.ctx.session.hook("model.request", (event) => {
        if (!this.config.selectedProviders.includes(id) || event.model.providerID !== id) return
        // Never allow an unavailable or non-HTTPS base to silently go direct.
        const base = event.baseURL
        if (!base) { event.baseURL = this.relay.blockedURL(); this.targets.delete(id); return }
        let route: ReturnType<ProviderProxyRelay["register"]>
        try { route = this.relay.register(id, base) } catch { event.baseURL = this.relay.blockedURL(); this.targets.delete(id); return }
        this.targets.set(id, base)
        event.baseURL = route.baseURL
        for (const key of Object.keys(event.headers)) if (key.toLowerCase().startsWith("x-provider-proxy-")) delete event.headers[key]
        Object.assign(event.headers, route.headers)
      }, { providerID: id })
      try {
        // The relay supports HTTP only. Never let a selected WebSocket transport bypass it.
        const ws = await this.ctx.session.hook("experimental.ws.handshake", (event) => {
          if (this.config.selectedProviders.includes(id) && event.model.providerID === id) {
            event.url = this.relay.blockedURL().replace(/^http:/, "ws:")
          }
        }, { providerID: id })
        this.hooks.set(id, [hook, ws])
      } catch (error) {
        await hook.dispose().catch(() => {})
        throw error
      }
    }
  }

  async getState(): Promise<ProviderProxyState> {
    let providers: ProviderProxyState["providers"] = []
    let providersUnavailable = false
    try {
      // Limit the catalog to providers with enabled chat models in the host's
      // current inventory. Inclusion does not prove credentials are connected.
      const [result, models] = await Promise.all([this.ctx.provider.list(), this.ctx.model.list({ types: ["chat"] })])
      const active = new Set(models.data.filter((model) => model.enabled !== false).map((model) => model.providerID))
      providers = result.data.filter((provider) => provider.activation !== "disabled" && active.has(provider.id))
        .map((provider) => ({ id: provider.id, name: provider.name, available: true }))
    } catch { providersUnavailable = true }
    return { ...this.config, selectedProviders: [...this.config.selectedProviders], providers, providersUnavailable, recoveryRequired: this.configError, testing: this.testing, lastTest: this.lastTest }
  }

  configure(input: ProviderProxyConfig): Promise<ProviderProxyState> {
    const operation = this.pending.then(async () => {
      // Only the dedicated confirmed reset may overwrite unknown selections.
      if (this.configError) throw new Error("Provider Proxy settings require explicit recovery before saving")
      const next = validate(input)
      const added: string[] = []
      try {
        for (const id of next.selectedProviders) if (!this.hooks.has(id)) { await this.addHooks([id]); added.push(id) }
        await this.ctx.storage.set(STORAGE_KEY, { proxyUrl: next.proxyUrl, selectedProviders: next.selectedProviders })
      } catch (error) {
        for (const id of added) { for (const hook of this.hooks.get(id) ?? []) await hook.dispose().catch(() => {}); this.hooks.delete(id) }
        throw error
      }
      this.config = next
      for (const [id, hooks] of this.hooks) {
        if (!next.selectedProviders.includes(id)) {
          this.hooks.delete(id); this.targets.delete(id)
          for (const hook of hooks) await hook.dispose().catch(() => {})
        }
      }
      this.lastTest = null
      return this.getState()
    })
    this.pending = operation.catch(() => {})
    return operation
  }

  reset(input: { confirm: true }): Promise<ProviderProxyState> {
    const operation = this.pending.then(async () => {
      if (!this.configError) throw new Error("Provider Proxy recovery is not required")
      if (!input || input.confirm !== true) throw new Error("Provider Proxy reset requires confirmation")
      const next = { proxyUrl: DEFAULT_PROXY_URL, selectedProviders: [] as string[] }
      // Do not change routing or lift the guard unless the reset was persisted.
      await this.ctx.storage.set(STORAGE_KEY, next)
      this.config = next
      this.targets.clear()
      this.lastTest = null
      this.configError = false
      return this.getState()
    })
    this.pending = operation.catch(() => {})
    return operation
  }

  async testConnection(input: { providerID: string }): Promise<ProviderProxyTestResult> {
    if (this.configError) return { ok: false, at: Date.now(), message: "Provider Proxy settings require explicit recovery before testing." }
    if (this.testing) return { ok: false, at: Date.now(), message: "A connection test is already running." }
    this.testing = true
    try {
      const target = this.targets.get(input.providerID)
      if (!this.config.selectedProviders.includes(input.providerID) || !target) {
        return this.lastTest = { ok: false, at: Date.now(), message: "Select a provider and make a request to discover its HTTPS base URL before testing." }
      }
      try {
        const socket = await connectTunnel(parseProxyUrl(this.config.proxyUrl), parseTarget(target))
        socket.destroy()
        return this.lastTest = { ok: true, at: Date.now(), message: "Proxy CONNECT and TLS handshake succeeded; no API request was sent." }
      } catch {
        return this.lastTest = { ok: false, at: Date.now(), message: "Proxy CONNECT or TLS handshake failed." }
      }
    } finally { this.testing = false }
  }
}
