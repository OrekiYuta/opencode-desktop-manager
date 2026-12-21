import type { Plugin } from "@opencode/plugin"
import { Rpc } from "@opencode/plugin/rpc"
import { cancellableJobs } from "../../shared/server/rpc-jobs.ts"
import { testSingleModel } from "./tester.ts"

const identifier = { type: "string", minLength: 1, maxLength: 256 } as const
const job = { type: "string", minLength: 36, maxLength: 36 } as const

export const ModelTesterRpc = Rpc.define({
  id: "model-availability-tester", events: {}, methods: {
    list: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "array", items: {
        type: "object", properties: { id: identifier, providerID: identifier, name: { type: "string" } },
        required: ["id", "providerID", "name"], additionalProperties: false,
      } },
    },
    probe: {
      input: {
        type: "object", properties: { job, providerID: identifier, modelID: identifier },
        required: ["job", "providerID", "modelID"], additionalProperties: false,
      },
      output: { type: "object", properties: {
        status: { enum: ["success", "error", "cancelled", "busy"] },
        latency: { type: "number" }, testedAt: { type: "number" }, error: { type: "string" },
      }, required: ["status"], additionalProperties: false },
    },
    cancel: {
      input: { type: "object", properties: { job }, required: ["job"], additionalProperties: false },
      output: { type: "object", properties: { cancelled: { type: "boolean" } }, required: ["cancelled"], additionalProperties: false },
    },
  },
})

export async function setupModelTesterServer(ctx: Plugin.Context, requiresSession: (providerID: string) => Promise<boolean>) {
  const jobs = cancellableJobs(3)
  const list = async () => (await ctx.model.list({ types: ["chat"] })).data
    .filter((model) => model.enabled === true)
    .map(({ id, providerID, name }) => ({ id, providerID, name }))

  await ctx.rpc.register(ModelTesterRpc, {
    list,
    async probe(input, call) {
      const { job: id, providerID, modelID } = input as { job: string; providerID: string; modelID: string }
      try {
        const run = await jobs.run(id, call.signal, async (signal) => {
          const model = (await list()).find((item) => item.providerID === providerID && item.id === modelID)
          if (!model) return { status: "error", error: "This chat model is not enabled", testedAt: Date.now() }
          const useSession = await requiresSession(providerID)
          return testSingleModel(ctx, model, { signal, useSession })
        })
        return run.status === "ok" ? run.value : run
      } catch {
        return { status: "error", error: "Could not prepare the model test", testedAt: Date.now() }
      }
    },
    cancel: async (input) => ({ cancelled: jobs.cancel((input as { job: string }).job) }),
  })
  return jobs.dispose
}
