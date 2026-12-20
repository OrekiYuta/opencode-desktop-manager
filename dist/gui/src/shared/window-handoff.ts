export const HANDOFF_TTL = 60_000

export interface WindowHandoff {
  token: string
  server: string
  sessionId: string
  requestedAt: number
  /** Main windows open when the request was made. */
  windowCount: number
}

/**
 * Only a window started after the request, while more windows are open than at that moment, takes
 * it. The requesting window and older windows never do, and an expired request opens nothing.
 */
export function canReceiveHandoff(request: WindowHandoff, windowStartedAt: number, windowCount: number, now: number): boolean {
  const age = now - request.requestedAt
  return request.requestedAt < windowStartedAt && windowStartedAt <= now && age >= 0 && age < HANDOFF_TTL &&
    windowCount > request.windowCount
}
