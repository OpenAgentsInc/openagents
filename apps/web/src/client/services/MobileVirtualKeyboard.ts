import { VirtualKeyboard } from "effect/ui/kit"

export interface MobileViewportUpdate {
  readonly state: VirtualKeyboard.State
  readonly band: VirtualKeyboard.Band | null
  readonly keyboardInsetPx: number | null
  readonly mobileVhPx: number | null
  readonly visualTopPx: number | null
  readonly keyboardOpen: boolean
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
  const visualTopPx =
    band !== null && band.inset > 0 ? Math.max(0, Math.round(band.top)) : null
  const keyboardOpen = band !== null
  const prevInset = prevBand?.inset ?? 0
  const keyboardOpened =
    band !== null && (prevBand === null || band.inset > prevInset + 24)
  return {
    state,
    band,
    keyboardInsetPx,
    mobileVhPx,
    visualTopPx,
    keyboardOpen,
    keyboardOpened
  }
}

export interface InstallMobileViewportKeyboardOptions {
  readonly isAndroid?: boolean | undefined
  readonly anchorWindowScroll?: boolean | undefined
  readonly onKeyboardOpen?: (() => void) | undefined
}

/**
 * Tracks mobile software keyboard insets on `document.documentElement` using
 * `@effect/ui-kit`'s `VirtualKeyboard` state machine. Writes `--keyboard-inset`,
 * `--oa-mobile-vh`, `--oa-visual-top`, and `data-keyboard-open="true"` when
 * iOS Safari / Android Chrome / WKWebView opens the software keyboard.
 */
export const installMobileViewportKeyboardSync = (
  options: InstallMobileViewportKeyboardOptions = {}
): (() => void) => {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {}
  const root = document.documentElement
  const isAndroid = Boolean(options.isAndroid)
  const anchorWindowScroll = options.anchorWindowScroll !== false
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
    const focused = isEditableElement(document.activeElement)

    // Keep the outer document anchored at y=0 in WKWebView or when editing inside the fixed workspace shell.
    const hasWorkspaceShell = document.querySelector('[data-slot="workspace-shell"]') !== null
    if (
      (anchorWindowScroll || (hasWorkspaceShell && focused)) &&
      (window.scrollY !== 0 || window.scrollX !== 0)
    ) {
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
      focused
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

    if (update.visualTopPx !== null && update.visualTopPx > 0) {
      root.style.setProperty("--oa-visual-top", `${update.visualTopPx}px`)
    } else {
      root.style.removeProperty("--oa-visual-top")
    }

    if (update.keyboardOpen) {
      root.setAttribute("data-keyboard-open", "true")
    } else {
      root.removeAttribute("data-keyboard-open")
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
    root.style.removeProperty("--oa-visual-top")
    root.removeAttribute("data-keyboard-open")
  }
}
