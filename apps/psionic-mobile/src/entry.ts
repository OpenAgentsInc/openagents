import "./styles.css"
import { Effect, Exit, Scope } from "effect"
import { BrowserHost } from "effect/ui/html"
import { applyColorTheme } from "@openagentsinc/ui/tokens"
import { getLastObservedPingSeq, PsionicMobileApp } from "./App.ts"

applyColorTheme("psionic", { persist: true })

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

  const search =
    typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null
  const isAtlas =
    search?.get("atlas") === "1" ||
    search?.get("atlas") === "true" ||
    (typeof window !== "undefined" && window.location.pathname === "/atlas")
  const presetId = search?.get("preset") ?? undefined
  const isE2eFullMode = search?.get("__e2e_full_mode") === "1"

  if (isAtlas) {
    document.documentElement.setAttribute("data-atlas", "true")
    const { PsionicMobileScreenAtlas } = await import("./screenAtlas.ts")
    await Effect.runPromise(
      BrowserHost.mountEffect(PsionicMobileScreenAtlas, {}, rootEl).pipe(Scope.provide(scope))
    )
    return
  }

  document.documentElement.removeAttribute("data-atlas")

  if (presetId !== undefined && presetId.length > 0) {
    const { findMobileScreenPreset } = await import("./screenAtlas.ts")
    const preset = findMobileScreenPreset(presetId)
    if (preset !== undefined) {
      await Effect.runPromise(
        BrowserHost.mountEffect(
          PsionicMobileApp,
          { presetModel: preset.model },
          rootEl
        ).pipe(Scope.provide(scope))
      )
      return
    }
  }

  await Effect.runPromise(
    BrowserHost.mountEffect(
      PsionicMobileApp,
      {
        ...(restoredPingSeq !== undefined ? { restoredPingSeq } : {}),
        ...(isE2eFullMode ? { initialUiMode: "full" as const } : {})
      },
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
