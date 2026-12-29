import { Effect, Layer, Result, Schema } from "effect"
import { BrowserHost } from "effect/ui/html"
import { PeonSiteApp } from "./App.ts"
import { PeonPageEnvelopeSchema, type PeonPageProps } from "./shared/pageSchema.ts"
import "./styles.css"

function readInitialProps(): PeonPageProps {
  const el = document.getElementById("__COALESCE_PAGE__")
  if (el?.textContent) {
    try {
      const parsed: unknown = JSON.parse(el.textContent)
      const decoded = Schema.decodeUnknownResult(PeonPageEnvelopeSchema)(parsed)
      if (Result.isSuccess(decoded)) {
        return decoded.success.props
      }
    } catch {
      // Fall through to defaults
    }
  }
  return {
    releaseTag: "peon-m1-v0.1",
    wasmUrl: "/wasm/peon-core.wasm",
    demoPackUrl: "/demo/openagents-peon-demo.oarp1.zst",
    siteOrigin: typeof window !== "undefined" ? window.location.origin : "https://peon.openagents.com"
  }
}

const rootEl = document.getElementById("app")
if (!rootEl) {
  throw new Error("Missing #app mount root")
}

const initialProps = readInitialProps()
rootEl.replaceChildren()

Layer.launch(
  BrowserHost.mount(PeonSiteApp, initialProps, rootEl, { head: false })
).pipe(Effect.runFork)
