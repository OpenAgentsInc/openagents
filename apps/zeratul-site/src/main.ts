import { Effect, Layer, Result, Schema } from "effect"
import { BrowserHost } from "effect/ui/html"
import { ZeratulSiteApp } from "./App.ts"
import { ZeratulPageEnvelopeSchema, type ZeratulPageProps } from "./shared/pageSchema.ts"
import "./styles.css"

function readInitialProps(): ZeratulPageProps {
  const el = document.getElementById("__COALESCE_PAGE__")
  if (el?.textContent) {
    try {
      const parsed: unknown = JSON.parse(el.textContent)
      const decoded = Schema.decodeUnknownResult(ZeratulPageEnvelopeSchema)(parsed)
      if (Result.isSuccess(decoded)) {
        return decoded.success.props
      }
    } catch {
      // Fall through to defaults
    }
  }
  return {
    releaseTag: "zeratul-teaser-v1",
    initialTheme: 0,
    initialFrosted: true,
    initialRuntime: "openagents-cloud"
  }
}

const rootEl = document.getElementById("app")
if (!rootEl) {
  throw new Error("Missing #app mount root")
}

const initialProps = readInitialProps()
rootEl.replaceChildren()

Layer.launch(
  BrowserHost.mount(ZeratulSiteApp, initialProps, rootEl, { head: false })
).pipe(Effect.runFork)
