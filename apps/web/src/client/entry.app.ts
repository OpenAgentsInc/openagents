import { BrowserHost } from "effect/ui/html"
import { Effect, Layer } from "effect"
import {
  ApplyBareUpdate,
  BareApp,
  CheckBareUpdate,
  dispatchBareNewChat,
  dispatchBareToggleSidebar,
  enableBareLiveConvexSync,
  ensureNativeDispatchers,
  focusBareInput,
  HydrateBareConvex,
  installThreadScrollTracking,
  InterruptBareTurn,
  LoadBareConversation,
  PickBareCwd,
  postNativeMessage,
  ProcessBareImages,
  SaveBareAssistantTurn,
  SaveBareUserMessage,
  ScheduleBareFadeSettle,
  ScheduleBareStreamFlush,
  SetBareConversation,
  SetBareCwd,
  StartBareMagicAuth,
  StartBareOAuth,
  SubmitBarePrompt,
  VerifyBareMagicAuth
} from "./BareApp.ts"
import { installDesktopHost } from "./services/DesktopHost.ts"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { initSpinnerEpoch, installWindowRefocusGuard } from "@openagentsinc/ui/dom"
import { registerDesktopComposer } from "./bare/composerHost.ts"

initSpinnerEpoch()
installWindowRefocusGuard()
registerDesktopComposer(OAComposer)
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
    if (target instanceof Element && target.closest(".oa-bare-submit")) {
      // Keep focus in the textarea when clicking the submit/stop button.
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
          dispatchBareToggleSidebar()
          return
        }
        if (lower === "n") {
          event.preventDefault()
          dispatchBareNewChat()
          return
        }
      }
      if (event.key !== "Enter" || event.shiftKey) return
      const target = event.target
      if (target instanceof HTMLTextAreaElement && target.dataset.testid === "bare-input") {
        event.preventDefault()
      }
    },
    { capture: true }
  )
}

const webIdeBridge = installWebIdeBridgeIfBrowser({
  postBareNative: (msg) => postNativeMessage(msg)
})

const BareSetConversationLayer = SetBareConversation.toLayer(({ conversationId }) =>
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

const BareServices = Layer.mergeAll(
  StartBareMagicAuth.layer,
  VerifyBareMagicAuth.layer,
  StartBareOAuth.layer,
  HydrateBareConvex.layer,
  LoadBareConversation.layer,
  BareSetConversationLayer,
  SaveBareUserMessage.layer,
  SaveBareAssistantTurn.layer,
  SubmitBarePrompt.layer,
  InterruptBareTurn.layer,
  PickBareCwd.layer,
  ProcessBareImages.layer,
  SetBareCwd.layer,
  CheckBareUpdate.layer,
  ApplyBareUpdate.layer,
  ScheduleBareStreamFlush.layer,
  ScheduleBareFadeSettle.layer
)

const Main = Layer.effectDiscard(
  Effect.gen(function* () {
    ensureNativeDispatchers()
    enableBareLiveConvexSync({ streamDeltas: true })
    installSubmitFocusGuard()
    installKeyboardShortcuts()
    installThreadScrollTracking()
    registerStaticAssetServiceWorker()
    if (typeof window !== "undefined") {
      window.addEventListener("focus", () => focusBareInput(false))
    }
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    yield* BrowserHost.mountEffect(BareApp, {}, rootEl)
  })
).pipe(Layer.provide(BareServices))

if (typeof document !== "undefined" && document.getElementById("app") !== null) {
  Layer.launch(Main).pipe(Effect.runFork)
}
