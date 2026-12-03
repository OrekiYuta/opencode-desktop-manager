import test from "node:test"
import assert from "node:assert/strict"
import { clearDiagnostics, diagnosticsError, readDiagnostics } from "../../src/request-diagnostics/client.ts"

test("diagnostics requests use the session's server, location, and ID", async () => {
  const calls = []
  const result = { monitoring: "active", records: [], failedCount: 0, successCount: 0, totalCount: 0 }
  const session = {
    id: "ses_example",
    location: { directory: "/project/example" },
    server: {
      client: {
        rpc: (contract) => {
          assert.equal(contract.id, "request-diagnostics")
          return {
            listBySession: async (input, options) => { calls.push(["list", input, options]); return result },
            clearBySession: async (input, options) => { calls.push(["clear", input, options]); return { cleared: true } },
          }
        },
      },
    },
  }
  const signal = new AbortController().signal
  assert.equal(await readDiagnostics(session, signal), result)
  await clearDiagnostics(session, signal)
  assert.deepEqual(calls, [
    ["list", { sessionID: "ses_example" }, { signal, location: { directory: "/project/example" } }],
    ["clear", { sessionID: "ses_example" }, { signal, location: { directory: "/project/example" } }],
  ])
  await assert.rejects(readDiagnostics({ ...session, location: undefined }, signal))
  assert.equal(calls.length, 2)
})

test("diagnostics errors expose safe categories, not server payloads", () => {
  assert.equal(diagnosticsError({ type: "rpc.invalid_input", message: "secret" }), "rpc.invalid_input")
  assert.equal(diagnosticsError({ _tag: "UnauthorizedError", message: "secret" }), "Authentication required")
  assert.equal(diagnosticsError(new Error("secret")), "Service unavailable")
  assert.equal(diagnosticsError({ type: "rpc.secret value" }), "Service unavailable")
})

test("an older server response is not mistaken for a healthy empty timeline", async () => {
  const session = {
    id: "ses_example",
    location: { directory: "/project/example" },
    server: { client: { rpc: () => ({ listBySession: async () => ({ records: [], totalCount: 0 }) }) } },
  }
  await assert.rejects(readDiagnostics(session, new AbortController().signal), { type: "rpc.incompatible_version" })
})
