/**
 * Reliable system clipboard writer for browser & Electron WebContents.
 * Uses the async Clipboard API when available and falls back to an offscreen
 * `<textarea>` + `document.execCommand("copy")` if the async API is missing
 * or rejected (for example in restricted or non-focused WebView contexts).
 */
export const copyViaExecCommand = (value: string): boolean => {
  if (typeof document === "undefined" || !document.body) return false
  const textarea = document.createElement("textarea")
  textarea.value = value
  textarea.setAttribute("readonly", "")
  textarea.style.position = "fixed"
  textarea.style.top = "-9999px"
  textarea.style.left = "-9999px"
  textarea.style.opacity = "0"
  textarea.style.pointerEvents = "none"
  const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
  document.body.appendChild(textarea)
  try {
    textarea.focus({ preventScroll: true })
    textarea.select()
    textarea.setSelectionRange(0, value.length)
    return typeof document.execCommand === "function" && document.execCommand("copy")
  } catch {
    return false
  } finally {
    textarea.remove()
    activeElement?.focus({ preventScroll: true })
  }
}

export const copyTextToClipboard = (value: string): Promise<boolean> => {
  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
    try {
      return navigator.clipboard.writeText(value).then(
        () => true,
        () => copyViaExecCommand(value)
      )
    } catch {
      return Promise.resolve(copyViaExecCommand(value))
    }
  }
  return Promise.resolve(copyViaExecCommand(value))
}
