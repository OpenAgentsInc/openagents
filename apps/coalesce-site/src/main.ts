import { applyColorTheme } from "@openagentsinc/ui"
import { BrowserHost } from "effect/ui/html"
import { Effect, Layer } from "effect"
import { CoalesceSiteApp } from "./App.ts"
import "./styles.css"

const rootEl = document.getElementById("app")
if (!rootEl) {
  throw new Error("Missing #app mount root")
}

applyColorTheme("darklit", { persist: false })

Layer.launch(
  BrowserHost.mount(CoalesceSiteApp, {}, rootEl, { head: false })
).pipe(Effect.runFork)
