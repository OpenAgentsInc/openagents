import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import {
  BareApp,
  InterruptBareTurn,
  startNativeWindowDrag,
  SubmitBarePrompt
} from "./BareApp.ts"

const installBackgroundWindowDrag = () => {
  if (typeof document === "undefined") return
  document.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return
    const target = event.target
    if (
      target instanceof Element &&
      (target.closest(".oa-bare-bar") || target.closest(".oa-bare-thread-inner"))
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

const focusInput = () => {
  if (typeof document === "undefined") return
  const el = document.querySelector<HTMLTextAreaElement>('[data-testid="bare-input"]')
  el?.focus()
}

const BareServices = Layer.mergeAll(SubmitBarePrompt.layer, InterruptBareTurn.layer)

const Main = Layer.effectDiscard(
  Effect.gen(function* () {
    installBackgroundWindowDrag()
    installEnterSubmitGuard()
    const rootEl = document.getElementById("app")
    if (!rootEl) return
    yield* BrowserHost.mountEffect(BareApp, {}, rootEl)
    focusInput()
  })
).pipe(Layer.provide(BareServices))

if (typeof document !== "undefined" && document.getElementById("app") !== null) {
  Layer.launch(Main).pipe(Effect.runFork)
}
