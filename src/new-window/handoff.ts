/** How long a new-window handoff stays valid while the new window boots. */
export const NEW_WINDOW_REQUEST_TTL = 60_000

/** A session one window asks the next window to open. */
export interface NewWindowRequest {
  /** Distinguishes requests so a window handles each handoff once. */
  readonly token: string
  /** The `ServerRef.id` that owns the session. */
  readonly server: string
  /** The session's id on that server. */
  readonly session: string
  /** When the requesting window wrote the handoff. */
  readonly createdAt: number
}

export function createNewWindowRequest(
  target: { server: string; session: string },
  now = Date.now(),
  token = `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
): NewWindowRequest {
  return { token, server: target.server, session: target.session, createdAt: now }
}

/**
 * A window only takes a handoff written before it booted, so the window that
 * asked for the new window and every other existing window ignore it. The
 * request also expires, so a failed launch never opens a session later.
 */
export function shouldOpenInNewWindow(
  request: NewWindowRequest | undefined,
  bootedAt: number,
  now = Date.now(),
): request is NewWindowRequest {
  if (!request) return false
  const age = now - request.createdAt
  return request.createdAt < bootedAt && age >= 0 && age <= NEW_WINDOW_REQUEST_TTL
}
