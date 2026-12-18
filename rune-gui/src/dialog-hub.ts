export interface DialogHub {
  active(): string | null
  set(id: string | null): void
}

/**
 * Tracks the active dialog for the sidebar actions and window overlays.
 */
export function createDialogHub(ctx: WindowContext): DialogHub {
  const changed = ctx.CreateSignal()
  let active: string | null = null
  return {
    active() {
      changed.Version()
      return active
    },
    set(id) {
      if (active === id) return
      active = id
      changed.Fire()
    },
  }
}
