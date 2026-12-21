import type { Plugin } from "@opencode/plugin"
import { connectTunnel, parseProxyUrl, parseTarget, ProviderProxyRelay, TunnelError } from "./relay.ts"
import { providerEndpoints } from "./endpoint.ts"
import type { ProviderProxyConfig, ProviderProxyHealth, ProviderProxyHealthProvider, ProviderProxyModelTestResult, ProviderProxyState, ProviderProxyTestResult } from "./types.js"

export const DEFAULT_PROXY_URL = "http://proxy.emea.ibm.com:8080"
const STORAGE_KEY = "provider-proxy/config"
const HEALTH_TIMEOUT = 10_000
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

async function bounded<T>(promise: Promise<T>, timeout: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), timeout) })])
  } finally { if (timer) clearTimeout(timer) }
}

export class ProviderProxyService {
  private ctx: Context
  private config: ProviderProxyConfig = { proxyUrl: DEFAULT_PROXY_URL, selectedProviders: [] }
  private registrations: Registration[] = []
  private configError = false
  private testing = false
  private lastTest: ProviderProxyTestResult | null = null
  private healthPending: Promise<ProviderProxyHealth> | undefined
  private relay = new ProviderProxyRelay(() => parseProxyUrl(this.config.proxyUrl), (id) => this.config.selectedProviders.includes(id))
  private pending: Promise<unknown> = Promise.resolve()
  private storagePending: Promise<unknown> = Promise.resolve()
  private testSessions = new Map<string, { providerID: string; modelID: string; route?: { baseURL: string; headers: Record<string, string> }; verified: boolean }>()

  constructor(ctx: Context) { this.ctx = ctx }

  // Fusion's /meta, /models and /auto calls do not pass through session hooks.
  async blocksFusionDirect(): Promise<boolean> {
    await this.refreshConfig()
    return this.configError || this.config.selectedProviders.includes("github-copilot")
  }

  // Stateless text endpoints cannot participate in the session routing hooks.
  async requiresSession(providerID?: string): Promise<boolean> {
    await this.refreshConfig()
    if (this.configError) return true
    return providerID ? this.config.selectedProviders.includes(providerID) : this.config.selectedProviders.length > 0
  }

  async setup(): Promise<() => Promise<void>> {
    await this.refreshConfig()
    await this.relay.start()
    try {
      // Register unscoped hooks in every location instance. Config is refreshed
      // from shared plugin storage per request, avoiding stale provider selections
      // when settings are saved from another workspace.
      this.registrations.push(await this.ctx.session.hook("model.request", async (event) => {
        await this.refreshConfig()
        const testSession = this.testSessions.get(event.sessionID)
        if (this.configError) { event.baseURL = this.relay.blockedURL(); return }
        const id = event.model.providerID
        if (!this.config.selectedProviders.includes(id)) {
          if (testSession) event.baseURL = this.relay.blockedURL()
          return
        }
        const base = event.baseURL
        if (!base) { event.baseURL = this.relay.blockedURL(); return }
        try {
          const route = this.relay.register(id, base)
          event.baseURL = route.baseURL
          for (const key of Object.keys(event.headers)) if (key.toLowerCase().startsWith("x-provider-proxy-")) delete event.headers[key]
          Object.assign(event.headers, route.headers)
          if (testSession && testSession.providerID === id && testSession.modelID === event.model.id) testSession.route = route
        } catch { event.baseURL = this.relay.blockedURL() }
      }))
      this.registrations.push(await this.ctx.session.hook("http.request", async (requestEvent) => {
        // A model probe must never fall back to a normal host URL when a
        // request hook was skipped or a different provider is used internally.
        await this.refreshConfig()
        if (this.configError) throw new Error("Provider Proxy settings are invalid or unavailable; explicit recovery is required")
        if (requestEvent.sessionID && this.testSessions.has(requestEvent.sessionID)) {
          const testSession = this.testSessions.get(requestEvent.sessionID)!
          const route = testSession.route
          const url = requestEvent.request.url
          const validURL = route && (url === route.baseURL || url.startsWith(route.baseURL.replace(/\/$/, "") + "/") || url.startsWith(route.baseURL + "?"))
          if (!route || !validURL || requestEvent.model.providerID !== testSession.providerID || requestEvent.model.id !== testSession.modelID ||
              Object.entries(route.headers).some(([name, value]) => requestEvent.request.headers.get(name) !== value)) {
            throw new Error("Model test blocked because Provider Proxy routing could not be verified")
          }
          testSession.verified = true
        }
      }))
      this.registrations.push(await this.ctx.session.hook("experimental.ws.handshake", async (event) => {
        await this.refreshConfig()
        if (this.configError) { event.url = this.relay.blockedURL().replace(/^http:/, "ws:"); return }
        if (this.testSessions.has(event.sessionID) || this.config.selectedProviders.includes(event.model.providerID)) event.url = this.relay.blockedURL().replace(/^http:/, "ws:")
      }))
    } catch (error) { await this.dispose(); throw error }
    return () => this.dispose()
  }

  private withStorage<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.storagePending.then(operation)
    this.storagePending = result.catch(() => {})
    return result
  }

  private refreshConfig(): Promise<void> {
    return this.withStorage(async () => {
      try {
        const saved = await this.ctx.storage.get(STORAGE_KEY)
        if (saved !== undefined) {
          this.config = validate(saved as unknown as ProviderProxyConfig)
          this.configError = false
        }
      } catch {
        if (!this.configError) console.error("[provider-proxy] Saved configuration is invalid or unavailable. Explicit recovery is required before sending model requests.")
        this.configError = true
      }
    })
  }

  async dispose(): Promise<void> {
    const hooks = this.registrations
    this.registrations = []
    for (const hook of hooks) await hook.dispose().catch(() => {})
    await this.relay.close()
  }

  async getState(): Promise<ProviderProxyState> {
    await this.refreshConfig()
    let providers: ProviderProxyState["providers"] = []
    let providersUnavailable = false
    try {
      // Limit the catalog to providers with enabled chat models in the host's
      // current inventory. Inclusion does not prove credentials are connected.
      const [result, models] = await Promise.all([this.ctx.provider.list(), this.ctx.model.list({ types: ["chat"] })])
      const active = new Set(models.data.filter((model) => model.enabled !== false).map((model) => model.providerID))
      providers = result.data.filter((provider) => provider.activation !== "disabled" && active.has(provider.id))
        .map((provider) => ({ id: provider.id, name: provider.name, available: true, models: models.data
          .filter((model) => model.providerID === provider.id && model.enabled !== false)
          .map((model) => ({ id: model.id, name: model.name })) }))
    } catch { providersUnavailable = true }
    return { ...this.config, selectedProviders: [...this.config.selectedProviders], providers, providersUnavailable, recoveryRequired: this.configError, testing: this.testing, lastTest: this.lastTest }
  }

  configure(input: ProviderProxyConfig): Promise<ProviderProxyState> {
    const operation = this.pending.then(async () => {
      // Only the dedicated confirmed reset may overwrite unknown selections.
      await this.refreshConfig()
      if (this.configError) throw new Error("Provider Proxy settings require explicit recovery before saving")
      const next = validate(input)
      await this.withStorage(async () => {
        await this.ctx.storage.set(STORAGE_KEY, { proxyUrl: next.proxyUrl, selectedProviders: next.selectedProviders })
        this.config = next
      })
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
      await this.withStorage(async () => {
        await this.ctx.storage.set(STORAGE_KEY, next)
        this.config = next
        this.configError = false
      })
      this.lastTest = null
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
      await this.refreshConfig()
      if (this.configError) return this.lastTest = { ok: false, at: Date.now(), message: "Provider Proxy settings require explicit recovery before testing." }
      if (!this.config.selectedProviders.includes(input.providerID)) return this.lastTest = { ok: false, at: Date.now(), message: "Save this provider selection before testing." }
      const [providerResult, modelResult] = await Promise.all([this.ctx.provider.list(), this.ctx.model.list({ types: ["chat"] })])
      const targets = providerEndpoints(input.providerID, providerResult.data, modelResult.data)
      if (targets.length === 0) return this.lastTest = { ok: false, at: Date.now(), message: "Could not safely resolve an HTTPS endpoint from this provider’s configuration. No connection was attempted." }
      const proxy = parseProxyUrl(this.config.proxyUrl)
      const failures: string[] = []
      for (const target of targets) {
        try {
          const socket = await connectTunnel(proxy, parseTarget(target))
          socket.destroy()
        } catch { failures.push(target) }
      }
      return this.lastTest = failures.length === 0
        ? { ok: true, at: Date.now(), message: `Proxy CONNECT and TLS succeeded for ${targets.length} configured endpoint${targets.length === 1 ? "" : "s"}. No model request was sent.` }
        : { ok: false, at: Date.now(), message: "Proxy CONNECT or TLS failed for one or more configured endpoints." }
    } finally { this.testing = false }
  }

  /** Concurrent callers (every window polls) share one in-flight check. */
  checkHealth(): Promise<ProviderProxyHealth> {
    this.healthPending ??= this.runHealth().finally(() => { this.healthPending = undefined })
    return this.healthPending
  }

  private async runHealth(): Promise<ProviderProxyHealth> {
    await this.refreshConfig()
    const idle: ProviderProxyHealth = { status: "idle", at: Date.now(), latencyMs: null, providers: [] }
    if (this.configError || this.config.selectedProviders.length === 0) return idle
    const [providerResult, modelResult] = await Promise.all([this.ctx.provider.list(), this.ctx.model.list({ types: ["chat"] })])
    const proxy = parseProxyUrl(this.config.proxyUrl)
    const providers = await Promise.all(this.config.selectedProviders.map(async (id): Promise<ProviderProxyHealthProvider> => {
      const name = providerResult.data.find((provider) => provider.id === id)?.name ?? id
      const targets = providerEndpoints(id, providerResult.data, modelResult.data)
      if (targets.length === 0) return { id, name, ok: false, latencyMs: null, reason: "endpoint" }
      let slowest = 0
      for (const target of targets) {
        const started = Date.now()
        try {
          const socket = await connectTunnel(proxy, parseTarget(target), HEALTH_TIMEOUT)
          socket.destroy()
        } catch (error) {
          const reason = error instanceof TunnelError ? error.status ? `${error.stage}:${error.status}` : error.stage : "proxy"
          return { id, name, ok: false, latencyMs: null, reason }
        }
        slowest = Math.max(slowest, Date.now() - started)
      }
      return { id, name, ok: true, latencyMs: slowest, reason: "" }
    }))
    // Providers without a resolvable endpoint were never contacted; they do not reflect connectivity.
    const checked = providers.filter((provider) => provider.reason !== "endpoint")
    const passed = checked.filter((provider) => provider.ok)
    const status = checked.length === 0 ? "idle" : passed.length === checked.length ? "ok" : passed.length === 0 ? "unreachable" : "partial"
    const latencyMs = passed.length ? Math.max(...passed.map((provider) => provider.latencyMs ?? 0)) : null
    return { status, at: Date.now(), latencyMs, providers }
  }

  async testModels(input: { providerID: string; modelIDs: string[] }): Promise<ProviderProxyModelTestResult[]> {
    if (this.configError) throw new Error("Provider Proxy settings require explicit recovery before testing")
    await this.refreshConfig()
    if (this.configError) throw new Error("Provider Proxy settings require explicit recovery before testing")
    if (!this.config.selectedProviders.includes(input.providerID)) throw new Error("Save the provider selection before testing models")
    if (!Array.isArray(input.modelIDs) || input.modelIDs.length < 1 || input.modelIDs.length > 10 || input.modelIDs.some((id) => typeof id !== "string" || id.length > 256)) {
      throw new Error("Select between one and ten models to test")
    }
    const inventory = await this.ctx.model.list({ types: ["chat"] })
    const available = new Map(inventory.data.filter((model) => model.providerID === input.providerID && model.enabled !== false).map((model) => [model.id, model]))
    const uniqueIDs = [...new Set(input.modelIDs)]
    if (uniqueIDs.some((id) => !available.has(id))) throw new Error("One or more selected models are unavailable")

    const results: ProviderProxyModelTestResult[] = []
    for (const modelID of uniqueIDs) {
      const started = Date.now()
      let sessionID: string | undefined
      let generationDone = false
      let sessionRemoved = false
      const releaseGuard = () => {
        if (sessionID && generationDone && sessionRemoved) this.testSessions.delete(sessionID)
      }
      try {
        const session = await this.ctx.session.create({
          title: "Provider Proxy model test",
          model: { id: modelID, providerID: input.providerID },
        })
        sessionID = session.id
        this.testSessions.set(sessionID, { providerID: input.providerID, modelID, verified: false })
        const generation = this.ctx.session.generate({ sessionID, prompt: "Reply with exactly: PROVIDER_PROXY_OK" }).finally(() => {
          generationDone = true
          releaseGuard()
        })
        const response = await bounded(generation, 30_000)
        const verified = this.testSessions.get(sessionID)?.verified === true
        const passed = verified && response.text.includes("PROVIDER_PROXY_OK")
        results.push({ modelID, ok: passed, at: Date.now(), durationMs: Date.now() - started, message: passed ? "Model returned the expected test response through the proxy." : verified ? "Model responded, but did not return the expected test marker." : "Model routing through Provider Proxy could not be verified." })
      } catch {
        results.push({ modelID, ok: false, at: Date.now(), durationMs: Date.now() - started, message: "Model request failed, timed out, or was blocked by Provider Proxy." })
        if (sessionID) await bounded(this.ctx.session.interrupt({ sessionID }), 3_000).catch(() => {})
      } finally {
        if (sessionID) {
          try {
            const removal = this.ctx.session.remove({ sessionID }).then(() => {
              sessionRemoved = true
              releaseGuard()
            })
            await bounded(removal, 3_000)
          } catch {
            // Keep the guard installed if the host could not remove the session.
            const result = results[results.length - 1]
            if (result) { result.ok = false; result.message = "Temporary session cleanup failed; the session remains guarded." }
          }
        }
      }
    }
    return results
  }
}
