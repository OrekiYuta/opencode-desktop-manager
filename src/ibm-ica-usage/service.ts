import { createHash } from "node:crypto"
import { configuredBaseURL } from "../provider-proxy/endpoint.ts"
import type { IcaNotice, IcaProviderUsage, IcaUsageMode, IcaUsageResult, IcaUsageStatus } from "./rpc.js"
import { applyObservation, currentWeek, emptyState, parseProviderState, type Observation, type ProviderState } from "./week.ts"

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export const STATE_KEY = "ibm-ica-usage/state"
export const MODELS_KEY = "ibm-ica-usage/models"
export const SPEND_HEADER = "x-litellm-key-spend"
export const PREFERRED_PROBE_MODEL = "ibm/granite-4-h-small"
export const PROBE_INTERVAL_MS = 30_000
export const OPEN_MAX_AGE_MS = 30 * 60_000
export const MODEL_CACHE_MS = 6 * 3_600_000
export const PERSIST_INTERVAL_MS = 30_000
const PROBE_TIMEOUT_MS = 20_000
const DISCOVERY_CACHE_MS = 60_000
const MAX_RETRY_AFTER_MS = 3_600_000

const GLOBAL_HOST = "api.servicesessentials.ibm.com"
const REGION_HOST = /^api\.([a-z0-9-]+)\.ica\.ibm\.com$/

export interface IcaUsageOptions {
  providers?: string[]
  weeklyLimit?: number | Record<string, number>
}

interface ProviderInfoLike {
  id: string
  name?: string
  integrationID?: string
  settings?: Record<string, unknown>
}

interface CredentialLike { type?: unknown; key?: unknown }

interface StorageLike {
  get(key: string): Promise<unknown>
  set(key: string, value: any): Promise<void>
}

interface HookEvent {
  model?: { providerID?: unknown }
  request?: { headers?: { get(name: string): string | null } }
  response?: { headers?: { get(name: string): string | null } }
}

interface HookRegistration { dispose(): Promise<void> }

export interface IcaUsageContext<Connection = unknown> {
  provider: { list(): Promise<{ data: readonly ProviderInfoLike[] }> }
  integration: {
    connection: {
      active(integrationID: string): Promise<Connection | undefined>
      resolve(connection: Connection): Promise<CredentialLike | undefined>
    }
  }
  storage: StorageLike
  session?: { hook(name: "http.response", callback: (event: any) => Promise<void> | void): Promise<HookRegistration> }
}

export interface IcaProvider {
  id: string
  name: string
  label: string
  baseURL: string
  host: string
  instance: string
  integrationID: string
}

export interface CatalogModel {
  name: string
  icaName: string | null
  mode: string | null
  free: boolean
}

/** `/model/info` reduced to pricing and names, plus the model IDs `/models` lists for the key. */
export interface Catalog { at: number; models: CatalogModel[]; available: string[] }

interface Runtime {
  status: IcaUsageStatus
  lastProbeAt: number | null
  retryAfter: number | null
  notice: IcaNotice | null
  initialProbe: boolean
  inFlight?: Promise<void>
}

/** Parse `x-litellm-key-spend`-style headers: finite, non-negative decimal numbers only. */
export function parseSpend(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null
  const text = value.trim()
  if (!/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) return null
  const parsed = Number(text)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

export function fingerprint(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16)
}

/** Instance name for an allowed ICA host, or undefined when the host is not an ICA gateway. */
export function icaInstance(host: string): string | undefined {
  if (host === GLOBAL_HOST) return "Global"
  const match = REGION_HOST.exec(host)
  return match ? match[1].toUpperCase() : undefined
}

/** Validated ICA base URL and host, or undefined for anything unsafe or not on an ICA host. */
export function icaEndpoint(settings: Record<string, unknown> | undefined): { baseURL: string; host: string; instance: string } | undefined {
  const baseURL = configuredBaseURL(settings)
  if (!baseURL) return undefined
  const url = new URL(baseURL)
  if (url.port) return undefined
  const instance = icaInstance(url.hostname)
  return instance ? { baseURL, host: url.hostname, instance } : undefined
}

/** Strip the shared leading words of all names; fall back to the full name. */
export function shortLabels(names: readonly string[]): string[] {
  if (names.length < 2) return [...names]
  let prefix = names[0]
  for (const name of names.slice(1)) {
    let index = 0
    while (index < prefix.length && index < name.length && prefix[index] === name[index]) index++
    prefix = prefix.slice(0, index)
  }
  const boundary = prefix.lastIndexOf(" ")
  prefix = boundary >= 0 ? prefix.slice(0, boundary + 1) : ""
  return names.map((name) => name.slice(prefix.length).trim() || name)
}

export function parseIcaUsageOptions(raw: unknown): IcaUsageOptions {
  const root = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>).icaUsage : undefined
  if (!root || typeof root !== "object" || Array.isArray(root)) return {}
  const record = root as Record<string, unknown>
  const options: IcaUsageOptions = {}
  if (Array.isArray(record.providers)) {
    options.providers = [...new Set(record.providers.filter((id): id is string => typeof id === "string" && id.length > 0))]
  }
  const valid = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0
  if (valid(record.weeklyLimit)) options.weeklyLimit = record.weeklyLimit
  else if (record.weeklyLimit && typeof record.weeklyLimit === "object" && !Array.isArray(record.weeklyLimit)) {
    const limits: Record<string, number> = {}
    for (const [id, value] of Object.entries(record.weeklyLimit)) if (valid(value)) limits[id] = value
    options.weeklyLimit = limits
  }
  return options
}

function cost(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/**
 * Reduce `/model/info` to model names, display names, mode and whether every pricing entry is
 * zero. A model name can have several deployments; it is free only if all of them cost zero.
 */
export function parseModelInfo(info: unknown): CatalogModel[] {
  const entries = info && typeof info === "object" && Array.isArray((info as any).data) ? (info as any).data as unknown[] : []
  const byName = new Map<string, CatalogModel>()
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue
    const name = (entry as any).model_name
    if (typeof name !== "string" || !name || name.length > 200) continue
    const modelInfo = (entry as any).model_info
    const meta = modelInfo && typeof modelInfo === "object" ? modelInfo as Record<string, unknown> : {}
    const free = cost(meta.input_cost_per_token) === 0 && cost(meta.output_cost_per_token) === 0
    const icaName = typeof meta.x_ica_name === "string" && meta.x_ica_name.trim() && meta.x_ica_name.length <= 200 ? meta.x_ica_name.trim() : null
    const mode = typeof meta.mode === "string" && meta.mode.length <= 40 ? meta.mode : null
    const existing = byName.get(name)
    if (existing) {
      existing.free = existing.free && free
      existing.icaName ??= icaName
      existing.mode ??= mode
    } else {
      byName.set(name, { name, icaName, mode, free })
    }
  }
  return [...byName.values()]
}

/** Model IDs from `/models`, which lists what the key may use. */
export function parseModelList(models: unknown): string[] {
  const list = models && typeof models === "object" && Array.isArray((models as any).data) ? (models as any).data as unknown[] : []
  const ids = new Set<string>()
  for (const item of list) {
    const id = item && typeof item === "object" ? (item as any).id : undefined
    if (typeof id === "string" && id && id.length <= 200) ids.add(id)
  }
  return [...ids]
}

/**
 * The free probe model. The preferred model is used unless the catalog shows it is billed or
 * unavailable, or a probe already reported a cost for it; otherwise pick a free chat model the
 * key can use. Without a catalog only the verified preferred model is tried.
 */
export function chooseProbeModel(catalog: Pick<Catalog, "models" | "available"> | null, billed: readonly string[]): string | undefined {
  if (!catalog) return billed.includes(PREFERRED_PROBE_MODEL) ? undefined : PREFERRED_PROBE_MODEL
  const available = new Set(catalog.available)
  const usable = (model: CatalogModel | undefined) => !!model && model.free && available.has(model.name) && !billed.includes(model.name)
  const preferred = catalog.models.find((model) => model.name === PREFERRED_PROBE_MODEL)
  if (usable(preferred) && (preferred!.mode === "chat" || preferred!.mode === null)) return PREFERRED_PROBE_MODEL
  return catalog.models.find((model) => usable(model) && model.mode === "chat")?.name
}

function bearer(headers: { get(name: string): string | null } | undefined): string | undefined {
  try {
    const value = headers?.get("authorization")
    const match = typeof value === "string" ? /^Bearer\s+(\S+)\s*$/i.exec(value) : null
    return match ? match[1] : undefined
  } catch {
    return undefined
  }
}

function retryAfterMs(value: string | null, now: number): number | null {
  if (!value) return null
  const seconds = Number(value)
  const at = Number.isFinite(seconds) && seconds >= 0 ? now + seconds * 1000 : Date.parse(value)
  return Number.isFinite(at) ? Math.min(Math.max(at, now), now + MAX_RETRY_AFTER_MS) : null
}

async function discard(response: Response): Promise<void> {
  try { await response.arrayBuffer() } catch { /* the body is never used */ }
}

export class IcaUsageService<Connection = unknown> {
  private readonly ctx: IcaUsageContext<Connection>
  private readonly options: IcaUsageOptions
  private readonly fetcher: FetchLike
  private readonly now: () => number
  private states = new Map<string, ProviderState>()
  private catalogs = new Map<string, Catalog>()
  private runtime = new Map<string, Runtime>()
  private loaded?: Promise<void>
  private discovered?: { at: number; providers: IcaProvider[] }
  private discovering?: Promise<IcaProvider[]>
  private dirty = false
  private lastPersist = 0
  private persistTimer?: ReturnType<typeof setTimeout>
  private persisting: Promise<void> = Promise.resolve()
  private pending = new Set<Promise<void>>()
  private registration?: HookRegistration
  private disposed = false

  constructor(ctx: IcaUsageContext<Connection>, options: IcaUsageOptions = {}, deps: { fetcher?: FetchLike; now?: () => number } = {}) {
    this.ctx = ctx
    this.options = options
    this.fetcher = deps.fetcher ?? fetch
    this.now = deps.now ?? Date.now
  }

  async setup(): Promise<() => Promise<void>> {
    try {
      this.registration = await this.ctx.session?.hook("http.response", (event: HookEvent) => this.onResponse(event))
    } catch {
      // Passive collection is optional; probes still work without the hook.
    }
    return () => this.dispose()
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await this.registration?.dispose().catch(() => {})
    this.registration = undefined
    await this.idle()
    if (this.persistTimer) clearTimeout(this.persistTimer)
    this.persistTimer = undefined
    await this.flush()
  }

  /** Resolves when all detached observations have been processed. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending])
  }

  /** Observational only: reads one response header and never touches the body. */
  onResponse(event: HookEvent): void {
    try {
      const providerID = event?.model?.providerID
      if (typeof providerID !== "string" || this.disposed) return
      if (this.discovered && !this.discovered.providers.some((item) => item.id === providerID)) return
      const spend = parseSpend(event.response?.headers?.get(SPEND_HEADER))
      if (spend === null) return
      const token = bearer(event.request?.headers)
      const requestFingerprint = token ? fingerprint(token) : undefined
      const at = this.now()
      const task = this.observeRequest(providerID, spend, at, requestFingerprint).catch(() => {})
      this.pending.add(task)
      void task.finally(() => this.pending.delete(task))
    } catch {
      // Never affect the request this hook observes.
    }
  }

  private async observeRequest(providerID: string, spend: number, at: number, requestFingerprint: string | undefined): Promise<void> {
    const provider = (await this.providers()).find((item) => item.id === providerID)
    if (!provider) return
    const credential = await this.credential(provider)
    if (!credential) return
    if (requestFingerprint && requestFingerprint !== credential.fingerprint) return
    await this.load()
    this.record(provider, credential.fingerprint, { at, spend, via: "request" })
  }

  async get(input: { mode: IcaUsageMode }): Promise<IcaUsageResult> {
    const mode = input?.mode === "refresh" || input?.mode === "open" ? input.mode : "cached"
    const providers = await this.providers(true)
    await this.load()
    const results = await Promise.allSettled(providers.map((provider) => this.getProvider(provider, mode)))
    return {
      providers: results.map((result, index) => result.status === "fulfilled" ? result.value : this.failed(providers[index])),
      fetchedAt: this.now(),
    }
  }

  private failed(provider: IcaProvider): IcaProviderUsage {
    return this.snapshot(provider, this.state(provider.id), "network_error", null)
  }

  private run(id: string): Runtime {
    let runtime = this.runtime.get(id)
    if (!runtime) {
      runtime = { status: this.states.get(id)?.last ? "ok" : "no_data", lastProbeAt: null, retryAfter: null, notice: null, initialProbe: false }
      this.runtime.set(id, runtime)
    }
    return runtime
  }

  private state(id: string): ProviderState | null {
    return this.states.get(id) ?? null
  }

  private async getProvider(provider: IcaProvider, mode: IcaUsageMode): Promise<IcaProviderUsage> {
    const credential = await this.credential(provider)
    if (!credential) return this.snapshot(provider, null, "not_connected", null)
    const current = this.state(provider.id)
    if (current && current.fingerprint !== credential.fingerprint) {
      this.states.set(provider.id, emptyState(credential.fingerprint))
      this.runtime.delete(provider.id)
      this.markDirty()
    }
    const runtime = this.run(provider.id)
    const state = this.state(provider.id)
    const now = this.now()
    if (runtime.inFlight) {
      await runtime.inFlight
    } else {
      const shouldProbe = mode === "refresh"
        || (mode === "open" && (!state?.last || now - state.last.at > OPEN_MAX_AGE_MS))
        || (mode === "cached" && !state?.last && !runtime.initialProbe)
      if (shouldProbe) {
        const blockedUntil = Math.max(runtime.retryAfter ?? 0, runtime.lastProbeAt !== null ? runtime.lastProbeAt + PROBE_INTERVAL_MS : 0)
        if (now < blockedUntil) {
          return this.snapshot(provider, this.state(provider.id), runtime.status, mode === "cached" ? null : blockedUntil)
        }
        runtime.initialProbe = true
        runtime.lastProbeAt = now
        const pending = this.probe(provider, credential, runtime)
        runtime.inFlight = pending
        try { await pending } finally { if (runtime.inFlight === pending) runtime.inFlight = undefined }
      }
    }
    // Do not return a previous key's data when the credential changed while probing.
    const latest = await this.credential(provider)
    if (!latest) return this.snapshot(provider, null, "not_connected", null)
    if (latest.fingerprint !== credential.fingerprint) return this.snapshot(provider, null, "no_data", null)
    const retry = runtime.retryAfter !== null && runtime.retryAfter > this.now() ? runtime.retryAfter : null
    return this.snapshot(provider, this.state(provider.id), runtime.status, retry)
  }

  private snapshot(provider: IcaProvider, state: ProviderState | null, status: IcaUsageStatus, retryAfter: number | null): IcaProviderUsage {
    const runtime = this.runtime.get(provider.id)
    const limit = typeof this.options.weeklyLimit === "number"
      ? this.options.weeklyLimit
      : this.options.weeklyLimit?.[provider.id] ?? null
    const catalog = this.catalogs.get(provider.id)
    const last = state?.last ?? null
    return {
      providerID: provider.id,
      name: provider.name,
      label: provider.label,
      instance: provider.instance,
      host: provider.host,
      status,
      keySpend: last?.spend ?? null,
      observedAt: last?.at ?? null,
      observedVia: last?.via ?? null,
      week: currentWeek(state, this.now()),
      weeklyLimit: limit,
      freeModels: catalog ? catalog.models.filter((model) => model.free).map((model) => model.icaName ?? model.name) : [],
      stale: last !== null && status !== "ok",
      retryAfter,
      notice: status === "not_connected" ? null : runtime?.notice ?? null,
    }
  }

  private record(provider: IcaProvider, keyFingerprint: string, observation: Observation): void {
    const next = applyObservation(this.state(provider.id), keyFingerprint, observation)
    if (!next) return
    const previous = this.state(provider.id)
    if (previous && previous.fingerprint !== keyFingerprint) this.runtime.delete(provider.id)
    this.states.set(provider.id, next)
    this.run(provider.id).status = "ok"
    this.markDirty()
  }

  private async probe(provider: IcaProvider, credential: { key: string; fingerprint: string }, runtime: Runtime): Promise<void> {
    const at = this.now()
    let catalog = this.catalogs.get(provider.id) ?? null
    if (!catalog || at - catalog.at > MODEL_CACHE_MS) {
      catalog = await this.fetchCatalog(provider, credential.key) ?? catalog
    }
    const billed = this.state(provider.id)?.fingerprint === credential.fingerprint ? this.state(provider.id)!.billedModels : []
    const model = chooseProbeModel(catalog, billed)
    if (!model) {
      runtime.status = "no_probe_model"
      return
    }
    let response: Response
    try {
      response = await this.fetcher(`${provider.baseURL}/chat/completions`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        headers: { Authorization: `Bearer ${credential.key}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], max_tokens: 1 }),
      })
    } catch {
      runtime.status = "network_error"
      return
    }
    try {
      const status = response.status
      if (status === 401) { runtime.status = "unauthorized"; return }
      if (status === 403) { runtime.status = "forbidden"; return }
      if (status === 429) {
        runtime.status = "rate_limited"
        runtime.retryAfter = retryAfterMs(response.headers.get("retry-after"), this.now()) ?? this.now() + PROBE_INTERVAL_MS
        return
      }
      if (status >= 500) { runtime.status = "server_error"; return }
      if (status < 200 || status >= 300) { runtime.status = "invalid_response"; return }
      const spend = parseSpend(response.headers.get(SPEND_HEADER))
      const charged = parseSpend(response.headers.get("x-litellm-response-cost-original") ?? response.headers.get("x-litellm-response-cost"))
      if (charged !== null && charged > 0) {
        const state = this.state(provider.id)
        if (state && state.fingerprint === credential.fingerprint && !state.billedModels.includes(model)) {
          state.billedModels.push(model)
        } else if (!state || state.fingerprint !== credential.fingerprint) {
          this.states.set(provider.id, { ...emptyState(credential.fingerprint), billedModels: [model] })
        }
        runtime.notice = "probe_model_billed"
        this.markDirty()
      }
      if (spend === null) { runtime.status = "invalid_response"; return }
      this.record(provider, credential.fingerprint, { at: this.now(), spend, via: "probe" })
      runtime.status = "ok"
    } finally {
      await discard(response)
    }
  }

  private async fetchCatalog(provider: IcaProvider, key: string): Promise<Catalog | null> {
    const request = async (path: string): Promise<unknown> => {
      const response = await this.fetcher(`${provider.baseURL}${path}`, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      })
      if (!response.ok) {
        await discard(response)
        throw new Error("catalog unavailable")
      }
      return response.json()
    }
    try {
      const [info, models] = await Promise.all([request("/model/info"), request("/models")])
      const parsed = parseModelInfo(info)
      if (parsed.length === 0) return null
      const catalog: Catalog = { at: this.now(), models: parsed, available: parseModelList(models) }
      this.catalogs.set(provider.id, catalog)
      this.markDirty()
      return catalog
    } catch {
      return null
    }
  }

  private async credential(provider: IcaProvider): Promise<{ key: string; fingerprint: string } | undefined> {
    try {
      const connection = await this.ctx.integration.connection.active(provider.integrationID)
      if (!connection) return undefined
      const credential = await this.ctx.integration.connection.resolve(connection)
      if (!credential || credential.type !== "key" || typeof credential.key !== "string" || !credential.key) return undefined
      return { key: credential.key, fingerprint: fingerprint(credential.key) }
    } catch {
      return undefined
    }
  }

  async providers(refresh = false): Promise<IcaProvider[]> {
    if (!refresh && this.discovered && this.now() - this.discovered.at < DISCOVERY_CACHE_MS) return this.discovered.providers
    if (this.discovering) return this.discovering
    const task = this.discover().finally(() => { this.discovering = undefined })
    this.discovering = task
    return task
  }

  private async discover(): Promise<IcaProvider[]> {
    let list: readonly ProviderInfoLike[] = []
    try {
      const result = await this.ctx.provider.list()
      list = Array.isArray(result?.data) ? result.data : []
    } catch {
      return this.discovered?.providers ?? []
    }
    const found: Omit<IcaProvider, "label">[] = []
    for (const item of list) {
      if (!item || typeof item.id !== "string") continue
      const endpoint = icaEndpoint(item.settings)
      if (!endpoint) continue
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.id
      const integrationID = typeof item.integrationID === "string" && item.integrationID ? item.integrationID : item.id
      found.push({ id: item.id, name, integrationID, ...endpoint })
    }
    const ordered = this.options.providers
      ? this.options.providers.map((id) => found.find((item) => item.id === id)).filter((item): item is Omit<IcaProvider, "label"> => !!item)
      : found
    const labels = shortLabels(ordered.map((item) => item.name))
    const providers = ordered.map((item, index) => ({ ...item, label: labels[index] }))
    this.discovered = { at: this.now(), providers }
    return providers
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      try {
        const raw = await this.ctx.storage.get(STATE_KEY)
        const providers = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as any).providers : undefined
        if (providers && typeof providers === "object") {
          for (const [id, value] of Object.entries(providers)) {
            const state = parseProviderState(value)
            if (state && !this.states.has(id)) this.states.set(id, state)
          }
        }
      } catch { /* start empty */ }
      try {
        const raw = await this.ctx.storage.get(MODELS_KEY)
        const providers = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as any).providers : undefined
        if (providers && typeof providers === "object") {
          for (const [id, value] of Object.entries(providers as Record<string, any>)) {
            if (!value || typeof value.at !== "number" || !Array.isArray(value.models) || !Array.isArray(value.available) || this.catalogs.has(id)) continue
            const models = value.models.filter((model: any) => model && typeof model.name === "string" && typeof model.free === "boolean")
              .map((model: any): CatalogModel => ({
                name: model.name,
                icaName: typeof model.icaName === "string" ? model.icaName : null,
                mode: typeof model.mode === "string" ? model.mode : null,
                free: model.free,
              }))
            const available = value.available.filter((name: unknown): name is string => typeof name === "string")
            this.catalogs.set(id, { at: value.at, models, available })
          }
        }
      } catch { /* refetched on the next probe */ }
    })()
    return this.loaded
  }

  private markDirty(): void {
    this.dirty = true
    if (this.disposed || this.persistTimer) return
    const wait = Math.max(0, this.lastPersist + PERSIST_INTERVAL_MS - this.now())
    if (wait === 0) {
      void this.flush()
      return
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined
      void this.flush()
    }, wait)
    // Do not keep the host process alive for a pending write.
    ;(this.persistTimer as any)?.unref?.()
  }

  /** Persist state now if anything changed. Keys never reach storage; only fingerprints do. */
  flush(): Promise<void> {
    this.persisting = this.persisting.then(async () => {
      if (!this.dirty) return
      this.dirty = false
      this.lastPersist = this.now()
      const providers: Record<string, ProviderState> = {}
      for (const [id, state] of this.states) providers[id] = state
      const models: Record<string, Catalog> = {}
      for (const [id, catalog] of this.catalogs) models[id] = catalog
      try {
        await this.ctx.storage.set(STATE_KEY, JSON.parse(JSON.stringify({ version: 1, providers })))
        await this.ctx.storage.set(MODELS_KEY, JSON.parse(JSON.stringify({ version: 1, providers: models })))
      } catch {
        this.dirty = true
      }
    })
    return this.persisting
  }
}
