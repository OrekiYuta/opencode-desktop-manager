import test from "node:test"
import assert from "node:assert/strict"
import { RequestDiagnosticsService } from "../../../src/request-diagnostics/server/service.ts"

function createHarness() {
  const hooks = new Map()
  const fakeCtx = {
    session: {
      hook: async (name, callback) => {
        hooks.set(name, callback)
        return {
          dispose: async () => hooks.delete(name),
        }
      },
    },
  }
  return { hooks, service: new RequestDiagnosticsService(fakeCtx) }
}

function modelRequest(sessionID, kind, model = { providerID: "ibm-ica", id: "gemini-3.7-flash" }) {
  return { sessionID, agent: "build", kind, model }
}

function httpRequest(sessionID, kind, request, model) {
  return { ...modelRequest(sessionID, kind, model), request }
}

test("uses the actual providerID model hook shape and records safe HTTP/retry diagnostics", async () => {
  const { hooks, service } = createHarness()
  const teardown = await service.setupHooks()
  const sessionID = "ses_test_123"
  const request = {
    method: "POST",
    url: "https://example.com/v1/chat/completions?api_key=must-not-be-stored",
    headers: new Headers({ "content-length": "1024" }),
  }

  await hooks.get("model.request")(modelRequest(sessionID, "primary"))
  await hooks.get("http.request")(httpRequest(sessionID, "primary", request))

  let summary = service.getBySession(sessionID)
  assert.equal(summary.monitoring, "active")
  assert.equal(summary.totalCount, 1)
  assert.equal(summary.records[0].model.provider, "ibm-ica")
  assert.equal(summary.records[0].model.id, "gemini-3.7-flash")
  assert.equal(summary.records[0].status, "pending")
  assert.equal(summary.records[0].http.method, "POST")
  assert.equal(summary.records[0].http.requestSize, 1024)
  assert.equal("url" in summary.records[0].http, false)
  assert.equal(JSON.stringify(summary).includes("api_key"), false)

  await hooks.get("retry")({
    sessionID,
    agent: "build",
    model: { providerID: "ibm-ica", id: "gemini-3.7-flash" },
    attempt: 2,
    error: {
      type: "provider.internal",
      message: "Timed out reading request body.",
      status: 504,
      response: { body: "response may contain private provider data" },
      retryAfterMs: 2000,
    },
    decision: { retry: true, delay: 2000 },
  })

  summary = service.getBySession(sessionID)
  assert.equal(summary.totalCount, 1)
  assert.equal(summary.records[0].status, "pending", "an accepted retry is not a final failure")
  assert.equal(summary.records[0].attempt, 2)
  assert.equal(summary.records[0].error.type, "provider.internal")
  assert.equal(summary.records[0].error.message, "Timed out reading request body.")
  assert.equal(summary.records[0].error.status, 504)
  assert.equal(summary.records[0].error.retryAfterMs, 2000)
  assert.equal(summary.records[0].attempts.length, 1)
  assert.equal(summary.records[0].attempts[0].status, "fail")
  assert.equal(summary.records[0].attempts[0].error.message, "Timed out reading request body.")
  assert.equal(summary.records[0].attempts[0].retry.delay, 2000)
  assert.equal("responseBody" in summary.records[0].error, false)
  assert.equal(JSON.stringify(summary).includes("private provider data"), false)
  assert.deepEqual(summary.records[0].retryDecision, { retry: true, delay: 2000 })

  const retryRequest = {
    method: "POST",
    url: "https://example.com/v1/chat/completions?api_key=also-must-not-be-stored",
    headers: new Headers({ "content-length": "2048" }),
  }
  await hooks.get("http.request")(httpRequest(sessionID, "primary", retryRequest))
  summary = service.getBySession(sessionID)
  assert.equal(summary.totalCount, 1, "a retry attempt continues its logical model-call record")
  assert.equal(summary.records[0].http.requestSize, 2048)
  assert.equal(summary.records[0].attempts.length, 2)
  assert.equal(summary.records[0].attempts[1].attempt, 2)
  assert.equal(summary.records[0].attempts[1].status, "pending")

  const response = { status: 200, ok: true, statusText: "OK" }
  await hooks.get("http.response")({ ...modelRequest(sessionID, "primary"), request: retryRequest, response })
  summary = service.getBySession(sessionID)
  assert.equal(summary.records[0].status, "success")
  assert.equal(summary.records[0].http.status, 200)
  assert.equal(summary.records[0].attempts[1].status, "success")
  assert.equal(summary.records[0].error, undefined, "a successful retry clears the current error but keeps attempt history")
  assert.equal(summary.successCount, 1)
  assert.equal(summary.failedCount, 0)

  service.clearBySession(sessionID)
  assert.equal(service.getBySession(sessionID).totalCount, 0)
  await teardown()
  assert.equal(hooks.size, 0)
})

test("reports unavailable or partially registered hooks instead of implying a healthy empty timeline", async () => {
  const unavailable = new RequestDiagnosticsService({ session: { hook: async () => { throw new Error("unsupported") } } })
  const stopUnavailable = await unavailable.setupHooks()
  assert.equal(unavailable.getBySession("ses_test").monitoring, "unavailable")
  await stopUnavailable()

  const partial = new RequestDiagnosticsService({ session: { hook: async (name) => {
    if (name !== "model.request") throw new Error("unsupported")
    return { dispose: async () => {} }
  } } })
  const stopPartial = await partial.setupHooks()
  assert.equal(partial.getBySession("ses_test").monitoring, "partial")
  await stopPartial()
  assert.equal(partial.getBySession("ses_test").monitoring, "unavailable")
})

test("associates concurrent request kinds by their hook identity and response request", async () => {
  const { hooks, service } = createHarness()
  const teardown = await service.setupHooks()
  const sessionID = "ses_concurrent"
  const model = { providerID: "provider-a", id: "model-a" }

  await hooks.get("model.request")(modelRequest(sessionID, "primary", model))
  await hooks.get("model.request")(modelRequest(sessionID, "title", model))

  const titleRequest = { method: "POST", url: "https://host/title", headers: new Headers() }
  const primaryRequest = { method: "POST", url: "https://host/chat", headers: new Headers() }
  // Deliberately deliver the distinct kind first to ensure matching is not session-only.
  await hooks.get("http.request")(httpRequest(sessionID, "title", titleRequest, model))
  await hooks.get("http.request")(httpRequest(sessionID, "primary", primaryRequest, model))

  await hooks.get("http.response")({
    ...modelRequest(sessionID, "title", model),
    request: titleRequest,
    response: { status: 429, ok: false, statusText: "Too Many Requests" },
  })
  await hooks.get("http.response")({
    ...modelRequest(sessionID, "primary", model),
    request: primaryRequest,
    response: { status: 200, ok: true, statusText: "OK" },
  })

  const records = service.getBySession(sessionID).records
  const primary = records.find((record) => record.kind === "primary")
  const title = records.find((record) => record.kind === "title")
  assert.equal(primary.status, "success")
  assert.equal(primary.http.status, 200)
  assert.equal(title.status, "fail")
  assert.equal(title.http.status, 429)
  assert.equal(service.getBySession(sessionID).successCount, 1)
  assert.equal(service.getBySession(sessionID).failedCount, 1)

  await teardown()
})

test("records a retry decision after an HTTP error response", async () => {
  const { hooks, service } = createHarness()
  const teardown = await service.setupHooks()
  const sessionID = "ses_failed_retry"
  const model = { providerID: "provider-a", id: "model-a" }
  const request = new Request("https://example.test")
  await hooks.get("model.request")(modelRequest(sessionID, "primary", model))
  await hooks.get("http.request")(httpRequest(sessionID, "primary", request, model))
  await hooks.get("http.response")({ ...modelRequest(sessionID, "primary", model), request, response: new Response(null, { status: 429 }) })
  await hooks.get("retry")({ sessionID, model, attempt: 1, error: { type: "rate_limit", message: "Rate limited" }, decision: { retry: true, delay: 100 } })
  const record = service.getBySession(sessionID).records[0]
  assert.equal(record.status, "pending")
  assert.deepEqual(record.retryDecision, { retry: true, delay: 100 })
  assert.equal(record.attempt, 2)
  assert.equal(record.attempts[0].http.status, 429)
  assert.equal(record.attempts[0].status, "fail")
  assert.equal(record.attempts[0].retry.delay, 100)
  await teardown()
})

test("matches a replaced Request only when its session, model and kind identify one pending request", async () => {
  const { hooks, service } = createHarness()
  const teardown = await service.setupHooks()
  const sessionID = "ses_replaced"
  const model = { providerID: "provider-a", id: "model-a" }
  const request = new Request("https://example.test")
  await hooks.get("model.request")(modelRequest(sessionID, "primary", model))
  await hooks.get("http.request")(httpRequest(sessionID, "primary", request, model))
  await hooks.get("http.response")({ ...modelRequest(sessionID, "primary", model), request: new Request(request), response: new Response(null, { status: 200 }) })
  assert.equal(service.getBySession(sessionID).records[0].status, "success")

  for (let i = 0; i < 2; i++) {
    await hooks.get("model.request")(modelRequest(sessionID, "primary", model))
    await hooks.get("http.request")(httpRequest(sessionID, "primary", new Request("https://example.test"), model))
  }
  await hooks.get("http.response")({ ...modelRequest(sessionID, "primary", model), request: new Request("https://example.test"), response: new Response(null, { status: 200 }) })
  assert.equal(service.getBySession(sessionID).records.filter((record) => record.status === "pending").length, 2)
  await teardown()
})

test("leaves retry state unchanged when overlapping same-model requests make the target ambiguous", async () => {
  const { hooks, service } = createHarness()
  const teardown = await service.setupHooks()
  const sessionID = "ses_ambiguous_retry"
  const model = { providerID: "provider-a", id: "model-a" }

  await hooks.get("model.request")(modelRequest(sessionID, "primary", model))
  await hooks.get("model.request")(modelRequest(sessionID, "compaction", model))
  const before = service.getBySession(sessionID).records.map((record) => ({ ...record }))
  const retryEvent = {
    sessionID,
    agent: "build",
    model,
    attempt: 2,
    error: { type: "provider.internal", message: "temporary" },
    decision: { retry: true, delay: 100 },
  }
  const decisionBefore = { ...retryEvent.decision }

  await hooks.get("retry")(retryEvent)

  const after = service.getBySession(sessionID).records
  assert.deepEqual(after, before)
  assert.deepEqual(retryEvent.decision, decisionBefore, "the observer must not mutate retry decisions")
  assert.ok(after.every((record) => record.status === "pending" && record.attempt === 1))

  // Once one exact HTTP response makes the other record the sole pending candidate,
  // a retry event can be safely attributed to that record.
  const primaryRequest = { method: "POST", url: "https://host/chat", headers: new Headers() }
  await hooks.get("http.request")(httpRequest(sessionID, "primary", primaryRequest, model))
  await hooks.get("http.response")({
    ...modelRequest(sessionID, "primary", model),
    request: primaryRequest,
    response: { status: 200, ok: true },
  })
  await hooks.get("retry")({
    ...retryEvent,
    attempt: 3,
    decision: { retry: false },
  })

  const updated = service.getBySession(sessionID).records.find((record) => record.kind === "compaction")
  assert.equal(updated.status, "fail")
  assert.equal(updated.attempt, 3)
  assert.equal(updated.retryDecision.retry, false)
  assert.equal(updated.retryDecision.delay, undefined)

  await teardown()
})

test("ignores malformed events and throwing observer metadata without throwing", async () => {
  const { hooks, service } = createHarness()
  const teardown = await service.setupHooks()
  const sessionID = "ses_invalid"
  const model = { providerID: "provider-a", id: "model-a" }

  const invalidModel = { get providerID() { throw new Error("bad model getter") }, id: "model-a" }
  const invalidRequest = {
    method: "POST",
    url: "https://host/chat",
    get headers() { throw new Error("bad headers getter") },
  }

  await assert.doesNotReject(hooks.get("model.request")(null))
  await assert.doesNotReject(hooks.get("model.request")({ ...modelRequest(sessionID, "primary"), model: invalidModel }))
  await assert.doesNotReject(hooks.get("model.request")({ ...modelRequest(sessionID, "unknown"), model }))
  await assert.doesNotReject(hooks.get("http.request")(httpRequest(sessionID, "primary", invalidRequest, model)))
  await assert.doesNotReject(hooks.get("http.request")({ ...httpRequest(sessionID, "primary", {}, model), request: null }))
  await assert.doesNotReject(hooks.get("http.response")(null))
  await assert.doesNotReject(hooks.get("retry")(null))
  await assert.doesNotReject(hooks.get("retry")({
    sessionID,
    model,
    attempt: Number.NaN,
    error: { type: 12, message: null },
    decision: { retry: "yes" },
  }))

  const records = service.getBySession(sessionID).records
  assert.equal(records.length, 1, "only the valid HTTP request is useful diagnostic data")
  assert.equal(records[0].status, "pending")
  assert.equal(records[0].http.method, "POST")
  assert.equal(records[0].http.requestSize, undefined)

  await teardown()
})

test("tracks HTTP-only requests and caps retained records", async () => {
  const { hooks, service } = createHarness()
  const teardown = await service.setupHooks()
  const sessionID = "ses_http_only"

  for (let index = 0; index < 55; index++) {
    const request = { method: "GET", url: `https://host/${index}`, headers: new Headers() }
    await hooks.get("http.request")(
      httpRequest(sessionID, "generate", request, { providerID: "provider-a", id: `model-${index}` }),
    )
  }

  const summary = service.getBySession(sessionID)
  assert.equal(summary.totalCount, 50)
  assert.equal(summary.records[0].model.id, "model-54")
  assert.equal(summary.records[49].model.id, "model-5")
  await teardown()
})
