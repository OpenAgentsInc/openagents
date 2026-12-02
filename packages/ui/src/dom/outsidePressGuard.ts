/**
 * Electron/browser window-refocus outside-press suppression guard.
 *
 * When a user clicks back into an unfocused Electron or browser window, macOS/Chromium
 * delivers `window.focus` followed within milliseconds by `pointerdown` / `mousedown`.
 * Without this guard, open Popovers, Menus, Dialogs, and ModelPickers treat the
 * refocus click as an "outside press" and dismiss immediately.
 */

const DEFAULT_REFOCUS_SUPPRESSION_MS = 180

let lastWindowFocusAtMs = -Infinity
let windowCurrentlyFocused = true
let guardInstalled = false

export function markWindowBlurred(): void {
  windowCurrentlyFocused = false
}

export function markWindowFocused(nowMs = Date.now()): void {
  if (!windowCurrentlyFocused) {
    lastWindowFocusAtMs = nowMs
  }
  windowCurrentlyFocused = true
}

export function resetWindowRefocusGuardForTests(): void {
  lastWindowFocusAtMs = -Infinity
  windowCurrentlyFocused = true
}

export function shouldSuppressOutsidePressOnWindowRefocus(
  nowMs = Date.now(),
  suppressionWindowMs = DEFAULT_REFOCUS_SUPPRESSION_MS
): boolean {
  if (!windowCurrentlyFocused) return true
  return nowMs - lastWindowFocusAtMs < suppressionWindowMs
}

export function installWindowRefocusGuard(): () => void {
  if (typeof window === "undefined" || guardInstalled) {
    return () => {}
  }
  guardInstalled = true
  windowCurrentlyFocused = typeof document === "undefined" ? true : document.hasFocus()

  const onBlur = () => markWindowBlurred()
  const onFocus = () => markWindowFocused()
  window.addEventListener("blur", onBlur)
  window.addEventListener("focus", onFocus)

  return () => {
    window.removeEventListener("blur", onBlur)
    window.removeEventListener("focus", onFocus)
    guardInstalled = false
  }
}
