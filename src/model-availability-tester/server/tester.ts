import { isFreeUsageLimitError, safeModelError, withAbort } from "../../shared/server/model-call.ts"
import type { ModelProbeResult, ModelTarget } from "./types.js"

interface RequestOptions { signal?: AbortSignal }
interface ModelRef { id: string; providerID: string }
interface SessionClient {
  create(input: { title: string; model: ModelRef }, options?: RequestOptions): Promise<{ id: string }>
  generate(input: { sessionID: string; prompt: string }, options?: RequestOptions): Promise<{ text: string }>
  remove(input: { sessionID: string }, options?: RequestOptions): Promise<unknown>
  interrupt?(input: { sessionID: string }, options?: RequestOptions): Promise<unknown>
}

interface ProbeClient {
  experimental: { generate: { text(input: { prompt: string; model: ModelRef }, options?: RequestOptions): Promise<{ text: string }> } }
  session: SessionClient
}

const PROMPT = "1+1=? Answer with only the number."

function requireText(response: { text: string } | undefined) {
  if (typeof response?.text !== "string" || !response.text.trim()) throw new Error("Generation returned no text")
}

async function cleanSession(session: SessionClient, sessionID: string, interrupt: boolean) {
  if (interrupt && session.interrupt) {
    const signal = AbortSignal.timeout(2_000)
    await withAbort(() => session.interrupt!({ sessionID }, { signal }), signal).catch(() => {})
  }
  const signal = AbortSignal.timeout(3_000)
  await withAbort(() => session.remove({ sessionID }, { signal }), signal)
}

/** WorkBuddy and proxied models need session hooks; free models use a session only on a known free-tier rejection. */
export async function testSingleModel(
  client: ProbeClient,
  model: ModelTarget,
  options: { signal: AbortSignal; timeoutMs?: number; useSession?: boolean },
): Promise<ModelProbeResult> {
  const started = performance.now()
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 45_000)
  const signal = AbortSignal.any([options.signal, timeout])
  const ref = { id: model.id, providerID: model.providerID }
  let sessionID: string | undefined
  let generationStarted = false
  let failed = false

  function result(status: ModelProbeResult["status"], error?: string): ModelProbeResult {
    return { status, latency: Math.max(1, Math.round(performance.now() - started)), testedAt: Date.now(), ...(error ? { error } : {}) }
  }

  async function generateInSession() {
    // Observe creation after cancellation, so a late ID still gets cleaned up.
    const creation = client.session.create({ title: `Model test: ${model.name}`, model: ref }, { signal: AbortSignal.timeout(25_000) })
      .then(async ({ id }) => {
        if (!id) throw new Error("Temporary session creation returned no ID")
        if (signal.aborted) {
          await cleanSession(client.session, id, false).catch(() => {})
          return
        }
        sessionID = id
      })
    await withAbort(() => creation, signal)
    const id = sessionID
    if (!id) signal.throwIfAborted()
    if (!id) throw new Error("Temporary session unavailable")
    const response = await withAbort(() => {
      generationStarted = true
      return client.session.generate({ sessionID: id, prompt: PROMPT }, { signal })
    }, signal)
    requireText(response)
  }

  let outcome: ModelProbeResult
  try {
    signal.throwIfAborted()
    if (options.useSession || /^workbuddy-\d+$/i.test(model.providerID)) {
      await generateInSession()
    } else {
      try {
        requireText(await withAbort(() => client.experimental.generate.text({ prompt: PROMPT, model: ref }, { signal }), signal))
      } catch (error) {
        if (signal.aborted || !isFreeUsageLimitError(error)) throw error
        await generateInSession()
      }
    }
    outcome = result("success")
  } catch (error) {
    failed = true
    outcome = options.signal.aborted ? result("cancelled") : result("error", timeout.aborted ? "Model request timed out" : safeModelError(error))
  }
  if (sessionID) {
    try {
      await cleanSession(client.session, sessionID, generationStarted && failed)
    } catch {
      return { ...outcome, status: "error", error: "Temporary model test session could not be removed" }
    }
  }
  return outcome
}
