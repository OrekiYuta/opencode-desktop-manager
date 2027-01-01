import test from "node:test"
import assert from "node:assert/strict"
import { createWorkBuddyOAuthRegistration, setupWorkBuddyAuth } from "../../../src/workbuddy/server/auth.ts"

const origin = "https://codebuddy.invalid"
const json = (body, status = 200) => Response.json(body, { status })

test("WorkBuddy OAuth preserves the saved integration and IOA method IDs", async () => {
  const calls = []
  const registration = createWorkBuddyOAuthRegistration({ serverUrl: origin, domain: "codebuddy.invalid" }, {
    fetch: async (url, init) => {
      calls.push({ url: String(url), method: init.method, authorization: new Headers(init.headers).get("authorization") })
      if (String(url).includes("/auth/state?")) return json({ code: 0, data: { state: "mock-state", authUrl: "https://login.invalid/authorize" } })
      return json({ code: 0, data: { accessToken: "mock-access", refreshToken: "mock-refresh", expiresIn: 3600 } })
    },
    wait: async () => {},
    authWindowMs: 5_000,
    pollIntervalMs: 1,
  })

  assert.equal(registration.integrationID, "codebuddy")
  assert.equal(registration.method.label, "WorkBuddy IOA (browser sign-in)")
  assert.deepEqual(registration.method, { id: "ioa", type: "oauth", label: "WorkBuddy IOA (browser sign-in)" })
  const authorization = await registration.authorize({})
  assert.equal(authorization.mode, "auto")
  assert.equal(authorization.url, "https://login.invalid/authorize")
  const credential = await authorization.callback
  assert.equal(credential.type, "oauth")
  assert.equal(credential.methodID, "ioa")
  assert.equal(credential.access, "mock-access")
  assert.equal(credential.refresh, "mock-refresh")
  assert.equal(calls[0].method, "POST")
  assert.equal(calls[1].method, "GET")
  assert.equal(calls[0].authorization, null)
  assert.ok(calls[1].url.startsWith(`${origin}/v2/plugin/auth/token?state=`))
})

test("refresh rotates tokens while retaining the legacy refresh token when omitted", async () => {
  const responses = [
    json({ code: 0, data: { accessToken: "mock-rotated-access", expiresIn: 1800 } }),
    json({ code: 0, data: { accessToken: "mock-next-access", refreshToken: "mock-next-refresh", expiresIn: 900 } }),
  ]
  const calls = []
  const registration = createWorkBuddyOAuthRegistration({ serverUrl: origin, domain: "codebuddy.invalid" }, {
    fetch: async (url, init) => {
      const headers = new Headers(init.headers)
      calls.push({
        url: String(url),
        authorization: headers.get("authorization"),
        refreshToken: headers.get("x-refresh-token"),
        refreshSource: headers.get("x-auth-refresh-source"),
      })
      return responses.shift()
    },
  })
  const original = { type: "oauth", methodID: "ioa", access: "mock-old-access", refresh: "mock-old-refresh", expires: 1 }
  const first = await registration.refresh(original)
  assert.deepEqual(first, {
    type: "oauth", methodID: "ioa", access: "mock-rotated-access", refresh: "mock-old-refresh", expires: first.expires,
  })
  const second = await registration.refresh(first)
  assert.equal(second.access, "mock-next-access")
  assert.equal(second.refresh, "mock-next-refresh")
  assert.ok(calls.every((call) => call.url === `${origin}/v2/plugin/auth/token/refresh`))
  assert.ok(calls.every((call) => call.authorization === null))
  assert.ok(calls.every((call) => call.refreshToken === "mock-old-refresh"))
  assert.ok(calls.every((call) => call.refreshSource === "plugin"))
})

test("existing legacy plugin or IOA registration prevents duplicate auth registration", async () => {
  let transforms = 0
  const legacyPlugin = {
    plugin: { list: async () => ({ data: [{ id: "codebuddy-auth" }] }) },
    integration: { transform: async () => { transforms++; return { dispose: async () => {} } } },
  }
  const disposeLegacy = await setupWorkBuddyAuth(legacyPlugin)
  assert.equal(transforms, 0)
  await disposeLegacy()

  let updates = 0
  let integrationRenamed = false
  const alreadyRegistered = {
    plugin: { list: async () => ({ data: [] }) },
    integration: {
      transform: async (callback) => {
        callback({ method: {
          list: (id) => id === "codebuddy" ? [{ id: "ioa", type: "oauth" }] : [],
          update: () => { updates++ },
        },
        get: (id) => id === "codebuddy" ? { id, name: "CodeBuddy" } : undefined,
        update: (id, callback) => {
          const current = { id, name: "CodeBuddy" }
          callback(current)
          integrationRenamed ||= current.name === "WorkBuddy"
        } })
        return { dispose: async () => {} }
      },
    },
  }
  const disposeExisting = await setupWorkBuddyAuth(alreadyRegistered)
  assert.equal(updates, 0)
  assert.equal(integrationRenamed, true)
  await disposeExisting()
})

test("invalid origin and failed refresh produce generic errors without response bodies", async () => {
  assert.throws(() => createWorkBuddyOAuthRegistration({ serverUrl: "http://codebuddy.invalid", domain: "invalid" }), /HTTPS origin/)
  const registration = createWorkBuddyOAuthRegistration({ serverUrl: origin, domain: "codebuddy.invalid" }, {
    fetch: async () => json({ code: 1, data: { accessToken: "do-not-echo-this" } }),
  })
  await assert.rejects(registration.refresh({ type: "oauth", methodID: "ioa", access: "", refresh: "mock-refresh", expires: 1 }),
    (error) => error.message === "WorkBuddy token refresh failed; sign in again" && !error.message.includes("do-not-echo-this"))
})
