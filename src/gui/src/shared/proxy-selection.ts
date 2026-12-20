import type { ProviderProxyState } from "../../../server/provider-proxy/types"

export function updateSelection(current: string[], id: string, enabled: boolean): string[] {
  return enabled ? current.includes(id) ? current : [...current, id] : current.filter((value) => value !== id)
}

export function addableProviders(state: ProviderProxyState | undefined, selected: string[]) {
  return (state?.providers ?? []).filter((provider) => provider.available && !selected.includes(provider.id))
}

export function displayedProviders(state: ProviderProxyState | undefined, selected: string[]) {
  if (!state) return []
  const ids = [...new Set([...selected, ...state.selectedProviders])]
  return ids.map((id) => state.providers.find((provider) => provider.id === id) ?? { id, name: id, available: false })
}
