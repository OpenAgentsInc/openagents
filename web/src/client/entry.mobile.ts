import { Router } from "@effect/ui"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { AppRoute } from "../shared/routes.ts"
import { App } from "./App.ts"
import { makeMobileClientLayers } from "./services/SharedCloudLayers.ts"
import {
  getInitialMobileMeta,
  installMobileFetchBridge,
  installMobilePushBridge,
  invokeMobileRpc
} from "./services/MobileBridge.ts"
import { getDefaultOfflineOutbox } from "./services/OfflineOutbox.ts"

const ensureMobileInitialHash = () => {
  if (typeof window === "undefined") return
  const meta = getInitialMobileMeta()
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.setAttribute("data-mobile-os", meta?.os ?? "ios")
    document.documentElement.setAttribute("data-theme", "dark")
  }
  if (
    !window.location.hash ||
    window.location.hash === "#" ||
    window.location.hash === "#/" ||
    window.location.hash === "#/chat" ||
    window.location.hash === "#/chat/"
  ) {
    const initialId =
      meta?.initialConversationId && meta.initialConversationId.trim().length > 0
        ? meta.initialConversationId.trim()
        : typeof globalThis.crypto?.randomUUID === "function"
          ? globalThis.crypto.randomUUID()
          : `mobile-${Date.now()}`
    window.location.hash = `#/chat/${encodeURIComponent(initialId)}`
  }
}

const installMobileExternalLinkGuard = () => {
  if (typeof window === "undefined") return
  window.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented || event.button !== 0) return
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
      const rawHref = (anchor.getAttribute("href") ?? "").trim()
      if (!rawHref || rawHref.startsWith("#")) return
      if (rawHref.startsWith("/api/auth/github/connect")) {
        event.preventDefault()
        event.stopPropagation()
        void invokeMobileRpc("account.connectGitHub", {}).catch(() => {})
        return
      }
      if (/^https?:\/\//i.test(rawHref)) {
        event.preventDefault()
        event.stopPropagation()
        void invokeMobileRpc("mobile.openExternal", { url: rawHref }).catch(() => {})
      }
    },
    { capture: true }
  )
}

const MobileServices = Layer.mergeAll(
  BrowserRouter.layerHash({ routes: AppRoute, focus: false }),
  makeMobileClientLayers()
)

const Main = Layer.effectDiscard(
  Effect.gen(function*() {
    installMobileFetchBridge()
    ensureMobileInitialHash()
    installMobileExternalLinkGuard()
    installMobilePushBridge({
      onDeepLink: (parsed) => {
        if (typeof window === "undefined") return
        if (parsed.kind === "conversation") {
          window.location.hash = `#/chat/${encodeURIComponent(parsed.conversationId)}`
        } else if (parsed.kind === "project_thread") {
          window.location.hash = `#/projects/${encodeURIComponent(parsed.projectId)}?thread=${encodeURIComponent(parsed.conversationId)}`
        } else if (parsed.kind === "project") {
          window.location.hash = `#/projects/${encodeURIComponent(parsed.projectId)}`
        } else if (parsed.kind === "settings") {
          window.location.hash = parsed.section
            ? `#/settings/${encodeURIComponent(parsed.section)}`
            : "#/settings"
        }
      }
    })
    getDefaultOfflineOutbox().installLifecycleListeners()
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    yield* BrowserHost.mountEffect(App, Router.props(AppRoute), rootEl)
  })
).pipe(Layer.provide(MobileServices))

Layer.launch(Main).pipe(Effect.runFork)
