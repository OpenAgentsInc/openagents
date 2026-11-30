import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import {
  BareApp,
  ensureNativeDispatchers,
  HydrateBareConvex,
  installThreadScrollTracking,
  InterruptBareTurn,
  PickBareCwd,
  SaveBareAssistantTurn,
  SaveBareUserMessage,
  ScheduleBareFadeSettle,
  ScheduleBareStreamFlush,
  scrollThreadToBottom,
  SetBareCwd,
  StartBareMagicAuth,
  StartBareOAuth,
  SubmitBarePrompt,
  VerifyBareMagicAuth
} from "./BareApp.ts"

const applyMobileDocumentAttrs = (): void => {
  if (typeof document === "undefined" || !document.documentElement) return
  document.documentElement.setAttribute("data-desktop-os", "ios")
  document.documentElement.setAttribute("data-mobile-os", "ios")
  document.documentElement.setAttribute("data-theme", "dark")
}

const installEnterSubmitGuard = (): void => {
  if (typeof document === "undefined") return
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
      const target = event.target
      if (target instanceof HTMLTextAreaElement && target.dataset.testid === "bare-input") {
        event.preventDefault()
      }
    },
    { capture: true }
  )
}

const installMobileViewportSync = (): void => {
  if (typeof window === "undefined" || typeof document === "undefined") return
  let lastHeight = window.visualViewport?.height ?? window.innerHeight

  const sync = () => {
    const vv = window.visualViewport
    const root = document.documentElement
    const innerH = window.innerHeight
    const visibleH = vv ? vv.height : innerH

    // Keep the outer document anchored at y=0 so WKWebView never shifts the header behind the status bar.
    if (window.scrollY !== 0 || window.scrollX !== 0) {
      window.scrollTo(0, 0)
    }

    // If UIKit did not already shrink the WKWebView frame for the software keyboard, track visualViewport height.
    if (vv && visibleH > 0 && visibleH < innerH - 1) {
      root.style.setProperty("--oa-mobile-vh", `${Math.round(visibleH)}px`)
    } else {
      root.style.removeProperty("--oa-mobile-vh")
    }

    if (visibleH < lastHeight - 24) {
      scrollThreadToBottom(false)
    }
    lastHeight = visibleH
  }

  sync()
  window.addEventListener("resize", sync, { passive: true })
  window.visualViewport?.addEventListener("resize", sync, { passive: true })
  window.visualViewport?.addEventListener("scroll", sync, { passive: true })
}

const installMobileKeyboardDismiss = (): void => {
  if (typeof document === "undefined") return
  document.addEventListener("click", (event) => {
    const active = document.activeElement
    if (!(active instanceof HTMLTextAreaElement) || active.dataset.testid !== "bare-input") {
      return
    }
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest(".oa-bare-composer-wrap")) return
    if (target.closest("button, a, input, textarea, summary")) return
    const sel = typeof window !== "undefined" ? window.getSelection() : null
    if (sel && sel.toString().length > 0) return
    if (target.closest(".oa-bare-thread") || target.classList.contains("oa-bare-shell")) {
      active.blur()
    }
  })
}

const BareMobileServices = Layer.mergeAll(
  StartBareMagicAuth.layer,
  VerifyBareMagicAuth.layer,
  StartBareOAuth.layer,
  HydrateBareConvex.layer,
  SaveBareUserMessage.layer,
  SaveBareAssistantTurn.layer,
  SubmitBarePrompt.layer,
  InterruptBareTurn.layer,
  PickBareCwd.layer,
  SetBareCwd.layer,
  ScheduleBareStreamFlush.layer,
  ScheduleBareFadeSettle.layer
)

const Main = Layer.effectDiscard(
  Effect.gen(function* () {
    ensureNativeDispatchers()
    applyMobileDocumentAttrs()
    installEnterSubmitGuard()
    installThreadScrollTracking()
    installMobileViewportSync()
    installMobileKeyboardDismiss()
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    yield* BrowserHost.mountEffect(BareApp, {}, rootEl)
  })
).pipe(Layer.provide(BareMobileServices))

if (typeof document !== "undefined" && document.getElementById("app") !== null) {
  Layer.launch(Main).pipe(Effect.runFork)
}
