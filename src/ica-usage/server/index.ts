import type { Plugin } from "@opencode/plugin"
import { IcaUsageRpc } from "./rpc.js"
import { IcaUsageService, parseIcaUsageOptions } from "./service.js"

export async function setupIcaUsageServer(ctx: Plugin.Context) {
  const icaUsage = new IcaUsageService(ctx, parseIcaUsageOptions(ctx.options))
  const teardown = await icaUsage.setup()
  await ctx.rpc.register(IcaUsageRpc, {
    get: async (input) => icaUsage.get(input as { mode: "cached" | "open" | "refresh" }),
  })
  return teardown
}
