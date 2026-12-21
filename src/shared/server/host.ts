/** Narrow views of host services, so server modules can be tested with plain fakes. */

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** A stored integration credential, as returned by `ctx.integration.connection.resolve`. */
export interface CredentialLike {
  readonly type?: unknown
  readonly key?: unknown
  readonly refresh?: unknown
  readonly access?: unknown
  readonly metadata?: unknown
}

export interface IntegrationLike<Connection = unknown> {
  readonly connection: {
    readonly active: (integrationID: string) => Promise<Connection | undefined>
    readonly resolve: (connection: Connection) => Promise<CredentialLike | undefined>
  }
}
