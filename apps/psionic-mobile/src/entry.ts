import "./styles.css"
import { Effect, Exit, Scope } from "effect"
import { BrowserHost } from "effect/ui/html"
import { applyColorTheme, readStoredColorTheme } from "@openagentsinc/ui/tokens"
import { getLastObservedPingSeq, PsionicMobileApp } from "./App.ts"

applyColorTheme(readStoredColorTheme() ?? "arcade", { persist: false })

interface PsionicHmrWindow extends Window {
  __PSIONIC_MOBILE_HMR_SEQ__?: number
}

const readHmrRestoredSeq = (): number | undefined => {
  if (typeof window === "undefined") return undefined
  const seq = (window as PsionicHmrWindow).__PSIONIC_MOBILE_HMR_SEQ__
  return typeof seq === "number" ? seq : undefined
}

const restoredPingSeq: number | undefined = readHmrRestoredSeq()

let activeScope: Scope.Closeable | undefined

const mountRoot = async (): Promise<void> => {
  const rootEl = document.getElementById("app")
  if (!rootEl) return
  rootEl.replaceChildren()
  const scope = Scope.makeUnsafe()
  activeScope = scope
  await Effect.runPromise(
    BrowserHost.mountEffect(
      PsionicMobileApp,
      restoredPingSeq !== undefined ? { restoredPingSeq } : {},
      rootEl
    ).pipe(Scope.provide(scope))
  )
}

void mountRoot()

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    if (typeof window !== "undefined") {
      ;(window as PsionicHmrWindow).__PSIONIC_MOBILE_HMR_SEQ__ = getLastObservedPingSeq()
    }
    if (activeScope !== undefined) {
      void Effect.runPromise(Scope.close(activeScope, Exit.void))
      activeScope = undefined
    }
  })
  import.meta.hot.accept()
}
