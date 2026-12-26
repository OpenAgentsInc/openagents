import { applyColorTheme } from "@openagentsinc/ui"
import { Effect, Layer, Result, Schema } from "effect"
import { BrowserHost } from "effect/ui/html"
import { CoalesceSiteApp } from "./App.ts"
import {
  CoalescePageEnvelopeSchema,
  parsePathnameToSiteRoute,
  type CoalesceSitePageProps
} from "./shared/pageSchema.ts"
import "./styles.css"

function readInitialPageProps(): CoalesceSitePageProps {
  const scriptEl = document.getElementById("__COALESCE_PAGE__")
  if (scriptEl?.textContent) {
    try {
      const parsedJson: unknown = JSON.parse(scriptEl.textContent)
      const decoded = Schema.decodeUnknownResult(CoalescePageEnvelopeSchema)(parsedJson)
      if (Result.isSuccess(decoded)) {
        const locationRoute = parsePathnameToSiteRoute(window.location.pathname)
        // If static CDN served fallback /index.html on an unprerendered path, respect URL pathname
        if (
          locationRoute.route !== decoded.success.props.route ||
          (locationRoute.route === "docs" &&
            locationRoute.guideSlug !== decoded.success.props.activeGuideSlug)
        ) {
          return {
            ...decoded.success.props,
            route: locationRoute.route,
            activeGuideSlug: locationRoute.guideSlug
          }
        }
        return decoded.success.props
      }
    } catch {
      // Fall through to pathname-derived initial props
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
  BrowserHost.mount(CoalesceSiteApp, initialProps, rootEl, { head: false })
).pipe(Effect.runFork)
