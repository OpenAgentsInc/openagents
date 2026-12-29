import { Effect, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  mountZeronWebGpuSurface,
  type ZeronThemeId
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
      setTheme: (t: ZeronThemeId) => void
      setFrosted: (f: boolean) => void
      scrollTo: (y: number) => void
      selectRuntime: (rt: ZeratulLandingState["runtime"]) => void
      setEffort: (level: number) => void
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
        const qTheme = params.get("theme")
        const resolvedTheme = (
          qTheme === "light" || qTheme === "1"
            ? 1
            : qTheme === "psionic" || qTheme === "2"
              ? 2
              : qTheme === "unn" || qTheme === "3"
                ? 3
                : qTheme === "dark" || qTheme === "0"
                  ? 0
                  : initialArgs.initialTheme
        ) as ZeronThemeId
        const qFrosted = params.get("frosted")
        const resolvedFrosted =
          qFrosted === "0" || qFrosted === "false"
            ? false
            : qFrosted === "1" || qFrosted === "true"
              ? true
              : initialArgs.initialFrosted

        const state = createInitialZeratulState({
          initialTheme: resolvedTheme,
          initialFrosted: resolvedFrosted,
          initialRuntime: initialArgs.initialRuntime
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
            // Keep local preview receipt on offline static mode
          } finally {
            state.routeBusy = false
          }
        }

        const qScroll = Number(params.get("scroll") ?? "0")
        const surface = mountZeronWebGpuSurface(container, {
          initialThemeId: state.themeId,
          initialFrosted: state.frosted,
          initialScrollY: Number.isFinite(qScroll) && qScroll > 0 ? qScroll : 0,
          renderFrame: (ctx) =>
            renderZeratulLandingFrame(ctx, state, {
              setTheme: (t) => {
                state.themeId = t
                surface.setTheme(t)
              },
              setFrosted: (f) => {
                state.frosted = f
                surface.setFrosted(f)
              },
              scrollTo: (y) => surface.scrollTo(y),
              runServerRoutePreview: () => {
                void runServerRoutePreview()
              }
            }),
          onThemeChange: (t, f) => {
            state.themeId = t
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
          setTheme: (t) => {
            state.themeId = t
            surface.setTheme(t)
          },
          setFrosted: (f) => {
            state.frosted = f
            surface.setFrosted(f)
          },
          scrollTo: (y) => surface.scrollTo(y),
          selectRuntime: (rt) => {
            state.runtime = rt
          },
          setEffort: (level) => {
            state.effortLevel = Math.max(0, Math.min(6, level))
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
          h.h1("Zeratul — System-One Coding Agent"),
          h.p(
            "Code at reflex speed. Rendered with Coalesce, Effuse, and single-source Coax Zeron v0.3.39 WebGPU shaders."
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
            initialTheme: model.initialTheme,
            initialFrosted: model.initialFrosted,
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
