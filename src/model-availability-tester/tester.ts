export type ModelTestStatus = "idle" | "testing" | "success" | "error" | "cancelled"

export interface ModelTarget {
  id: string
  modelID: string
  providerID: string
  name: string
}

export interface ModelTestResult {
  key: string // e.g. "providerID:model.id"
  providerID: string
  modelID: string // the selected model's id, not its underlying modelID
  modelName: string
  status: ModelTestStatus
  latency?: number // response time in ms
  error?: string
  testedAt?: number // timestamp in ms
  reply?: string
}

export interface ModelTesterSummary {
  total: number
  success: number
  failed: number
  testedAt?: number
}

export function modelKey(providerID: string, modelID: string): string {
  return `${providerID}:${modelID}`
}

export function formatLatency(ms?: number): string {
  if (ms === undefined || ms === null || Number.isNaN(ms)) return ""
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function formatTime(timestamp?: number): string {
  if (!timestamp) return ""
  const d = new Date(timestamp)
  if (Number.isNaN(d.getTime())) return ""
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function formatDateTime(timestamp?: number): string {
  if (!timestamp) return ""
  const d = new Date(timestamp)
  if (Number.isNaN(d.getTime())) return ""
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

interface MinimalGenerateInput {
  prompt: string
  model: { id: string; providerID: string }
}

interface MinimalRequestOptions {
  signal?: AbortSignal
}

export interface MinimalSessionClient {
  create: (
    input: { title?: string; model: { id: string; providerID: string } },
    options?: MinimalRequestOptions,
  ) => Promise<{ id: string }>
  generate: (
    input: { sessionID: string; prompt: string },
    options?: MinimalRequestOptions,
  ) => Promise<{ text: string }>
  remove: (input: { sessionID: string }, options?: MinimalRequestOptions) => Promise<unknown>
}

export interface MinimalOpenCodeClient {
  generate?: {
    text: (input: MinimalGenerateInput, options?: MinimalRequestOptions) => Promise<{ text: string }>
  }
  experimental?: {
    generate?: {
      text: (input: MinimalGenerateInput, options?: MinimalRequestOptions) => Promise<{ text: string }>
    }
  }
  session?: MinimalSessionClient
}

export interface TestSingleModelOptions {
  timeoutMs?: number
  signal?: AbortSignal
  prompt?: string
}

const DEFAULT_TEST_PROMPT = "1+1=? Answer with only the number."
const DEFAULT_TIMEOUT_MS = 15000
const CLEANUP_TIMEOUT_MS = 2000

// Only inspect known message fields; never stringify arbitrary error objects,
// which may contain headers, request bodies, or credentials.
function errorMessage(error: unknown, depth = 0): string | undefined {
  if (typeof error === "string") return error
  if (!error || typeof error !== "object" || depth > 3) return undefined
  try {
    const value = error as { message?: unknown; error?: unknown; data?: unknown }
    return errorMessage(value.message, depth + 1)
      ?? errorMessage(value.error, depth + 1)
      ?? errorMessage(value.data, depth + 1)
  } catch {
    return undefined
  }
}

function safeMessage(message: string): string {
  return message
    .replace(/\bBearer\s+[^\s,;"']+/gi, "Bearer [redacted]")
    .replace(/\bBasic\s+[^\s,;"']+/gi, "Basic [redacted]")
    .replace(/\b((?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|token|authorization|password|secret)["']?\s*[=:]\s*["']?)[^\s,;"'}]+/gi, "$1[redacted]")
    .replace(/\b(sk|key|token)-[a-z0-9_-]{8,}/gi, "[redacted]")
    .replace(/https?:\/\/[^\s"']+/gi, "[url redacted]")
    .slice(0, 500)
}

/** OpenCode's free models reject stateless generation but work inside a session. */
export function isFreeUsageLimitError(error: unknown): boolean {
  return /free usage limit/i.test(errorMessage(error) ?? "")
}

type GenerationOutcome =
  | { status: "success"; text: string; latency: number }
  | { status: "error"; error: string; latency: number }
  | { status: "cancelled"; error: string; latency: number }

function elapsedMs(start: number): number {
  return Math.max(1, Math.round(performance.now() - start))
}

function createRequestScope(timeoutMs: number, outer?: AbortSignal) {
  const controller = new AbortController()
  let reason: "timeout" | "cancelled" | undefined
  const abort = (why: "timeout" | "cancelled") => {
    if (reason) return
    reason = why
    controller.abort()
  }
  const timeoutId = setTimeout(() => abort("timeout"), timeoutMs)
  const abortListener = () => abort("cancelled")

  if (outer) {
    if (outer.aborted) abortListener()
    else outer.addEventListener("abort", abortListener, { once: true })
  }

  return {
    signal: controller.signal,
    reason: () => reason,
    dispose() {
      clearTimeout(timeoutId)
      outer?.removeEventListener("abort", abortListener)
    },
  }
}

type RequestScope = ReturnType<typeof createRequestScope>

// Race the signal ourselves: clients are not guaranteed to honor it.
function abortable<T>(scope: RequestScope, operation: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      scope.signal.removeEventListener("abort", onAbort)
      reject(new Error("Request aborted"))
    }
    if (scope.signal.aborted) return onAbort()
    scope.signal.addEventListener("abort", onAbort, { once: true })
    Promise.resolve().then(() => {
      if (scope.signal.aborted) throw new Error("Request aborted")
      return operation()
    }).then(
      (value) => { scope.signal.removeEventListener("abort", onAbort); resolve(value) },
      (error) => { scope.signal.removeEventListener("abort", onAbort); reject(error) },
    )
  })
}

function failure(error: unknown, scope: RequestScope, timeoutMs: number, start: number): GenerationOutcome {
  const latency = elapsedMs(start)
  if (scope.reason() === "cancelled") return { status: "cancelled", error: "Test cancelled", latency }
  if (scope.reason() === "timeout") return { status: "error", error: `Request timed out (${timeoutMs}ms)`, latency }
  return { status: "error", error: safeMessage(errorMessage(error) || "Unknown error"), latency }
}

function responseText(response: unknown): string {
  if (response && typeof response === "object") {
    const value = response as { text?: unknown; error?: unknown }
    if (value.error) throw value.error
    if (typeof value.text === "string" && value.text.trim()) return value.text
  }
  throw new Error("Generation returned no text")
}

async function generateStateless(
  client: MinimalOpenCodeClient,
  model: ModelTarget,
  prompt: string,
  scope: RequestScope,
  timeoutMs: number,
  start: number,
): Promise<GenerationOutcome> {
  try {
    const generate = client.experimental?.generate ?? client.generate
    if (!generate?.text) throw new Error("generate.text API unavailable on client")

    const res = await abortable(scope, () => generate.text(
      {
        prompt,
        model: { id: model.id, providerID: model.providerID },
      },
      { signal: scope.signal },
    ))
    return { status: "success", text: responseText(res), latency: elapsedMs(start) }
  } catch (error) {
    return failure(error, scope, timeoutMs, start)
  }
}

async function generateInSession(
  client: MinimalOpenCodeClient,
  model: ModelTarget,
  prompt: string,
  scope: RequestScope,
  timeoutMs: number,
  start: number,
): Promise<GenerationOutcome> {
  const session = client.session
  if (!session) return failure(new Error("session API unavailable on client"), scope, timeoutMs, start)

  let sessionID: string | undefined
  let cleanupStarted = false
  const cleanup = () => {
    if (!sessionID || cleanupStarted) return
    cleanupStarted = true
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CLEANUP_TIMEOUT_MS)
    try {
      Promise.resolve(session.remove({ sessionID }, { signal: controller.signal }))
        .catch(() => {})
        .finally(() => clearTimeout(timer))
    } catch {
      clearTimeout(timer)
    }
  }

  try {
    await abortable(scope, () => session.create(
      {
        title: `Model test: ${model.name}`,
        model: { id: model.id, providerID: model.providerID },
      },
      { signal: scope.signal },
    ).then((created) => {
      const error = (created as { error?: unknown } | undefined)?.error
      if (error) throw error
      sessionID = typeof created?.id === "string" && created.id.trim() ? created.id : undefined
      // Creation can finish after the timeout/cancellation has already settled.
      if (scope.signal.aborted) cleanup()
      return created
    }))
    if (!sessionID) throw new Error("Session creation returned no id")
    const activeSessionID = sessionID

    const res = await abortable(scope, () => session.generate(
      { sessionID: activeSessionID, prompt },
      { signal: scope.signal },
    ))
    return { status: "success", text: responseText(res), latency: elapsedMs(start) }
  } catch (error) {
    return failure(error, scope, timeoutMs, start)
  } finally {
    cleanup()
  }
}

function resultFromOutcome(
  key: string,
  model: ModelTarget,
  outcome: GenerationOutcome,
): ModelTestResult {
  const base = {
    key,
    providerID: model.providerID,
    modelID: model.id,
    modelName: model.name,
    latency: outcome.latency,
    testedAt: Date.now(),
  }
  if (outcome.status === "success") {
    return { ...base, status: "success", reply: outcome.text }
  }
  return { ...base, status: outcome.status, error: outcome.error }
}

/**
 * Tests a single model by sending a minimal test prompt.
 *
 * WorkBuddy authenticates through session hooks, so it must use a session.
 * OpenCode's free models reject stateless generation with a free-usage-limit
 * error even though they work in normal chat sessions. Fall back to a
 * temporary session for those models so the badge reflects real availability.
 */
export async function testSingleModel(
  client: MinimalOpenCodeClient,
  model: ModelTarget,
  options: TestSingleModelOptions = {},
): Promise<ModelTestResult> {
  const { signal, prompt = DEFAULT_TEST_PROMPT } = options
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs! > 0 ? options.timeoutMs! : DEFAULT_TIMEOUT_MS
  const key = modelKey(model.providerID, model.id)
  const start = performance.now()
  const scope = createRequestScope(timeoutMs, signal)
  try {
    if (/^workbuddy-\d+$/i.test(model.providerID)) {
      return resultFromOutcome(key, model, await generateInSession(client, model, prompt, scope, timeoutMs, start))
    }
    const primary = await generateStateless(client, model, prompt, scope, timeoutMs, start)
    if (primary.status === "error" && !scope.signal.aborted && isFreeUsageLimitError(primary.error) && client.session) {
      return resultFromOutcome(key, model, await generateInSession(client, model, prompt, scope, timeoutMs, start))
    }
    return resultFromOutcome(key, model, primary)
  } finally {
    scope.dispose()
  }
}

export interface TestMultipleModelsOptions extends TestSingleModelOptions {
  concurrency?: number
  onStartModel?: (model: ModelTarget) => void
  onModelResult?: (result: ModelTestResult) => void
}

/**
 * Tests multiple models with controlled concurrency.
 */
export async function testMultipleModels(
  client: MinimalOpenCodeClient,
  models: ModelTarget[],
  options: TestMultipleModelsOptions = {},
): Promise<ModelTestResult[]> {
  const { concurrency = 3, onStartModel, onModelResult, ...singleOptions } = options
  const results: ModelTestResult[] = []
  if (models.length === 0) return results

  let nextIndex = 0

  async function worker() {
    while (nextIndex < models.length) {
      if (options.signal?.aborted) break
      const currentIndex = nextIndex++
      const model = models[currentIndex]
      onStartModel?.(model)
      const result = await testSingleModel(client, model, singleOptions)
      results.push(result)
      onModelResult?.(result)
    }
  }

  const workerCount = Math.min(concurrency, models.length)
  const workers = Array.from({ length: workerCount }, () => worker())
  await Promise.all(workers)

  return results
}

export function computeSummary(results: ModelTestResult[]): ModelTesterSummary {
  const success = results.filter((r) => r.status === "success").length
  const failed = results.filter((r) => r.status === "error").length
  const latestTestedAt = results.reduce(
    (max, r) => (r.testedAt && r.testedAt > max ? r.testedAt : max),
    0,
  )
  return {
    total: results.length,
    success,
    failed,
    testedAt: latestTestedAt > 0 ? latestTestedAt : undefined,
  }
}

export interface MatchModelItem {
  id: string
  modelID: string
  providerID: string
  name: string
}

export interface MatchProviderItem {
  id: string
  name: string
}

function cleanLabel(value: string): string {
  return value.replace(/\(latest\)/gi, "").replace(/\s+/g, " ").trim().toLowerCase()
}

/**
 * Model favorites groups rows by who the user pays rather than by raw
 * provider ID. "OpenCode Free", "OpenCode Console" and "WorkBuddy (123)" are
 * examples of labels that do not equal provider.name verbatim.
 */
function providerMatchesLabel(label: string, provider: MatchProviderItem): boolean {
  const target = cleanLabel(label)
  const id = cleanLabel(provider.id)
  const name = cleanLabel(provider.name)
  if (!target || !name) return false
  if (target === id || target === name) return true

  if (target === "opencode free") {
    return id === "opencode" || id.startsWith("opencode-free") || name.includes("free")
  }
  if (target === "opencode console") {
    return id === "opencode" || id.includes("console") || name.includes("console")
  }
  if (target === "opencode go") {
    return id === "opencode-go" || name === "opencode go"
  }

  // Account suffixes, e.g. "WorkBuddy (1452109259)" vs provider "WorkBuddy".
  return target.startsWith(`${name} (`) || name.startsWith(`${target} (`)
}

/**
 * Match only within a verified provider. Pass { providerID } when the caller
 * has an authoritative provider ID (e.g. the group's data-provider); this
 * also permits an empty header. A nonempty header must still agree with it.
 */
export function findModelForElement(
  rowTitle: string,
  providerHeaderTitle: string,
  models: MatchModelItem[],
  providers: MatchProviderItem[] = [],
  options: { providerID?: string } = {},
): MatchModelItem | undefined {
  const targetTitle = cleanLabel(rowTitle)
  const targetProv = cleanLabel(providerHeaderTitle)

  if (!targetTitle || (!targetProv && !options.providerID?.trim())) return undefined

  const providerIDs = new Set(models.map((model) => model.providerID))
  const matchingProviders = [...providerIDs].filter((id) => {
    if (options.providerID && id !== options.providerID) return false
    if (!targetProv) return true
    const provider = providers.find((item) => item.id === id)
    return cleanLabel(id) === targetProv || (!!provider && providerMatchesLabel(targetProv, provider))
  })
  if (matchingProviders.length !== 1) return undefined

  const matches = models.filter((model) => model.providerID === matchingProviders[0] &&
    (cleanLabel(model.name) === targetTitle || cleanLabel(model.id) === targetTitle))
  return matches.length === 1 ? matches[0] : undefined
}

/**
 * Model favorites rows carry their exact model in the row id:
 * `model-presets-row-model:<provider>:<model>` or
 * `model-presets-row-offer:model:<provider>:<model>`.
 * Favorite rows use `model-presets-row-preset:<index>` and need name/group
 * matching instead.
 */
export function presetRowModelKey(rowID: string): string | undefined {
  const prefix = "model-presets-row-"
  if (!rowID.startsWith(prefix)) return undefined
  let key = rowID.slice(prefix.length)
  if (key.startsWith("offer:")) key = key.slice("offer:".length)
  if (!key.startsWith("model:")) return undefined
  key = key.slice("model:".length)
  const separator = key.indexOf(":")
  return separator > 0 && separator < key.length - 1 ? key : undefined
}

/**
 * Resolve a model favorites row. Exact rows use the id's model key. Favorite
 * preset rows fall back to the visible name plus the group heading, or to a
 * unique name when the group heading is not rendered.
 */
export function findModelForPresetRow(
  rowID: string,
  rowName: string,
  groupLabel: string,
  models: MatchModelItem[],
  providers: MatchProviderItem[] = [],
): MatchModelItem | undefined {
  const key = presetRowModelKey(rowID)
  if (key) {
    const exact = models.find((model) => modelKey(model.providerID, model.id) === key)
    if (exact) return exact
  }

  const name = cleanLabel(rowName)
  if (!name) return undefined
  if (groupLabel.trim()) {
    const grouped = findModelForElement(rowName, groupLabel, models, providers)
    if (grouped) return grouped
  }

  const matches = models.filter((model) => name === cleanLabel(model.name) || name === cleanLabel(model.id))
  return matches.length === 1 ? matches[0] : undefined
}
