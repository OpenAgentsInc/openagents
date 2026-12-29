import { Effect, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  mountZeronWebGpuSurface,
  ZK_THEME_PSIONIC_UNN
} from "@openagentsinc/coalesce-zeron-gpu"
import {
  createInitialZeratulState,
  renderZeratulLandingFrame,
  type ZeratulLandingState
} from "./scene/ZeratulLandingScene.ts"
import {
  ZeratulPagePropsSchema,
  ZeratulRoutePreviewReceiptSchema,
  type ZeratulPageProps
} from "./shared/pageSchema.ts"

const ZeratulGpuMountArgs = {
  initialTheme: Schema.Number,
  initialFrosted: Schema.Boolean,
  initialRuntime: Schema.Literals([
    "local-metal",
    "openagents-cloud",
    "hybrid-routing",
    "air-gapped-tee"
  ])
}

declare global {
  interface Window {
    __ZERATUL_GPU__?: {
      scrollTo: (y: number) => void
      selectRuntime: (rt: ZeratulLandingState["runtime"]) => void
      setEffort: (level: number) => void
      setDesktopTab: (tab: ZeratulLandingState["desktopTab"]) => void
      setMobileTab: (tab: ZeratulLandingState["mobileTab"]) => void
      setHeroVariant: (variant: ZeratulLandingState["heroVariant"]) => void
      runRoutePreview: () => Promise<void>
      getState: () => ZeratulLandingState
    }
  }
}

const AttachZeratulWebGpuSurface = Mount.makeStream(
  "zeratul-site/AttachZeratulWebGpuSurface",
  { args: ZeratulGpuMountArgs },
  (container: HTMLElement, initialArgs) =>
    Stream.unwrap(
      Effect.gen(function* () {
        if (typeof window === "undefined" || typeof document === "undefined") {
          return Stream.empty
        }

        const params = new URLSearchParams(window.location.search)
        const qVar = params.get("variant")
        const initialVariant =
          qVar === "2" || qVar === "pylon"
            ? "pylon"
            : qVar === "3" || qVar === "bento"
              ? "bento"
              : qVar === "4" || qVar === "split"
                ? "split"
                : "horizon"
        const state = createInitialZeratulState({
          initialRuntime: initialArgs.initialRuntime,
          initialVariant
        })

        const runServerRoutePreview = async () => {
          state.routeBusy = true
          try {
            const resp = await fetch("/api/zeratul/route-preview", {
              method: "POST",
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              body: JSON.stringify({
                runtime: state.runtime,
                profile: state.profile,
                effortLevel: state.effortLevel,
                promptPreset: state.promptPreset
              })
            })
            if (resp.ok) {
              const json: unknown = await resp.json()
              const decoded = Schema.decodeUnknownSync(ZeratulRoutePreviewReceiptSchema)(json)
              state.routeReceipt = decoded
              state.routeSource = "effuse-api"
            }
          } catch {
            // Keep local preview receipt
          } finally {
            state.routeBusy = false
          }
        }

        const qScroll = Number(params.get("scroll") ?? "0")
        const surface = mountZeronWebGpuSurface(container, {
          initialThemeId: ZK_THEME_PSIONIC_UNN,
          initialFrosted: true,
          initialScrollY: Number.isFinite(qScroll) && qScroll > 0 ? qScroll : 0,
          lockTheme: true,
          images: {
            desktop: "/media/psionic-desktop.png",
            mobile: "/media/psionic-mobile.png",
            icon: "/media/psionic-icon.png"
          },
          renderFrame: (ctx) =>
            renderZeratulLandingFrame(ctx, state, {
              setFrosted: (f) => {
                state.frosted = f
                surface.setFrosted(f)
              },
              scrollTo: (y) => surface.scrollTo(y),
              runServerRoutePreview: () => {
                void runServerRoutePreview()
              },
              copyInstallCmd: () => {
                state.installCopiedUntil = performance.now() + 2400
                if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                  void navigator.clipboard.writeText("npm i -g psionic-code && psionic --agent zeratul").catch(() => {})
                }
              }
            }),
          onThemeChange: (_t, f) => {
            state.frosted = f
          },
          onTelemetry: (tel) => {
            state.backend = tel.backend
            state.fps = tel.fps
            state.instances = tel.instances
            state.glyphs = tel.glyphs
          }
        })

        window.__ZERATUL_GPU__ = {
          scrollTo: (y) => surface.scrollTo(y),
          selectRuntime: (rt) => {
            state.runtime = rt
          },
          setEffort: (level) => {
            state.effortLevel = Math.max(0, Math.min(6, level))
          },
          setDesktopTab: (tab) => {
            state.desktopTab = tab
          },
          setMobileTab: (tab) => {
            state.mobileTab = tab
          },
          setHeroVariant: (v) => {
            state.heroVariant = v
          },
          runRoutePreview: runServerRoutePreview,
          getState: () => state
        }

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            delete window.__ZERATUL_GPU__
            surface.dispose()
          })
        )
        return Stream.never
      })
    )
)

export const ZeratulModelSchema = ZeratulPagePropsSchema
export type ZeratulModel = ZeratulPageProps

export const ZeratulMsgSchema = Schema.Union([
  Schema.TaggedStruct("Noop", {})
])
export type ZeratulMsg = typeof ZeratulMsgSchema.Type

export function renderZeratulSiteView(
  h: Html.H<ZeratulMsg>,
  model: ZeratulModel
) {
  return h
    .main([
      h
        .div([
          h.h1("Go Psionic. The sovereign coding agent."),
          h.p(
            "Coalesce + Effuse UNN Pure-GPU teaser powered by single-source Coax zeron_ui.wgsl and zeron_glyph.wgsl."
          )
        ])
        .class("zeratul-ssr-fallback"),
      h
        .div()
        .attrs({
          id: "zeratul-gpu-root",
          style: "width: 100%; height: 100%;"
        })
        .onMount(
          AttachZeratulWebGpuSurface({
            initialTheme: ZK_THEME_PSIONIC_UNN,
            initialFrosted: true,
            initialRuntime: model.initialRuntime
          })
        )
    ])
    .class("zeratul-gpu-shell")
    .attrs({ "data-zeratul-release": model.releaseTag })
}

export const ZeratulSiteApp = Html.component({
  name: "ZeratulSiteApp",
  props: ZeratulPagePropsSchema,
  model: ZeratulModelSchema,
  message: ZeratulMsgSchema,
  restore: false
}).make({
  init: ($): ZeratulModel => $.props,
  update: {
    Noop: ($) => $.model
  },
  view: (h, model) => renderZeratulSiteView(h, model)
})
