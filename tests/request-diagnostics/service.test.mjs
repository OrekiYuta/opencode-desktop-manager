import test from "node:test"
import assert from "node:assert/strict"
import { RequestDiagnosticsService } from "../../src/request-diagnostics/service.ts"

test("RequestDiagnosticsService tracks model request, response and retry without interfering", async () => {
  const hooks = {}

  const fakeCtx = {
    session: {
      hook: async (name, callback) => {
        hooks[name] = callback
        return {
          dispose: async () => {
            delete hooks[name]
          },
        }
      },
    },
  }

  const service = new RequestDiagnosticsService(fakeCtx)
  const teardown = await service.setupHooks()

  const sessionID = "ses_test_123"

  // 1. Model request
  await hooks["model.request"]?.({
    sessionID,
    agent: "build",
    kind: "primary",
    model: { provider: "ibm-ica", id: "gemini-3.7-flash" },
  })

  let summary = service.getBySession(sessionID)
  assert.equal(summary.totalCount, 1)
  assert.equal(summary.records[0].status, "pending")
  assert.equal(summary.records[0].model.id, "gemini-3.7-flash")

  // 2. HTTP Request
  await hooks["http.request"]?.({
    sessionID,
    agent: "build",
    kind: "primary",
    model: { provider: "ibm-ica", id: "gemini-3.7-flash" },
    request: {
      method: "POST",
      url: "https://example.com/v1/chat/completions",
      headers: new Headers({ "content-length": "1024" }),
    },
  })

  summary = service.getBySession(sessionID)
  assert.equal(summary.records[0].http?.requestSize, 1024)
  assert.equal(summary.records[0].http?.method, "POST")

  // 3. Retry on error
  await hooks["retry"]?.({
    sessionID,
    agent: "build",
    model: { provider: "ibm-ica", id: "gemini-3.7-flash" },
    attempt: 2,
    error: {
      type: "provider.internal",
      message: "Timed out reading request body.",
      status: 504,
      response: { body: "Gateway Timeout" },
      retryAfterMs: 2000,
    },
    decision: {
      retry: true,
      delay: 2000,
    },
  })

  summary = service.getBySession(sessionID)
  assert.equal(summary.totalCount, 1)
  assert.equal(summary.failedCount, 1)
  assert.equal(summary.records[0].status, "fail")
  assert.equal(summary.records[0].attempt, 2)
  assert.equal(summary.records[0].error?.type, "provider.internal")
  assert.equal(summary.records[0].error?.message, "Timed out reading request body.")
  assert.equal(summary.records[0].error?.responseBody, "Gateway Timeout")
  assert.equal(summary.records[0].retryDecision?.retry, true)
  assert.equal(summary.records[0].retryDecision?.delay, 2000)

  // 4. Clear
  service.clearBySession(sessionID)
  assert.equal(service.getBySession(sessionID).totalCount, 0)

  await teardown()
  assert.equal(Object.keys(hooks).length, 0)
})
