import { createHash } from "node:crypto"

export interface WorkBuddyIdentity {
  integrationID: string
  connection: { type?: string; id?: string; name?: string }
}
export interface WorkBuddyIdentityStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: any): Promise<void>
}

const STORAGE_KEY = "workbuddy/provider-identities/v1"
let queue: Promise<void> = Promise.resolve()

export function workBuddyConnectionKey(integrationID: string, connection: WorkBuddyIdentity["connection"]): string | undefined {
  const identity = connection?.type === "env" ? connection.name : connection?.id
  if (typeof identity !== "string" || !identity || !integrationID) return undefined
  return JSON.stringify([integrationID, connection.type === "env" ? "env" : "credential", identity])
}

function digest(identity: WorkBuddyIdentity): string {
  const key = workBuddyConnectionKey(identity.integrationID, identity.connection)
  if (!key) throw new Error("WorkBuddy connection has no stable identity")
  return createHash("sha256").update(key).digest("hex")
}

type Mapping = { version: 1; entries: Array<[string, number]> }
function validate(value: unknown): Mapping {
  if (value === undefined) return { version: 1, entries: [] }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid WorkBuddy identity storage")
  const obj = value as any
  if (obj.version !== 1 || !Array.isArray(obj.entries)) throw new Error("Invalid WorkBuddy identity storage")
  const keys = new Set<string>()
  const numbers = new Set<number>()
  for (const entry of obj.entries) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || !/^[a-f0-9]{64}$/.test(entry[0]) ||
        !Number.isSafeInteger(entry[1]) || entry[1] < 1 || keys.has(entry[0]) || numbers.has(entry[1])) {
      throw new Error("Invalid WorkBuddy identity storage")
    }
    keys.add(entry[0]); numbers.add(entry[1])
  }
  return { version: 1, entries: obj.entries.map((entry: [string, number]) => [entry[0], entry[1]]) }
}

/** Writer: provider discovery only. Removed IDs remain reserved and are never reassigned. */
export function assignWorkBuddyProviderIds(storage: WorkBuddyIdentityStorage, identities: WorkBuddyIdentity[]): Promise<string[]> {
  const run = queue.then(async () => {
    const keys = identities.map(digest)
    const mapping = validate(await storage.get(STORAGE_KEY))
    const byKey = new Map(mapping.entries)
    let next = mapping.entries.reduce((max, [, n]) => Math.max(max, n), 0) + 1
    let changed = false
    for (const key of keys) {
      if (byKey.has(key)) continue
      if (!Number.isSafeInteger(next)) throw new Error("WorkBuddy provider ID space exhausted")
      byKey.set(key, next)
      mapping.entries.push([key, next++])
      changed = true
    }
    if (changed) {
      await storage.set(STORAGE_KEY, mapping)
      const readBack = validate(await storage.get(STORAGE_KEY))
      if (JSON.stringify(readBack) !== JSON.stringify(mapping)) throw new Error("Conflicting WorkBuddy identity storage write")
    }
    return keys.map((key) => `workbuddy-${byKey.get(key)!}`)
  })
  queue = run.then(() => {}, () => {})
  return run
}

/** Reader: consumers must preserve integrationID and handle unassigned accounts as unavailable. */
export async function readWorkBuddyProviderIds(storage: WorkBuddyIdentityStorage, identities: WorkBuddyIdentity[]): Promise<Array<string | undefined>> {
  await queue
  const byKey = new Map(validate(await storage.get(STORAGE_KEY)).entries)
  return identities.map((identity) => {
    const number = byKey.get(digest(identity))
    return number === undefined ? undefined : `workbuddy-${number}`
  })
}
