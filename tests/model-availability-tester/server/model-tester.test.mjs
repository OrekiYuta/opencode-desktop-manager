import test from "node:test"
import assert from "node:assert/strict"
import { testSingleModel } from "../../../src/model-availability-tester/server/tester.ts"
import { ModelTesterRpc, setupModelTesterServer } from "../../../src/model-availability-tester/server/index.ts"

const JOB = "0b8f3a52-7f3e-4b7b-9a0e-2a4f7ed0c111"
const model = { id: "gpt-4o", providerID: "openai", name: "GPT-4o" }
const free = { id: "deepseek-free", providerID: "opencode", name: "DeepSeek Free" }
const workbuddy = { id: "alias-a", providerID: "workbuddy-12", name: "Alias" }
const never = () => new Promise(() => {})
const live = () => new AbortController().signal
const FREE_LIMIT = "Free usage limit reached. Free models work in OpenCode (https://opencode.ai)"

function sessionClient(calls, { generate = async () => ({ text: "2" }), create = async () => ({ id: "ses_probe" }) } = {}) {
  return {
    create: async (input, options) => { calls.push(["create", input]); return create(input, options) },
    generate: async (input, options) => { calls.push(["generate", input.sessionID]); return generate(input, options) },
    remove: async (input) => { calls.push(["remove", input.sessionID]) },
    interrupt: async (input) => { calls.push(["interrupt", input.sessionID]) },
  }
}

function statelessClient(text, session) {
  return { experimental: { generate: { text } }, session: session ?? sessionClient([]) }
}

test("a stateless probe succeeds and reports latency without creating a session", async () => {
  const calls = []
  let request
  const result = await testSingleModel(statelessClient(async (input) => { request = input; return { text: "2" } }, sessionClient(calls)), model, { signal: live() })
  assert.equal(result.status, "success")
  assert.ok(result.latency >= 1)
  assert.deepEqual(request.model, { id: "gpt-4o", providerID: "openai" })
  assert.deepEqual(calls, [])
})

test("failures, empty replies and credential-bearing errors are reported safely", async () => {
  const failed = await testSingleModel(statelessClient(async () => { throw new Error("401 Bearer sk-abcdefghijk") }), model, { signal: live() })
  assert.equal(failed.status, "error")
  assert.doesNotMatch(failed.error, /sk-abcdefghijk/)
  for (const reply of [undefined, {}, { text: "" }, { text: " \n" }, { text: 42 }]) {
    const result = await testSingleModel(statelessClient(async () => reply), model, { signal: live() })
    assert.equal(result.status, "error")
    assert.match(result.error, /no text/)
  }
})

test("only a free usage limit rejection falls back to a temporary session, which is removed", async () => {
  const calls = []
  const result = await testSingleModel(statelessClient(async () => { throw new Error(FREE_LIMIT) }, sessionClient(calls)), free, { signal: live() })
  assert.equal(result.status, "success")
  assert.deepEqual(calls.map(([step]) => step), ["create", "generate", "remove"])
  assert.deepEqual(calls[0][1].model, { id: "deepseek-free", providerID: "opencode" })

  const unrelated = []
  const denied = await testSingleModel(statelessClient(async () => { throw new Error("401 unauthorized") }, sessionClient(unrelated)), free, { signal: live() })
  assert.equal(denied.status, "error")
  assert.deepEqual(unrelated, [])
})

test("WorkBuddy and proxied providers go straight to a session and keep alias identity", async () => {
  for (const [target, options] of [[workbuddy, {}], [model, { useSession: true }]]) {
    const calls = []
    const client = statelessClient(async () => { throw new Error("must not call stateless") }, sessionClient(calls))
    const result = await testSingleModel(client, target, { signal: live(), ...options })
    assert.equal(result.status, "success")
    assert.deepEqual(calls[0][1].model, { id: target.id, providerID: target.providerID })
    assert.deepEqual(calls.map(([step]) => step), ["create", "generate", "remove"])
  }
})

test("a failed session probe interrupts and removes the session", async () => {
  const calls = []
  const client = statelessClient(never, sessionClient(calls, { generate: async () => { throw new Error("Quota exhausted") } }))
  const result = await testSingleModel(client, workbuddy, { signal: live() })
  assert.equal(result.status, "error")
  assert.equal(result.error, "Quota exhausted")
  assert.deepEqual(calls.map(([step]) => step), ["create", "generate", "interrupt", "remove"])
})

test("a session that cannot be removed turns the probe into an error", async () => {
  const session = sessionClient([])
  session.remove = async () => { throw new Error("gone") }
  const result = await testSingleModel(statelessClient(never, session), workbuddy, { signal: live() })
  assert.equal(result.status, "error")
  assert.match(result.error, /could not be removed/)
})

test("timeouts and cancellation settle even when the client ignores the signal", async () => {
  const timedOut = await testSingleModel(statelessClient(never), model, { signal: live(), timeoutMs: 20 })
  assert.equal(timedOut.status, "error")
  assert.match(timedOut.error, /timed out/)

  const controller = new AbortController()
  const pending = testSingleModel(statelessClient(never), model, { signal: controller.signal, timeoutMs: 5_000 })
  controller.abort()
  assert.equal((await pending).status, "cancelled")
  assert.equal((await testSingleModel(statelessClient(never), model, { signal: controller.signal })).status, "cancelled")
})

test("a session created after cancellation is still cleaned up without generating", async () => {
  let resolveCreate
  const calls = []
  const session = sessionClient(calls, { create: () => new Promise((resolve) => { resolveCreate = resolve }) })
  const result = await testSingleModel(statelessClient(never, session), workbuddy, { signal: live(), timeoutMs: 20 })
  assert.equal(result.status, "error")
  resolveCreate({ id: "late" })
  await new Promise(setImmediate)
  await new Promise(setImmediate)
  assert.deepEqual(calls.map(([step]) => step), ["create", "remove"])
})

function rpcHarness({ models = [{ ...model, enabled: true }, { ...free, enabled: false }], proxied = [], generate } = {}) {
  let handlers
  const ctx = {
    rpc: { register: async (definition, value) => { assert.equal(definition, ModelTesterRpc); handlers = value } },
    model: { list: async ({ types }) => { assert.deepEqual(types, ["chat"]); return { data: models } } },
    experimental: { generate: { text: generate ?? (async () => ({ text: "2" })) } },
    session: sessionClient([]),
  }
  return {
    async setup() {
      const dispose = await setupModelTesterServer(ctx, async (providerID) => proxied.includes(providerID))
      return { handlers, dispose }
    },
  }
}

test("the tester RPC lists only enabled chat models and probes only those", async () => {
  const { handlers, dispose } = await rpcHarness().setup()
  assert.deepEqual(await handlers.list({}), [{ id: "gpt-4o", providerID: "openai", name: "GPT-4o" }])
  const ok = await handlers.probe({ job: JOB, providerID: "openai", modelID: "gpt-4o" }, { signal: live() })
  assert.equal(ok.status, "success")
  const disabled = await handlers.probe({ job: JOB, providerID: "opencode", modelID: "deepseek-free" }, { signal: live() })
  assert.equal(disabled.status, "error")
  assert.match(disabled.error, /not enabled/)
  dispose()
})

test("the tester RPC cancels running probes by job id", async () => {
  const { handlers, dispose } = await rpcHarness({ generate: never }).setup()
  const pending = handlers.probe({ job: JOB, providerID: "openai", modelID: "gpt-4o" }, { signal: live() })
  await new Promise(setImmediate)
  assert.deepEqual(await handlers.cancel({ job: JOB }), { cancelled: true })
  assert.equal((await pending).status, "cancelled")
  dispose()
})

test("the tester RPC schema only accepts bounded inputs", () => {
  assert.deepEqual(Object.keys(ModelTesterRpc.methods), ["list", "probe", "cancel"])
  assert.deepEqual(ModelTesterRpc.methods.probe.input.required, ["job", "providerID", "modelID"])
  assert.equal(ModelTesterRpc.methods.probe.input.additionalProperties, false)
  assert.deepEqual(ModelTesterRpc.methods.probe.output.properties.status.enum, ["success", "error", "cancelled", "busy"])
})
