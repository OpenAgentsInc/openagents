import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import {
  BareApp,
  focusBareInput,
  HydrateBareConvex,
  installThreadScrollTracking,
  InterruptBareTurn,
  PickBareCwd,
  requestNativeAuth,
  requestNativeCwd,
  SaveBareAssistantTurn,
  SaveBareUserMessage,
  ScheduleBareFadeSettle,
  ScheduleBareStreamFlush,
  SetBareCwd,
  StartBareMagicAuth,
  StartBareOAuth,
  startNativeWindowDrag,
  SubmitBarePrompt,
  VerifyBareMagicAuth
} from "./BareApp.ts"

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
        target.closest(".oa-bare-thread-inner") ||
        target.closest(".lw-box"))
    ) {
      return
    }
    startNativeWindowDrag()
  })
}

const installEnterSubmitGuard = () => {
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

const BareServices = Layer.mergeAll(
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
    installBackgroundWindowDrag()
    installEnterSubmitGuard()
    installThreadScrollTracking()
    if (typeof window !== "undefined") {
      window.addEventListener("focus", () => focusBareInput(false))
    }
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    yield* BrowserHost.mountEffect(BareApp, {}, rootEl)
    requestNativeAuth()
    requestNativeCwd()
    focusBareInput()
  })
).pipe(Layer.provide(BareServices))

if (typeof document !== "undefined" && document.getElementById("app") !== null) {
  Layer.launch(Main).pipe(Effect.runFork)
}
