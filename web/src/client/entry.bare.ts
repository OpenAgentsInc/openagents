import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import {
  ApplyBareUpdate,
  BareApp,
  CheckBareUpdate,
  dispatchBareNewChat,
  dispatchBareToggleInferenceHud,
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
  startNativeWindowDrag,
  SubmitBarePrompt,
  VerifyBareMagicAuth
} from "./BareApp.ts"
import { installWebIdeBridgeIfBrowser } from "./services/WebIdeBridge.ts"

const installBackgroundWindowDrag = () => {
  if (typeof document === "undefined") return
  document.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return
    const target = event.target
    if (target instanceof Element && target.closest(".oa-bare-submit")) {
      // Keep focus in the textarea when clicking the submit/stop button.
      event.preventDefault()
      return
    }
    if (
      target instanceof Element &&
      (target.closest(".oa-bare-bar") ||
        target.closest(".oa-bare-context-strip") ||
        target.closest(".oa-menu-popup") ||
        target.closest(".oa-select-popup") ||
        target.closest(".oa-positioner") ||
        target.closest(".oa-dialog-portal") ||
        target.closest("[popover]") ||
        target.closest('[role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [role="dialog"]') ||
        target.closest("[data-select-blocker], [data-menu-blocker], [data-dialog-blocker], [data-combobox-blocker]") ||
        target.closest(".oa-bare-thread-inner") ||
        target.closest('[data-slot="sidebar-content-wrapper"]') ||
        target.closest('[data-slot="sidebar-footer"]') ||
        target.closest('[data-slot="sidebar-menu"]') ||
        target.closest('[data-slot="sidebar-icon-btn"]') ||
        target.closest(".oa-right-pane") ||
        target.closest(".oa-right-pane-splitter") ||
        target.closest("button, a, input, textarea, select") ||
        target.closest(".lw-box"))
    ) {
      return
    }
    startNativeWindowDrag()
  })
}

const installKeyboardShortcuts = () => {
  if (typeof document === "undefined") return
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.isComposing) return
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "i" &&
        document.documentElement?.getAttribute("data-desktop-host") === "electron"
      ) {
        event.preventDefault()
        dispatchBareToggleInferenceHud()
        return
      }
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
    installBackgroundWindowDrag()
    installKeyboardShortcuts()
    installThreadScrollTracking()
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
