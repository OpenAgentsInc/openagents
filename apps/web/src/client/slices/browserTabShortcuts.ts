/**
 * Guards native browser tab-switching shortcuts so web browser tabs never
 * intercept Cmd+1..9, Cmd+Option+Left/Right, Cmd+Shift+[/]/T, or Ctrl+Tab.
 * In Electron Desktop (where `window.openagentsDesktop` is defined), desktop
 * thread shortcuts remain enabled.
 */
export const isBrowserReservedTabShortcut = (ev: {
  readonly key: string
  readonly meta: boolean
  readonly ctrl: boolean
  readonly alt: boolean
  readonly shift: boolean
}): boolean => {
  if (
    typeof window !== "undefined" &&
    typeof (window as unknown as { readonly openagentsDesktop?: unknown }).openagentsDesktop !==
      "undefined"
  ) {
    return false
  }
  const { key, meta, ctrl, alt, shift } = ev
  const lower = key.toLowerCase()
  if (meta && !ctrl && !alt && !shift && /^[1-9]$/.test(key)) return true
  if (meta && alt && !ctrl && !shift && (key === "ArrowLeft" || key === "ArrowRight")) return true
  if (
    meta &&
    shift &&
    !ctrl &&
    !alt &&
    (key === "[" || key === "]" || key === "{" || key === "}" || lower === "t")
  ) {
    return true
  }
  if (ctrl && !meta && !alt && key === "Tab") return true
  return false
}
