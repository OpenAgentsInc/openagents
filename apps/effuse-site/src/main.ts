import { readEmbeddedEffusePage } from "@openagentsinc/effuse/page"
import { applyColorTheme } from "@openagentsinc/ui"
import { Effect, Layer, Option, Result, Schema } from "effect"
import { BrowserHost } from "effect/ui/html"
import { EffuseSiteApp } from "./App.ts"
import {
  EffuseSitePagePropsSchema,
  parsePathnameToSiteRoute,
  type EffuseSitePageProps
} from "./shared/pageSchema.ts"
import "./styles.css"

function readInitialPageProps(): EffuseSitePageProps {
  const envelopeOpt = readEmbeddedEffusePage(document)
  if (Option.isSome(envelopeOpt)) {
    const decoded = Schema.decodeUnknownResult(EffuseSitePagePropsSchema)(envelopeOpt.value.props)
    if (Result.isSuccess(decoded)) {
      const locationRoute = parsePathnameToSiteRoute(window.location.pathname)
      // If static CDN served fallback /index.html on an unprerendered path, respect URL pathname
      if (
        locationRoute.route !== decoded.success.route ||
        (locationRoute.route === "docs" &&
          locationRoute.guideSlug !== decoded.success.activeGuideSlug)
      ) {
        return {
          ...decoded.success,
          route: locationRoute.route,
          activeGuideSlug: locationRoute.guideSlug
        }
      }
      return decoded.success
    }
  }

  const parsed = parsePathnameToSiteRoute(window.location.pathname)
  return {
    route: parsed.route,
    activeGuideSlug: parsed.guideSlug,
    guides: [],
    activeGuide: null
  }
}

const rootEl = document.getElementById("app")
if (!rootEl) {
  throw new Error("Missing #app mount root")
}

applyColorTheme("psionic", { persist: false })

const initialProps = readInitialPageProps()
// Replace server-rendered static HTML synchronously right before BrowserHost mounts live tree
rootEl.replaceChildren()

Layer.launch(
  BrowserHost.mount(EffuseSiteApp, initialProps, rootEl, { head: false })
).pipe(Effect.runFork)
