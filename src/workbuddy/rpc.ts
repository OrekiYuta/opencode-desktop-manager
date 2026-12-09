import { Rpc } from "@opencode/plugin/rpc"
export type { WorkBuddyAccount, WorkBuddyCheckinResult, WorkBuddyCreditSummary, WorkBuddySummaryResult } from "./types.js"

const creditSummarySchema = {
  type: "object",
  properties: {
    remaining: { type: ["number", "null"] },
    total: { type: ["number", "null"] },
    used: { type: ["number", "null"] },
    nextRefresh: { type: ["string", "null"] },
    earliestExpiry: { type: ["string", "null"] },
  },
  required: ["remaining", "total", "used", "nextRefresh", "earliestExpiry"],
  additionalProperties: false,
}

const accountSchema = {
  type: "object",
  properties: {
    providerId: { type: "string" },
    connectionId: { type: "string" },
    nick: { type: ["string", "null"] },
    phone: { type: ["string", "null"] },
    uid: { type: ["string", "null"] },
    domain: { type: "string" },
    modelsCount: { type: ["number", "null"] },
    sampleModel: { type: ["string", "null"] },
    totalCredits: { type: ["number", "null"] },
    overviewCredits: { anyOf: [creditSummarySchema, { type: "null" }] },
    baseCredits: { anyOf: [creditSummarySchema, { type: "null" }] },
    rewardCredits: { anyOf: [creditSummarySchema, { type: "null" }] },
    rewardCreditPackages: {
      anyOf: [
        {
          type: "object",
          properties: {
            valid: { anyOf: [rewardPackageArraySchema(), { type: "null" }] },
            expired: { anyOf: [rewardPackageArraySchema(), { type: "null" }] },
          },
          required: ["valid", "expired"],
          additionalProperties: false,
        },
        { type: "null" },
      ],
    },
    monthlyGrant: { type: ["number", "null"] },
    bonusRewards: { type: ["number", "null"] },
    recentUsed: { type: ["number", "null"] },
    earliestExpiry: { type: ["string", "null"] },
    streakDays: { type: ["number", "null"] },
    checkedInToday: { type: ["boolean", "null"] },
    isAmbassador: { type: ["boolean", "null"] },
  },
  required: [
    "providerId",
    "connectionId",
    "nick",
    "phone",
    "uid",
    "domain",
    "modelsCount",
    "sampleModel",
    "totalCredits",
    "overviewCredits",
    "baseCredits",
    "rewardCredits",
    "monthlyGrant",
    "bonusRewards",
    "recentUsed",
    "earliestExpiry",
    "streakDays",
    "checkedInToday",
  ],
  additionalProperties: false,
}

function rewardPackageArraySchema() {
  return {
    type: "array",
    items: {
      type: "object",
      properties: {
        remaining: { type: ["number", "null"] },
        used: { type: ["number", "null"] },
        expiresAt: { type: ["string", "null"] },
        source: { type: "string" },
      },
      required: ["remaining", "used", "expiresAt", "source"],
      additionalProperties: false,
    },
  }
}

const checkinResultSchema = {
  type: "object",
  properties: {
    providerId: { type: "string" },
    success: { type: "boolean" },
    creditAdded: { type: "number" },
    streakDays: { type: "number" },
    message: { type: ["string", "null"] },
  },
  required: ["providerId", "success", "creditAdded", "streakDays"],
  additionalProperties: false,
}

export const WorkBuddyRpc = Rpc.define({
  id: "workbuddy-usage",
  events: {},
  methods: {
    get: {
      input: {
        type: "object",
        properties: { refresh: { type: "boolean" } },
        required: ["refresh"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          accounts: {
            type: "array",
            items: accountSchema,
          },
          combinedBalanceText: { type: "string" },
          lastUpdated: { type: "number" },
          stale: { type: "boolean" },
        },
        required: ["accounts", "combinedBalanceText", "lastUpdated", "stale"],
        additionalProperties: false,
      },
    },
    checkinAll: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          results: {
            type: "array",
            items: checkinResultSchema,
          },
          claimedCount: { type: "number" },
          totalAdded: { type: "number" },
          accounts: {
            type: "array",
            items: accountSchema,
          },
          combinedBalanceText: { type: "string" },
        },
        required: ["results", "claimedCount", "totalAdded", "accounts", "combinedBalanceText"],
        additionalProperties: false,
      },
    },
  },
})
