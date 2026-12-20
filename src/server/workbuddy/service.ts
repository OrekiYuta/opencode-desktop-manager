import type { WorkBuddyAccount, WorkBuddyCheckinResult, WorkBuddyCreditPackage, WorkBuddyCreditSummary, WorkBuddyEnvironment, WorkBuddySummaryResult } from "./types.js"
import { readWorkBuddyProviderIds, workBuddyConnectionKey } from "./identity.ts"
import type { WorkBuddyIdentity, WorkBuddyIdentityStorage } from "./identity.js"

export interface IntegrationConnectionLike {
  id?: string
  type?: string
  name?: string
  label?: string
  active?: boolean
  credentialID?: string
}

export interface IntegrationDomainLike {
  get?: (input: { integrationID: string }) => Promise<any>
  connection: {
    active: (integrationID: string) => Promise<any>
    resolve: (connection: any) => Promise<any>
  }
}

export interface FetchLike {
  (input: RequestInfo | URL, init?: RequestInit): Promise<Response>
}

export interface WorkBuddyServiceContext {
  integration: IntegrationDomainLike
  storage: WorkBuddyIdentityStorage
}

interface BoundConnection {
  integrationID: string
  connection: IntegrationConnectionLike
  connectionId: string
  identity: WorkBuddyIdentity
  providerId?: string
}

const DEFAULT_ENV: WorkBuddyEnvironment = {
  serverUrl: "https://copilot.tencent.com",
  domain: "www.codebuddy.cn",
}

function finiteNonNegative(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null
  return value
}

// WorkBuddy's resource summary serializes capacities as decimal strings.
// Unlike Number(), reject empty strings, booleans, hexadecimal and invalid values.
function resourceCapacity(value: unknown): number | null {
  if (typeof value === "number") return finiteNonNegative(value)
  if (typeof value !== "string") return null
  const text = value.trim()
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null
  return finiteNonNegative(Number(text))
}

function normalizedCapacity(value: number): number | null {
  if (!Number.isFinite(value)) return null
  // API capacities are decimal quantities; remove binary floating-point tails
  // before values are sent over RPC or displayed in the title bar.
  return Number(value.toFixed(10))
}

// Installed WorkBuddy main/account.js package enum + zh-cn localization:
// 版本基础用量 and 平台奖励积分 are distinct from purchased/bonus quota.
const BASE_CODES = new Set([
  "TCACA_code_008_cfWoLwvjU4", "TCACA_code_023_4xbGhMrE6q",
  "TCACA_code_026_BaESVICNoi", "TCACA_code_027_0FCGVA6vSa",
  "TCACA_code_035_ArVxJcGDsm", "TCACA_code_039_KRcQj7wUat",
  "TCACA_code_040_mi9rCYg46x", "TCACA_code_043_6oIkxT7Z0S",
])
const REWARD_CODES = new Set([
  "TCACA_code_007_nzdH5h4Nl0", "TCACA_code_029_6wCGEWquYy", "TCACA_code_030_BjSt89qTvr",
])
// Known labels that are neither of the above categories. Unknown codes make
// both categories incomplete, rather than silently dropping a new type.
const OTHER_CODES = new Set([
  "TCACA_code_001_PqouKr6QWV", "TCACA_code_002_AkiJS3ZHF5", "TCACA_code_003_FAnt7lcmRT",
  "TCACA_code_005_maRGyrHhw1", "TCACA_code_006_DbXS0lrypC", "TCACA_code_009_0XmEQc2xOf",
  "TCACA_code_028_NtpWi0jzXs", "TCACA_code_036_lupO5WgNdG", "TCACA_code_037_WxOD3MpI2o",
  "TCACA_code_038_OhvqZtiPKr",
])

// The installed desktop client retrieves per-resource billing dates separately
// from get-user-resource-summary. These groups mirror its paid/free package APIs.
const PAID_PACKAGE_CODES = new Set([
  "TCACA_code_002_AkiJS3ZHF5", "TCACA_code_005_maRGyrHhw1", "TCACA_code_003_FAnt7lcmRT",
  "TCACA_code_023_4xbGhMrE6q", "TCACA_code_026_BaESVICNoi", "TCACA_code_027_0FCGVA6vSa",
  "TCACA_code_043_6oIkxT7Z0S", "TCACA_code_009_0XmEQc2xOf", "TCACA_code_038_OhvqZtiPKr",
  "TCACA_code_036_lupO5WgNdG",
])
const FREE_PACKAGE_CODES = new Set([
  "TCACA_code_001_PqouKr6QWV", "TCACA_code_008_cfWoLwvjU4", "TCACA_code_035_ArVxJcGDsm",
  "TCACA_code_006_DbXS0lrypC", "TCACA_code_039_KRcQj7wUat", "TCACA_code_040_mi9rCYg46x",
  "TCACA_code_007_nzdH5h4Nl0", "TCACA_code_028_NtpWi0jzXs", "TCACA_code_037_WxOD3MpI2o",
  "TCACA_code_029_6wCGEWquYy", "TCACA_code_030_BjSt89qTvr",
])

const RESOURCE_PAGE_SIZE = 200
const RESOURCE_MAX_PAGES = 10

function categorySummary(packages: any[], codes: Set<string>): WorkBuddyCreditSummary | null {
  const selected = packages.filter((pkg) => codes.has(pkg.PackageCode))
  if (!selected.length) return null // absent is not evidence of an explicit zero
  const sum = (field: string): number | null => {
    let result = 0
    for (const pkg of selected) {
      const value = resourceCapacity(pkg[field])
      if (value === null || !Number.isFinite(result + value)) return null
      result += value
      if (!Number.isFinite(result)) return null
    }
    return normalizedCapacity(result)
  }
  return {
    remaining: sum("CycleRemainCapacity"), total: sum("CycleTotalCapacity"), used: sum("CycleUsedCapacity"),
    nextRefresh: null, earliestExpiry: null,
  }
}

function billingDate(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null
  if (typeof value === "string" && !value.trim()) return null
  const dateValue = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value
  if (typeof dateValue === "number" && (!Number.isFinite(dateValue) || dateValue <= 0)) return null
  const date = new Date(dateValue)
  return Number.isFinite(date.getTime()) && date.getTime() > 0 ? date.toISOString() : null
}

function earliestDate(values: unknown[]): string | null {
  const dates = values.map(billingDate).filter((value): value is string => value !== null)
  if (!dates.length) return null
  return dates.sort((a, b) => Date.parse(a) - Date.parse(b))[0]
}

function billingDateTime(value: Date): string {
  const pad = (part: number) => String(part).padStart(2, "0")
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`
}

function slicePeriodRange(now = new Date()): { SlicePeriodStartTime: string; SlicePeriodEndTime: string } {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const end = new Date(now)
  end.setHours(23, 59, 59, 0)
  return { SlicePeriodStartTime: billingDateTime(start), SlicePeriodEndTime: billingDateTime(end) }
}

function datesForCategory(
  summary: WorkBuddyCreditSummary | null,
  packages: any[],
  codes: Set<string>,
  paidPackages: any[] | null,
  freePackages: any[] | null,
  showRefresh: boolean,
): WorkBuddyCreditSummary | null {
  if (!summary) return null
  const selectedCodes = new Set(packages.filter((pkg) => codes.has(pkg.PackageCode)).map((pkg) => pkg.PackageCode))
  const needsPaid = [...selectedCodes].some((code) => PAID_PACKAGE_CODES.has(code))
  const needsFree = [...selectedCodes].some((code) => FREE_PACKAGE_CODES.has(code))
  // An unrecognized package-to-endpoint mapping or a failed endpoint must not
  // produce a misleadingly early date from a partial package list.
  if ([...selectedCodes].some((code) => !PAID_PACKAGE_CODES.has(code) && !FREE_PACKAGE_CODES.has(code))) {
    return summary
  }
  if ((needsPaid && paidPackages === null) || (needsFree && freePackages === null)) return summary

  const datePackages = [
    ...(needsPaid ? paidPackages ?? [] : []),
    ...(needsFree ? freePackages ?? [] : []),
  ].filter((pkg) => pkg && selectedCodes.has(pkg.PackageCode))
  // The official client excludes exhausted grants (remaining 0) from the
  // nearest-expiry calculation: a depleted package has nothing left to expire.
  // Remaining capacity comes from the date package itself when present, or
  // falls back to the resource summary totals for the same package code.
  const remainingByCode = new Map<string, number>()
  for (const pkg of packages) {
    const code = typeof pkg?.PackageCode === "string" ? pkg.PackageCode : null
    const remaining = pkg ? resourceCapacity(pkg.CycleRemainCapacity) : null
    if (!code || remaining === null) continue
    remainingByCode.set(code, (remainingByCode.get(code) ?? 0) + remaining)
  }
  const liveDatePackages = datePackages.filter((pkg) => {
    const own = resourceCapacity(pkg?.CycleRemainCapacity)
    if (own !== null) return own > 0
    const code = typeof pkg?.PackageCode === "string" ? pkg.PackageCode : null
    const remaining = code !== null ? remainingByCode.get(code) : undefined
    return remaining === undefined || remaining > 0
  })
  const expiryValues = liveDatePackages.map((pkg) => pkg.DeductionEndTime || pkg.ExpiredTime || pkg.CycleEndTime)
  // The official desktop client treats CycleEndTime as the next instant after
  // a cycle boundary (+1 second) when it constructs refreshAt. It explicitly
  // hides refresh dates for activity/bonus package codes, including rewards.
  const refreshValues = showRefresh ? datePackages.map((pkg) => {
    const cycleEnd = billingDate(pkg.CycleEndTime)
    return cycleEnd ? Date.parse(cycleEnd) + 1_000 : null
  }) : []

  return {
    ...summary,
    nextRefresh: earliestDate(refreshValues),
    earliestExpiry: earliestDate(expiryValues),
  }
}

function rewardSource(pkg: any): string {
  const raw = nonEmptyString(pkg?.PackageName)
  if (!raw) return "WorkBuddy reward"
  if (/成长计划/.test(raw)) return "Growth plan reward"
  if (/注册积分|注册奖励/.test(raw)) return "Registration reward"
  if (/加油站签到/.test(raw)) return "Buddy Gas Station check-in"
  if (/官方活动/.test(raw)) return "Official event reward"
  if (/[\u3400-\u9fff]/.test(raw)) return "WorkBuddy reward"
  return raw
}

function rewardCreditPackage(pkg: any): WorkBuddyCreditPackage {
  const primaryTotal = resourceCapacity(pkg.CapacitySizePrecise)
  const primary = primaryTotal !== null && primaryTotal > 0
  const total = primary ? primaryTotal : resourceCapacity(pkg.CycleCapacitySizePrecise)
  const suppliedUsed = resourceCapacity(primary ? pkg.CapacityUsedPrecise : pkg.CycleCapacityUsedPrecise)
  const suppliedRemaining = resourceCapacity(primary ? pkg.CapacityRemainPrecise : pkg.CycleCapacityRemainPrecise)
  const used = suppliedUsed ?? (total !== null && suppliedRemaining !== null ? Math.max(0, total - suppliedRemaining) : null)
  return {
    remaining: total !== null && used !== null ? Math.max(0, total - used) : null,
    used,
    expiresAt: billingDate(pkg.DeductionEndTime) ?? billingDate(pkg.ExpiredTime) ?? billingDate(pkg.CycleEndTime),
    source: rewardSource(pkg),
  }
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null
}

function phoneFromLabel(label: string | null): string | null {
  if (!label) return null
  if (/^\d{6,}$/.test(label)) return label
  return label.match(/\((\d{6,})\)/)?.[1] ?? null
}

function validUid(value: unknown): string | null {
  return nonEmptyString(value)
}

function accountClaim(payload: Record<string, any> | null, keys: string[]): string | null {
  for (const key of keys) {
    const value = nonEmptyString(payload?.[key])
    if (value) return value
  }
  return null
}

export function decodeJwt(token: string): Record<string, any> | null {
  try {
    const parts = token.split(".")
    if (parts.length !== 3 || !parts[1]) return null
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/")
    const pad = "=".repeat((4 - (payload.length % 4)) % 4)
    const decoded = JSON.parse(Buffer.from(payload + pad, "base64").toString("utf8"))
    return decoded && typeof decoded === "object" && !Array.isArray(decoded) ? decoded : null
  } catch {
    return null
  }
}

interface CheckinStatus {
  active: boolean
  todayCheckedIn: boolean
  streakDays: number | null
}

interface ResourceSummary {
  totalCredits: number
  overviewCredits: WorkBuddyCreditSummary
  baseCredits: WorkBuddyCreditSummary | null
  rewardCredits: WorkBuddyCreditSummary | null
  rewardCreditPackages: { valid: WorkBuddyCreditPackage[] | null; expired: WorkBuddyCreditPackage[] | null } | null
  monthlyGrant: null
  bonusRewards: null
  recentUsed: number
  earliestExpiry: null
}

interface AccountCredentials {
  token: string
  uid: string | null
  payload: Record<string, any> | null
}

export class WorkBuddyService {
  private static readonly REQUEST_TIMEOUT_MS = 8_000
  private readonly integration: IntegrationDomainLike
  private readonly storage: WorkBuddyIdentityStorage
  private readonly fetcher: FetchLike
  private readonly environment: WorkBuddyEnvironment
  private cachedSummary: WorkBuddySummaryResult | null = null
  private cachedAt = 0
  private inFlightGet: Promise<WorkBuddySummaryResult> | null = null
  private inFlightGeneration = 0
  private cacheGeneration = 0
  private inFlightCheckin: Promise<{
    results: WorkBuddyCheckinResult[]
    claimedCount: number
    totalAdded: number
    accounts: WorkBuddyAccount[]
    combinedBalanceText: string
  }> | null = null

  constructor(
    ctx: WorkBuddyServiceContext,
    fetcher: FetchLike = fetch,
    environment: WorkBuddyEnvironment = DEFAULT_ENV,
  ) {
    this.integration = ctx.integration
    this.storage = ctx.storage
    this.fetcher = fetcher
    this.environment = environment
  }

  async listConnections(): Promise<BoundConnection[]> {
    const connections: BoundConnection[] = []
    const seen = new Set<string>()

    for (const integrationID of ["codebuddy", "workbuddy"]) {
      if (typeof this.integration.get !== "function") continue
      try {
        const response = await this.integration.get({ integrationID })
        // Integration.get returns its result under data; do not infer accounts from
        // the currently-active credential, which can be a different account.
        const list = response?.data?.connections
        if (!Array.isArray(list)) continue
        for (const connection of list) {
          if (!connection || typeof connection !== "object") continue
          const identityConnection = {
            type: typeof connection.type === "string" ? connection.type : undefined,
            id: typeof connection.id === "string" ? connection.id : undefined,
            name: typeof connection.name === "string" ? connection.name : undefined,
          }
          const connectionId = workBuddyConnectionKey(integrationID, identityConnection)
          if (!connectionId || seen.has(connectionId)) continue
          seen.add(connectionId)
          connections.push({
            integrationID,
            connection,
            connectionId,
            identity: { integrationID, connection: identityConnection },
          })
        }
      } catch {
        // An unavailable integration contributes no accounts.
      }
    }

    return connections
  }

  private async assignedConnections(): Promise<BoundConnection[]> {
    try {
      const connections = await this.listConnections()
      const providerIds = await readWorkBuddyProviderIds(this.storage, connections.map((item) => item.identity))
      return connections.flatMap((connection, index) => {
        const providerId = providerIds[index]
        return providerId ? [{ ...connection, providerId }] : []
      }).sort((a, b) => Number(a.providerId.slice(10)) - Number(b.providerId.slice(10)))
    } catch {
      // Missing/corrupt mapping storage is not permission to invent provider IDs.
      return []
    }
  }

  async getAccountCredentials(connection: IntegrationConnectionLike): Promise<AccountCredentials | null> {
    try {
      const credential = await this.integration.connection.resolve(connection)
      const token = credential?.type === "oauth"
        ? nonEmptyString(credential.access)
        : credential?.type === "key"
          ? nonEmptyString(credential.key)
          : null
      if (!token) return null
      const payload = decodeJwt(token)
      const uid = accountClaim(payload, ["uid", "user_id", "userId", "sub"])
      return { token, uid, payload }
    } catch {
      return null
    }
  }

  private buildHeaders(token: string, uid?: string | null): HeadersInit {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "X-Domain": this.environment.domain,
      // The billing endpoint rejects generic runtime user agents. Match the
      // existing WorkBuddy provider's client identification.
      "User-Agent": "VSCode/1.119.0 CodeBuddy/4.9.29177644",
    }
    if (uid) headers["X-User-Id"] = uid
    return headers
  }

  private request(input: RequestInfo | URL, init: RequestInit): Promise<Response> {
    return this.fetcher(input, {
      ...init,
      signal: AbortSignal.timeout(WorkBuddyService.REQUEST_TIMEOUT_MS),
    })
  }

  private async fetchResourcePackages(
    token: string,
    uid: string | null | undefined,
    packageCodes: string[],
    free: boolean,
  ): Promise<any[] | null> {
    const accounts: any[] = []
    let totalCount = 0
    for (let pageNumber = 1; pageNumber <= RESOURCE_MAX_PAGES; pageNumber++) {
      const body: Record<string, unknown> = {
        PageNumber: pageNumber,
        PageSize: RESOURCE_PAGE_SIZE,
        Status: [0, 3],
        PackageCodes: packageCodes,
        ...(free ? slicePeriodRange() : { NeedRenewInfo: true }),
      }
      try {
        const response = await this.request(
          `${this.environment.serverUrl}/billing/meter/get-user-resource-${free ? "free" : "paid"}-packages`,
          {
            method: "POST",
            headers: this.buildHeaders(token, uid),
            body: JSON.stringify(body),
          },
        )
        if (!response.ok) return null
        const json = await response.json()
        const data = json?.data
        if (json?.code !== 0 || !Array.isArray(data?.Accounts)) return null
        accounts.push(...data.Accounts)
        const pageTotal = finiteNonNegative(data.TotalCount)
        if (pageTotal !== null) totalCount = pageTotal
        if (
          data.Accounts.length < RESOURCE_PAGE_SIZE ||
          (totalCount > 0 && accounts.length >= totalCount)
        ) return accounts
      } catch {
        return null
      }
    }

    // The installed client caps collection at ten pages. If the response says
    // there are more records (or every page was full), treat dates as incomplete.
    return totalCount > accounts.length || accounts.length >= RESOURCE_PAGE_SIZE * RESOURCE_MAX_PAGES
      ? null
      : accounts
  }

  private async fetchRewardDetails(token: string, uid: string | null | undefined, expired: boolean): Promise<WorkBuddyCreditPackage[] | null> {
    const now = new Date()
    const start = new Date(now)
    start.setFullYear(start.getFullYear() - 101)
    const records: WorkBuddyCreditPackage[] = []
    const seen = new Set<string>()
    let fetched = 0
    for (let pageNumber = 1; pageNumber <= RESOURCE_MAX_PAGES; pageNumber++) {
      const body = {
        PageNumber: pageNumber,
        PageSize: RESOURCE_PAGE_SIZE,
        PackageCodes: [...REWARD_CODES],
        IsDisplayTotalInfo: true,
        ...(expired
          ? { Status: [2, 3], PackageEndTimeRangeBegin: billingDateTime(start), PackageEndTimeRangeEnd: billingDateTime(now), OrderBy: "endTime", SortBy: "desc" }
          : { Status: [0, 3], OnlyValidPeriod: true }),
      }
      try {
        const response = await this.request(`${this.environment.serverUrl}/billing/meter/get-user-resource-free-packages`, {
          method: "POST",
          headers: this.buildHeaders(token, uid),
          body: JSON.stringify(body),
        })
        if (!response.ok) return null
        const json = await response.json()
        const data = json?.data
        if (json?.code !== 0 || !Array.isArray(data?.Accounts)) return null
        fetched += data.Accounts.length
        for (const pkg of data.Accounts) {
          if (!pkg || typeof pkg !== "object") return null
          if (pkg.CapacityType === 4) continue
          const id = nonEmptyString(pkg.ResourceId)
          if (!id) return null
          if (seen.has(id)) continue
          seen.add(id)
          records.push(rewardCreditPackage(pkg))
        }
        const total = finiteNonNegative(data.TotalCount)
        if (total !== null && fetched >= total) return records
        if (data.Accounts.length < RESOURCE_PAGE_SIZE) return total !== null && fetched < total ? null : records
      } catch {
        return null
      }
    }
    return null
  }

  async fetchCheckinStatus(token: string, uid?: string | null): Promise<CheckinStatus | null> {
    try {
      const response = await this.request(`${this.environment.serverUrl}/v2/billing/meter/checkin-activity-status`, {
        method: "POST",
        headers: this.buildHeaders(token, uid),
        body: "{}",
      })
      if (!response.ok) return null
      const json = await response.json()
      const data = json?.data
      if (
        json?.code !== 0 ||
        !data ||
        typeof data !== "object" ||
        data.active !== true ||
        typeof data.today_checked_in !== "boolean"
      ) return null
      const streakDays = finiteNonNegative(data.streak_days)
      return {
        active: true,
        todayCheckedIn: data.today_checked_in,
        streakDays: streakDays !== null && Number.isInteger(streakDays) ? streakDays : null,
      }
    } catch {
      return null
    }
  }

  async claimDailyCheckin(token: string, uid?: string | null): Promise<{
    success: boolean
    credit: number | null
    streakDays: number | null
    msg?: string
  }> {
    try {
      const response = await this.request(`${this.environment.serverUrl}/v2/billing/meter/daily-checkin`, {
        method: "POST",
        headers: this.buildHeaders(token, uid),
        body: "{}",
      })
      const json = await response.json()
      // The installed desktop client consumes claim fields at the top level;
      // also accept the previously supported nested response shape.
      const claimData = json?.credit !== undefined || json?.streak_days !== undefined ? json : json?.data
      const credit = finiteNonNegative(claimData?.credit)
      const streakDays = finiteNonNegative(claimData?.streak_days)
      if (response.ok && json?.code === 0 && credit !== null && streakDays !== null && Number.isInteger(streakDays)) {
        return { success: true, credit, streakDays }
      }
      return { success: false, credit: null, streakDays: null, msg: "Check-in failed" }
    } catch {
      return { success: false, credit: null, streakDays: null, msg: "Check-in request failed or timed out" }
    }
  }

  async fetchResourceSummary(token: string, uid?: string | null): Promise<ResourceSummary | null> {
    const urls = [
      `${this.environment.serverUrl}/billing/meter/get-user-resource-summary`,
      `${this.environment.serverUrl}/v2/billing/meter/get-user-resource-summary`,
    ]

    for (const url of urls) {
      try {
        const response = await this.request(url, {
          method: "POST",
          headers: this.buildHeaders(token, uid),
          body: "{}",
        })
        if (!response.ok) continue
        const json = await response.json()
        const packages = json?.data?.Packages
        if (json?.code !== 0 || !Array.isArray(packages)) continue

        let totalCredits = 0
        let recentUsed = 0
        let cycleTotal: number | null = 0
        let valid = true

        for (const pkg of packages) {
          if (!pkg || typeof pkg !== "object") {
            valid = false
            break
          }
          const remaining = resourceCapacity(pkg.CycleRemainCapacity)
          const used = resourceCapacity(pkg.CycleUsedCapacity)
          const total = resourceCapacity(pkg.CycleTotalCapacity)
          if (remaining === null || used === null) {
            valid = false
            break
          }
          totalCredits += remaining
          recentUsed += used
          if (total === null || cycleTotal === null || !Number.isFinite(cycleTotal + total)) cycleTotal = null
          else cycleTotal += total

        }

        if (!valid || !Number.isFinite(totalCredits) || !Number.isFinite(recentUsed)) continue
        const categoriesComplete = packages.every((pkg) =>
          typeof pkg.PackageCode === "string" &&
          (BASE_CODES.has(pkg.PackageCode) || REWARD_CODES.has(pkg.PackageCode) || OTHER_CODES.has(pkg.PackageCode)))
        let baseCredits = categoriesComplete ? categorySummary(packages, BASE_CODES) : null
        let rewardCredits = categoriesComplete ? categorySummary(packages, REWARD_CODES) : null
        let rewardPackages: ResourceSummary["rewardCreditPackages"] = null
        if (baseCredits || rewardCredits) {
          const selectedCodes = new Set(packages
            .filter((pkg) => BASE_CODES.has(pkg.PackageCode) || REWARD_CODES.has(pkg.PackageCode))
            .map((pkg) => pkg.PackageCode))
          const paidCodes = [...selectedCodes].filter((code) => PAID_PACKAGE_CODES.has(code))
          const freeCodes = [...selectedCodes].filter((code) => FREE_PACKAGE_CODES.has(code))
          const [paidPackages, freePackages] = await Promise.all([
            paidCodes.length ? this.fetchResourcePackages(token, uid, paidCodes, false) : Promise.resolve([]),
            freeCodes.length ? this.fetchResourcePackages(token, uid, freeCodes, true) : Promise.resolve([]),
          ])
          baseCredits = datesForCategory(baseCredits, packages, BASE_CODES, paidPackages, freePackages, true)
          rewardCredits = datesForCategory(rewardCredits, packages, REWARD_CODES, paidPackages, freePackages, false)
        }
        if (categoriesComplete) {
          const [valid, expired] = await Promise.all([
            this.fetchRewardDetails(token, uid, false),
            this.fetchRewardDetails(token, uid, true),
          ])
          rewardPackages = { valid, expired }
          if (rewardCredits) {
            // Detail records, unlike summary codes, identify individual grants.
            // Do not infer a grant's balance from its package-code aggregate.
            const complete = valid !== null && valid.every((pkg) => pkg.remaining !== null && (pkg.remaining === 0 || pkg.expiresAt !== null))
            rewardCredits = {
              ...rewardCredits,
              earliestExpiry: complete ? earliestDate(valid.filter((pkg) => pkg.remaining! > 0).map((pkg) => pkg.expiresAt)) : null,
            }
          }
        }
        const normalizedTotal = normalizedCapacity(totalCredits)
        const normalizedUsed = normalizedCapacity(recentUsed)
        if (normalizedTotal === null || normalizedUsed === null) continue
        return {
          totalCredits: normalizedTotal,
          overviewCredits: {
            remaining: normalizedTotal,
            total: cycleTotal,
            used: normalizedUsed,
            nextRefresh: null,
            earliestExpiry: null,
          },
          baseCredits,
          rewardCredits,
          rewardCreditPackages: rewardPackages,
          monthlyGrant: null,
          bonusRewards: null,
          recentUsed: normalizedUsed,
          // CycleEndTime is not a verified account-level expiry contract.
          earliestExpiry: null,
        }
      } catch {
        // Try the compatible endpoint version; a failed/malformed payload is not data.
      }
    }
    return null
  }

  private async buildSummary(): Promise<WorkBuddySummaryResult> {
    const connections = await this.assignedConnections()
    const accounts = await Promise.all(connections.map(async (connection): Promise<WorkBuddyAccount> => {
      const providerId = connection.providerId!
      const credentials = await this.getAccountCredentials(connection.connection)
      const payload = credentials?.payload ?? null
      const label = nonEmptyString(connection.connection.label)
      const phone = accountClaim(payload, ["phone_number", "phone", "mobile"]) ?? phoneFromLabel(label)
      const nick = accountClaim(payload, ["nickname", "name", "preferred_username"]) ?? phone ?? label
      const checkin = credentials ? await this.fetchCheckinStatus(credentials.token, credentials.uid) : null
      const resource = credentials ? await this.fetchResourceSummary(credentials.token, credentials.uid) : null

      return {
        providerId,
        connectionId: connection.connectionId,
        nick,
        phone,
        uid: credentials?.uid ?? null,
        domain: this.environment.domain,
        modelsCount: null,
        sampleModel: null,
        totalCredits: resource?.totalCredits ?? null,
        overviewCredits: resource?.overviewCredits ?? null,
        baseCredits: resource?.baseCredits ?? null,
        rewardCredits: resource?.rewardCredits ?? null,
        rewardCreditPackages: resource?.rewardCreditPackages ?? null,
        monthlyGrant: resource?.monthlyGrant ?? null,
        bonusRewards: resource?.bonusRewards ?? null,
        recentUsed: resource?.recentUsed ?? null,
        earliestExpiry: resource?.earliestExpiry ?? null,
        streakDays: checkin?.streakDays ?? null,
        checkedInToday: checkin?.todayCheckedIn ?? null,
      }
    }))

    return {
      accounts,
      combinedBalanceText: formatCombinedBalance(accounts),
      lastUpdated: Date.now(),
      stale: false,
    }
  }

  async get(options?: { refresh?: boolean }): Promise<WorkBuddySummaryResult> {
    if (this.inFlightCheckin) {
      await this.inFlightCheckin
      await this.inFlightGet?.catch(() => {})
      return this.get({ refresh: true })
    }
    const now = Date.now()
    if (!options?.refresh && this.cachedSummary && now - this.cachedAt < 30_000) return this.cachedSummary
    if (this.inFlightGet) {
      if (this.inFlightGeneration === this.cacheGeneration) return this.inFlightGet
      await this.inFlightGet.catch(() => {})
      return this.get({ refresh: true })
    }

    const generation = this.cacheGeneration
    this.inFlightGeneration = generation
    this.inFlightGet = this.buildSummary()
      .then((summary) => {
        if (generation === this.cacheGeneration) {
          this.cachedSummary = summary
          this.cachedAt = Date.now()
        }
        return summary
      })
      .finally(() => {
        this.inFlightGet = null
      })
    return this.inFlightGet
  }

  async checkinAll(): Promise<{
    results: WorkBuddyCheckinResult[]
    claimedCount: number
    totalAdded: number
    accounts: WorkBuddyAccount[]
    combinedBalanceText: string
  }> {
    if (this.inFlightCheckin) return this.inFlightCheckin
    this.cacheGeneration++
    this.inFlightCheckin = this.performCheckinAll().finally(() => {
      this.cacheGeneration++
      this.inFlightCheckin = null
    })
    return this.inFlightCheckin
  }

  private async performCheckinAll(): Promise<{
    results: WorkBuddyCheckinResult[]
    claimedCount: number
    totalAdded: number
    accounts: WorkBuddyAccount[]
    combinedBalanceText: string
  }> {
    // Rebuild a fresh snapshot and bind every action to its immutable connection id.
    const current = await this.buildSummary()
    const connections = await this.assignedConnections()
    const connectionMap = new Map(connections.map((connection) => [connection.connectionId, connection]))
    const results: WorkBuddyCheckinResult[] = []
    let claimedCount = 0
    let totalAdded = 0

    for (const account of current.accounts) {
      const connection = connectionMap.get(account.connectionId)
      if (!connection || connection.providerId !== account.providerId) {
        results.push({ providerId: account.providerId, success: false, creditAdded: 0, streakDays: account.streakDays ?? 0, message: "Connection changed; refresh and try again" })
        continue
      }

      const credentials = await this.getAccountCredentials(connection.connection)
      if (!credentials || account.uid === null || credentials.uid !== account.uid) {
        results.push({ providerId: account.providerId, success: false, creditAdded: 0, streakDays: account.streakDays ?? 0, message: "Account identity could not be verified" })
        continue
      }

      // Re-check immediately before claiming. Unknown status is not permission to claim.
      const status = await this.fetchCheckinStatus(credentials.token, credentials.uid)
      if (!status) {
        results.push({ providerId: account.providerId, success: false, creditAdded: 0, streakDays: account.streakDays ?? 0, message: "Check-in status unavailable; no claim was attempted" })
        continue
      }
      if (status.todayCheckedIn) {
        account.checkedInToday = true
        if (status.streakDays !== null) account.streakDays = status.streakDays
        results.push({ providerId: account.providerId, success: true, creditAdded: 0, streakDays: account.streakDays ?? 0, message: "Already checked in today" })
        continue
      }

      const claim = await this.claimDailyCheckin(credentials.token, credentials.uid)
      if (!claim.success || claim.credit === null || claim.streakDays === null) {
        results.push({ providerId: account.providerId, success: false, creditAdded: 0, streakDays: account.streakDays ?? 0, message: claim.msg ?? "Check-in response was not validated" })
        continue
      }

      account.checkedInToday = true
      account.streakDays = claim.streakDays
      claimedCount++
      totalAdded += claim.credit
      results.push({ providerId: account.providerId, success: true, creditAdded: claim.credit, streakDays: claim.streakDays })
    }

    current.combinedBalanceText = formatCombinedBalance(current.accounts)
    // Claim responses only validate the added amount, not the new package balances.
    // Keep the summary visibly stale and force the next read to retrieve real balances.
    current.stale = claimedCount > 0
    this.cachedSummary = null
    this.cachedAt = 0

    return {
      results,
      claimedCount,
      totalAdded,
      accounts: current.accounts,
      combinedBalanceText: current.combinedBalanceText,
    }
  }
}

export function formatCombinedBalance(accounts: Pick<WorkBuddyAccount, "totalCredits">[]): string {
  if (!accounts.some((account) => account.totalCredits !== null)) return ""
  const credits = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 })
  return accounts
    .map(({ totalCredits: value }) => (typeof value === "number" && Number.isFinite(value) ? credits.format(value) : "—"))
    .join(" / ")
}
