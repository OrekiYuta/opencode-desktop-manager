import { Rpc } from "@opencode/plugin/rpc"
export type { ProviderProxyConfig, ProviderProxyState, ProviderProxyTestResult } from "./types.js"

const testResult = {
  type: "object",
  properties: { ok: { type: "boolean" }, at: { type: "number" }, message: { type: "string" } },
  required: ["ok", "at", "message"], additionalProperties: false,
} as const

const state = {
  type: "object",
  properties: {
    recoveryRequired: { type: "boolean" },
    providersUnavailable: { type: "boolean" },
    proxyUrl: { type: "string" },
    selectedProviders: { type: "array", items: { type: "string" } },
    providers: { type: "array", items: {
      type: "object", properties: { id: { type: "string" }, name: { type: "string" }, available: { type: "boolean" } },
      required: ["id", "name", "available"], additionalProperties: false,
    } },
    testing: { type: "boolean" },
    lastTest: { anyOf: [testResult, { type: "null" }] },
  },
  required: ["recoveryRequired", "providersUnavailable", "proxyUrl", "selectedProviders", "providers", "testing", "lastTest"], additionalProperties: false,
} as const

export const ProviderProxyRpc = Rpc.define({
  id: "provider-proxy", events: {}, methods: {
    getState: { input: { type: "object", properties: {}, additionalProperties: false }, output: state },
    configure: { input: {
      type: "object", properties: { proxyUrl: { type: "string" }, selectedProviders: { type: "array", items: { type: "string" } } },
      required: ["proxyUrl", "selectedProviders"], additionalProperties: false,
    }, output: state },
    reset: { input: {
      type: "object", properties: { confirm: { const: true } }, required: ["confirm"], additionalProperties: false,
    }, output: state },
    testConnection: { input: {
      type: "object", properties: { providerID: { type: "string" } }, required: ["providerID"], additionalProperties: false,
    }, output: testResult },
  },
})
