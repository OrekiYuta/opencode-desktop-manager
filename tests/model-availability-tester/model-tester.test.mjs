import { test } from "node:test"
import assert from "node:assert/strict"
import {
  modelKey,
  formatLatency,
  formatTime,
  formatDateTime,
  computeSummary,
  findModelForElement,
  findModelForPresetRow,
  presetRowModelKey,
  isFreeUsageLimitError,
  testSingleModel,
  testMultipleModels,
} from "../../src/model-availability-tester/tester.ts"

test("modelKey formats providerID and modelID", () => {
  assert.equal(modelKey("openai", "gpt-4o"), "openai:gpt-4o")
  assert.equal(modelKey("anthropic", "claude-3-5-sonnet"), "anthropic:claude-3-5-sonnet")
})

test("formatLatency formats milliseconds and seconds appropriately", () => {
  assert.equal(formatLatency(undefined), "")
  assert.equal(formatLatency(NaN), "")
  assert.equal(formatLatency(245), "245ms")
  assert.equal(formatLatency(999), "999ms")
  assert.equal(formatLatency(1000), "1.0s")
  assert.equal(formatLatency(1240), "1.2s")
  assert.equal(formatLatency(2500), "2.5s")
})

test("formatTime formats timestamps correctly", () => {
  assert.equal(formatTime(undefined), "")
  assert.equal(formatTime(NaN), "")
  const ts = new Date("2026-03-30T14:05:09Z").getTime()
  assert.match(formatTime(ts), /\d{2}:\d{2}:\d{2}/)
})

test("formatDateTime formats date and time correctly", () => {
  assert.equal(formatDateTime(undefined), "")
  assert.equal(formatDateTime(NaN), "")
  const ts = new Date(2026, 2, 30, 14, 5, 9).getTime()
  assert.equal(formatDateTime(ts), "2026-03-30 14:05:09")
})

test("computeSummary aggregates test results", () => {
  const results = [
    { key: "a:1", providerID: "a", modelID: "1", modelName: "M1", status: "success", testedAt: 100 },
    { key: "a:2", providerID: "a", modelID: "2", modelName: "M2", status: "error", testedAt: 200, error: "Failed" },
    { key: "b:1", providerID: "b", modelID: "1", modelName: "M3", status: "success", testedAt: 150 },
  ]
  const summary = computeSummary(results)
  assert.equal(summary.total, 3)
  assert.equal(summary.success, 2)
  assert.equal(summary.failed, 1)
  assert.equal(summary.testedAt, 200)
})

test("findModelForElement matches row title to model metadata", () => {
  const models = [
    { id: "gpt-4o", modelID: "gpt-4o", providerID: "openai", name: "GPT-4o" },
    { id: "claude-3-5-sonnet", modelID: "claude-3-5-sonnet", providerID: "anthropic", name: "Claude 3.5 Sonnet" },
    { id: "copilot-gpt-4o", modelID: "gpt-4o", providerID: "github-copilot", name: "GPT-4o" },
  ]
  const providers = [
    { id: "openai", name: "OpenAI" },
    { id: "anthropic", name: "Anthropic" },
    { id: "github-copilot", name: "GitHub Copilot" },
  ]

  // Unique name match
  const match1 = findModelForElement("Claude 3.5 Sonnet", "Anthropic", models, providers)
  assert.equal(match1?.id, "claude-3-5-sonnet")

  // Disambiguate duplicate names via provider
  const match2 = findModelForElement("GPT-4o", "GitHub Copilot", models, providers)
  assert.equal(match2?.id, "copilot-gpt-4o")

  const match3 = findModelForElement("GPT-4o", "OpenAI", models, providers)
  assert.equal(match3?.id, "gpt-4o")

  // Return undefined for unknown model
  assert.equal(findModelForElement("Unknown-Model-X", "OpenAI", models, providers), undefined)
})

test("findModelForElement requires a verified provider and an unambiguous exact model", () => {
  const models = [
    { id: "alias-1", modelID: "shared", providerID: "a", name: "Shared" },
    { id: "alias-2", modelID: "shared", providerID: "a", name: "Shared" },
    { id: "alias-3", modelID: "shared", providerID: "b", name: "Other" },
  ]
  const providers = [{ id: "a", name: "Provider A" }, { id: "b", name: "Provider B" }]
  assert.equal(findModelForElement("Other", "", models, providers), undefined)
  assert.equal(findModelForElement("Other", "Provider A", models, providers), undefined)
  assert.equal(findModelForElement("Shared", "Provider A", models, providers), undefined)
  assert.equal(findModelForElement("alias-1", "Provider A", models, providers)?.id, "alias-1")
  assert.equal(findModelForElement("alias-1", "a", models, providers)?.id, "alias-1")
  assert.equal(findModelForElement("Shar", "Provider A", models, providers), undefined)
  assert.equal(findModelForElement("Other", "Provider B extra", models, providers), undefined)
  assert.equal(findModelForElement("Other", "", models, providers, { providerID: "b" })?.id, "alias-3")
  assert.equal(findModelForElement("Other", "Provider A", models, providers, { providerID: "b" }), undefined)
  assert.equal(findModelForElement("Shared", "", models, providers, { providerID: "a" }), undefined)
  assert.equal(findModelForElement("Other", "", models.filter((m) => m.providerID === "b"), providers), undefined)
  assert.equal(findModelForElement("Other", "", models.filter((m) => m.providerID === "b"), providers, { providerID: "b" })?.id, "alias-3")
  assert.equal(findModelForElement("alias-1", "Same", models, [{ id: "a", name: "Same" }, { id: "b", name: "Same" }]), undefined)
})

test("findModelForElement understands Model favorites account labels", () => {
  const models = [
    { id: "free-1", modelID: "free-1", providerID: "opencode", name: "DeepSeek Free" },
    { id: "paid-1", modelID: "paid-1", providerID: "opencode", name: "Claude Paid" },
    { id: "wb-1", modelID: "wb-1", providerID: "workbuddy-12", name: "WorkBuddy Model" },
    { id: "go-1", modelID: "go-1", providerID: "opencode-go", name: "Go Model" },
  ]
  const providers = [
    { id: "opencode", name: "OpenCode" },
    { id: "workbuddy-12", name: "WorkBuddy" },
    { id: "opencode-go", name: "OpenCode Go" },
  ]
  assert.equal(findModelForElement("DeepSeek Free", "OpenCode Free", models, providers)?.id, "free-1")
  assert.equal(findModelForElement("Claude Paid", "OpenCode Console", models, providers)?.id, "paid-1")
  assert.equal(findModelForElement("WorkBuddy Model", "WorkBuddy (1452109259)", models, providers)?.id, "wb-1")
  assert.equal(findModelForElement("Go Model", "OpenCode Go", models, providers)?.id, "go-1")
})

test("presetRowModelKey extracts exact model favorites row keys", () => {
  assert.equal(presetRowModelKey("model-presets-row-model:openai:gpt-5"), "openai:gpt-5")
  assert.equal(presetRowModelKey("model-presets-row-offer:model:openai:gpt-5"), "openai:gpt-5")
  assert.equal(presetRowModelKey("model-presets-row-model:openrouter:vendor/model:free"), "openrouter:vendor/model:free")
  assert.equal(presetRowModelKey("model-presets-row-preset:0"), undefined)
  assert.equal(presetRowModelKey("model-presets-row-model:"), undefined)
  assert.equal(presetRowModelKey("other-row-model:openai:gpt-5"), undefined)
})

test("findModelForPresetRow prefers exact keys and falls back to name plus heading", () => {
  const models = [
    { id: "gpt-5", modelID: "gpt-5", providerID: "openai", name: "GPT-5" },
    { id: "shared", modelID: "shared", providerID: "openai", name: "Shared" },
    { id: "shared", modelID: "shared", providerID: "github-copilot", name: "Shared" },
    { id: "free-1", modelID: "free-1", providerID: "opencode", name: "DeepSeek Free" },
  ]
  const providers = [
    { id: "openai", name: "OpenAI" },
    { id: "github-copilot", name: "GitHub Copilot" },
    { id: "opencode", name: "OpenCode" },
  ]
  assert.equal(findModelForPresetRow("model-presets-row-model:openai:gpt-5", "Renamed", "", models, providers)?.id, "gpt-5")
  assert.equal(findModelForPresetRow("model-presets-row-offer:model:openai:gpt-5", "", "", models, providers)?.id, "gpt-5")
  assert.equal(findModelForPresetRow("model-presets-row-preset:0", "Shared", "GitHub Copilot", models, providers)?.providerID, "github-copilot")
  assert.equal(findModelForPresetRow("model-presets-row-preset:1", "DeepSeek Free", "OpenCode Free", models, providers)?.providerID, "opencode")
  // Localized headings fall back to an unambiguous name.
  assert.equal(findModelForPresetRow("model-presets-row-preset:2", "GPT-5", "任意标签", models, providers)?.id, "gpt-5")
  assert.equal(findModelForPresetRow("model-presets-row-preset:3", "Shared", "", models, providers), undefined)
  assert.equal(findModelForPresetRow("model-presets-row-preset:4", "Unknown", "OpenAI", models, providers), undefined)
  assert.equal(findModelForPresetRow("model-presets-row-preset:5", "", "OpenAI", models, providers), undefined)
})

test("testSingleModel calls experimental.generate.text and returns success", async () => {
  let calledPrompt = ""
  let calledModel = null

  const mockClient = {
    experimental: {
      generate: {
        text: async ({ prompt, model }) => {
          calledPrompt = prompt
          calledModel = model
          return { text: "2" }
        },
      },
    },
  }

  const model = { id: "gpt-4o", modelID: "gpt-4o", providerID: "openai", name: "GPT-4o" }
  const result = await testSingleModel(mockClient, model)

  assert.equal(result.status, "success")
  assert.equal(result.providerID, "openai")
  assert.equal(result.modelID, "gpt-4o")
  assert.equal(result.reply, "2")
  assert.ok(result.latency && result.latency > 0)
  assert.equal(calledModel.id, "gpt-4o")
  assert.equal(calledModel.providerID, "openai")
})

test("testSingleModel handles client failure as error result", async () => {
  const mockClient = {
    experimental: {
      generate: {
        text: async () => {
          throw new Error("API Key Invalid")
        },
      },
    },
  }

  const model = { id: "gpt-4o", modelID: "gpt-4o", providerID: "openai", name: "GPT-4o" }
  const result = await testSingleModel(mockClient, model)

  assert.equal(result.status, "error")
  assert.equal(result.error, "API Key Invalid")
})

test("isFreeUsageLimitError recognizes the OpenCode free-tier rejection", () => {
  assert.equal(isFreeUsageLimitError("Free usage limit reached. Free models work in OpenCode"), true)
  assert.equal(isFreeUsageLimitError(new Error("Free usage limit reached. Free models work in OpenCode")), true)
  assert.equal(isFreeUsageLimitError(new Error("API Key Invalid")), false)
  assert.equal(isFreeUsageLimitError(undefined), false)
})

test("testSingleModel falls back to a temporary session on the free usage limit", async () => {
  const calls = []
  const mockClient = {
    experimental: {
      generate: {
        text: async () => {
          throw new Error("Free usage limit reached. Free models work in OpenCode (https://opencode.ai)")
        },
      },
    },
    session: {
      create: async ({ title, model }) => {
        calls.push({ step: "create", title, model })
        return { id: "ses_probe" }
      },
      generate: async ({ sessionID, prompt }) => {
        calls.push({ step: "generate", sessionID, prompt })
        return { text: "2" }
      },
      remove: async ({ sessionID }) => {
        calls.push({ step: "remove", sessionID })
      },
    },
  }

  const model = { id: "deepseek-free", modelID: "deepseek-free", providerID: "opencode", name: "DeepSeek Free" }
  const result = await testSingleModel(mockClient, model)

  assert.equal(result.status, "success")
  assert.equal(result.reply, "2")
  assert.ok(result.latency && result.latency > 0)
  assert.deepEqual(calls.map((call) => call.step), ["create", "generate", "remove"])
  assert.equal(calls[0].model.id, "deepseek-free")
  assert.equal(calls[0].model.providerID, "opencode")
  assert.equal(calls[1].sessionID, "ses_probe")
  assert.equal(calls[2].sessionID, "ses_probe")
})

test("testSingleModel removes the probe session when the fallback fails", async () => {
  const removed = []
  const mockClient = {
    experimental: {
      generate: {
        text: async () => {
          throw new Error("Free usage limit reached. Free models work in OpenCode (https://opencode.ai)")
        },
      },
    },
    session: {
      create: async () => ({ id: "ses_probe" }),
      generate: async () => {
        throw new Error("Quota still exhausted")
      },
      remove: async ({ sessionID }) => {
        removed.push(sessionID)
      },
    },
  }

  const model = { id: "deepseek-free", modelID: "deepseek-free", providerID: "opencode", name: "DeepSeek Free" }
  const result = await testSingleModel(mockClient, model)

  assert.equal(result.status, "error")
  assert.equal(result.error, "Quota still exhausted")
  assert.deepEqual(removed, ["ses_probe"])
})

test("testSingleModel does not create a session for unrelated errors", async () => {
  let created = false
  const mockClient = {
    experimental: {
      generate: {
        text: async () => {
          throw new Error("API Key Invalid")
        },
      },
    },
    session: {
      create: async () => {
        created = true
        return { id: "ses_probe" }
      },
      generate: async () => ({ text: "2" }),
      remove: async () => {},
    },
  }

  const model = { id: "deepseek-free", modelID: "deepseek-free", providerID: "opencode", name: "DeepSeek Free" }
  const result = await testSingleModel(mockClient, model)

  assert.equal(result.status, "error")
  assert.equal(result.error, "API Key Invalid")
  assert.equal(created, false)
})

test("testSingleModel keeps the free usage limit error when no session API exists", async () => {
  const mockClient = {
    experimental: {
      generate: {
        text: async () => {
          throw new Error("Free usage limit reached. Free models work in OpenCode (https://opencode.ai)")
        },
      },
    },
  }

  const model = { id: "deepseek-free", modelID: "deepseek-free", providerID: "opencode", name: "DeepSeek Free" }
  const result = await testSingleModel(mockClient, model)

  assert.equal(result.status, "error")
  assert.match(result.error, /free usage limit/i)
})

test("testSingleModel reports a missing stateless API instead of guessing", async () => {
  let created = false
  const mockClient = {
    session: {
      create: async () => {
        created = true
        return { id: "ses_probe" }
      },
      generate: async () => ({ text: "2" }),
      remove: async () => {},
    },
  }

  const model = { id: "gpt-4o", modelID: "gpt-4o", providerID: "openai", name: "GPT-4o" }
  const result = await testSingleModel(mockClient, model)

  // Without a stateless call there is no free-limit error to match, so the
  // original "generate.text API unavailable" error is reported.
  assert.equal(result.status, "error")
  assert.match(result.error, /generate\.text API unavailable/)
  assert.equal(created, false)
})

test("testMultipleModels tests models concurrently and calls callbacks", async () => {
  const models = [
    { id: "m1", modelID: "m1", providerID: "p1", name: "M1" },
    { id: "m2", modelID: "m2", providerID: "p2", name: "M2" },
    { id: "m3", modelID: "m3", providerID: "p3", name: "M3" },
  ]

  const started = []
  const completed = []

  const mockClient = {
    experimental: {
      generate: {
        text: async ({ model }) => {
          if (model.id === "m2") throw new Error("Connection Refused")
          return { text: "OK" }
        },
      },
    },
  }

  const results = await testMultipleModels(mockClient, models, {
    concurrency: 2,
    onStartModel: (m) => started.push(m.id),
    onModelResult: (r) => completed.push(r.key),
  })

  assert.equal(results.length, 3)
  assert.deepEqual(started, ["m1", "m2", "m3"])
  assert.equal(completed.length, 3)
  assert.equal(results.filter((r) => r.status === "success").length, 2)
  assert.equal(results.filter((r) => r.status === "error").length, 1)
})

const aliasModel = { id: "alias-a", modelID: "actual-model", providerID: "workbuddy-12", name: "Alias" }
const never = () => new Promise(() => {})

test("WorkBuddy uses session hooks directly and preserves alias identity", async () => {
  const calls = []
  const client = {
    experimental: { generate: { text: async () => { throw new Error("must not call stateless") } } },
    session: {
      create: async (input) => { calls.push(input); return { id: "probe" } },
      generate: async (input) => { calls.push(input); return { text: "2" } },
      remove: async (input) => { calls.push(input) },
    },
  }
  const result = await testSingleModel(client, aliasModel)
  assert.equal(result.status, "success")
  assert.equal(result.key, "workbuddy-12:alias-a")
  assert.equal(result.modelID, "alias-a")
  assert.deepEqual(calls[0].model, { id: "alias-a", providerID: "workbuddy-12" })
  assert.equal(calls[1].sessionID, "probe")
  assert.equal(calls[2].sessionID, "probe")
  assert.match((await testSingleModel({}, aliasModel)).error, /session API unavailable/)
})

test("experimental generation has priority; aliases remain distinct", async () => {
  const invoked = []
  const client = {
    generate: { text: async () => { throw new Error("wrong API") } },
    experimental: { generate: { text: async ({ model }) => { invoked.push(model.id); return { text: "ok" } } } },
  }
  const models = ["alias-a", "alias-b"].map((id) => ({ ...aliasModel, id, providerID: "other" }))
  const results = await testMultipleModels(client, models)
  assert.deepEqual(invoked, ["alias-a", "alias-b"])
  assert.deepEqual(results.map((result) => [result.key, result.modelID]), [["other:alias-a", "alias-a"], ["other:alias-b", "alias-b"]])
})

test("a generic 401 never triggers session fallback", async () => {
  let created = false
  const result = await testSingleModel({
    generate: { text: async () => { throw { message: "401 unauthorized" } } },
    session: { create: async () => { created = true; return { id: "x" } }, generate: never, remove: never },
  }, { ...aliasModel, providerID: "other" })
  assert.equal(result.status, "error")
  assert.equal(result.error, "401 unauthorized")
  assert.equal(created, false)
})

test("empty responses and structured errors cannot report success or leak credentials", async () => {
  const model = { ...aliasModel, providerID: "other" }
  for (const response of [undefined, {}, { text: "" }, { text: "  \n" }, { text: 42 }]) {
    const result = await testSingleModel({ generate: { text: async () => response } }, model)
    assert.equal(result.status, "error")
    assert.match(result.error, /no text/)
  }
  const secret = "sk-abcdefghijk"
  const result = await testSingleModel({ generate: { text: async () => ({ error: { data: { message: `401 Bearer ${secret} https://example.com?token=abc` } } }) } }, model)
  assert.equal(result.status, "error")
  assert.doesNotMatch(result.error, /sk-abcdefghijk|token=abc/)
  const jsonError = await testSingleModel({ generate: { text: async () => { throw new Error('{"apiKey":"private-value", "refreshToken":"another-secret"}') } } }, model)
  assert.doesNotMatch(jsonError.error, /private-value|another-secret/)
  assert.equal(isFreeUsageLimitError({ error: { message: "Free usage limit reached" } }), true)
  const bad = await testSingleModel({ session: { create: async () => ({ id: "probe" }), generate: async () => ({}), remove: async () => {} } }, aliasModel)
  assert.equal(bad.status, "error")
  assert.match(bad.error, /no text/)
})

test("structured free-limit response triggers the session fallback", async () => {
  const result = await testSingleModel({
    generate: { text: async () => ({ error: { message: "Free usage limit reached" } }) },
    session: { create: async () => ({ id: "probe" }), generate: async () => ({ text: "2" }), remove: async () => {} },
  }, { ...aliasModel, providerID: "opencode" })
  assert.equal(result.status, "success")
})

test("timeout and cancellation settle even if the client ignores the signal", async () => {
  const client = { generate: { text: never } }
  const model = { ...aliasModel, providerID: "other" }
  const timeout = await testSingleModel(client, model, { timeoutMs: 20 })
  assert.equal(timeout.status, "error")
  assert.match(timeout.error, /timed out/)
  const controller = new AbortController()
  const pending = testSingleModel(client, model, { signal: controller.signal, timeoutMs: 1000 })
  controller.abort()
  const cancelled = await pending
  assert.equal(cancelled.status, "cancelled")
  assert.equal(cancelled.error, "Test cancelled")
  const preCancelled = await testSingleModel(client, model, { signal: controller.signal })
  assert.equal(preCancelled.status, "cancelled")
})

test("a late-created session is cleaned up without delaying timeout or starting generation", async () => {
  let resolveCreate
  let generated = false
  const removed = []
  const client = { session: {
    create: () => new Promise((resolve) => { resolveCreate = resolve }),
    generate: async () => { generated = true; return { text: "2" } },
    remove: ({ sessionID }) => { removed.push(sessionID); return never() },
  } }
  const result = await testSingleModel(client, aliasModel, { timeoutMs: 20 })
  assert.equal(result.status, "error")
  assert.match(result.error, /timed out/)
  resolveCreate({ id: "late" })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(removed, ["late"])
  assert.equal(generated, false)
})

test("session generation and hanging cleanup do not block cancellation", async () => {
  const controller = new AbortController()
  let started
  const generating = new Promise((resolve) => { started = resolve })
  let removeSignal
  const client = { session: {
    create: async () => ({ id: "probe" }),
    generate: () => { started(); return never() },
    remove: (_input, options) => { removeSignal = options.signal; return never() },
  } }
  const pending = testSingleModel(client, aliasModel, { signal: controller.signal, timeoutMs: 1000 })
  await generating
  controller.abort()
  assert.equal((await pending).status, "cancelled")
  assert.ok(removeSignal)
})

test("session generation timeout settles and starts cleanup", async () => {
  let removed = false
  const result = await testSingleModel({ session: {
    create: async () => ({ id: "probe" }),
    generate: never,
    remove: async () => { removed = true },
  } }, aliasModel, { timeoutMs: 20 })
  assert.equal(result.status, "error")
  assert.match(result.error, /timed out/)
  assert.equal(removed, true)
})

test("multiple-model cancellation exposes started model results to callbacks", async () => {
  const controller = new AbortController()
  const models = [aliasModel, { ...aliasModel, id: "second" }]
  const completed = []
  const pending = testMultipleModels({ session: { create: never, generate: never, remove: never } }, models, {
    concurrency: 1, signal: controller.signal, onModelResult: (result) => completed.push(result),
  })
  await new Promise((resolve) => setImmediate(resolve))
  controller.abort()
  const results = await pending
  assert.equal(results.length, 1)
  assert.equal(results[0].status, "cancelled")
  assert.deepEqual(completed, results)
})
