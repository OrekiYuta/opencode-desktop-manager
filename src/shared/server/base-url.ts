/** A configured HTTPS base URL without credentials, query or fragment, or undefined. */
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
