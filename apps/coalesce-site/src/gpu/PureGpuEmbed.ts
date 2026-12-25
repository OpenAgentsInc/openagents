import { Effect, Queue, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { UiColorThemeId } from "@openagentsinc/ui"
import {
  mountPureGpuSceneWebHost,
  type MountedPureGpuSceneWebHost,
  type PureGpuPairMode
} from "../../../../packages/ui/src/gpu/PureGpuSceneWebHost.ts"

export interface PureGpuTelemetry {
  readonly backend: "webgpu" | "canvas2d"
  readonly instances: number
  readonly glyphs: number
  readonly mode: PureGpuPairMode
  readonly lastAction: string
}

const PureGpuEmbedArgs = {
  themeId: Schema.Literals(["darklit", "arcade", "psionic"]),
  mode: Schema.Literals(["home", "scanner", "confirm", "lanResults"])
}

const applyModeToHost = (host: MountedPureGpuSceneWebHost, mode: PureGpuPairMode) => {
  host.controller.mode = mode
  host.controller.inputFocused = false
  host.controller.statusIsError = false
  if (mode === "confirm") {
    host.controller.pendingPreview = {
      hostName: "Studio Mac",
      confirmationCode: "ZX9012",
      rawInput: "https://mac.local:4301/pair"
    }
    host.controller.statusMessage = null
  } else if (mode === "lanResults") {
    host.controller.discoveredHosts = [
      { hostName: "Studio Mac", host: "mac.local", port: 4301, url: "https://mac.local:4301" },
      { hostName: "Workstation", host: "ws.local", port: 4301, url: "https://ws.local:4301" }
    ]
    host.controller.statusMessage = null
  } else if (mode === "scanner") {
    host.controller.statusMessage = null
  } else {
    host.controller.pendingPreview = null
    host.controller.statusMessage = null
  }
}

const readTelemetry = (
  host: MountedPureGpuSceneWebHost,
  mode: PureGpuPairMode,
  lastAction: string
): PureGpuTelemetry => {
  const snap = host.renderNow()
  const fallbackReason = host.root.getAttribute("data-gpu-fallback-reason")
  const hasWebGpu =
    typeof navigator !== "undefined" &&
    "gpu" in navigator &&
    fallbackReason === null
  return {
    backend: hasWebGpu ? "webgpu" : "canvas2d",
    instances: snap.instances.length,
    glyphs: snap.glyphs.length,
    mode,
    lastAction
  }
}

const AttachPureGpuEmbed = Mount.makeStream(
  "coalesce-site/AttachPureGpuEmbed",
  { args: PureGpuEmbedArgs },
  (container: HTMLElement, initialArgs, changes) =>
    Stream.unwrap(
      Effect.gen(function* () {
        if (typeof window === "undefined" || typeof document === "undefined") {
          return Stream.empty
        }

        const events: Array<PureGpuTelemetry> = []
        let notify: ((t: PureGpuTelemetry) => void) | null = null
        let activeMode: PureGpuPairMode = initialArgs.mode

        const emit = (t: PureGpuTelemetry) => {
          if (notify) {
            notify(t)
          } else {
            events.push(t)
          }
        }

        const host = mountPureGpuSceneWebHost(container, {
          themeId: initialArgs.themeId,
          isModal: false,
          onCopyCommand: (cmd) => {
            if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(cmd).catch(() => {})
            }
            emit(readTelemetry(host, host.controller.mode, `Copied: ${cmd}`))
          },
          onDiscoverLan: async () => {
            emit(readTelemetry(host, "lanResults", "Scanned LAN"))
            return [
              { hostName: "Studio Mac", host: "mac.local", port: 4301, url: "https://mac.local:4301" },
              { hostName: "Workstation", host: "ws.local", port: 4301, url: "https://ws.local:4301" }
            ]
          },
          onSubmitPairInput: async (raw) => ({
            hostName: "Studio Mac",
            confirmationCode: "ZX9012",
            rawInput: raw
          }),
          onRedeemPair: async () => {
            emit(readTelemetry(host, host.controller.mode, "Demo pair confirmed"))
          }
        })

        applyModeToHost(host, activeMode)
        const initialSnap = readTelemetry(host, activeMode, "Scene mounted")

        // Observe WebGPU fallback attribute updates if async adapter init falls back.
        const observer =
          typeof MutationObserver !== "undefined"
            ? new MutationObserver(() => {
                emit(readTelemetry(host, host.controller.mode, "Renderer updated"))
              })
            : null
        observer?.observe(host.root, {
          attributes: true,
          attributeFilter: ["data-gpu-fallback-reason"]
        })

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            observer?.disconnect()
            host.dispose()
          })
        )

        yield* changes.pipe(
          Stream.drop(1),
          Stream.runForEach((nextArgs) =>
            Effect.sync(() => {
              if (nextArgs.mode !== activeMode) {
                activeMode = nextArgs.mode
                applyModeToHost(host, activeMode)
              }
              emit(readTelemetry(host, host.controller.mode, `Mode: ${activeMode}`))
            })
          ),
          Effect.forkScoped
        )

        return Stream.callback<PureGpuTelemetry>((queue) => {
          Queue.offerUnsafe(queue, initialSnap)
          while (events.length > 0) {
            const ev = events.shift()
            if (ev) Queue.offerUnsafe(queue, ev)
          }
          notify = (t) => {
            Queue.offerUnsafe(queue, t)
          }
          return Effect.sync(() => {
            notify = null
          })
        })
      })
    )
)

export interface PureGpuEmbedOptions<Msg> {
  readonly themeId: UiColorThemeId
  readonly mode: PureGpuPairMode
  readonly onTelemetry: (telemetry: PureGpuTelemetry) => Msg
}

export const PureGpuEmbed = <Msg>(
  h: Html.H<Msg>,
  options: PureGpuEmbedOptions<Msg>
) =>
  h.div
    .key(`pure-gpu-stage-${options.themeId}`)
    .class("cs-pure-gpu-viewport")
    .attrs({
      "data-testid": "pure-gpu-tier3-stage",
      "data-theme-id": options.themeId,
      "data-scene-mode": options.mode
    })
    .onMount(
      AttachPureGpuEmbed({
        themeId: options.themeId,
        mode: options.mode
      }).pipe(Mount.map(options.onTelemetry))
    )
