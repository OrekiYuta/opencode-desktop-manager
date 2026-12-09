import test from "node:test"
import assert from "node:assert/strict"
import { WorkBuddyRpc } from "../../src/workbuddy/rpc.ts"
import { formatCredits, formatCombinedBalance, formatExpiryDate } from "../../src/workbuddy/view.ts"
import { decodeJwt, WorkBuddyService } from "../../src/workbuddy/service.ts"
import { assignWorkBuddyProviderIds, workBuddyConnectionKey } from "../../src/workbuddy/identity.ts"

function token(claims) {
  return `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`
}

function response(data, status = 200) {
  return new Response(JSON.stringify(data), { status })
}

async function createService(integration, fetcher, mappings = []) {
  const values = new Map()
  const storage = {
    get: async (key) => values.get(key),
    set: async (key, value) => values.set(key, structuredClone(value)),
  }
  if (mappings.length) await assignWorkBuddyProviderIds(storage, mappings)
  return new WorkBuddyService({ integration, storage }, fetcher)
}

const connectionKey = (integrationID, connection) => workBuddyConnectionKey(integrationID, connection)

test("WorkBuddyRpc definition allows unavailable values without weakening required account fields", () => {
  assert.equal(WorkBuddyRpc.id, "workbuddy-usage")
  assert.deepEqual(WorkBuddyRpc.methods.get.input.required, ["refresh"])
  assert.deepEqual(WorkBuddyRpc.methods.get.output.required, ["accounts", "combinedBalanceText", "lastUpdated", "stale"])
  assert.deepEqual(WorkBuddyRpc.methods.checkinAll.output.required, [
    "results",
    "claimedCount",
    "totalAdded",
    "accounts",
    "combinedBalanceText",
  ])
  assert.deepEqual(WorkBuddyRpc.methods.get.output.properties.accounts.items.properties.checkedInToday.type, ["boolean", "null"])
  assert.deepEqual(WorkBuddyRpc.methods.get.output.properties.accounts.items.properties.totalCredits.type, ["number", "null"])
  const account = WorkBuddyRpc.methods.get.output.properties.accounts.items
  for (const name of ["overviewCredits", "baseCredits", "rewardCredits"]) {
    assert.ok(account.required.includes(name))
    const [schema, absent] = account.properties[name].anyOf
    assert.deepEqual(absent, { type: "null" })
    assert.deepEqual(schema.required, ["remaining", "total", "used", "nextRefresh", "earliestExpiry"])
    assert.deepEqual(schema.properties.total.type, ["number", "null"])
    assert.deepEqual(schema.properties.nextRefresh.type, ["string", "null"])
    assert.equal(schema.additionalProperties, false)
  }
})

test("view formatting marks missing balances as unavailable rather than zero", () => {
  assert.equal(formatCredits(1280), "1,280")
  assert.equal(formatCredits(0), "0")
  assert.equal(formatCredits(0.43), "0.43")
  assert.equal(formatCombinedBalance([{ totalCredits: 2053.93 }, { totalCredits: null }]), "2,053.93 / —")
  assert.equal(formatCredits(null), "—")
  assert.equal(formatCredits(undefined), "—")

  const accounts = [{ totalCredits: 1280 }, { totalCredits: 2150 }, { totalCredits: 500 }]
  assert.equal(formatCombinedBalance(accounts), "1,280 / 2,150 / 500")
  assert.equal(formatCombinedBalance([]), "")
  assert.equal(formatExpiryDate("2027-01-02"), "2027-01-02")
  assert.equal(formatExpiryDate(null), "N/A")
})

test("decodeJwt extracts payload claims safely", () => {
  const claims = { uid: "uid-a", nickname: "User A" }
  assert.deepEqual(decodeJwt(token(claims)), claims)
  assert.equal(decodeJwt("invalid-token"), null)
  assert.equal(decodeJwt("h.e30"), null)
  assert.equal(decodeJwt(""), null)
})

test("summary reads integration.get data.connections and only reports validated API fields", async () => {
  const access = token({ uid: "uid-a", nickname: "User A", phone_number: "16600000001" })
  const connection = { id: "conn-a", label: "Connected account" }
  const integration = {
    get: async ({ integrationID }) => ({ data: { connections: integrationID === "codebuddy" ? [connection] : [] } }),
    connection: {
      active: async () => ({ id: "wrong-active-account" }),
      resolve: async () => ({ type: "oauth", access }),
    },
  }
  const fetcher = async (url) => {
    if (url.includes("checkin-activity-status")) {
      return response({ code: 0, data: { active: true, today_checked_in: false, streak_days: 4 } })
    }
    if (url.includes("get-user-resource-summary")) {
      return response({
        code: 0,
        data: {
          Packages: [
            { PackageCode: "monthly_free", CycleRemainCapacity: 500, CycleTotalCapacity: 700, CycleUsedCapacity: 20 },
            { PackageCode: "reward", CycleRemainCapacity: 780, CycleTotalCapacity: 780, CycleUsedCapacity: 0 },
          ],
        },
      })
    }
    return response({ code: -1 }, 404)
  }

  const service = await createService(integration, fetcher, [{ integrationID: "codebuddy", connection }])
  const summary = await service.get({ refresh: true })
  assert.equal(summary.accounts.length, 1)
  assert.equal(summary.accounts[0].connectionId, connectionKey("codebuddy", connection))
  assert.equal(summary.accounts[0].nick, "User A")
  assert.equal(summary.accounts[0].uid, "uid-a")
  assert.equal(summary.accounts[0].totalCredits, 1280)
  assert.deepEqual(summary.accounts[0].overviewCredits, {
    remaining: 1280, total: 1480, used: 20, nextRefresh: null, earliestExpiry: null,
  })
  assert.equal(summary.accounts[0].baseCredits, null)
  assert.equal(summary.accounts[0].rewardCredits, null)
  assert.equal(summary.accounts[0].monthlyGrant, null)
  assert.equal(summary.accounts[0].bonusRewards, null)
  assert.equal(summary.accounts[0].recentUsed, 20)
  assert.equal(summary.accounts[0].earliestExpiry, null)
  assert.equal(summary.accounts[0].checkedInToday, false)
  assert.equal(summary.accounts[0].streakDays, 4)
  assert.equal(summary.accounts[0].modelsCount, null)
  assert.equal(summary.accounts[0].sampleModel, null)
  assert.equal(summary.combinedBalanceText, "1,280")
})

test("resource summary uses the client user agent and parses decimal string capacities", async () => {
  const service = await createService({ connection: {} }, async (url, options) => {
    assert.equal(url, "https://copilot.tencent.com/billing/meter/get-user-resource-summary")
    assert.equal(options.headers.Authorization, "Bearer example-token")
    assert.equal(options.headers["X-User-Id"], "example-uid")
    assert.equal(options.headers["User-Agent"], "VSCode/1.119.0 CodeBuddy/4.9.29177644")
    return response({ code: 0, data: { Packages: [
      { CycleRemainCapacity: "500.50", CycleUsedCapacity: "20" },
      { CycleRemainCapacity: " 1e2 ", CycleUsedCapacity: 0 },
    ] } })
  })
  const result = await service.fetchResourceSummary("example-token", "example-uid")
  assert.equal(result.totalCredits, 600.5)
  assert.equal(result.recentUsed, 20)
  assert.deepEqual(result.overviewCredits, {
    remaining: 600.5, total: null, used: 20, nextRefresh: null, earliestExpiry: null,
  })
})

test("resource overview groups exact official category labels without inventing account dates", async () => {
  const service = await createService({ connection: {} }, async () => response({ code: 0, data: {
    Packages: [
      { PackageCode: "TCACA_code_008_cfWoLwvjU4", CycleRemainCapacity: "5", CycleTotalCapacity: "10", CycleUsedCapacity: "5", CycleEndTime: "2027-01-02T00:00:00Z" },
      { PackageCode: "TCACA_code_007_nzdH5h4Nl0", CycleRemainCapacity: "7", CycleTotalCapacity: "10", CycleUsedCapacity: "3", CycleEndTime: "2027-01-03T00:00:00Z" },
    ],
  } }))
  const result = await service.fetchResourceSummary("example-token")
  assert.deepEqual(result.overviewCredits, { remaining: 12, total: 20, used: 8, nextRefresh: null, earliestExpiry: null })
  assert.deepEqual(result.baseCredits, { remaining: 5, total: 10, used: 5, nextRefresh: null, earliestExpiry: null })
  assert.deepEqual(result.rewardCredits, { remaining: 7, total: 10, used: 3, nextRefresh: null, earliestExpiry: null })
})

test("resource category dates come from the official paid/free package endpoints", async () => {
  const requests = []
  const service = await createService({ connection: {} }, async (url, options) => {
    if (url.endsWith("get-user-resource-summary")) {
      return response({ code: 0, data: { Packages: [
        { PackageCode: "TCACA_code_008_cfWoLwvjU4", CycleRemainCapacity: 5, CycleTotalCapacity: 10, CycleUsedCapacity: 5 },
        { PackageCode: "TCACA_code_023_4xbGhMrE6q", CycleRemainCapacity: 8, CycleTotalCapacity: 12, CycleUsedCapacity: 4 },
        { PackageCode: "TCACA_code_007_nzdH5h4Nl0", CycleRemainCapacity: 7, CycleTotalCapacity: 10, CycleUsedCapacity: 3 },
        { PackageCode: "TCACA_code_029_6wCGEWquYy", CycleRemainCapacity: 2, CycleTotalCapacity: 5, CycleUsedCapacity: 3 },
      ] } })
    }

    const body = JSON.parse(options.body)
    if (body.IsDisplayTotalInfo) {
      assert.deepEqual(body.PackageCodes, ["TCACA_code_007_nzdH5h4Nl0", "TCACA_code_029_6wCGEWquYy", "TCACA_code_030_BjSt89qTvr"])
      if (body.OnlyValidPeriod) {
        assert.deepEqual(body.Status, [0, 3])
        return response({ code: 0, data: { TotalCount: 2, Accounts: [
          { ResourceId: "valid-1", PackageName: "成长计划奖励", CapacitySizePrecise: "10", CapacityUsedPrecise: "3", DeductionEndTime: "2027-01-10T00:00:00.000Z" },
          { ResourceId: "valid-2", PackageName: "注册积分奖励", CycleCapacitySizePrecise: "5", CycleCapacityRemainPrecise: "2", DeductionEndTime: "2027-01-08T00:00:00.000Z" },
        ] } })
      }
      assert.deepEqual(body.Status, [2, 3])
      assert.ok(body.PackageEndTimeRangeBegin)
      assert.ok(body.PackageEndTimeRangeEnd)
      assert.equal(body.OrderBy, "endTime")
      return response({ code: 0, data: { TotalCount: 1, Accounts: [
        { ResourceId: "expired-1", PackageName: "官方活动发放", CapacitySizePrecise: "10", CapacityUsedPrecise: "10", ExpiredTime: "2020-01-01T00:00:00Z" },
      ] } })
    }
    requests.push({ url, body, headers: options.headers })
    if (url.endsWith("get-user-resource-paid-packages")) {
      return response({ code: 0, data: { TotalCount: 1, Accounts: [
        {
          PackageCode: "TCACA_code_023_4xbGhMrE6q",
          CycleEndTime: "2027-03-01T00:00:00.000Z",
          DeductionEndTime: "2027-04-01T00:00:00.000Z",
        },
      ] } })
    }
    if (url.endsWith("get-user-resource-free-packages")) {
      return response({ code: 0, data: { TotalCount: 3, Accounts: [
        {
          PackageCode: "TCACA_code_008_cfWoLwvjU4",
          CycleEndTime: "2027-01-02T00:00:00.000Z",
          DeductionEndTime: "2027-02-01T00:00:00.000Z",
        },
        {
          PackageCode: "TCACA_code_007_nzdH5h4Nl0",
          CycleEndTime: "2027-01-03T00:00:00.000Z",
          DeductionEndTime: "2027-01-10T00:00:00.000Z",
          CycleRemainCapacity: "7",
          CycleUsedCapacity: "3",
          SourceName: "成长计划奖励",
        },
        {
          PackageCode: "TCACA_code_029_6wCGEWquYy",
          CycleEndTime: "2027-01-04T00:00:00.000Z",
          DeductionEndTime: "2027-01-08T00:00:00.000Z",
          CycleRemainCapacity: "2",
          CycleUsedCapacity: "3",
          SourceName: "注册积分奖励",
        },
      ] } })
    }
    return response({ code: -1 }, 404)
  })

  const result = await service.fetchResourceSummary("example-token", "example-uid")
  assert.deepEqual(result.baseCredits, {
    remaining: 13,
    total: 22,
    used: 9,
    nextRefresh: "2027-01-02T00:00:01.000Z",
    earliestExpiry: "2027-02-01T00:00:00.000Z",
  })
  assert.deepEqual(result.rewardCredits, {
    remaining: 9,
    total: 15,
    used: 6,
    // The official UI suppresses refresh dates for activity/bonus reward codes.
    nextRefresh: null,
    earliestExpiry: "2027-01-08T00:00:00.000Z",
  })
  assert.deepEqual(result.rewardCreditPackages, {
    valid: [
      { remaining: 7, used: 3, expiresAt: "2027-01-10T00:00:00.000Z", source: "Growth plan reward" },
      { remaining: 2, used: 3, expiresAt: "2027-01-08T00:00:00.000Z", source: "Registration reward" },
    ],
    expired: [{ remaining: 0, used: 10, expiresAt: "2020-01-01T00:00:00.000Z", source: "Official event reward" }],
  })
  assert.equal(requests.length, 2)
  const paid = requests.find(({ url }) => url.endsWith("get-user-resource-paid-packages"))
  const free = requests.find(({ url }) => url.endsWith("get-user-resource-free-packages"))
  assert.equal(paid.body.PageNumber, 1)
  assert.equal(paid.body.PageSize, 200)
  assert.deepEqual(paid.body.Status, [0, 3])
  assert.equal(paid.body.NeedRenewInfo, true)
  assert.deepEqual(paid.body.PackageCodes, ["TCACA_code_023_4xbGhMrE6q"])
  assert.deepEqual(free.body.Status, [0, 3])
  assert.ok(free.body.SlicePeriodStartTime)
  assert.ok(free.body.SlicePeriodEndTime)
  assert.deepEqual(free.body.PackageCodes, [
    "TCACA_code_008_cfWoLwvjU4", "TCACA_code_007_nzdH5h4Nl0", "TCACA_code_029_6wCGEWquYy",
  ])
  assert.equal(paid.headers.Authorization, "Bearer example-token")
  assert.equal(paid.headers["X-User-Id"], "example-uid")
  assert.equal(paid.headers["X-Device-Token"], undefined)
})

test("unknown, separately labeled, missing and malformed category data fail closed", async () => {
  const base = { PackageCode: "TCACA_code_008_cfWoLwvjU4", CycleRemainCapacity: 10, CycleTotalCapacity: 12, CycleUsedCapacity: 2 }
  const reward = { PackageCode: "TCACA_code_029_6wCGEWquYy", CycleRemainCapacity: 3, CycleTotalCapacity: 4, CycleUsedCapacity: 1 }
  const extra = { PackageCode: "TCACA_code_028_NtpWi0jzXs", CycleRemainCapacity: 100, CycleTotalCapacity: 100, CycleUsedCapacity: 0 }
  const unknown = { ...extra, PackageCode: "new-code" }
  const fetchSummary = async (packages) => (await createService({ connection: {} }, async () => response({ code: 0, data: { Packages: packages } }))).fetchResourceSummary("example-token")
  const known = await fetchSummary([base, reward, extra])
  assert.equal(known.overviewCredits.remaining, 113)
  assert.equal(known.baseCredits.remaining, 10)
  assert.equal(known.rewardCredits.remaining, 3)
  const partial = await fetchSummary([base, reward, unknown])
  assert.equal(partial.baseCredits, null)
  assert.equal(partial.rewardCredits, null)
  const absent = await fetchSummary([base])
  assert.equal(absent.rewardCredits, null)
  const invalidTotal = await fetchSummary([{ ...base, CycleTotalCapacity: "bad" }])
  assert.equal(invalidTotal.baseCredits.total, null)
  assert.equal(invalidTotal.baseCredits.remaining, 10)
})

test("exhausted packages are excluded from the nearest expiry date", async () => {
  const service = await createService({ connection: {} }, async (url, options) => {
    if (url.endsWith("get-user-resource-summary")) {
      return response({ code: 0, data: { Packages: [
        { PackageCode: "TCACA_code_007_nzdH5h4Nl0", CycleRemainCapacity: "0", CycleTotalCapacity: "300", CycleUsedCapacity: "300" },
        { PackageCode: "TCACA_code_029_6wCGEWquYy", CycleRemainCapacity: "1320.88", CycleTotalCapacity: "1500", CycleUsedCapacity: "179.12" },
      ] } })
    }
    if (url.endsWith("get-user-resource-free-packages")) {
      const body = JSON.parse(options.body)
      if (body.IsDisplayTotalInfo) {
        return response({ code: 0, data: { TotalCount: body.OnlyValidPeriod ? 2 : 0, Accounts: body.OnlyValidPeriod ? [
          { ResourceId: "spent", PackageCode: "TCACA_code_007_nzdH5h4Nl0", CapacitySizePrecise: "300", CapacityUsedPrecise: "300", DeductionEndTime: "2026-12-09T05:11:52.000Z" },
          { ResourceId: "remaining", PackageCode: "TCACA_code_007_nzdH5h4Nl0", CapacitySizePrecise: "1500", CapacityUsedPrecise: "179.12", DeductionEndTime: "2027-01-02T05:02:33.000Z" },
        ] : [] } })
      }
      const dates = new Map([
        ["TCACA_code_007_nzdH5h4Nl0", { CycleEndTime: "2026-12-09T05:11:52.000Z", DeductionEndTime: "2026-12-09T05:11:52.000Z" }],
        ["TCACA_code_029_6wCGEWquYy", { CycleEndTime: "2027-01-02T05:02:33.000Z", DeductionEndTime: "2027-01-02T05:02:33.000Z" }],
      ])
      return response({ code: 0, data: { TotalCount: body.PackageCodes.length, Accounts:
        body.PackageCodes.map((PackageCode) => ({ PackageCode, ...dates.get(PackageCode) })),
      } })
    }
    return response({ code: -1 }, 404)
  })
  const result = await service.fetchResourceSummary("example-token", "example-uid")
  // The depleted 2026-12-09 grant has nothing left to expire; the official
  // client therefore reports the earliest live grant instead.
  assert.equal(result.rewardCredits.earliestExpiry, "2027-01-02T05:02:33.000Z")
})

test("failed or incomplete reward details are unavailable, not empty", async () => {
  const service = await createService({ connection: {} }, async (url, options) => {
    if (url.endsWith("get-user-resource-summary")) {
      return response({ code: 0, data: { Packages: [
        { PackageCode: "TCACA_code_007_nzdH5h4Nl0", CycleRemainCapacity: 5, CycleTotalCapacity: 10, CycleUsedCapacity: 5 },
      ] } })
    }
    const body = JSON.parse(options.body)
    if (body.IsDisplayTotalInfo && body.OnlyValidPeriod) {
      return response({ code: 0, data: { TotalCount: 2, Accounts: [
        { ResourceId: "only-one", CapacitySizePrecise: 10, CapacityUsedPrecise: 5, DeductionEndTime: "2027-01-01T00:00:00Z" },
      ] } })
    }
    if (body.IsDisplayTotalInfo) return response({ code: -1 }, 500)
    return response({ code: 0, data: { TotalCount: 0, Accounts: [] } })
  })
  const result = await service.fetchResourceSummary("example-token")
  assert.deepEqual(result.rewardCreditPackages, { valid: null, expired: null })
  assert.equal(result.rewardCredits.earliestExpiry, null)
})

test("missing, invalid or overflowing cycle totals stay unavailable", async () => {
  for (const totals of [[undefined], ["bad"], ["1e308", "1e308"]]) {
    const service = await createService({ connection: {} }, async () => response({ code: 0, data: {
      Packages: totals.map((CycleTotalCapacity) => ({ CycleTotalCapacity, CycleRemainCapacity: "1", CycleUsedCapacity: "0" })),
    } }))
    const result = await service.fetchResourceSummary("example-token")
    assert.equal(result.overviewCredits.total, null)
    assert.equal(result.overviewCredits.remaining, totals.length)
  }
})

test("invalid numeric strings never become a valid resource balance", async () => {
  for (const bad of ["", " ", "0x10", "Infinity", "-1", null, true, "1e9999"]) {
    const service = await createService({ connection: {} }, async () => response({ code: 0, data: {
      Packages: [{ CycleRemainCapacity: bad, CycleUsedCapacity: "0" }],
    } }))
    assert.equal(await service.fetchResourceSummary("example-token"), null)
  }
})

test("claim validates the desktop client's top-level response shape", async () => {
  const service = await createService({ connection: {} }, async () => response({ code: 0, credit: 25, streak_days: 3 }))
  assert.deepEqual(await service.claimDailyCheckin("example-token"), { success: true, credit: 25, streakDays: 3 })
  const malformed = await createService({ connection: {} }, async () => response({ code: 0, credit: 25, data: { credit: 50, streak_days: 4 } }))
  assert.equal((await malformed.claimDailyCheckin("example-token")).success, false)
})

test("provider IDs come only from the persisted identity mapping", async () => {
  const connection = { id: "unassigned-connection" }
  let resolveCalls = 0
  let networkCalls = 0
  const integration = {
    get: async ({ integrationID }) => ({ data: { connections: integrationID === "codebuddy" ? [connection] : [] } }),
    connection: {
      active: async () => null,
      resolve: async () => {
        resolveCalls++
        return { type: "oauth", access: token({ uid: "uid-a" }) }
      },
    },
  }
  const service = await createService(integration, async () => {
    networkCalls++
    return response({ code: 0 })
  })
  const summary = await service.get({ refresh: true })
  assert.deepEqual(summary.accounts, [])
  assert.equal(resolveCalls, 0)
  assert.equal(networkCalls, 0)
})

test("identity mapping preserves integrationID when connection IDs overlap", async () => {
  const codebuddyConnection = { id: "shared-id", label: "codebuddy" }
  const workbuddyConnection = { id: "shared-id", label: "workbuddy" }
  const integration = {
    get: async ({ integrationID }) => ({
      data: { connections: [integrationID === "codebuddy" ? codebuddyConnection : workbuddyConnection] },
    }),
    connection: {
      active: async () => null,
      resolve: async (connection) => ({
        type: "oauth",
        access: token({ uid: connection.label, nickname: connection.label }),
      }),
    },
  }
  const mappings = [
    { integrationID: "codebuddy", connection: codebuddyConnection },
    { integrationID: "workbuddy", connection: workbuddyConnection },
  ]
  const service = await createService(integration, async (url) => {
    if (url.includes("checkin-activity-status")) {
      return response({ code: 0, data: { active: true, today_checked_in: true } })
    }
    if (url.includes("get-user-resource-summary")) return response({ code: 0, data: { Packages: [] } })
    return response({ code: -1 }, 404)
  }, mappings)
  const summary = await service.get({ refresh: true })
  assert.equal(summary.accounts.length, 2)
  assert.deepEqual(summary.accounts.map((account) => account.nick), ["codebuddy", "workbuddy"])
  assert.notEqual(summary.accounts[0].providerId, summary.accounts[1].providerId)
  assert.notEqual(summary.accounts[0].connectionId, summary.accounts[1].connectionId)
})

test("a delayed pre-claim refresh cannot overwrite the post-claim cache", async () => {
  const connection = { id: "slow-refresh" }
  const integration = {
    get: async ({ integrationID }) => ({ data: { connections: integrationID === "codebuddy" ? [connection] : [] } }),
    connection: { active: async () => null, resolve: async () => ({ type: "oauth", access: token({ uid: "uid-a" }) }) },
  }
  let release, started
  const gate = new Promise((resolve) => { release = resolve })
  const pending = new Promise((resolve) => { started = resolve })
  let resourceCalls = 0
  let claimed = false
  const service = await createService(integration, async (url) => {
    if (url.includes("checkin-activity-status")) return response({ code: 0, data: { active: true, today_checked_in: claimed } })
    if (url.includes("daily-checkin")) { claimed = true; return response({ code: 0, data: { credit: 10, streak_days: 1 } }) }
    if (url.includes("get-user-resource-summary")) {
      resourceCalls++
      const balance = claimed ? 110 : 100
      if (resourceCalls === 1) { started(); await gate }
      return response({ code: 0, data: { Packages: [{ CycleRemainCapacity: balance, CycleUsedCapacity: 0 }] } })
    }
    return response({}, 404)
  }, [{ integrationID: "codebuddy", connection }])
  const old = service.get({ refresh: true })
  await pending
  assert.equal((await service.checkinAll()).claimedCount, 1)
  const fresh = service.get({ refresh: true })
  release()
  assert.equal((await old).accounts[0].totalCredits, 100)
  assert.equal((await fresh).accounts[0].totalCredits, 110)
  assert.equal((await service.get()).accounts[0].totalCredits, 110)
})

test("check-in requires a verified account identity", async () => {
  const connection = { id: "unknown-identity" }
  const integration = {
    get: async ({ integrationID }) => ({ data: { connections: integrationID === "codebuddy" ? [connection] : [] } }),
    connection: { active: async () => null, resolve: async () => ({ type: "oauth", access: token({}) }) },
  }
  let claims = 0
  const service = await createService(integration, async (url) => {
    if (url.includes("daily-checkin")) claims++
    if (url.includes("checkin-activity-status")) return response({ code: 0, data: { active: true, today_checked_in: false } })
    return response({ code: 0, data: { Packages: [] } })
  }, [{ integrationID: "codebuddy", connection }])
  const result = await service.checkinAll()
  assert.equal(claims, 0)
  assert.equal(result.results[0].success, false)
})

test("missing status/resource data stays unknown and check-in fails closed", async () => {
  const access = token({ uid: "uid-a" })
  const connection = { id: "conn-a" }
  let claims = 0
  const integration = {
    get: async ({ integrationID }) => ({ data: { connections: integrationID === "codebuddy" ? [connection] : [] } }),
    connection: { active: async () => null, resolve: async () => ({ type: "oauth", access }) },
  }
  const fetcher = async (url) => {
    if (url.includes("checkin-activity-status")) return response({ code: 0, data: { active: true, streak_days: 5 } })
    if (url.includes("daily-checkin")) {
      claims++
      return response({ code: 0, data: { credit: 100, streak_days: 6 } })
    }
    return response({ code: -1 }, 503)
  }

  const service = await createService(integration, fetcher, [{ integrationID: "codebuddy", connection }])
  const summary = await service.get({ refresh: true })
  assert.equal(summary.accounts[0].checkedInToday, null)
  assert.equal(summary.accounts[0].streakDays, null)
  assert.equal(summary.accounts[0].totalCredits, null)
  assert.equal(summary.accounts[0].monthlyGrant, null)
  assert.equal(summary.combinedBalanceText, "")

  const result = await service.checkinAll()
  assert.equal(claims, 0)
  assert.equal(result.claimedCount, 0)
  assert.equal(result.results[0].success, false)
  assert.match(result.results[0].message, /status unavailable/i)
})

test("inactive status is unknown, distinct from not-checked-in, and never authorizes a claim", async () => {
  const access = token({ uid: "uid-a" })
  const connection = { id: "conn-a" }
  let claims = 0
  const integration = {
    get: async ({ integrationID }) => ({ data: { connections: integrationID === "codebuddy" ? [connection] : [] } }),
    connection: { active: async () => null, resolve: async () => ({ type: "oauth", access }) },
  }
  const fetcher = async (url) => {
    if (url.includes("checkin-activity-status")) {
      return response({ code: 0, data: { active: false, today_checked_in: false, streak_days: 2 } })
    }
    if (url.includes("daily-checkin")) claims++
    return response({ code: -1 }, 503)
  }
  const service = await createService(integration, fetcher, [{ integrationID: "codebuddy", connection }])
  const summary = await service.get({ refresh: true })
  assert.equal(summary.accounts[0].checkedInToday, null)
  assert.notEqual(summary.accounts[0].checkedInToday, false)
  const result = await service.checkinAll()
  assert.equal(claims, 0)
  assert.equal(result.results[0].success, false)
  assert.match(result.results[0].message, /status unavailable/i)
})

test("check-in is bound by connection ID across connection reorder and revalidates status", async () => {
  const tokenA = token({ uid: "uid-a" })
  const tokenB = token({ uid: "uid-b" })
  const conns = [{ id: "conn-a" }, { id: "conn-b" }]
  let getCall = 0
  const integration = {
    get: async ({ integrationID }) => {
      getCall++
      // Initial display order is A/B; by check-in time the integration returns B/A.
      const current = getCall <= 2 ? conns : [...conns].reverse()
      return { data: { connections: integrationID === "codebuddy" ? current : [] } }
    },
    connection: {
      active: async () => null,
      resolve: async (connection) => ({ type: "oauth", access: connection.id === "conn-a" ? tokenA : tokenB }),
    },
  }
  const dailyCalls = []
  const fetcher = async (url, options) => {
    const auth = options.headers.Authorization
    const isA = auth === `Bearer ${tokenA}`
    if (url.includes("checkin-activity-status")) {
      return response({ code: 0, data: { active: true, today_checked_in: !isA, streak_days: isA ? 4 : 12 } })
    }
    if (url.includes("daily-checkin")) {
      dailyCalls.push(auth)
      return response({ code: 0, data: { credit: 125, streak_days: 5 } })
    }
    if (url.includes("get-user-resource-summary")) {
      return response({ code: 0, data: { Packages: [{ PackageCode: "monthly", CycleRemainCapacity: 50, CycleTotalCapacity: 100, CycleUsedCapacity: 10 }] } })
    }
    return response({ code: -1 }, 404)
  }

  const service = await createService(
    integration,
    fetcher,
    conns.map((connection) => ({ integrationID: "codebuddy", connection })),
  )
  const initial = await service.get({ refresh: true })
  assert.deepEqual(
    initial.accounts.map((account) => account.connectionId),
    conns.map((connection) => connectionKey("codebuddy", connection)),
  )
  const [result, simultaneous] = await Promise.all([service.checkinAll(), service.checkinAll()])
  assert.deepEqual(result, simultaneous)
  assert.deepEqual(result.accounts.map(account => account.providerId), ["workbuddy-1", "workbuddy-2"])
  assert.deepEqual(dailyCalls, [`Bearer ${tokenA}`])
  assert.equal(result.claimedCount, 1)
  assert.equal(result.totalAdded, 125)
  assert.equal(result.accounts.find((account) => account.connectionId === connectionKey("codebuddy", conns[0])).checkedInToday, true)
  assert.equal(result.accounts.find((account) => account.connectionId === connectionKey("codebuddy", conns[1])).checkedInToday, true)
})

test("malformed resource and claim values are not defaulted into balances or successful claims", async () => {
  const access = token({ uid: "uid-a" })
  const connection = { id: "conn-a" }
  let claimCount = 0
  const integration = {
    get: async ({ integrationID }) => ({ data: { connections: integrationID === "codebuddy" ? [connection] : [] } }),
    connection: { active: async () => null, resolve: async () => ({ type: "oauth", access }) },
  }
  const fetcher = async (url) => {
    if (url.includes("checkin-activity-status")) return response({ code: 0, data: { active: true, today_checked_in: false } })
    if (url.includes("get-user-resource-summary")) {
      return response({ code: 0, data: { Packages: [{ PackageCode: "monthly", CycleRemainCapacity: "bad", CycleTotalCapacity: 100, CycleUsedCapacity: 0 }] } })
    }
    if (url.includes("daily-checkin")) {
      claimCount++
      return response({ code: 0, msg: "token=server-secret; internal stack trace", data: { streak_days: 1 } })
    }
    return response({ code: -1 }, 404)
  }
  const service = await createService(integration, fetcher, [{ integrationID: "codebuddy", connection }])
  const summary = await service.get({ refresh: true })
  assert.equal(summary.accounts[0].totalCredits, null)
  assert.equal(summary.accounts[0].monthlyGrant, null)
  const result = await service.checkinAll()
  assert.equal(claimCount, 1)
  assert.equal(result.claimedCount, 0)
  assert.equal(result.results[0].success, false)
  assert.equal(result.results[0].message, "Check-in failed")
  assert.equal(result.totalAdded, 0)
})

test("all API requests carry a finite abort timeout", async () => {
  const access = token({ uid: "uid-a" })
  const signals = []
  const integration = {
    get: async ({ integrationID }) => ({ data: { connections: integrationID === "codebuddy" ? [{ id: "conn-a" }] : [] } }),
    connection: { active: async () => null, resolve: async () => ({ type: "oauth", access }) },
  }
  const fetcher = async (url, options) => {
    signals.push(options.signal)
    if (url.includes("checkin-activity-status")) return response({ code: 0, data: { active: true, today_checked_in: true } })
    if (url.includes("get-user-resource-summary")) return response({ code: 0, data: { Packages: [] } })
    return response({ code: -1 })
  }
  const originalTimeout = AbortSignal.timeout
  let timeoutMs = 0
  AbortSignal.timeout = (milliseconds) => {
    timeoutMs = milliseconds
    return new AbortController().signal
  }
  try {
    const connection = { id: "conn-a" }
    const service = await createService(integration, fetcher, [{ integrationID: "codebuddy", connection }])
    await service.get({ refresh: true })
  } finally {
    AbortSignal.timeout = originalTimeout
  }
  assert.ok(signals.length > 0)
  assert.ok(signals.every((signal) => signal instanceof AbortSignal))
  assert.equal(timeoutMs, 8_000)
})
