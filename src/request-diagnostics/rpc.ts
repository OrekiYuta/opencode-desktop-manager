import { Rpc } from "@opencode/plugin/rpc"
import type { DiagnosticsSummaryResult } from "./types.js"

export const DiagnosticsRpc = Rpc.define({
  id: "request-diagnostics",
  events: {},
  methods: {
    listBySession: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          monitoring: { type: "string", enum: ["active", "partial", "unavailable"] },
          records: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                sessionID: { type: "string" },
                status: { type: "string", enum: ["pending", "success", "fail"] },
                startTime: { type: "number" },
                endTime: { type: ["number", "null"] },
                durationMs: { type: ["number", "null"] },
                model: {
                  type: "object",
                  properties: {
                    provider: { type: "string" },
                    id: { type: "string" },
                  },
                  required: ["provider", "id"],
                  additionalProperties: false,
                },
                agent: { type: ["string", "null"] },
                kind: { type: "string" },
                http: {
                  anyOf: [
                    { type: "null" },
                    {
                      type: "object",
                      properties: {
                        method: { type: ["string", "null"] },
                        url: { type: ["string", "null"] },
                        status: { type: ["number", "null"] },
                        statusText: { type: ["string", "null"] },
                        requestSize: { type: ["number", "null"] },
                      },
                    },
                  ],
                },
                error: {
                  anyOf: [
                    { type: "null" },
                    {
                      type: "object",
                      properties: {
                        type: { type: "string" },
                        message: { type: "string" },
                        status: { type: ["number", "null"] },
                        responseBody: { type: ["string", "null"] },
                        retryAfterMs: { type: ["number", "null"] },
                      },
                      required: ["type", "message"],
                    },
                  ],
                },
                attempt: { type: "number" },
                retryDecision: {
                  anyOf: [
                    { type: "null" },
                    {
                      type: "object",
                      properties: {
                        retry: { type: "boolean" },
                        delay: { type: ["number", "null"] },
                      },
                      required: ["retry"],
                    },
                  ],
                },
                attempts: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      attempt: { type: "number" },
                      status: { type: "string", enum: ["pending", "success", "fail"] },
                      startTime: { type: ["number", "null"] },
                      endTime: { type: ["number", "null"] },
                      durationMs: { type: ["number", "null"] },
                      http: {
                        anyOf: [
                          { type: "null" },
                          {
                            type: "object",
                            properties: {
                              method: { type: ["string", "null"] },
                              status: { type: ["number", "null"] },
                              statusText: { type: ["string", "null"] },
                              requestSize: { type: ["number", "null"] },
                            },
                          },
                        ],
                      },
                      error: {
                        anyOf: [
                          { type: "null" },
                          {
                            type: "object",
                            properties: {
                              type: { type: "string" },
                              message: { type: "string" },
                              status: { type: ["number", "null"] },
                              retryAfterMs: { type: ["number", "null"] },
                            },
                            required: ["type", "message"],
                          },
                        ],
                      },
                      retry: {
                        anyOf: [
                          { type: "null" },
                          {
                            type: "object",
                            properties: { delay: { type: ["number", "null"] } },
                          },
                        ],
                      },
                    },
                    required: ["attempt", "status"],
                  },
                },
              },
              required: ["id", "sessionID", "status", "startTime", "model", "kind", "attempt"],
            },
          },
          failedCount: { type: "number" },
          successCount: { type: "number" },
          totalCount: { type: "number" },
        },
        required: ["monitoring", "records", "failedCount", "successCount", "totalCount"],
      },
    },
    clearBySession: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          cleared: { type: "boolean" },
        },
        required: ["cleared"],
      },
    },
  },
})
