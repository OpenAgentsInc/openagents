import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { Effect, Layer } from "effect"
import { AppRoute } from "../shared/routes.ts"
import { App } from "./App.ts"
import { makeDesktopClientLayers } from "./services/DesktopLayers.ts"
import {
  getInitialDesktopMeta,
  installDesktopFetchBridge,
  invokeDesktopRpc,
  openDesktopExternalUrl
} from "./services/DesktopBridge.ts"

const DANGEROUS_LINK_SCHEME_RE = /^(javascript|file|data|vbscript):/i
const LINK_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

export const installDesktopExternalLinkGuard = (): (() => void) => {
  if (typeof window === "undefined") return () => {}
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0) return
    const path = typeof event.composedPath === "function" ? event.composedPath() : []
    const anchor =
      path.find(
        (node): node is HTMLAnchorElement =>
          typeof node === "object" &&
          node !== null &&
          "localName" in node &&
          (node as Element).localName === "a" &&
          (node as Element).hasAttribute("href")
      ) ??
      (event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null)
    if (!anchor) return
    const rawAttr = anchor.getAttribute("href") ?? ""
    const rawHref = rawAttr.trim()
    if (!rawHref || rawHref.startsWith("#")) return
    // Preserve in-app blob: artifact downloads (e.g. ProjectArtifactViewer.ts)
    if (/^blob:/i.test(rawHref) && !LINK_CONTROL_CHAR_RE.test(rawAttr)) return
    // Actively block dangerous schemes, control-char smuggling, and protocol-relative links
    if (
      LINK_CONTROL_CHAR_RE.test(rawAttr) ||
      rawHref.startsWith("//") ||
      DANGEROUS_LINK_SCHEME_RE.test(rawHref)
    ) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (
      rawHref === "/api/auth/github/connect" ||
      rawHref.startsWith("/api/auth/github/connect?")
    ) {
      event.preventDefault()
      event.stopPropagation()
      void invokeDesktopRpc("account.connectGitHub", { path: rawHref }).catch(() => {
        const origin = (getInitialDesktopMeta()?.apiOrigin ?? "https://openagents.com").replace(
          /\/+$/,
          ""
        )
        void openDesktopExternalUrl(`${origin}${rawHref}`)
      })
      return
    }
    if (/^https?:\/\//i.test(rawHref)) {
      event.preventDefault()
      event.stopPropagation()
      void openDesktopExternalUrl(rawHref)
    }
  }
  window.addEventListener("click", onClick, { capture: true })
  return () => {
    window.removeEventListener("click", onClick, { capture: true })
  }
}

const installDesktopWindowDrag = () => {
  if (typeof document === "undefined") return
  const isInteractive = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false
    return Boolean(
      target.closest(
        "button, a, input, textarea, select, [popover], .oa-positioner, .oa-dialog-portal, [role=\"button\"], [role=\"combobox\"], [role=\"listbox\"], [role=\"option\"], [role=\"menu\"], [role=\"menuitem\"], [role=\"dialog\"], [contenteditable=\"true\"]"
      )
    )
  }
  document.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || event.detail > 1) return
    const target = event.target
    if (!(target instanceof Element) || isInteractive(target)) return
    const dragZone = target.closest(
      "[data-slot=\"bare-header\"], [data-slot=\"workspace-header\"], [data-slot=\"service-rail\"], [data-slot=\"sidebar-header\"]"
    )
    if (!dragZone) return
    void invokeDesktopRpc("window.action", { action: "start-drag" }).catch(() => {})
  })
  document.addEventListener("dblclick", (event) => {
    const target = event.target
    if (!(target instanceof Element) || isInteractive(target)) return
    if (!target.closest("[data-slot=\"bare-header\"], [data-slot=\"workspace-header\"]")) return
    void invokeDesktopRpc("window.action", { action: "double-click-titlebar" }).catch(() => {})
  })
}

const ensureDesktopInitialHash = () => {
  if (typeof window === "undefined") return
  if (
    !window.location.hash ||
    window.location.hash === "#" ||
    window.location.hash === "#/" ||
    window.location.hash === "#/chat" ||
    window.location.hash === "#/chat/"
  ) {
    const freshId =
      typeof globalThis.crypto?.randomUUID === "function"
        ? globalThis.crypto.randomUUID()
        : `local-${Date.now()}`
    window.location.hash = `#/chat/${freshId}`
  }
  const meta = getInitialDesktopMeta()
  if (meta) {
    document.documentElement.setAttribute("data-desktop-os", meta.os)
    if (meta.fullscreen) {
      document.documentElement.setAttribute("data-desktop-fullscreen", "true")
    }
  }
}

const focusComposerIfIdle = () => {
  const active = document.activeElement
  if (active && active !== document.body && active !== document.documentElement) return
  const el = document.querySelector<HTMLTextAreaElement>("[data-testid=\"composer-input\"]")
  el?.focus()
}

const DesktopServices = Layer.mergeAll(
  BrowserRouter.layerHash({ routes: AppRoute, focus: false }),
  makeDesktopClientLayers()
)

const Main = Layer.effectDiscard(
  Effect.gen(function*() {
    installDesktopFetchBridge()
    ensureDesktopInitialHash()
    installDesktopExternalLinkGuard()
    installDesktopWindowDrag()
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    yield* BrowserHost.mountEffect(App, Router.props(AppRoute), rootEl)
    focusComposerIfIdle()
  })
).pipe(Layer.provide(DesktopServices))

if (typeof document !== "undefined" && document.getElementById("app") !== null) {
  Layer.launch(Main).pipe(Effect.runFork)
}
