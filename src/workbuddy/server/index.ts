import type { Plugin } from "@opencode/plugin"
import { setupWorkBuddyAuth } from "./auth.js"
import { setupWorkBuddyProviders } from "./provider.js"
import { WorkBuddyRpc } from "./rpc.js"
import { WorkBuddyService } from "./service.js"

export async function setupWorkBuddyServer(ctx: Plugin.Context) {
  const teardownAuth = await setupWorkBuddyAuth(ctx)
  const teardownProviders = await setupWorkBuddyProviders(ctx)
  const workbuddy = new WorkBuddyService(ctx)
  await ctx.rpc.register(WorkBuddyRpc, {
    get: async (input) => workbuddy.get(input as { refresh?: boolean }),
    checkinAll: async () => workbuddy.checkinAll(),
  })
  return async () => {
    await teardownProviders?.()
    await teardownAuth?.()
  }
}
