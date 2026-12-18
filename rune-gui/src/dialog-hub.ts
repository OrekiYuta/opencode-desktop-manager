export interface DialogHub {
  active(): string | null
  set(id: string | null): void
  readonly changed: ScriptSignal<any[]>
}

/**
 * Tracks which of the plugin's dialogs is open so every titlebar item can show the right
 * pressed state. Opening one dialog closes the others, so the hub replaces the active id.
 */
export function createDialogHub(ctx: WindowContext): DialogHub {
  const changed = ctx.CreateSignal()
  let active: string | null = null
  return {
    active: () => active,
    set(id) {
      if (active === id) return
      active = id
      changed.Fire()
    },
    changed,
  }
}
