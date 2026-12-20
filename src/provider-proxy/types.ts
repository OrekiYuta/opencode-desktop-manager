export interface ProviderProxyTestResult {
  ok: boolean
  at: number
  message: string
}

export interface ProviderProxyModelTestResult {
  modelID: string
  ok: boolean
  at: number
  durationMs: number
  message: string
}

export interface ProviderProxyState {
  recoveryRequired: boolean
  providersUnavailable: boolean
  proxyUrl: string
  selectedProviders: string[]
  providers: { id: string; name: string; available: boolean; models: { id: string; name: string }[] }[]
  testing: boolean
  lastTest: ProviderProxyTestResult | null
}

export interface ProviderProxyConfig {
  proxyUrl: string
  selectedProviders: string[]
}

export interface ProviderProxyHealthProvider {
  id: string
  name: string
  ok: boolean
  latencyMs: number | null
  reason: string
}

/** Background CONNECT + TLS check of the saved routes; no model request is sent. */
export interface ProviderProxyHealth {
  status: "ok" | "partial" | "unreachable" | "idle"
  at: number
  latencyMs: number | null
  providers: ProviderProxyHealthProvider[]
}
