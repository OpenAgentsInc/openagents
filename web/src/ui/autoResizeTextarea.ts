import { Mount } from "@effect/ui"
import { Effect, Stream } from "effect"

/**
 * Compute a lightweight deterministic signature for a textarea's controlled value.
 * Attaching this as `data-autosize-sig` lets `AttachAutoResizeTextarea` detect
 * programmatic value changes (submit clear, accept ghost suggestion, mention insert,
 * thread switch, voice dictation, stash restore) without copying the full string
 * into the DOM attribute.
 */
export const autosizeValueSignature = (value: string): string => {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${value.length}:${(hash >>> 0).toString(36)}`
}

const resolveLineHeightPx = (style: CSSStyleDeclaration): number => {
  const parsed = Number.parseFloat(style.lineHeight)
  if (Number.isFinite(parsed) && parsed > 0) return parsed
  const fontSize = Number.parseFloat(style.fontSize)
  return (Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 16) * 1.45
}

const parsePositiveIntAttr = (el: HTMLElement, name: string): number => {
  const raw = el.getAttribute(name)
  if (!raw) return 0
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

/**
 * Synchronously measure and resize a textarea to fit its wrapped content
 * (both explicit newlines and soft-wrapped lines) between its min and max bounds.
 *
 * Safe across iOS Safari, Android Chrome, desktop Safari/Chrome/Firefox, SSR,
 * hidden containers, and jsdom (no-ops when layout dimensions are unavailable).
 */
export const syncTextareaHeight = (el: HTMLTextAreaElement): void => {
  if (typeof window === "undefined" || !el.isConnected) return

  // Skip measurement when element is hidden (`display: none`) or in non-layout envs (jsdom).
  if (el.clientWidth === 0 && el.scrollHeight === 0) {
    return
  }

  const style = window.getComputedStyle(el)
  const borderBox = style.boxSizing === "border-box"
  const borderY =
    (Number.parseFloat(style.borderTopWidth) || 0) +
    (Number.parseFloat(style.borderBottomWidth) || 0)
  const paddingY =
    (Number.parseFloat(style.paddingTop) || 0) +
    (Number.parseFloat(style.paddingBottom) || 0)
  const lineHeight = resolveLineHeightPx(style)

  const cssMinHeight = Number.parseFloat(style.minHeight) || 0
  const minRows = parsePositiveIntAttr(el, "data-autosize-min-rows")
  const minRowsFloor =
    minRows > 0 ? minRows * lineHeight + paddingY + (borderBox ? borderY : 0) : 0
  const minHeight = Math.max(cssMinHeight, minRowsFloor)

  const cssMaxHeight = Number.parseFloat(style.maxHeight)
  const maxRows = parsePositiveIntAttr(el, "data-autosize-max-rows")
  const maxHeight =
    Number.isFinite(cssMaxHeight) && cssMaxHeight > 0
      ? cssMaxHeight
      : maxRows > 0
        ? maxRows * lineHeight + paddingY + (borderBox ? borderY : 0)
        : Number.POSITIVE_INFINITY

  const prevScrollTop = el.scrollTop

  // Temporarily hide scrollbar and collapse height so scrollHeight reflects true
  // content height when shrinking (including after soft-wrapped lines unwrap or clear).
  el.style.overflowY = "hidden"
  el.style.height = "0px"

  // scrollHeight includes padding and excludes borders.
  const measuredHeight = el.scrollHeight + (borderBox ? borderY : 0)
  const targetHeight = Math.min(maxHeight, Math.max(minHeight, measuredHeight))

  if (targetHeight > 0 && Number.isFinite(targetHeight)) {
    el.style.height = `${Math.ceil(targetHeight)}px`
  } else {
    el.style.height = ""
  }

  const overflows = measuredHeight > maxHeight + 1
  el.style.overflowY = overflows ? "auto" : "hidden"

  if (overflows) {
    el.scrollTop = prevScrollTop
  }
}

/**
 * Reusable `@effect/ui` Mount that keeps any `<textarea>` vertically sized to its
 * rendered content across soft wraps, explicit newlines, programmatic value updates,
 * font loads, orientation/viewport resizes, and mobile virtual keyboard changes.
 */
export const AttachAutoResizeTextarea = Mount.makeStream(
  "ui/AutoResizeTextarea",
  {},
  (node: HTMLTextAreaElement) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let disposed = false
          let rafId = 0
          let lastWidth = Math.round(node.clientWidth)

          const sync = () => {
            if (disposed) return
            syncTextareaHeight(node)
          }

          sync()
          if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
            rafId = window.requestAnimationFrame(sync)
          }

          if (typeof document !== "undefined" && document.fonts?.ready) {
            void document.fonts.ready.then(sync).catch(() => {})
          }

          node.addEventListener("input", sync)
          node.addEventListener("change", sync)
          node.addEventListener("compositionend", sync)

          let mutationObserver: MutationObserver | null = null
          if (typeof MutationObserver !== "undefined") {
            mutationObserver = new MutationObserver(sync)
            mutationObserver.observe(node, {
              attributes: true,
              attributeFilter: [
                "data-autosize-sig",
                "rows",
                "placeholder",
                "data-autosize-min-rows",
                "data-autosize-max-rows"
              ]
            })
          }

          let resizeObserver: ResizeObserver | null = null
          if (typeof ResizeObserver !== "undefined") {
            resizeObserver = new ResizeObserver((entries) => {
              const entry = entries[0]
              const nextWidth = Math.round(entry ? entry.contentRect.width : node.clientWidth)
              if (nextWidth !== lastWidth) {
                lastWidth = nextWidth
                sync()
              }
            })
            resizeObserver.observe(node)
          }

          const visualViewport = typeof window !== "undefined" ? window.visualViewport : null
          visualViewport?.addEventListener("resize", sync)

          return () => {
            disposed = true
            if (rafId !== 0 && typeof window !== "undefined") {
              window.cancelAnimationFrame(rafId)
            }
            node.removeEventListener("input", sync)
            node.removeEventListener("change", sync)
            node.removeEventListener("compositionend", sync)
            mutationObserver?.disconnect()
            resizeObserver?.disconnect()
            visualViewport?.removeEventListener("resize", sync)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)
