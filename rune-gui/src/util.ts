export const BUILTIN_SERVER = "local"

export function currentServer(Servers: ServersService): string {
  return Servers.Current() ?? BUILTIN_SERVER
}

/** RPC responses wrap the method's result in `output`. */
export function unwrapResponse(response: ServerResponse): any {
  const json = response.json
  if (json && typeof json === "object" && "output" in json) return json.output
  return json
}

export function detailKey(server: string, id: string): string {
  return `${server}\n${id}`
}

export function formatNumber(
  I18n: I18nService,
  value: number | null | undefined,
  maxFraction = 2,
): string {
  return typeof value === "number" && Number.isFinite(value)
    ? I18n.Number(value, { maxFraction })
    : I18n.T("common.unavailable")
}

export function formatDate(
  I18n: I18nService,
  value: number | null | undefined,
  style: DateStyle = "dateTime",
): string {
  return typeof value === "number" && Number.isFinite(value)
    ? I18n.Date(value, style)
    : I18n.T("common.unavailable")
}

export function parseDate(I18n: I18nService, value: string | number | null | undefined): number | undefined {
  if (value === null || value === undefined || value === "") return undefined
  const ms = typeof value === "number" ? value : new Date(value).getTime()
  return Number.isFinite(ms) ? ms : undefined
}

export function updatedDescription(I18n: I18nService, timestamp?: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return I18n.T("manager.notLoaded")
  return I18n.T("manager.updated", { date: I18n.Date(timestamp, "dateTime") })
}
