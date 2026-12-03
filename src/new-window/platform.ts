/** macOS has a native menu; other platforms handle the shortcut in the window. */
export async function openNewWindowForPlatform(
  os: string | undefined,
  openNative: () => Promise<void>,
  pressShortcut: () => void,
) {
  if (os === "macos") {
    await openNative()
    return
  }
  pressShortcut()
}
