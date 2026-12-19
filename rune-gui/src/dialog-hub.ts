export interface DialogHub {
  active(): string | null
  set(id: string | null): void
  /** Runs `cleanup` when another dialog takes over from `id` before its own close path runs. */
  onReplaced(id: string, cleanup: () => void): void
}

/**
 * Tracks the active dialog for the sidebar actions and window overlays.
 */
export function createDialogHub(ctx: WindowContext): DialogHub {
  const changed = ctx.CreateSignal()
  const cleanups = new Map<string, () => void>()
  let active: string | null = null
  return {
    active() {
      changed.Version()
      return active
    },
    set(id) {
      if (active === id) return
      const previous = active
      active = id
      changed.Fire()
      // The host replaces a plugin dialog without running its onDismiss, and window overlays have none.
      if (previous && id) cleanups.get(previous)?.()
    },
    onReplaced(id, cleanup) {
      cleanups.set(id, cleanup)
    },
  }
}
