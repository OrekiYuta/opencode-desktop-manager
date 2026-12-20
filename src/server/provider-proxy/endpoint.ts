export interface EndpointProvider {
  id: string
  settings?: Record<string, unknown>
}

export interface EndpointModel {
  id: string
  providerID: string
  name: string
  enabled?: boolean
  settings?: Record<string, unknown>
}

export function configuredBaseURL(settings: Record<string, unknown> | undefined): string | undefined {
  const value = settings?.baseURL
  if (typeof value !== "string") return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return undefined
    return url.origin + url.pathname.replace(/\/$/, "")
  } catch {
    return undefined
  }
}

/** Resolve only endpoints supported by explicit configuration or a known host provider. */
export function providerEndpoints(providerID: string, providers: EndpointProvider[], models: EndpointModel[]): string[] {
  const provider = providers.find((item) => item.id === providerID)
  if (!provider) return []
  const candidates = models.filter((model) => model.providerID === providerID && model.enabled !== false)
  const endpoints = new Set<string>()
  for (const model of candidates) {
    // An explicitly configured but unsafe URL must not fall through to a default.
    const modelHasURL = model.settings?.baseURL !== undefined
    const providerHasURL = provider.settings?.baseURL !== undefined
    const endpoint = modelHasURL ? configuredBaseURL(model.settings)
      : providerHasURL ? configuredBaseURL(provider.settings)
      : providerID === "google" ? "https://generativelanguage.googleapis.com/v1beta" : undefined
    // A partial inventory is not evidence that every model uses these endpoints.
    if (!endpoint) return []
    endpoints.add(endpoint)
  }
  return [...endpoints]
}
