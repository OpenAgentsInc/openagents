/**
 * Scroll restoration for the fixed viewport.
 *
 * The page itself never scrolls (see the fixed-viewport rule in
 * `styles/globals.css`): the app mount, `#app`, is the one scroll container.
 * A browser restores only the document's own scroll position on back, forward
 * and reload, so this keeps the container's position per URL and puts it back.
 * Anchor links need no help: the browser scrolls the nearest scroll container.
 */

const STORAGE_PREFIX = "oa.viewport.scroll.v1:"
const SAVE_DELAY_MS = 120
const MAX_RESTORE_FRAMES = 30

export interface ViewportScrollRestorationOptions {
  /** Id of the scroll container. Default `app`. */
  readonly containerId?: string | undefined
}

let installed = false

const urlKey = (): string => STORAGE_PREFIX + window.location.pathname + window.location.search

const readSaved = (key: string): number => {
  try {
    const value = Number(window.sessionStorage.getItem(key))
    return Number.isFinite(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

/**
 * Installs the listeners once. Safe to call during startup on any host: it does
 * nothing without a `window`, and nothing when the container never scrolls.
 * Returns a function that removes the listeners.
 */
export const installViewportScrollRestoration = (
  options?: ViewportScrollRestorationOptions
): (() => void) => {
  if (typeof window === "undefined" || typeof document === "undefined" || installed) {
    return () => {}
  }
  installed = true
  const containerId = options?.containerId ?? "app"
  const container = (): HTMLElement | null => document.getElementById(containerId)

  try {
    if ("scrollRestoration" in window.history) window.history.scrollRestoration = "manual"
  } catch {
    // ignore hosts that forbid changing history
  }

  let saveTimer: ReturnType<typeof setTimeout> | undefined
  const onScroll = (event: Event): void => {
    const el = container()
    if (el === null || event.target !== el) return
    // The key is taken now, so a late save still belongs to the page that scrolled.
    const key = urlKey()
    const top = el.scrollTop
    if (saveTimer !== undefined) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      try {
        window.sessionStorage.setItem(key, String(top))
      } catch {
        // ignore storage quota / privacy errors
      }
    }, SAVE_DELAY_MS)
  }

  const restore = (): void => {
    const top = readSaved(urlKey())
    let frames = 0
    const step = (): void => {
      const el = container()
      if (el === null) return
      el.scrollTop = top
      // The route may still be rendering: retry until the content is tall enough.
      if (Math.abs(el.scrollTop - top) > 1 && ++frames < MAX_RESTORE_FRAMES) {
        window.requestAnimationFrame(step)
      }
    }
    window.requestAnimationFrame(step)
  }

  const onPageShow = (): void => {
    // An anchor link wins over a remembered position.
    if (window.location.hash.length <= 1) restore()
  }

  // Scroll events don't bubble, so listen in the capture phase.
  document.addEventListener("scroll", onScroll, { capture: true, passive: true })
  window.addEventListener("popstate", restore)
  window.addEventListener("pageshow", onPageShow)

  return () => {
    if (saveTimer !== undefined) clearTimeout(saveTimer)
    document.removeEventListener("scroll", onScroll, { capture: true })
    window.removeEventListener("popstate", restore)
    window.removeEventListener("pageshow", onPageShow)
    installed = false
  }
}
