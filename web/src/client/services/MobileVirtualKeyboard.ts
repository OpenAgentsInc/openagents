import { VirtualKeyboard } from "@effect/ui-kit"

export interface MobileViewportUpdate {
  readonly state: VirtualKeyboard.State
  readonly band: VirtualKeyboard.Band | null
  readonly keyboardInsetPx: number | null
  readonly mobileVhPx: number | null
  readonly keyboardOpened: boolean
}

const isEditableElement = (el: Element | null): boolean => {
  if (!el) return false
  if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly
  if (el instanceof HTMLInputElement) {
    if (el.disabled || el.readOnly) return false
    const nonTextTypes = new Set([
      "button",
      "checkbox",
      "color",
      "file",
      "hidden",
      "image",
      "radio",
      "range",
      "reset",
      "submit"
    ])
    return !nonTextTypes.has(el.type.toLowerCase())
  }
  return el instanceof HTMLElement && el.isContentEditable
}

/**
 * Pure step computing mobile keyboard inset and visible viewport height using
 * `@effect/ui-kit`'s `VirtualKeyboard` state machine.
 *
 * Distinguishes real software keyboards from browser chrome bars and pinch-zoom,
 * handles both iOS visual-viewport shrink and Android layout-viewport resize.
 */
export const computeMobileViewportUpdate = (
  prevState: VirtualKeyboard.State,
  prevBand: VirtualKeyboard.Band | null,
  sample: VirtualKeyboard.Sample
): MobileViewportUpdate => {
  const { state, band } = VirtualKeyboard.step(prevState, sample)
  const keyboardInsetPx = band !== null ? Math.max(0, Math.round(band.inset)) : null
  const visibleBandHeight =
    band !== null ? Math.max(0, Math.round(band.bottom - band.top)) : null
  const mobileVhPx =
    band !== null && band.inset > 0 && visibleBandHeight !== null && visibleBandHeight > 0
      ? visibleBandHeight
      : null
  const prevInset = prevBand?.inset ?? 0
  const keyboardOpened =
    band !== null && (prevBand === null || band.inset > prevInset + 24)
  return {
    state,
    band,
    keyboardInsetPx,
    mobileVhPx,
    keyboardOpened
  }
}

export interface InstallMobileViewportKeyboardOptions {
  readonly isAndroid?: boolean | undefined
  readonly onKeyboardOpen?: (() => void) | undefined
}

/**
 * Tracks mobile software keyboard insets on `document.documentElement` using
 * `@effect/ui-kit`'s `VirtualKeyboard` state machine. Writes `--keyboard-inset`
 * (and `--oa-mobile-vh` when UIKit/WebView overlays the keyboard over the layout
 * viewport) while keeping the WKWebView outer document anchored at scroll (0, 0).
 */
export const installMobileViewportKeyboardSync = (
  options: InstallMobileViewportKeyboardOptions = {}
): (() => void) => {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {}
  const root = document.documentElement
  const isAndroid = Boolean(options.isAndroid)
  let state = VirtualKeyboard.initialState({
    layoutWidth: root.clientWidth || window.innerWidth,
    layoutHeight: window.innerHeight
  })
  let prevBand: VirtualKeyboard.Band | null = null

  const sync = () => {
    const vv = window.visualViewport
    const layoutWidth = root.clientWidth || window.innerWidth
    const layoutHeight = window.innerHeight
    const scale = vv?.scale ?? 1
    const visualWidth = vv?.width ?? layoutWidth
    const visualHeight = vv?.height ?? layoutHeight
    const visualTop = vv?.offsetTop ?? 0

    // Keep the outer document anchored at y=0 so WKWebView never shifts the header behind the status bar.
    if (window.scrollY !== 0 || window.scrollX !== 0) {
      window.scrollTo(0, 0)
    }

    const update = computeMobileViewportUpdate(state, prevBand, {
      layoutWidth,
      layoutHeight,
      visualWidth,
      visualHeight,
      visualTop,
      scale,
      smallViewportHeight: layoutHeight,
      android: isAndroid,
      focused: isEditableElement(document.activeElement)
    })
    state = update.state
    prevBand = update.band

    if (update.keyboardInsetPx !== null) {
      root.style.setProperty("--keyboard-inset", `${update.keyboardInsetPx}px`)
    } else {
      root.style.removeProperty("--keyboard-inset")
    }

    if (update.mobileVhPx !== null) {
      root.style.setProperty("--oa-mobile-vh", `${update.mobileVhPx}px`)
    } else {
      root.style.removeProperty("--oa-mobile-vh")
    }

    if (update.keyboardOpened) {
      options.onKeyboardOpen?.()
    }
  }

  sync()
  window.addEventListener("resize", sync, { passive: true })
  window.visualViewport?.addEventListener("resize", sync, { passive: true })
  window.visualViewport?.addEventListener("scroll", sync, { passive: true })
  document.addEventListener("focusin", sync, { passive: true })
  document.addEventListener("focusout", sync, { passive: true })

  return () => {
    window.removeEventListener("resize", sync)
    window.visualViewport?.removeEventListener("resize", sync)
    window.visualViewport?.removeEventListener("scroll", sync)
    document.removeEventListener("focusin", sync)
    document.removeEventListener("focusout", sync)
    root.style.removeProperty("--keyboard-inset")
    root.style.removeProperty("--oa-mobile-vh")
  }
}
