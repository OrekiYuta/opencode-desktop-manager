import type { Plugin } from "@opencode/plugin"
import { ProviderProxyRpc } from "./rpc.js"
import { ProviderProxyService } from "./service.js"

/** Other features ask the proxy whether a provider's traffic must stay inside a session. */
interface ProviderProxyGate {
  requiresSession(providerID?: string): Promise<boolean>
  blocksFusionDirect(): Promise<boolean>
}

export async function setupProviderProxyServer(ctx: Plugin.Context) {
  const providerProxy = new ProviderProxyService(ctx)
  const teardown = await providerProxy.setup()
  await ctx.rpc.register(ProviderProxyRpc, {
    getState: async () => providerProxy.getState(),
    configure: async (input) => providerProxy.configure(input as { proxyUrl: string; selectedProviders: string[] }),
    reset: async (input) => providerProxy.reset(input as { confirm: true }),
    testConnection: async (input) => providerProxy.testConnection(input as { providerID: string }),
    testModels: async (input) => providerProxy.testModels(input as { providerID: string; modelIDs: string[] }),
    checkHealth: async () => providerProxy.checkHealth(),
  })
  const gate: ProviderProxyGate = {
    requiresSession: (providerID) => providerProxy.requiresSession(providerID),
    blocksFusionDirect: () => providerProxy.blocksFusionDirect(),
  }
  return { gate, teardown }
}
