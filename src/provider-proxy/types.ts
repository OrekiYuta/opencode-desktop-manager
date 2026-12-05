export interface ProviderProxyTestResult {
  ok: boolean
  at: number
  message: string
}

export interface ProviderProxyState {
  recoveryRequired: boolean
  providersUnavailable: boolean
  proxyUrl: string
  selectedProviders: string[]
  providers: { id: string; name: string; available: boolean }[]
  testing: boolean
  lastTest: ProviderProxyTestResult | null
}

export interface ProviderProxyConfig {
  proxyUrl: string
  selectedProviders: string[]
}
