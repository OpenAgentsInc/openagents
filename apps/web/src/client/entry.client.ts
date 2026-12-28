import { Router, type Component, type Renderer, type View } from "effect/ui"
import { DevTools } from "@effect/ui-devtools"
import { BrowserHost, BrowserRouter, HtmlHydrate, type Html } from "effect/ui/html"
import { Cause, Effect, Exit, Layer, Schema, Scope } from "effect"
import { App, AppModel } from "./App.ts"
import { isDesktopHost } from "./services/DesktopBridge.ts"
import { installDesktopHost } from "./services/DesktopHost.ts"
import { installMobileViewportKeyboardSync } from "./services/MobileVirtualKeyboard.ts"
import { makeDesktopClientLayers, makeWebClientLayers } from "./services/SharedCloudLayers.ts"
import { DesktopChatTransportLive, WebChatTransportLive } from "./shell/ChatTransport.ts"
import { getDefaultOfflineOutbox } from "./services/OfflineOutbox.ts"
import { registerStaticAssetServiceWorker } from "./services/ServiceWorkerRegistration.ts"
import { webLocalCrypto } from "./services/WebLocalCrypto.ts"
import { registerOpenAgentsWebMcp } from "./services/WebMcp.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  installViewportScrollRestoration,
  installWindowRefocusGuard
} from "@openagentsinc/ui/dom"

installWindowRefocusGuard()
installViewportScrollRestoration()
void webLocalCrypto.consumeNativeBridgeKey().catch(() => false)
const desktopInstalled = installDesktopHost() || isDesktopHost()

const Services = Layer.mergeAll(
  BrowserRouter.layer({ routes: AppRoute, focus: false }),
  desktopInstalled ? makeDesktopClientLayers() : makeWebClientLayers(),
  desktopInstalled ? DesktopChatTransportLive : WebChatTransportLive,
  import.meta.env.DEV && import.meta.env["VITE_EFFECT_UI_DEVTOOLS"] === "1"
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
            url.pathname === "/docs.md" ||
            url.pathname.startsWith("/docs/") ||
            url.pathname === "/declaude" ||
            url.pathname === "/declaude.md" ||
            url.pathname === "/effuse/tps" ||
            url.pathname.startsWith("/effuse/tps/") ||
            url.pathname === "/pricing" ||
            url.pathname === "/pricing.md" ||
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
  if (typeof window !== "undefined" && window.innerWidth < 768) return
  const active = document.activeElement
  if (active && active !== document.body && active !== document.documentElement) return
  const el = document.querySelector<HTMLTextAreaElement>("[data-testid=\"composer-input\"]")
  el?.focus()
}

const scrollActiveTranscriptToBottom = () => {
  if (typeof document === "undefined") return
  const scroller = document.querySelector<HTMLElement>(
    '[data-slot="transcript-wrap"] [class*="overflow-y-auto"]'
  )
  if (!scroller) return
  requestAnimationFrame(() => {
    scroller.scrollTop = scroller.scrollHeight
  })
}

export type ParsedHydrationState =
  | { readonly kind: "empty" }
  | { readonly kind: "valid"; readonly state: Renderer.State }
  | { readonly kind: "invalid"; readonly error: unknown }

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const parseHydrationState = (
  rawText: string | null | undefined,
  options?: {
    readonly rootPath?: string | undefined
    readonly modelSchema?: Schema.Top | undefined
    readonly hasQueries?: boolean | undefined
  }
): ParsedHydrationState => {
  if (!rawText || rawText.trim().length === 0) {
    return { kind: "empty" }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return { kind: "invalid", error }
  }
  if (!isPlainRecord(parsed)) {
    return {
      kind: "invalid",
      error: new Error("SSR #state payload must be a JSON object.")
    }
  }
  if (
    parsed["~deferred"] !== undefined &&
    (!Array.isArray(parsed["~deferred"]) ||
      !parsed["~deferred"].every((item) => typeof item === "string"))
  ) {
    return {
      kind: "invalid",
      error: new Error("SSR #state.~deferred must be an array of strings.")
    }
  }
  if (parsed["~key"] !== undefined && typeof parsed["~key"] !== "string") {
    return {
      kind: "invalid",
      error: new Error("SSR #state.~key must be a string.")
    }
  }
  if (parsed["~static"] !== undefined && typeof parsed["~static"] !== "boolean") {
    return {
      kind: "invalid",
      error: new Error("SSR #state.~static must be a boolean.")
    }
  }
  if (parsed["~reported"] !== undefined && !isPlainRecord(parsed["~reported"])) {
    return {
      kind: "invalid",
      error: new Error("SSR #state.~reported must be a JSON object.")
    }
  }
  if (parsed["~status"] !== undefined && !isPlainRecord(parsed["~status"])) {
    return {
      kind: "invalid",
      error: new Error("SSR #state.~status must be a JSON object.")
    }
  }
  if (parsed["~query"] !== undefined && !isPlainRecord(parsed["~query"])) {
    return {
      kind: "invalid",
      error: new Error("SSR #state.~query must be a JSON object.")
    }
  }

  const baseRootPath = options?.rootPath ?? "/App"
  const effectiveRootPath =
    typeof parsed["~key"] === "string" && parsed["~key"].length > 0
      ? `${baseRootPath}[${parsed["~key"]}]`
      : baseRootPath
  const deferred = Array.isArray(parsed["~deferred"]) ? parsed["~deferred"] : []

  if (
    options?.modelSchema !== undefined &&
    Object.prototype.hasOwnProperty.call(parsed, effectiveRootPath) &&
    !deferred.includes(effectiveRootPath)
  ) {
    const rootEntry = parsed[effectiveRootPath]
    const hasQueries = options.hasQueries !== false
    if (!isPlainRecord(rootEntry)) {
      return {
        kind: "invalid",
        error: new Error(`SSR #state["${effectiveRootPath}"] must be an object.`)
      }
    }
    const rawModel = hasQueries ? rootEntry["model"] : rootEntry
    if (hasQueries && !isPlainRecord(rootEntry["queries"])) {
      return {
        kind: "invalid",
        error: new Error(`SSR #state["${effectiveRootPath}"].queries must be an object.`)
      }
    }
    try {
      Schema.decodeUnknownSync(Schema.toCodecJson(options.modelSchema as Schema.Codec<unknown>))(
        rawModel
      )
    } catch (error) {
      return { kind: "invalid", error }
    }
  }

  return { kind: "valid", state: parsed as Renderer.State }
}

export const mountOrHydrateClientRoot = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RP = never
>(options: {
  readonly component: Component.Members<Name, Props, Model, Msg, Events, R, V, any> &
    BrowserHost.HtmlRoot<V>
  readonly props: Component.PropsInput<Props, never, RP>
  readonly rootEl: Element
  readonly rawStateText?: string | null | undefined
  readonly modelSchema?: Schema.Top | undefined
  readonly hasQueries?: boolean | undefined
  readonly hydrateImpl?: typeof HtmlHydrate.hydrateEffect | undefined
  readonly onWarn?: ((message: string, cause: unknown) => void) | undefined
}): Effect.Effect<
  "hydrated" | "mounted",
  never,
  Exclude<R | RP, Html.Host> | Scope.Scope
> =>
  Effect.gen(function* () {
    const warn = options.onWarn ?? ((message: string, cause: unknown) => console.warn(message, cause))
    const hydrateFn = options.hydrateImpl ?? HtmlHydrate.hydrateEffect
    const parsedState = parseHydrationState(options.rawStateText, {
      rootPath: `/${options.component.definition.name}`,
      modelSchema: options.modelSchema,
      hasQueries: options.hasQueries
    })

    if (parsedState.kind === "valid") {
      const parentScope = yield* Effect.scope
      const hydrateScope = yield* Scope.fork(parentScope, "sequential")
      const hydrated = yield* Effect.gen(function* () {
        const root = yield* hydrateFn(
          options.component,
          options.props,
          options.rootEl,
          parsedState.state
        )
        yield* root.adopted
        return true
      }).pipe(
        Scope.provide(hydrateScope),
        Effect.catchCause((cause) =>
          Scope.close(hydrateScope, Exit.failCause(cause)).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                warn(
                  "[entry.client] Hydration failed; falling back to BrowserHost.mountEffect:",
                  Cause.squash(cause)
                )
                options.rootEl.replaceChildren()
              })
            ),
            Effect.as(false)
          )
        )
      )
      if (hydrated) {
        return "hydrated" as const
      }
    } else if (parsedState.kind === "invalid") {
      warn(
        "[entry.client] Invalid #state payload; falling back to BrowserHost.mountEffect:",
        parsedState.error
      )
      options.rootEl.replaceChildren()
    }

    yield* BrowserHost.mountEffect(options.component, options.props, options.rootEl)
    return "mounted" as const
  })

const Main = Layer.effectDiscard(
  Effect.gen(function*() {
    installNativeServerRouteGuard()
    if (!desktopInstalled && typeof window !== "undefined") {
      const ua = typeof navigator !== "undefined" ? navigator.userAgent : ""
      installMobileViewportKeyboardSync({
        isAndroid: /Android/i.test(ua),
        anchorWindowScroll: false,
        onKeyboardOpen: scrollActiveTranscriptToBottom
      })
    }
    getDefaultOfflineOutbox().installLifecycleListeners()
    registerOpenAgentsWebMcp()
    registerStaticAssetServiceWorker()
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    const stateEl = document.getElementById("state")
    yield* mountOrHydrateClientRoot({
      component: App,
      props: Router.props(AppRoute),
      rootEl,
      rawStateText: stateEl?.textContent,
      modelSchema: AppModel,
      hasQueries: true
    })
    focusComposerIfIdle()
  })
).pipe(Layer.provide(Services))

if (import.meta.env.MODE !== "test") {
  Layer.launch(Main).pipe(Effect.runFork)
}
