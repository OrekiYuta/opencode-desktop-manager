import test from "node:test"
import assert from "node:assert/strict"
import { providerEndpoints } from "../../../src/provider-proxy/server/endpoint.ts"

const providers = [
  { id: "google" },
  { id: "custom", settings: { baseURL: "https://custom.example/v1" } },
  { id: "broken", settings: { baseURL: "http://insecure.example/v1" } },
]
const models = [
  { id: "gemini", name: "Gemini", providerID: "google", enabled: true },
  { id: "custom-model", name: "Custom", providerID: "custom", enabled: true, settings: { baseURL: "https://model.example/api" } },
  { id: "disabled", name: "Disabled", providerID: "google", enabled: false, settings: { baseURL: "https://disabled.example" } },
  { id: "unknown", name: "Unknown", providerID: "broken", enabled: true },
]

test("provider connection test can resolve the built-in Google endpoint before a chat request", () => {
  assert.deepEqual(providerEndpoints("google", providers, models), ["https://generativelanguage.googleapis.com/v1beta"])
})

test("explicit model endpoint overrides provider endpoint and invalid or disabled endpoints are ignored", () => {
  assert.deepEqual(providerEndpoints("custom", providers, models), ["https://model.example/api"])
  assert.deepEqual(providerEndpoints("broken", providers, models), [])
})

test("unknown providers without an explicit HTTPS endpoint are reported as unresolved", () => {
  assert.deepEqual(providerEndpoints("missing", providers, models), [])
})

test("unsafe overrides and unresolved models never fall back or report partial success", () => {
  assert.deepEqual(providerEndpoints("google", providers, [{ id: "bad", name: "Bad", providerID: "google", settings: { baseURL: "http://unsafe.example" } }]), [])
  assert.deepEqual(providerEndpoints("custom", [{ id: "custom" }], [
    { id: "one", name: "One", providerID: "custom", settings: { baseURL: "https://example.test" } },
    { id: "two", name: "Two", providerID: "custom" },
  ]), [])
})
