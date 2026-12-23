import { createHash } from "node:crypto"
import { Model, Provider } from "@opencode/plugin"
import { assignWorkBuddyProviderIds, readWorkBuddyProviderIds, workBuddyConnectionKey } from "./identity.ts"
import type { WorkBuddyEnvironment } from "./types.js"

const DEFAULT_MODEL = {
  id: "auto",
  name: "Auto",
  maxInputTokens: 168000,
  maxOutputTokens: 32000,
  supportsToolCall: true,
  supportsImages: true,
  supportsReasoning: true,
  onlyReasoning: true,
  reasoning: { effort: "high", summary: "auto" },
}

const CONFIG = {
  serverUrl: "https://copilot.tencent.com",
  chatCompletionsPath: "/v2/chat/completions",
  platform: "VSCode",
  appVersion: "4.9.29177644",
  ideName: "VSCode",
  ideType: "VSCode",
  ideVersion: "1.119.0",
  domain: "www.codebuddy.cn",
  product: "SaaS",
  agentIntent: "craft",
  envId: "production",
}

function formatCredits(credits: any): string | undefined {
  if (!credits) return undefined
  if (credits === "x0.00" || credits === "x0" || credits === "0.00") return "Free"
  return String(credits)
}

function generateTraceId(): string {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

function buildAuthHeaders(accessToken: string, modelId: string, domain: string): Record<string, string> {
  let payload: any = {}
  try { payload = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8")) ?? {} } catch {}
  const userId = payload.uid || payload.user_id || payload.userId || payload.sub || ""
  const enterpriseId = payload.enterprise_id || payload.enterpriseId || ""
  const tenantId = payload.tenant_id || payload.tenantId || enterpriseId

  const conversationId = generateTraceId()
  const messageId = generateTraceId()
  const traceId = generateTraceId()
  const spanId = generateTraceId().slice(0, 16)
  const parentSpanId = generateTraceId().slice(0, 16)

  const headers: Record<string, string> = {
    Accept: "application/json, text/plain, */*",
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    Authorization: `Bearer ${accessToken}`,
    "X-Request-ID": messageId,
    "X-Conversation-ID": conversationId,
    "X-Conversation-Request-ID": messageId,
    "X-Conversation-Message-ID": messageId,
    "X-Agent-Intent": CONFIG.agentIntent,
    "X-IDE-Type": CONFIG.ideType,
    "X-IDE-Name": CONFIG.ideName,
    "X-IDE-Version": CONFIG.ideVersion,
    "X-Product-Version": CONFIG.appVersion,
    "X-Request-Trace-Id": traceId,
    "X-Env-ID": CONFIG.envId,
    "X-Domain": domain,
    "X-Product": CONFIG.product,
    "User-Agent": `${CONFIG.ideName}/${CONFIG.ideVersion} CodeBuddy/${CONFIG.appVersion}`,
    b3: `${traceId}-${spanId}-1-${parentSpanId}`,
    "X-B3-TraceId": traceId,
    "X-B3-ParentSpanId": parentSpanId,
    "X-B3-SpanId": spanId,
    "X-B3-Sampled": "1",
  }

  if (tenantId) headers["X-Tenant-Id"] = tenantId
  if (enterpriseId) headers["X-Enterprise-Id"] = enterpriseId
  if (userId) headers["X-User-Id"] = userId
  if (modelId) headers["X-Model-ID"] = modelId

  return headers
}

function normalizeSseLine(line: string): string {
  const carriageReturn = line.endsWith("\r") ? "\r" : ""
  const content = carriageReturn ? line.slice(0, -1) : line
  const match = /^(\s*data:\s*)(.+)$/.exec(content)
  if (!match || match[2] === "[DONE]") return line

  try {
    const data = JSON.parse(match[2])
    if (!Array.isArray(data.choices)) return line
    let changed = false
    for (const choice of data.choices) {
      if (!choice || typeof choice !== "object") continue
      const delta = choice.delta
      if (!delta || typeof delta !== "object" || Array.isArray(delta)) continue
      const record = delta as Record<string, any>
      if (Array.isArray(record.tool_calls) && record.tool_calls.length === 0) {
        delete record.tool_calls
        changed = true
      }
    }
    if (!changed) return line
    return `${match[1]}${JSON.stringify(data)}${carriageReturn}`
  } catch {
    return line
  }
}

function normalizeSseResponse(response: Response): Response {
  if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
    return response
  }
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ""
  const body = response.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true })
        let newline = buffer.indexOf("\n")
        while (newline !== -1) {
          const line = buffer.slice(0, newline)
          buffer = buffer.slice(newline + 1)
          controller.enqueue(encoder.encode(`${normalizeSseLine(line)}\n`))
          newline = buffer.indexOf("\n")
        }
      },
      flush(controller) {
        buffer += decoder.decode()
        if (buffer) controller.enqueue(encoder.encode(normalizeSseLine(buffer)))
      },
    }),
  )
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function toV2Model(m: any, providerIdStr: string) {
  const info: any = Model.Info.default(Provider.ID.make(providerIdStr), Model.ID.make(m.id))
  const creditLabel = formatCredits(m.credits)
  info.name = creditLabel ? `${m.name} (${creditLabel})` : m.name
  info.limit = {
    context: m.maxInputTokens ?? 168000,
    output: m.maxOutputTokens ?? 32000,
  }
  info.capabilities = {
    tools: m.supportsToolCall !== false,
    input: m.supportsImages ? ["text", "image"] : ["text"],
    output: ["text"],
  }
  const settings: Record<string, any> = {}
  const effort = m.reasoning?.effort ?? m.reasoning?.defaultEffort
  if (effort) settings.reasoningEffort = effort
  if (m.reasoning?.summary) info.body = { reasoning_summary: m.reasoning.summary }

  const supportedEfforts = Array.from(
    new Set((m.reasoning?.supportedEfforts ?? []).map((v: string) => v.trim()).filter((v: string) => v.length > 0 && v !== "none")),
  )
  const variantEfforts = [...(m.reasoning?.canDisableThinking ? ["none"] : []), ...supportedEfforts]
  info.variants = variantEfforts.map((v) => ({
    id: Model.VariantID.make(v as string),
    settings: { reasoningEffort: v },
  }))

  const supportsReasoning = m.supportsReasoning || m.onlyReasoning || (m.reasoning?.supportedEfforts?.length ?? 0) > 0
  info.compatibility = {
    ...(supportsReasoning ? { reasoningField: "reasoning_content" } : {}),
    ...(m.onlyReasoning ? { requireReasoning: true } : {}),
    supportsPromptCacheKey: true,
  }

  const badgeLabel = m.badge?.label?.trim()
  const hoverTextZh = m.hover?.textZh?.trim()
  const descriptionZh = m.descriptionZh?.trim()
  if (badgeLabel || hoverTextZh || descriptionZh) {
    const tui: Record<string, any> = { name: info.name }
    if (descriptionZh) tui.descriptionZh = descriptionZh
    if (badgeLabel) tui.badge = { label: badgeLabel, ...(m.badge?.color ? { color: m.badge.color } : {}) }
    if (hoverTextZh) tui.hover = { textZh: hoverTextZh }
    settings.tui = tui
  }
  if (Object.keys(settings).length > 0) info.settings = settings
  return info
}

function toV2Models(models: any[], providerId: string) {
  const converted = models.map((model) => toV2Model(model, providerId))
  const idsByName = new Map<string, Set<string>>()
  for (const model of converted) {
    const ids = idsByName.get(model.name) ?? new Set<string>()
    ids.add(model.id)
    idsByName.set(model.name, ids)
  }
  for (const model of converted) {
    if ((idsByName.get(model.name)?.size ?? 0) < 2) continue
    // Keep distinct upstream IDs selectable; identical labels do not imply
    // identical billing or that one ID can safely be replaced by the other.
    model.name = `${model.name} [${model.id}]`
    if (model.settings?.tui) model.settings.tui.name = model.name
  }
  return converted
}

const REMOTE_INVENTORY_TIMEOUT_MS = 15_000
const REMOTE_INVENTORY_RETRY_DELAYS_MS = [300, 1_000]
const INVENTORY_CACHE_TTL_MS = 30_000
const REFRESH_RETRY_DELAYS_MS = [1_000, 5_000, 15_000, 30_000, 60_000]

interface RemoteInventory {
  ok: boolean
  models: any[]
}

interface RemoteInventoryAttempt extends RemoteInventory {
  retryable: boolean
}

interface CachedInventory {
  models: any[]
  expiresAt: number
}

interface SharedInventoryFetch {
  key: string
  controller: AbortController
  waiters: number
  settled: boolean
  promise: Promise<RemoteInventory>
}

const inventoryCache = new Map<string, CachedInventory>()
const inventoryFetches = new Map<string, SharedInventoryFetch>()

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>
    const finish = () => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", finish)
      resolve()
    }
    timer = setTimeout(finish, ms)
    signal?.addEventListener("abort", finish, { once: true })
  })
}

async function requestRemoteModels(accessToken: string, environment: WorkBuddyEnvironment, signal: AbortSignal): Promise<RemoteInventoryAttempt> {
  const headers = {
    Accept: "application/json, text/plain, */*",
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    Authorization: `Bearer ${accessToken}`,
    "X-Agent-Intent": CONFIG.agentIntent,
    "X-IDE-Type": CONFIG.ideType,
    "X-IDE-Name": CONFIG.ideName,
    "X-IDE-Version": CONFIG.ideVersion,
    "X-Product-Version": CONFIG.appVersion,
    "X-Env-ID": CONFIG.envId,
    "X-Domain": environment.domain,
    "X-Product": CONFIG.product,
    "User-Agent": `${CONFIG.ideName}/${CONFIG.ideVersion} CodeBuddy/${CONFIG.appVersion}`,
  }

  try {
    const resp = await fetch(`${environment.serverUrl}/v3/config`, { headers, signal })
    if (!resp.ok) {
      void resp.body?.cancel().catch(() => {})
      return {
        ok: false,
        models: [],
        retryable: !signal.aborted && (resp.status === 429 || resp.status >= 500),
      }
    }
    let body: any
    try {
      body = await resp.json()
    } catch {
      return { ok: false, models: [], retryable: !signal.aborted }
    }
    if (body?.code !== 0 || !body.data) return { ok: false, models: [], retryable: !signal.aborted }

    const allModels = (body.data.models || []) as any[]
    const modelMap = new Map(allModels.map((m) => [m.id, m]))
    const craftAgent = (body.data.agents || []).find((a: any) => a.name === CONFIG.agentIntent)
    const craftIds = (craftAgent?.models || []) as string[]
    if (craftIds.length === 0) return { ok: true, models: [], retryable: false }

    return {
      ok: true,
      retryable: false,
      models: craftIds
        .map((id) => modelMap.get(id))
        .filter((m) => !!m && m.supportsToolCall !== false),
    }
  } catch {
    return { ok: false, models: [], retryable: !signal.aborted }
  }
}

async function fetchRemoteModels(accessToken: string, environment: WorkBuddyEnvironment, signal: AbortSignal): Promise<RemoteInventory> {
  for (let attempt = 0; ; attempt++) {
    const result = await requestRemoteModels(accessToken, environment, signal)
    if (result.ok) return { ok: true, models: result.models }
    if (!result.retryable || attempt >= REMOTE_INVENTORY_RETRY_DELAYS_MS.length) return { ok: false, models: [] }
    await delay(REMOTE_INVENTORY_RETRY_DELAYS_MS[attempt], signal)
    if (signal.aborted) return { ok: false, models: [] }
  }
}

function inventoryCacheKey(accessToken: string, environment: WorkBuddyEnvironment) {
  const tokenDigest = createHash("sha256").update(accessToken).digest("hex")
  return `${environment.serverUrl}\0${environment.domain}\0${tokenDigest}`
}

function cacheInventory(key: string, models: any[]) {
  const now = Date.now()
  for (const [cachedKey, cached] of inventoryCache) {
    if (cached.expiresAt <= now) inventoryCache.delete(cachedKey)
  }
  inventoryCache.delete(key)
  inventoryCache.set(key, { models, expiresAt: now + INVENTORY_CACHE_TTL_MS })
  while (inventoryCache.size > 64) {
    const oldestKey = inventoryCache.keys().next().value
    if (oldestKey === undefined) break
    inventoryCache.delete(oldestKey)
  }
}

function removeSharedInventoryFetch(entry: SharedInventoryFetch) {
  if (inventoryFetches.get(entry.key) === entry) inventoryFetches.delete(entry.key)
}

function startSharedInventoryFetch(key: string, accessToken: string, environment: WorkBuddyEnvironment): SharedInventoryFetch {
  const controller = new AbortController()
  const deadline = AbortSignal.timeout(REMOTE_INVENTORY_TIMEOUT_MS)
  const entry: SharedInventoryFetch = {
    key,
    controller,
    waiters: 0,
    settled: false,
    promise: Promise.resolve({ ok: false, models: [] }),
  }
  entry.promise = fetchRemoteModels(accessToken, environment, AbortSignal.any([controller.signal, deadline]))
    .catch(() => ({ ok: false, models: [] }))
    .then((result) => {
      entry.settled = true
      removeSharedInventoryFetch(entry)
      if (result.ok && !controller.signal.aborted) cacheInventory(key, result.models)
      return result
    })
  inventoryFetches.set(key, entry)
  return entry
}

function detachSharedInventoryFetchWaiter(entry: SharedInventoryFetch) {
  entry.waiters = Math.max(0, entry.waiters - 1)
  if (entry.waiters === 0 && !entry.settled) {
    removeSharedInventoryFetch(entry)
    entry.controller.abort()
  }
}

function waitForSharedInventoryFetch(entry: SharedInventoryFetch, signal?: AbortSignal): Promise<RemoteInventory | null> {
  if (signal?.aborted) return Promise.resolve(null)
  entry.waiters++
  return new Promise((resolve) => {
    let finished = false
    const finish = (result: RemoteInventory | null) => {
      if (finished) return
      finished = true
      signal?.removeEventListener("abort", onAbort)
      resolve(result)
    }
    const onAbort = () => {
      detachSharedInventoryFetchWaiter(entry)
      finish(null)
    }
    signal?.addEventListener("abort", onAbort, { once: true })
    entry.promise.then((result) => finish(result))
  })
}

async function loadRemoteModels(accessToken: string, environment: WorkBuddyEnvironment, signal?: AbortSignal): Promise<RemoteInventory | null> {
  if (signal?.aborted) return null
  const key = inventoryCacheKey(accessToken, environment)
  const cached = inventoryCache.get(key)
  if (cached) {
    if (cached.expiresAt > Date.now()) return { ok: true, models: cached.models }
    inventoryCache.delete(key)
  }
  let entry = inventoryFetches.get(key)
  if (!entry) entry = startSharedInventoryFetch(key, accessToken, environment)
  return await waitForSharedInventoryFetch(entry, signal)
}

/** Clears the process-wide model inventory cache and cancels shared refreshes. */
export function resetWorkBuddyInventoryCache() {
  for (const entry of inventoryFetches.values()) entry.controller.abort()
  inventoryFetches.clear()
  inventoryCache.clear()
}

interface AccountSnapshot {
  providerId: string
  key: string
  integrationID: string
  connection: any
  models: any[]
}

interface RefreshAccount extends AccountSnapshot {
  degraded: boolean
}

function formatProviderDisplayName(snap: AccountSnapshot): string {
  const rawLabel = typeof snap.connection?.label === "string" ? snap.connection.label.trim() : ""
  if (rawLabel) {
    const match = rawLabel.match(/\((.*?)\)/)
    if (match && match[1]) {
      return `WorkBuddy (${match[1]})`
    }
    if (rawLabel.toLowerCase().startsWith("workbuddy-") || rawLabel.toLowerCase().startsWith("workbuddy")) {
      const clean = rawLabel.replace(/^workbuddy[-_\s]*/i, "").trim()
      return clean ? `WorkBuddy (${clean})` : "WorkBuddy"
    }
    if (!rawLabel.toLowerCase().startsWith("codebuddy")) {
      return `WorkBuddy (${rawLabel})`
    }
  }
  return `WorkBuddy (${snap.providerId})`
}

export async function setupWorkBuddyProviders(ctx: any, environment: WorkBuddyEnvironment = {
  serverUrl: "https://copilot.tencent.com",
  domain: "www.codebuddy.cn",
}) {
  const registrations: any[] = []
  const hooks = new Map<string, any[]>()
  let published = new Set<string>()
  const previouslyPublished = new Set<string>()
  const eventController = new AbortController()
  const server = new URL(environment.serverUrl)
  if (server.protocol !== "https:" || server.username || server.password || server.pathname !== "/" || server.search || server.hash) {
    throw new Error("WorkBuddy serverUrl must be an HTTPS origin")
  }

  function tokenOf(cred: any): string {
    const token = cred?.type === "oauth" ? cred.access : cred?.type === "key" ? cred.key : undefined
    return typeof token === "string" ? token : ""
  }
  let snapshots = new Map<string, AccountSnapshot>()
  let revision = 0
  let publishedRevision = -1
  let attemptedRevision = 0
  let stopped = false
  let refreshTask: Promise<void> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let retryAttempt = 0

  async function getConnections(): Promise<Array<{ key: string; integrationID: string; connection: any }>> {
    // The V2 API returns { data: IntegrationInfo[] }; ConnectionInfo has id
    // for credentials and name for environment connections.
    const result = await ctx.integration.list()
    if (!Array.isArray(result?.data)) throw new Error("Unable to enumerate WorkBuddy integrations")
    const found = new Map<string, { key: string; integrationID: string; connection: any }>()
    for (const id of ["codebuddy", "workbuddy"]) {
      const integration = result.data.find((item: any) => item?.id === id)
      if (!integration) continue
      if (!Array.isArray(integration.connections)) throw new Error("Invalid integration connections")
      for (const connection of integration.connections) {
        const key = workBuddyConnectionKey(integration.id, connection)
        if (key) found.set(key, { key, integrationID: id, connection })
      }
    }
    return [...found.values()]
  }

  function isTarget(request: Request): boolean {
    const url = new URL(request.url)
    return url.origin === server.origin && url.pathname === CONFIG.chatCompletionsPath && !url.search && !url.hash
  }

  async function ensureHooks(id: string) {
    if (hooks.has(id)) return
    const owned: any[] = []
    try {
      owned.push(await ctx.session.hook("http.request", async (event: any) => {
        if (event.model?.providerID !== id) return
        if (!published.has(id)) {
          if (!snapshots.has(id) && previouslyPublished.has(id) && isTarget(event.request)) {
            throw new Error("WorkBuddy account is no longer available")
          }
          return // an existing, unrelated provider owns this ID
        }
        // Never allow an overridden baseURL to receive a WorkBuddy credential.
        if (!isTarget(event.request) || event.request.method !== "POST") throw new Error("Unexpected WorkBuddy request destination")
        const snap = snapshots.get(id)
        if (!snap || stopped) throw new Error("WorkBuddy account is no longer available")
        const atStart = revision
        let connection = snap.connection
        if (publishedRevision !== revision) {
          // Keep the last published model inventory usable while a refresh runs,
          // but verify that its account identity still exists before reusing it.
          const current = (await getConnections()).find((item) => item.key === snap.key && item.integrationID === snap.integrationID)
          if (!current) throw new Error("WorkBuddy account is no longer available")
          const [currentId] = await readWorkBuddyProviderIds(ctx.storage, [current])
          if (currentId !== id) throw new Error("WorkBuddy identity mapping changed; retry after refresh")
          connection = current.connection
        }
        let parsed: any
        try { parsed = await event.request.clone().json() } catch { throw new Error("Invalid WorkBuddy request body") }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.model !== "string" || !parsed.model) {
          throw new Error("Invalid WorkBuddy request body")
        }
        const cred = await ctx.integration.connection.resolve(connection)
        const [storedId] = await readWorkBuddyProviderIds(ctx.storage, [snap])
        if (stopped || revision !== atStart || snapshots.get(id) !== snap) throw new Error("WorkBuddy account changed; retry the request")
        if (storedId !== id) throw new Error("WorkBuddy identity mapping changed; retry after refresh")
        const token = tokenOf(cred)
        if (!token) throw new Error("Missing WorkBuddy access token, please sign in via /connect")
        if (parsed.model.startsWith(`${id}/`)) parsed.model = parsed.model.slice(id.length + 1)
        parsed.stream = parsed.stream ?? true
        const headers = new Headers(event.request.headers)
        headers.delete("content-length")
        for (const [key, value] of Object.entries(buildAuthHeaders(token, parsed.model, environment.domain))) headers.set(key, value)
        event.request = new Request(event.request, { headers, body: JSON.stringify(parsed), signal: event.request.signal })
      }, { providerID: id }))
      owned.push(await ctx.session.hook("http.response", (event: any) => {
        if (event.model?.providerID !== id || !published.has(id) || !isTarget(event.request)) return
        event.response = normalizeSseResponse(event.response)
      }, { providerID: id }))
      hooks.set(id, owned)
    } catch (error) {
      await Promise.all(owned.map((r) => r.dispose()))
      throw error
    }
  }

  async function refresh() {
    while (!stopped) {
      const current = revision
      attemptedRevision = current
      const connections = await getConnections()
      const ids = await assignWorkBuddyProviderIds(ctx.storage, connections)
      const previousById = new Map(snapshots)
      const previousByKey = new Map([...snapshots.values()].map((snap) => [snap.key, snap]))
      const accounts = (await Promise.all(connections.map(async ({ key, connection, integrationID }, index): Promise<RefreshAccount | null> => {
        const id = ids[index]
        let token = ""
        try { token = tokenOf(await ctx.integration.connection.resolve(connection)) } catch {}
        if (stopped) return null
        const remote = token ? await loadRemoteModels(token, environment, eventController.signal) : null
        if (stopped) return null
        const degraded = remote === null || !remote.ok
        const models = remote?.ok
          ? toV2Models(remote.models.length ? remote.models : [DEFAULT_MODEL], id)
          : (previousByKey.get(key) ?? previousById.get(id))?.models ?? toV2Models([DEFAULT_MODEL], id)
        return { providerId: id, key, integrationID, connection, models, degraded }
      }))).filter((account): account is RefreshAccount => account !== null)
      if (stopped) return
      if (current !== revision) continue
      for (const account of accounts) await ensureHooks(account.providerId)
      if (stopped) return
      if (current !== revision) continue
      snapshots = new Map(accounts.map(({ providerId, key, integrationID, connection, models }) => [providerId, { providerId, key, integrationID, connection, models }]))
      await ctx.provider.reload()
      publishedRevision = current
      if (stopped) return
      // Retire hooks only after publishing the new inventory.
      for (const [id, owned] of hooks) {
        if (snapshots.has(id)) continue
        hooks.delete(id)
        await Promise.all(owned.map((r) => r.dispose()))
      }
      if (current === revision) {
        if (accounts.some((account) => account.degraded)) {
          scheduleRetry()
        } else {
          retryAttempt = 0
          clearRetryTimer()
        }
        return
      }
    }
  }
  function clearRetryTimer() {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
  }
  function scheduleRetry() {
    if (stopped || retryTimer !== undefined) return
    const delay = REFRESH_RETRY_DELAYS_MS[Math.min(retryAttempt, REFRESH_RETRY_DELAYS_MS.length - 1)]
    retryAttempt++
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      if (!stopped) void scheduleRefresh().catch(() => {})
    }, delay)
    ;(retryTimer as any)?.unref?.()
  }
  function startRefresh(): Promise<void> {
    if (!refreshTask) {
      refreshTask = refresh().catch((error) => {
        console.error("[workbuddy] inventory refresh failed:", error)
      }).finally(() => {
        refreshTask = undefined
        if (!stopped && revision > attemptedRevision) void startRefresh()
      })
    }
    return refreshTask
  }
  function scheduleRefresh(): Promise<void> {
    clearRetryTimer()
    revision++
    return startRefresh()
  }

  registrations.push(await ctx.provider.transform((editor: any) => {
    // Each transform is replayed onto fresh source definitions. Never overwrite
    // another provider, including a user-configured workbuddy-N.
    const nextPublished = new Set<string>()
    for (const snap of snapshots.values()) {
      if (editor.get(snap.providerId)) continue
      editor.add({
        info: {
          ...Provider.Info.empty(Provider.ID.make(snap.providerId)),
          name: formatProviderDisplayName(snap),
          activation: "enabled",
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: `${server.origin}/v2` },
        },
        models: snap.models,
      })
      nextPublished.add(snap.providerId)
      previouslyPublished.add(snap.providerId)
    }
    published = nextPublished
  }))

  const eventTask = (async () => {
    try {
      for await (const event of ctx.event.subscribe({ signal: eventController.signal })) {
        if (event.type === "integration.updated" || event.type === "credential.switched" || event.type === "credential.updated") {
          void scheduleRefresh().catch(() => {})
        }
      }
    } catch { /* subscription closed */ }
  })()

  await scheduleRefresh().catch(() => {})
  return async () => {
    stopped = true
    revision++
    clearRetryTimer()
    eventController.abort()
    await eventTask.catch(() => {})
    await refreshTask?.catch(() => {})
    await Promise.all([...hooks.values()].flat().map((r) => r.dispose()))
    await Promise.all(registrations.reverse().map((r) => r.dispose()))
  }
}
