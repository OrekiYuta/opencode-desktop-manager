export const icaUsageEn = {
  "icaUsage.title": "ICA Usage",
  "icaUsage.open": "Open ICA Usage",
  "icaUsage.description": "Spend reported by each IBM ICA gateway for your API keys",
  "icaUsage.refresh": "Refresh",
  "icaUsage.close": "Close",
  "icaUsage.loading": "Loading ICA usage…",
  "icaUsage.unavailable": "Unavailable",
  "icaUsage.empty": "No IBM ICA providers found. Add an IBM ICA provider with an HTTPS base URL to OpenCode.",
  "icaUsage.thisWeek": "This week",
  "icaUsage.keyTotal": "Key total",
  "icaUsage.weekPending": "Weekly usage starts at the next reset",
  "icaUsage.baseline": "Week baseline",
  "icaUsage.basis.carried": "Last value before reset ({{date}})",
  "icaUsage.basis.reset": "Gateway resets weekly (0)",
  "icaUsage.basis.unknown": "Unknown",
  "icaUsage.resets": "Resets",
  "icaUsage.estimated": "{{date}} (estimated)",
  "icaUsage.updated": "Updated",
  "icaUsage.never": "Never",
  "icaUsage.via.request": "from an OpenCode request",
  "icaUsage.via.probe": "from a free probe",
  "icaUsage.freeModels": "Free models",
  "icaUsage.stale": "Showing the last known value; it may be out of date.",
  "icaUsage.retryAfter": "Try again after {{date}}.",
  "icaUsage.notice.billed": "The probe model reported a cost and will no longer be used for probes.",
  "icaUsage.status.noData": "No usage observed yet. Refresh to check.",
  "icaUsage.status.notConnected": "No API key is connected for this provider.",
  "icaUsage.status.unauthorized": "The gateway rejected the API key (401).",
  "icaUsage.status.forbidden": "The gateway denied the request (403).",
  "icaUsage.status.rateLimited": "The gateway is rate limiting requests (429).",
  "icaUsage.status.serverError": "The gateway returned a server error.",
  "icaUsage.status.network": "Could not reach the gateway.",
  "icaUsage.status.invalid": "The gateway did not report the key's spend.",
  "icaUsage.status.noProbeModel": "No free model is available for a usage check.",
  "icaUsage.error.generic": "Could not load ICA usage. Try again.",
  "icaUsage.note":
    "Counts only spend made with these API keys, from every machine and tool. It excludes other keys and web chat. See the IBM ICA website for team usage.",
} as const

export function translateIcaUsage(key: string, params: Record<string, string | number> = {}): string {
  const text = (icaUsageEn as Record<string, string>)[key] ?? key
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name] ?? ""))
}
