export interface WindowPoint {
  x: number
  y: number
}

export interface WindowRectangle extends WindowPoint {
  width: number
  height: number
}

export interface DockableWindow {
  isDestroyed(): boolean
  isFullScreen(): boolean
  setFullScreen(value: boolean): void
  isMaximized(): boolean
  unmaximize(): void
  getBounds(): WindowRectangle
  setBounds(bounds: WindowRectangle, animate?: boolean): void
  once(event: "unmaximize" | "leave-full-screen", listener: () => void): unknown
}

/**
 * Bounds that place a window at `point` while keeping the size it had in `before`.
 *
 * A frameless window on a fractional-scale display takes a size a few pixels
 * larger than the one it is given, and reporting that larger size back turns
 * every move into another few pixels. `observed` is the size the window really
 * took, so the difference requests a size whose result is the starting one.
 */
export function dockedBounds(
  before: WindowRectangle,
  observed: WindowRectangle,
  point: WindowPoint,
): WindowRectangle {
  return {
    x: point.x,
    y: point.y,
    width: before.width - (observed.width - before.width),
    height: before.height - (observed.height - before.height),
  }
}

/** Resolves once the window reports the event, or after a short fallback delay. */
function settled(window: DockableWindow, event: "unmaximize" | "leave-full-screen") {
  return new Promise<void>((resolve) => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (done) return
      done = true
      if (timer !== undefined) clearTimeout(timer)
      resolve()
    }
    timer = setTimeout(finish, 500)
    window.once(event, finish)
  })
}

/**
 * Moves a window to a display corner without resizing it.
 *
 * The size travels with the position because `setPosition` reads the current
 * size back and writes it again, which grows a frameless window by a couple of
 * pixels per click at 150% scaling. Writing the size explicitly makes the move
 * repeatable: a second call puts the window back at the size it started with.
 */
export async function dockWindowTopLeft(window: DockableWindow, point: WindowPoint) {
  if (window.isDestroyed()) throw new Error("The requesting window is unavailable")

  if (window.isFullScreen()) {
    window.setFullScreen(false)
    await settled(window, "leave-full-screen")
  }
  if (window.isMaximized()) {
    window.unmaximize()
    await settled(window, "unmaximize")
  }

  const before = window.getBounds()
  window.setBounds({ x: point.x, y: point.y, width: before.width, height: before.height }, false)
  const observed = window.getBounds()
  if (observed.width !== before.width || observed.height !== before.height) {
    window.setBounds(dockedBounds(before, observed, point), false)
  }
}
