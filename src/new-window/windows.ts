/** Windows and Linux share the desktop app's in-window File menu. */
export function pressNewWindowShortcut() {
  document.dispatchEvent(new KeyboardEvent("keydown", {
    key: "n",
    code: "KeyN",
    shiftKey: true,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  }))
}
