import { Router } from "effect/ui"
import { DevTools } from "@effect/ui-devtools"
import { BrowserHost, BrowserRouter, HtmlHydrate } from "effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "./App.ts"
import { installDesktopHost } from "./services/DesktopHost.ts"
import { makeWebClientLayers } from "./services/SharedCloudLayers.ts"
import { getDefaultOfflineOutbox } from "./services/OfflineOutbox.ts"
import { registerStaticAssetServiceWorker } from "./services/ServiceWorkerRegistration.ts"
import { registerOpenAgentsWebMcp } from "./services/WebMcp.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { initSpinnerEpoch, installWindowRefocusGuard } from "@openagentsinc/ui/dom"

initSpinnerEpoch()
installWindowRefocusGuard()
installDesktopHost()

const Services = Layer.mergeAll(
  BrowserRouter.layer({ routes: AppRoute, focus: false }),
  makeWebClientLayers(),
  import.meta.env.DEV
    ? DevTools.layer({ position: "BottomRight", webMcp: { dispatch: true } })
    : Layer.empty
)

const installNativeServerRouteGuard = () => {
  if (typeof window === "undefined") return
  window.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented || event.button !== 0) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const path = typeof event.composedPath === "function" ? event.composedPath() : []
      const anchor = path.find(
        (node): node is HTMLAnchorElement =>
          typeof node === "object" &&
          node !== null &&
          "localName" in node &&
          (node as Element).localName === "a" &&
          (node as Element).hasAttribute("href")
      )
      if (!anchor) return
      const rawHref = anchor.getAttribute("href")
      if (!rawHref) return
      try {
        const url = new URL(rawHref, document.baseURI)
        if (
          url.origin === window.location.origin &&
          (url.pathname.startsWith("/api/") ||
            url.pathname === "/chat" ||
            url.pathname === "/chat/" ||
            url.pathname === "/docs" ||
            url.pathname.startsWith("/docs/") ||
            url.pathname === "/pricing" ||
            url.pathname === "/pricing.md" ||
            url.pathname === "/about" ||
            url.pathname === "/contact" ||
            url.pathname === "/privacy" ||
            url.pathname === "/terms" ||
            url.pathname === "/llms.txt" ||
            url.pathname === "/openapi.json" ||
            url.pathname === "/server.json" ||
            url.pathname === "/auth.md" ||
            url.pathname === "/index.md" ||
            url.pathname.endsWith("/index.md") ||
            url.pathname === "/robots.txt" ||
            url.pathname === "/sitemap.xml" ||
            url.pathname.startsWith("/.well-known/") ||
            anchor.hasAttribute("data-native-nav"))
        ) {
          event.stopPropagation()
        }
      } catch {
        // ignore malformed href
      }
    },
    { capture: true }
  )
}

const focusComposerIfIdle = () => {
  const active = document.activeElement
  if (active && active !== document.body && active !== document.documentElement) return
  const el = document.querySelector<HTMLTextAreaElement>("[data-testid=\"composer-input\"]")
  el?.focus()
}

const Main = Layer.effectDiscard(
  Effect.gen(function*() {
    installNativeServerRouteGuard()
    getDefaultOfflineOutbox().installLifecycleListeners()
    registerOpenAgentsWebMcp()
    registerStaticAssetServiceWorker()
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    const stateEl = document.getElementById("state")
    if (stateEl?.textContent) {
      const root = yield* HtmlHydrate.hydrateEffect(
        App,
        Router.props(AppRoute),
        rootEl,
        JSON.parse(stateEl.textContent)
      )
      yield* root.adopted
      focusComposerIfIdle()
    } else {
      yield* BrowserHost.mountEffect(App, Router.props(AppRoute), rootEl)
      focusComposerIfIdle()
    }
  })
).pipe(Layer.provide(Services))

Layer.launch(Main).pipe(Effect.runFork)
