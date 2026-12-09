export interface WorkBuddyAccount {
  providerId: string // e.g. "workbuddy-1", "workbuddy-2"
  connectionId: string
  nick: string | null
  phone: string | null
  uid: string | null
  domain: string
  /** Null means the integration/API did not provide a validated value. */
  modelsCount: number | null
  sampleModel: string | null
  totalCredits: number | null
  /** Aggregate current-cycle capacities across the resource summary packages. */
  overviewCredits?: WorkBuddyCreditSummary | null
  /**
   * Categories use WorkBuddy's Chinese package labels. Absent or unrecognized
   * categories are null; a non-null summary may still have unknown fields.
   */
  baseCredits?: WorkBuddyCreditSummary | null
  rewardCredits?: WorkBuddyCreditSummary | null
  /** Per-grant reward records, when the billing package endpoint is available. */
  rewardCreditPackages?: { valid: WorkBuddyCreditPackage[] | null; expired: WorkBuddyCreditPackage[] | null } | null
  monthlyGrant: number | null
  bonusRewards: number | null
  recentUsed: number | null
  earliestExpiry: string | null
  streakDays: number | null
  checkedInToday: boolean | null
  isAmbassador?: boolean
}

export interface WorkBuddyCreditSummary {
  remaining: number | null
  total: number | null
  used: number | null
  /** ISO date/time if the upstream package contract supplies one; otherwise null. */
  nextRefresh: string | null
  /** ISO date/time if the upstream package contract supplies one; otherwise null. */
  earliestExpiry: string | null
}

export interface WorkBuddyCreditPackage {
  remaining: number | null
  used: number | null
  expiresAt: string | null
  source: string
}

export interface WorkBuddyCheckinResult {
  providerId: string
  success: boolean
  creditAdded: number
  streakDays: number
  message?: string
}

export interface WorkBuddySummaryResult {
  accounts: WorkBuddyAccount[]
  combinedBalanceText: string
  lastUpdated: number
  stale?: boolean
}

export interface WorkBuddyEnvironment {
  serverUrl: string
  domain: string
}
