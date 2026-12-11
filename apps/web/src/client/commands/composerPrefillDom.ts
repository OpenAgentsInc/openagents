export const isTextInputControl = (
  el: HTMLElement
): el is HTMLTextAreaElement | HTMLInputElement =>
  typeof (el as HTMLTextAreaElement).setSelectionRange === "function" &&
  typeof (el as HTMLTextAreaElement).value === "string"

export const placeComposerCaretAtEnd = (el: HTMLElement | null): void => {
  if (!el) return
  if (isTextInputControl(el)) {
    const end = el.value.length
    el.setSelectionRange(end, end)
    return
  }
  if (typeof document === "undefined" || typeof window === "undefined" || !el.isConnected) return
  const sel = window.getSelection()
  if (!sel || typeof document.createRange !== "function") return
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

export const applyComposerDomPrefill = (
  el: HTMLElement | null,
  text: string,
  append: boolean,
  handled: boolean
): void => {
  if (!el) return
  el.focus()
  if (isTextInputControl(el)) {
    if (!handled) {
      const nextValue =
        append && el.value.trim().length > 0
          ? `${el.value.replace(/\s+$/, "")} ${text.trim()}`
          : text
      el.value = nextValue
      el.dispatchEvent(new Event("input", { bubbles: true }))
    }
    placeComposerCaretAtEnd(el)
    return
  }
  if (!handled && el.isContentEditable) {
    const current = el.textContent ?? ""
    const nextValue =
      append && current.trim().length > 0
        ? `${current.replace(/\s+$/, "")} ${text.trim()}`
        : text
    el.textContent = nextValue
    el.dispatchEvent(new Event("input", { bubbles: true }))
  }
  placeComposerCaretAtEnd(el)
}
