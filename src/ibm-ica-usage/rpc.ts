import { Rpc } from "@opencode/plugin/rpc"

export type IcaUsageMode = "cached" | "open" | "refresh"
export type IcaUsageStatus =
  | "ok" | "no_data" | "not_connected" | "unauthorized" | "forbidden" | "rate_limited"
  | "server_error" | "network_error" | "invalid_response" | "no_probe_model"
export type IcaObservedVia = "request" | "probe"
export type IcaWeekBasis = "carried" | "reset" | "unknown"
export type IcaNotice = "probe_model_billed"

export interface IcaWeek {
  /** Unix milliseconds of the current week's estimated start (Monday 00:00 UTC). */
  start: number
  /** Unix milliseconds of the next estimated weekly reset. */
  nextReset: number
  /** Credits spent this week; null until a baseline for the week is known. */
  used: number | null
  /** Unix milliseconds of the observation the baseline came from. */
  baselineAt: number | null
  basis: IcaWeekBasis
}

export interface IcaProviderUsage {
  providerID: string
  name: string
  label: string
  instance: string
  host: string
  status: IcaUsageStatus
  /** Server-side cumulative spend of the key (credits). */
  keySpend: number | null
  observedAt: number | null
  observedVia: IcaObservedVia | null
  week: IcaWeek
  weeklyLimit: number | null
  freeModels: string[]
  stale: boolean
  /** Unix milliseconds when another probe may be attempted. */
  retryAfter: number | null
  notice: IcaNotice | null
}

export interface IcaUsageResult {
  providers: IcaProviderUsage[]
  fetchedAt: number
}

const nullableNumber = { type: ["number", "null"] }

export const IcaUsageRpc = Rpc.define({
  id: "ibm-ica-usage",
  events: {},
  methods: {
    get: {
      input: {
        type: "object",
        properties: { mode: { type: "string", enum: ["cached", "open", "refresh"] } },
        required: ["mode"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          providers: {
            type: "array",
            items: {
              type: "object",
              properties: {
                providerID: { type: "string" },
                name: { type: "string" },
                label: { type: "string" },
                instance: { type: "string" },
                host: { type: "string" },
                status: {
                  type: "string",
                  enum: ["ok", "no_data", "not_connected", "unauthorized", "forbidden", "rate_limited", "server_error", "network_error", "invalid_response", "no_probe_model"],
                },
                keySpend: nullableNumber,
                observedAt: nullableNumber,
                observedVia: { anyOf: [{ type: "null" }, { type: "string", enum: ["request", "probe"] }] },
                week: {
                  type: "object",
                  properties: {
                    start: { type: "number" },
                    nextReset: { type: "number" },
                    used: nullableNumber,
                    baselineAt: nullableNumber,
                    basis: { type: "string", enum: ["carried", "reset", "unknown"] },
                  },
                  required: ["start", "nextReset", "used", "baselineAt", "basis"],
                  additionalProperties: false,
                },
                weeklyLimit: nullableNumber,
                freeModels: { type: "array", items: { type: "string" } },
                stale: { type: "boolean" },
                retryAfter: nullableNumber,
                notice: { anyOf: [{ type: "null" }, { type: "string", enum: ["probe_model_billed"] }] },
              },
              required: ["providerID", "name", "label", "instance", "host", "status", "keySpend", "observedAt", "observedVia", "week", "weeklyLimit", "freeModels", "stale", "retryAfter", "notice"],
              additionalProperties: false,
            },
          },
          fetchedAt: { type: "number" },
        },
        required: ["providers", "fetchedAt"],
        additionalProperties: false,
      },
    },
  },
})
