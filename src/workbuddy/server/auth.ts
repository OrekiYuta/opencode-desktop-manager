import { Integration } from "@opencode/plugin"
import type { Credential } from "@opencode/plugin"
import type { WorkBuddyEnvironment } from "./types.js"

const INTEGRATION_ID = "codebuddy"
const METHOD_ID = "ioa"
const PLATFORM = "VSCode"
const AUTH_WINDOW_MS = 10 * 60 * 1000
const DEFAULT_TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1000

type OAuthDependencies = {
  fetch?: typeof fetch
  now?: () => number
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>
  authWindowMs?: number
  pollIntervalMs?: number
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    const timer = setTimeout(finish, milliseconds)
    signal.addEventListener("abort", finish, { once: true })
  })
}

function expiry(expiresIn: unknown, now: () => number): number {
  const seconds = typeof expiresIn === "number" ? expiresIn : Number(expiresIn)
  const lifetime = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_TOKEN_LIFETIME_MS
  return Math.floor(now() + lifetime)
}

function requireHttpsOrigin(serverUrl: string): string {
  const url = new URL(serverUrl)
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("WorkBuddy auth serverUrl must be an HTTPS origin")
  }
  return url.origin
}

async function responseJson(response: Response): Promise<any> {
  if (!response.ok) throw new Error(`WorkBuddy authentication request failed (HTTP ${response.status})`)
  try {
    return await response.json()
  } catch {
    throw new Error("WorkBuddy authentication returned an invalid response")
  }
}

/** IOA browser authorization and refresh for existing WorkBuddy accounts. */
export function createWorkBuddyOAuthRegistration(
  environment: WorkBuddyEnvironment = {
    serverUrl: "https://copilot.tencent.com",
    domain: "www.codebuddy.cn",
  },
  dependencies: OAuthDependencies = {},
) {
  const serverUrl = requireHttpsOrigin(environment.serverUrl)
  const request = dependencies.fetch ?? globalThis.fetch.bind(globalThis)
  const now = dependencies.now ?? Date.now
  const wait = dependencies.wait ?? delay
  const authWindowMs = dependencies.authWindowMs ?? AUTH_WINDOW_MS
  const pollIntervalMs = dependencies.pollIntervalMs ?? 3000

  return {
    integrationID: INTEGRATION_ID,
    method: {
      id: METHOD_ID,
      type: "oauth" as const,
      label: "WorkBuddy IOA (browser sign-in)",
    },
    label(credential: Credential.OAuth): string {
      let payload: any = {}
      try { payload = JSON.parse(Buffer.from(credential.access.split(".")[1], "base64url").toString("utf8")) ?? {} } catch {}
      const phone = payload.phone_number || payload.phone || payload.mobile
      const nick = payload.nickname || payload.name || payload.preferred_username
      const accountName = nick && phone ? `${nick} · ${phone}` : nick || phone
      return accountName ? `WorkBuddy (${accountName})` : "WorkBuddy"
    },
    async authorize() {
      const expiresAt = now() + authWindowMs
      const signal = AbortSignal.timeout(authWindowMs)
      const params = new URLSearchParams({ platform: PLATFORM, ioa: "1" })
      const stateResponse = await request(`${serverUrl}/v2/plugin/auth/state?${params}`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-No-Authorization": "true",
          "X-No-User-Id": "true",
          "X-No-Enterprise-Id": "true",
          "X-No-Department-Info": "true",
        },
        signal,
      })
      const stateBody = await responseJson(stateResponse)
      const state = stateBody?.code === 0 && typeof stateBody.data?.state === "string" ? stateBody.data.state : ""
      if (!state || state.length > 2048) throw new Error("WorkBuddy did not return a valid authorization state")

      const fallbackUrl = new URL("/login", serverUrl)
      fallbackUrl.search = new URLSearchParams({ platform: PLATFORM, state, ioa: "1" }).toString()
      const loginUrl = typeof stateBody.data.authUrl === "string" && stateBody.data.authUrl
        ? stateBody.data.authUrl
        : fallbackUrl.href
      let parsedLoginUrl: URL
      try {
        parsedLoginUrl = new URL(loginUrl)
      } catch {
        throw new Error("WorkBuddy returned an invalid authorization URL")
      }
      if (parsedLoginUrl.protocol !== "https:") throw new Error("WorkBuddy authorization URL must use HTTPS")

      return {
        url: loginUrl,
        instructions: "Complete WorkBuddy sign-in in your browser.",
        expiresAt,
        mode: "auto",
        callback: (async (): Promise<Credential.OAuth> => {
          while (now() < expiresAt && !signal.aborted) {
            await wait(pollIntervalMs, signal)
            if (signal.aborted || now() >= expiresAt) break
            try {
              const tokenUrl = new URL("/v2/plugin/auth/token", serverUrl)
              tokenUrl.searchParams.set("state", state)
              const tokenResponse = await request(tokenUrl.href, {
                method: "GET",
                headers: {
                  Accept: "application/json",
                  "X-No-Authorization": "true",
                  "X-No-User-Id": "true",
                  "X-No-Enterprise-Id": "true",
                  "X-No-Department-Info": "true",
                },
                signal,
              })
              if (!tokenResponse.ok) continue
              const tokenBody = await tokenResponse.json() as any
              const tokenData = tokenBody?.code === 0 ? tokenBody.data : undefined
              if (typeof tokenData?.accessToken !== "string" || !tokenData.accessToken) continue
              return {
                type: "oauth",
                methodID: Integration.MethodID.make(METHOD_ID),
                access: tokenData.accessToken,
                refresh: typeof tokenData.refreshToken === "string" ? tokenData.refreshToken : "",
                expires: expiry(tokenData.expiresIn, now),
              }
            } catch {
              if (signal.aborted) break
            }
          }
          throw new Error("WorkBuddy browser authorization timed out or failed")
        })(),
      }
    },
    async refresh(credential: Credential.OAuth): Promise<Credential.OAuth> {
      if (!credential.refresh) throw new Error("WorkBuddy refresh credential is missing")
      const response = await request(`${serverUrl}/v2/plugin/auth/token/refresh`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          // The refresh endpoint reads the refresh token from X-Refresh-Token;
          // Authorization: Bearer is reported as an empty refreshToken.
          "X-Refresh-Token": credential.refresh,
          "X-Auth-Refresh-Source": "plugin",
        },
        signal: AbortSignal.timeout(15_000),
      })
      const body = await responseJson(response)
      const tokenData = body?.code === 0 ? body.data : undefined
      if (typeof tokenData?.accessToken !== "string" || !tokenData.accessToken) {
        throw new Error("WorkBuddy token refresh failed; sign in again")
      }
      return {
        type: "oauth",
        methodID: credential.methodID,
        access: tokenData.accessToken,
        refresh: typeof tokenData.refreshToken === "string" && tokenData.refreshToken
          ? tokenData.refreshToken
          : credential.refresh,
        expires: expiry(tokenData.expiresIn, now),
      }
    },
  }
}

/** Register IOA auth under the original integration/method IDs so OpenCode can
 * continue resolving and refreshing existing WorkBuddy account connections. */
export async function setupWorkBuddyAuth(
  ctx: any,
  environment: WorkBuddyEnvironment = {
    serverUrl: "https://copilot.tencent.com",
    domain: "www.codebuddy.cn",
  },
) {
  // When the legacy package is still active, it already owns this registration.
  // Do not install a second handler for the same integration and method.
  try {
    const plugins = await ctx.plugin.list()
    if (plugins?.data?.some((plugin: any) => plugin?.id === "codebuddy-auth")) return async () => {}
  } catch {
    // Older host implementations may not expose plugin.list(); use the method
    // inventory check below in that case.
  }

  const auth = createWorkBuddyOAuthRegistration(environment)
  const registration = await ctx.integration.transform((editor: any) => {
    editor.update(INTEGRATION_ID, (current: any) => {
      current.name = "WorkBuddy"
    })
    const existing = editor.method.list(INTEGRATION_ID)
    if (existing.some((method: any) => method?.id === METHOD_ID && method?.type === "oauth")) return
    editor.method.update(auth)
  })
  return () => registration.dispose()
}
