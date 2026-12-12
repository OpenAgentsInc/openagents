import { BrowserHost } from "effect/ui/html"
import { Effect, Layer } from "effect"
import {
  ApplyAppUpdate,
  OpenAgentsApp,
  CheckAppUpdate,
  dispatchAppToggleCommandPalette,
  dispatchAppNewChat,
  dispatchAppToggleSidebar,
  enableAppLiveConvexSync,
  ensureNativeDispatchers,
  focusAppInput,
  HydrateAppConvex,
  installThreadScrollTracking,
  InterruptAppTurn,
  LoadAppConversation,
  PickAppCwd,
  postNativeMessage,
  ProcessAppImages,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "./OpenAgentsApp.ts"
import { installDesktopHost } from "./services/DesktopHost.ts"
import { DesktopChatTransportLive } from "./shell/ChatTransport.ts"
import {
  installViewportScrollRestoration,
  installWindowRefocusGuard
} from "@openagentsinc/ui/dom"

installWindowRefocusGuard()
installViewportScrollRestoration()
import { registerStaticAssetServiceWorker } from "./services/ServiceWorkerRegistration.ts"
import { installWebIdeBridgeIfBrowser } from "./services/WebIdeBridge.ts"

// Synchronously attach the Electron desktop host bridge (if present) before mounting UI
// so theme, OS attributes, and initial workspace state are hydrated on frame 0.
installDesktopHost()

const installSubmitFocusGuard = () => {
  if (typeof document === "undefined") return
  document.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return
    const target = event.target
    if (target instanceof Element && target.closest(".oa-composer-send-btn")) {
      // Keep focus in the composer when pressing send or stop.
      event.preventDefault()
    }
  })
}

const installKeyboardShortcuts = () => {
  if (typeof document === "undefined") return
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.isComposing) return
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
        const lower = event.key.toLowerCase()
        if (lower === "b") {
          event.preventDefault()
          dispatchAppToggleSidebar()
          return
        }
        if (lower === "k") {
          event.preventDefault()
          dispatchAppToggleCommandPalette()
          return
        }
        if (lower === "n") {
          event.preventDefault()
          dispatchAppNewChat()
          return
        }
      }
      if (event.key !== "Enter" || event.shiftKey) return
      const target = event.target
      if (target instanceof HTMLTextAreaElement && target.dataset.testid === "app-input") {
        event.preventDefault()
      }
    },
    { capture: true }
  )
}

const webIdeBridge = installWebIdeBridgeIfBrowser({
  postAppNative: (msg) => postNativeMessage(msg)
})

const AppSetConversationLayer = SetAppConversation.toLayer(({ conversationId }) =>
  Effect.sync(() => {
    ensureNativeDispatchers()
    postNativeMessage({ method: "setConversation", conversationId })
    if (webIdeBridge) {
      webIdeBridge.setActiveConversation(conversationId)
      if (conversationId.trim().length === 0) {
        webIdeBridge.setTranscriptMessages([])
      }
    }
  })
)

const AppServices = Layer.mergeAll(
  DesktopChatTransportLive,
  StartAppMagicAuth.layer,
  VerifyAppMagicAuth.layer,
  StartAppOAuth.layer,
  HydrateAppConvex.layer,
  LoadAppConversation.layer,
  AppSetConversationLayer,
  SaveAppUserMessage.layer,
  SaveAppAssistantTurn.layer,
  SubmitAppPrompt.layer,
  InterruptAppTurn.layer,
  PickAppCwd.layer,
  ProcessAppImages.layer,
  SetAppCwd.layer,
  CheckAppUpdate.layer,
  ApplyAppUpdate.layer,
  ScheduleAppStreamFlush.layer,
  ScheduleAppFadeSettle.layer
)

const Main = Layer.effectDiscard(
  Effect.gen(function* () {
    ensureNativeDispatchers()
    enableAppLiveConvexSync({ streamDeltas: true })
    installSubmitFocusGuard()
    installKeyboardShortcuts()
    installThreadScrollTracking()
    registerStaticAssetServiceWorker()
    if (typeof window !== "undefined") {
      window.addEventListener("focus", () => focusAppInput(false))
    }
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    yield* BrowserHost.mountEffect(OpenAgentsApp, {}, rootEl)
  })
).pipe(Layer.provide(AppServices))

if (typeof document !== "undefined" && document.getElementById("app") !== null) {
  Layer.launch(Main).pipe(Effect.runFork)
}
