import type { Plugin } from "@opencode/plugin"
import { Rpc } from "@opencode/plugin/rpc"
import { isFreeUsageLimitError } from "../../shared/server/model-call.ts"
import { cancellableJobs } from "../../shared/server/rpc-jobs.ts"
import { generateRightPhrase } from "./service.ts"
import type { RightPhraseMode, RightPhraseResult } from "./types.js"

const job = { type: "string", minLength: 36, maxLength: 36 } as const
const model = {
  type: "object",
  properties: { id: { type: "string" }, providerID: { type: "string" }, variant: { type: "string" } },
  required: ["id", "providerID"], additionalProperties: false,
} as const

export const RightPhraseRpc = Rpc.define({
  id: "right-phrase", events: {}, methods: {
    generate: {
      input: {
        type: "object", properties: {
          job, mode: { enum: ["say", "reply"] }, input: { type: "string", maxLength: 4_000 }, model,
        }, required: ["job", "mode", "input"], additionalProperties: false,
      },
      output: {
        type: "object", properties: {
          status: { enum: ["ok", "busy", "cancelled", "timeout", "freeModel", "proxy", "failed"] },
          result: {
            type: "object", properties: {
              translation: { type: "string" },
              options: { type: "array", items: {
                type: "object", properties: { tone: { type: "string" }, english: { type: "string" }, meaning: { type: "string" } },
                required: ["tone", "english", "meaning"], additionalProperties: false,
              } },
            }, required: ["options"], additionalProperties: false,
          },
        }, required: ["status"], additionalProperties: false,
      },
    },
    cancel: {
      input: { type: "object", properties: { job }, required: ["job"], additionalProperties: false },
      output: { type: "object", properties: { cancelled: { type: "boolean" } }, required: ["cancelled"], additionalProperties: false },
    },
  },
})

type GenerateInput = { job: string; mode: RightPhraseMode; input: string; model?: { id: string; providerID: string; variant?: string } }

export async function setupRightPhraseServer(ctx: Plugin.Context, requiresSession: (providerID?: string) => Promise<boolean>) {
  const jobs = cancellableJobs(3)
  await ctx.rpc.register(RightPhraseRpc, {
    async generate(input, call) {
      const request = input as GenerateInput
      const timeout = AbortSignal.timeout(45_000)
      try {
        const result = await jobs.run(request.job, call.signal, async (signal) => {
          if (await requiresSession(request.model?.providerID)) return undefined
          return generateRightPhrase(ctx, { ...request, signal: AbortSignal.any([signal, timeout]) })
        })
        if (result.status !== "ok") return result
        if (!result.value) return { status: "proxy" }
        const value: RightPhraseResult = result.value
        return {
          status: "ok",
          result: { options: value.options, ...(value.translation ? { translation: value.translation } : {}) },
        }
      } catch (error) {
        if (timeout.aborted) return { status: "timeout" }
        return { status: isFreeUsageLimitError(error) ? "freeModel" : "failed" }
      }
    },
    cancel: async (input) => ({ cancelled: jobs.cancel((input as { job: string }).job) }),
  })
  return jobs.dispose
}
