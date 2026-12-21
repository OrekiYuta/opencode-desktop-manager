import test from "node:test"
import assert from "node:assert/strict"
import { RightPhraseRpc, setupRightPhraseServer } from "../../../src/right-phrase/server/index.ts"

const JOB = "0b8f3a52-7f3e-4b7b-9a0e-2a4f7ed0c111"
const never = () => new Promise(() => {})
const live = () => new AbortController().signal
const reply = JSON.stringify({ options: [{ tone: "Casual", english: "Sounds good", meaning: "随意" }] })

async function harness({ text = async () => ({ text: reply }), proxied = false } = {}) {
  let handlers
  const calls = []
  const ctx = {
    rpc: { register: async (definition, value) => { assert.equal(definition, RightPhraseRpc); handlers = value } },
    experimental: { generate: { text: async (input, options) => { calls.push(input); return text(input, options) } } },
  }
  const dispose = await setupRightPhraseServer(ctx, async () => proxied)
  return { handlers, calls, dispose }
}

const request = (extra = {}) => ({ job: JOB, mode: "say", input: "听起来不错", ...extra })

test("generate returns parsed phrase options for the composer model", async () => {
  const { handlers, calls, dispose } = await harness()
  const model = { id: "gpt-4o", providerID: "openai", variant: "high" }
  const result = await handlers.generate(request({ model }), { signal: live() })
  assert.deepEqual(result, { status: "ok", result: { options: [{ tone: "Casual", english: "Sounds good", meaning: "随意" }] } })
  assert.deepEqual(calls[0].model, model)
  dispose()
})

test("generate maps failures to stable statuses without exposing errors", async () => {
  const free = await harness({ text: async () => { throw new Error("Free usage limit reached") } })
  assert.deepEqual(await free.handlers.generate(request(), { signal: live() }), { status: "freeModel" })
  const failed = await harness({ text: async () => { throw new Error("401 Bearer sk-abcdefghijk") } })
  assert.deepEqual(await failed.handlers.generate(request(), { signal: live() }), { status: "failed" })
  const invalid = await harness({ text: async () => ({ text: "not json" }) })
  assert.deepEqual(await invalid.handlers.generate(request(), { signal: live() }), { status: "failed" })
})

test("proxied models are refused because stateless generation bypasses session routing", async () => {
  const { handlers, calls } = await harness({ proxied: true })
  assert.deepEqual(await handlers.generate(request(), { signal: live() }), { status: "proxy" })
  assert.deepEqual(calls, [])
})

test("cancel stops a running generation and a duplicate job is busy", async () => {
  const { handlers, dispose } = await harness({ text: never })
  const pending = handlers.generate(request(), { signal: live() })
  await new Promise(setImmediate)
  assert.deepEqual(await handlers.generate(request(), { signal: live() }), { status: "busy" })
  assert.deepEqual(await handlers.cancel({ job: JOB }), { cancelled: true })
  assert.deepEqual(await pending, { status: "cancelled" })
  dispose()
})

test("the RPC schema bounds input and lists every status the GUI handles", () => {
  assert.deepEqual(Object.keys(RightPhraseRpc.methods), ["generate", "cancel"])
  assert.equal(RightPhraseRpc.methods.generate.input.properties.input.maxLength, 4_000)
  assert.equal(RightPhraseRpc.methods.generate.input.additionalProperties, false)
  assert.deepEqual(RightPhraseRpc.methods.generate.output.properties.status.enum, ["ok", "busy", "cancelled", "timeout", "freeModel", "proxy", "failed"])
})
