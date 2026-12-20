import type { Favorite } from "./favorites"

export const LEGACY_FAVORITES_FILE = "legacy-favorites.json"
const MAX_ENTRIES = 5_000

function text(value: unknown, limit: number): string | undefined {
  return typeof value === "string" && value && value.length <= limit ? value : undefined
}

/** Reads the export written by `scripts/stage-legacy-favorites.mjs`, skipping malformed entries. */
export function parseLegacyFavorites(raw: string): Favorite[] {
  const batch: unknown = JSON.parse(raw)
  if (!Array.isArray(batch) || batch.length > MAX_ENTRIES) throw new Error("Invalid favorites export")
  return batch.flatMap((value: unknown) => {
    if (!value || typeof value !== "object") return []
    const entry = value as Record<string, unknown>
    const id = text(entry.id, 256)?.trim()
    if (!id) return []
    const server = text(entry.server, 8_192)
    const projectID = text(entry.projectID, 8_192)
    const directory = text(entry.directory, 8_192)
    return [{
      id,
      title: text(entry.title, 4_096) ?? "",
      // The legacy GUI saved no server for the built-in one.
      ...(server && server !== "local" ? { server } : {}),
      ...(projectID ? { projectID } : {}),
      ...(directory ? { directory } : {}),
    }]
  })
}

/** Appends imported favorites after the current ones, skipping any already saved for the same server. */
export function mergeLegacyFavorites(existing: readonly Favorite[], imported: readonly Favorite[]): Favorite[] {
  const key = ({ server, id }: Favorite) => JSON.stringify([server ?? "local", id])
  const seen = new Set(existing.map(key))
  const merged = [...existing]
  for (const favorite of imported) {
    const identity = key(favorite)
    if (seen.has(identity)) continue
    seen.add(identity)
    merged.push(favorite)
  }
  return merged
}
