import * as http from "node:http"
import * as https from "node:https"
import * as tls from "node:tls"
import { randomBytes } from "node:crypto"
import type { Socket } from "node:net"

const TIMEOUT = 15_000
const INTERNAL_HEADERS = ["x-provider-proxy-token", "x-provider-proxy-provider", "x-provider-proxy-target"]

export function parseProxyUrl(value: string): URL {
  let url: URL
  try { url = new URL(value) } catch { throw new Error("Invalid proxy URL") }
  if (url.protocol !== "http:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Proxy URL must be an HTTP origin without credentials, path, query or fragment")
  }
  return url
}

export function parseTarget(value: string): URL {
  let url: URL
  try { url = new URL(value) } catch { throw new Error("Provider base URL is unavailable") }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || /%(?:2f|5c|2e)/i.test(url.pathname)) {
    throw new Error("Provider base URL must be HTTPS without credentials, query or fragment")
  }
  return url
}

export type TunnelStage = "proxy" | "connect" | "tls" | "timeout" | "aborted"

export class TunnelError extends Error {
  readonly stage: TunnelStage
  readonly status?: number
  constructor(message: string, stage: TunnelStage, status?: number) {
    super(message)
    this.stage = stage
    this.status = status
  }
}

// Only HTTP CONNECT is supported; no direct connection or automatic redirect fallback.
export function connectTunnel(proxy: URL, target: URL, timeout = TIMEOUT, signal?: AbortSignal): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const port = target.port || "443"
    const authority = `${target.hostname.includes(":") && !target.hostname.startsWith("[") ? `[${target.hostname}]` : target.hostname}:${port}`
    let settled = false
    let socket: Socket | tls.TLSSocket | undefined
    const timer = setTimeout(() => fail(new TunnelError("timeout", "timeout")), timeout)
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
      request.destroy()
      socket?.destroy()
      reject(error)
    }
    const request = http.request({ hostname: proxy.hostname, port: proxy.port || 80, method: "CONNECT", path: authority, headers: { host: authority }, agent: false })
    const abort = () => fail(new TunnelError("aborted", "aborted"))
    const proxyFailed = () => fail(new TunnelError("proxy unreachable", "proxy"))
    const tlsFailed = () => fail(new TunnelError("TLS failed", "tls"))
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted) { abort(); return }
    request.once("error", proxyFailed)
    request.once("connect", (response, raw, head) => {
      socket = raw
      if (response.statusCode !== 200 || head.length) return fail(new TunnelError("CONNECT rejected", "connect", response.statusCode))
      const secure = tls.connect({ socket: raw, servername: target.hostname.replace(/^\[|\]$/g, "") })
      socket = secure
      secure.once("error", tlsFailed)
      secure.once("secureConnect", () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
        secure.removeListener("error", tlsFailed)
        resolve(secure)
      })
    })
    request.end()
  })
}

type Route = { providerID: string; target: URL; token: string; created: number }

export class ProviderProxyRelay {
  private server = http.createServer((req, res) => void this.handle(req, res))
  private routes = new Map<string, Route>()
  private sockets = new Set<Socket>()
  private port = 0
  private proxy: () => URL
  private selected: (id: string) => boolean

  constructor(proxy: () => URL, selected: (id: string) => boolean) {
    this.proxy = proxy
    this.selected = selected
    this.server.on("connection", (socket) => { this.sockets.add(socket); socket.once("close", () => this.sockets.delete(socket)) })
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject)
      this.server.listen(0, "127.0.0.1", () => { this.server.removeListener("error", reject); resolve() })
    })
    const address = this.server.address()
    if (!address || typeof address === "string") throw new Error("Relay failed to start")
    this.port = address.port
  }

  register(providerID: string, value: string): { baseURL: string; headers: Record<string, string> } {
    const target = parseTarget(value)
    const id = randomBytes(24).toString("base64url")
    const token = randomBytes(32).toString("base64url")
    // Bound lifetime and memory; an expired route fails closed.
    for (const [key, route] of this.routes) if (Date.now() - route.created > 60 * 60_000) this.routes.delete(key)
    while (this.routes.size >= 4096) this.routes.delete(this.routes.keys().next().value!)
    this.routes.set(id, { providerID, target, token, created: Date.now() })
    return {
      baseURL: `http://127.0.0.1:${this.port}/r/${id}${target.pathname}`,
      headers: { "x-provider-proxy-token": token, "x-provider-proxy-provider": providerID, "x-provider-proxy-target": Buffer.from(target.origin + target.pathname).toString("base64url") },
    }
  }

  blockedURL(): string {
    return `http://127.0.0.1:${this.port}/blocked`
  }

  async close(): Promise<void> {
    this.routes.clear()
    for (const socket of this.sockets) socket.destroy()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const fail = (status: number) => { if (!res.headersSent) res.writeHead(status); res.end() }
    if (req.headers.host !== `127.0.0.1:${this.port}` || !req.url?.startsWith("/r/")) return fail(403)
    const match = /^\/r\/([A-Za-z0-9_-]+)(\/[^?]*)(\?.*)?$/.exec(req.url)
    if (!match || /%(?:25|2f|5c|2e|3f|23)/i.test(match[2]) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(match[2]) || match[2].includes("\\")) return fail(403)
    const route = this.routes.get(match[1])
    if (!route || Date.now() - route.created > 60 * 60_000 || !this.selected(route.providerID) ||
        req.headers[INTERNAL_HEADERS[0]] !== route.token || req.headers[INTERNAL_HEADERS[1]] !== route.providerID ||
        req.headers[INTERNAL_HEADERS[2]] !== Buffer.from(route.target.origin + route.target.pathname).toString("base64url")) return fail(403)
    const base = route.target.pathname.replace(/\/$/, "")
    if (base && match[2] !== base && !match[2].startsWith(base + "/")) return fail(403)
    let secure: tls.TLSSocket
    const abort = new AbortController()
    const cancel = () => abort.abort()
    req.once("aborted", cancel)
    res.once("close", cancel)
    try { secure = await connectTunnel(this.proxy(), route.target, TIMEOUT, abort.signal) } catch (error) {
      if (res.destroyed) return
      return fail(error instanceof Error && error.message === "timeout" ? 504 : 502)
    } finally {
      req.removeListener("aborted", cancel)
      res.removeListener("close", cancel)
    }
    if (req.destroyed || res.destroyed) { secure.destroy(); return }
    const headers = { ...req.headers }
    for (const name of [...INTERNAL_HEADERS, "host", "proxy-authorization", "proxy-connection", "connection", "transfer-encoding"]) delete headers[name]
    headers.host = route.target.host
    const agent = new https.Agent({ keepAlive: false })
    agent.createConnection = () => secure
    const upstream = https.request({ hostname: route.target.hostname, port: route.target.port || 443, method: req.method, path: match[2] + (match[3] || ""), headers, agent }, (response) => {
      const responseHeaders = { ...response.headers }
      // Do not allow the caller's HTTP client to automatically follow a redirect.
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400) delete responseHeaders.location
      delete responseHeaders.connection
      res.writeHead(response.statusCode || 502, responseHeaders)
      response.pipe(res)
      response.once("error", () => res.destroy())
    })
    upstream.once("error", () => { agent.destroy(); if (!res.destroyed) fail(502) })
    req.once("aborted", () => upstream.destroy())
    res.once("close", () => { if (!res.writableFinished) upstream.destroy(); agent.destroy() })
    req.pipe(upstream)
  }
}
