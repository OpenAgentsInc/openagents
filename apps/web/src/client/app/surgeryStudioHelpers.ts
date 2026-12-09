// Firm reason: 6 (Effect 3D canvas Mount.makeStream bridge, popout detection, and Electron IPC commands for the Behavioral Surgery 3D Studio).
import { Command, Mount } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  SURGERY_MODEL_FAMILIES,
  buildArmManifest,
  makeDefaultSurgeryStudioSnapshot,
  type SurgeryModelFamily,
  type SurgeryStudioSnapshot,
  type SurgeryViewerAccent,
  type SurgeryVizMode
} from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import type {
  MountSurgeryVizOptions,
  MountedSurgeryVizScene,
  SurgeryVizSceneCallbacks
} from "../surgery-viz/index.ts"
import { getAppIdeBridge, isElectronLocalModelHost } from "./bridge.ts"
import { AppMsg } from "./msg.ts"
import type { AppModel } from "./schemas.ts"

export type SurgeryVizModule = {
  readonly mountSurgeryVizScene: (
    container: HTMLElement,
    callbacks?: SurgeryVizSceneCallbacks,
    options?: MountSurgeryVizOptions
  ) => Promise<MountedSurgeryVizScene>
}

const defaultLoadSurgeryVizModule = (): Promise<SurgeryVizModule> =>
  import("../surgery-viz/index.ts")

let activeLoadSurgeryVizModule: () => Promise<SurgeryVizModule> = defaultLoadSurgeryVizModule
let activeMountedSurgeryScene: MountedSurgeryVizScene | null = null
let pendingLatestSurgeryState: {
  readonly snapshot: SurgeryStudioSnapshot
  readonly mode: SurgeryVizMode
  readonly selectedLayer: number
  readonly accent: SurgeryViewerAccent
  readonly frozen: boolean
  readonly showLabels: boolean
} | null = null

export const __setSurgeryVizLoaderForTests = (
  loader: (() => Promise<SurgeryVizModule>) | null
): void => {
  activeLoadSurgeryVizModule = loader ?? defaultLoadSurgeryVizModule
}

export const getActiveMountedSurgeryVizScene = (): MountedSurgeryVizScene | null =>
  activeMountedSurgeryScene

export const syncMountedSurgeryVizScene = (state: {
  readonly snapshot: SurgeryStudioSnapshot
  readonly mode: SurgeryVizMode
  readonly selectedLayer: number
  readonly accent: SurgeryViewerAccent
  readonly frozen: boolean
  readonly showLabels: boolean
}): void => {
  pendingLatestSurgeryState = state
  if (!activeMountedSurgeryScene) return
  activeMountedSurgeryScene.setSnapshot(state.snapshot)
  activeMountedSurgeryScene.setMode(state.mode)
  activeMountedSurgeryScene.setSelectedLayer(state.selectedLayer)
  activeMountedSurgeryScene.setAccentMode(state.accent)
  activeMountedSurgeryScene.setFrozen(state.frozen)
  activeMountedSurgeryScene.setShowLabels(state.showLabels)
}

export const isSurgeryPopoutWindowMode = (): boolean => {
  if (typeof window === "undefined") return false
  try {
    const params = new URLSearchParams(window.location.search)
    return params.get("mode") === "surgery-3d-popout" || params.get("view") === "surgery"
  } catch (err) {
    recordNonFatalError("web/surgery-studio", err, "parse-popout-query")
    return false
  }
}

export const resolveEffectiveSurgerySnapshot = (model: AppModel): SurgeryStudioSnapshot => {
  const srv = model.localModel?.qwen4?.server
  const base =
    model.surgeryStudioSnapshot &&
    model.surgeryStudioSnapshot.modelFamily === model.surgeryStudioFamily &&
    model.surgeryStudioSnapshot.selectedArmId === model.surgeryStudioArmId &&
    model.surgeryStudioSnapshot.protectEditedPreview === model.surgeryStudioProtectEdited
      ? model.surgeryStudioSnapshot
      : makeDefaultSurgeryStudioSnapshot({
          modelFamily: model.surgeryStudioFamily,
          selectedArmId: model.surgeryStudioArmId,
          protectEditedPreview: model.surgeryStudioProtectEdited,
          activeLoraPath: srv?.activeLoraPath ?? null,
          activeScorecard: srv?.activeSurgicalScorecard ?? null
        })
  return base
}

export type SurgeryCanvasSignal =
  | { readonly kind: "mode"; readonly mode: SurgeryVizMode; readonly layerIndex?: number }
  | { readonly kind: "arm"; readonly armId: "arm1_base" | "arm2_spellbreaker" | "arm3_psionic" }
  | { readonly kind: "toggle_accent" }
  | { readonly kind: "toggle_freeze" }

export const AttachSurgeryEffect3dCanvas = Mount.makeStream(
  "openagents/AttachSurgeryEffect3dCanvas",
  {},
  (hostEl: HTMLElement) =>
    Stream.callback<SurgeryCanvasSignal>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let cancelled = false
          let mounted: MountedSurgeryVizScene | null = null

          void activeLoadSurgeryVizModule()
            .then(async (mod) => {
              if (cancelled) return
              const init = pendingLatestSurgeryState
              const scene = await mod.mountSurgeryVizScene(
                hostEl,
                {
                  onSelectMode: (mode, layerIndex) => {
                    if (cancelled) return
                    Queue.offerUnsafe(queue, {
                      kind: "mode",
                      mode,
                      ...(layerIndex !== undefined ? { layerIndex } : {})
                    })
                  },
                  onSelectArm: (armId) => {
                    if (cancelled) return
                    Queue.offerUnsafe(queue, { kind: "arm", armId })
                  },
                  onToggleAccent: () => {
                    if (!cancelled) Queue.offerUnsafe(queue, { kind: "toggle_accent" })
                  },
                  onToggleFreeze: () => {
                    if (!cancelled) Queue.offerUnsafe(queue, { kind: "toggle_freeze" })
                  }
                },
                init
                  ? {
                      initialSnapshot: init.snapshot,
                      initialMode: init.mode,
                      initialLayer: init.selectedLayer,
                      initialAccent: init.accent
                    }
                  : undefined
              )
              if (cancelled) {
                await scene.dispose()
                return
              }
              mounted = scene
              activeMountedSurgeryScene = scene
              if (pendingLatestSurgeryState) {
                syncMountedSurgeryVizScene(pendingLatestSurgeryState)
              }
            })
            .catch((err) => {
              recordNonFatalError("web/surgery-studio", err, "mount-3d-scene")
            })

          return () => {
            cancelled = true
            if (activeMountedSurgeryScene === mounted) {
              activeMountedSurgeryScene = null
            }
            if (mounted) {
              const toDispose = mounted
              mounted = null
              void toDispose.dispose().catch((err) => {
                recordNonFatalError("web/surgery-studio", err, "dispose-3d-scene")
              })
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export const fetchSurgeryStudioSnapshotCmd = Command.make(
  "openagents/FetchSurgeryStudioSnapshot",
  {
    args: {
      modelFamily: Schema.String,
      selectedArmId: Schema.Literals(["arm1_base", "arm2_spellbreaker", "arm3_psionic"]),
      protectEditedPreview: Schema.Boolean
    }
  },
  ({ modelFamily, selectedArmId, protectEditedPreview }) =>
    Effect.promise<AppMsg>(async () => {
      const fam: SurgeryModelFamily = (SURGERY_MODEL_FAMILIES as ReadonlyArray<string>).includes(
        modelFamily
      )
        ? (modelFamily as SurgeryModelFamily)
        : "qwen4"
      const fallback = makeDefaultSurgeryStudioSnapshot({
        modelFamily: fam,
        selectedArmId,
        protectEditedPreview
      })
      if (!isElectronLocalModelHost()) {
        return AppMsg.SurgeryStudioSnapshotSynced({ snapshot: fallback, poppedOut: false })
      }
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SurgeryStudioSnapshotSynced({ snapshot: fallback, poppedOut: false })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("surgeryStudioGetSnapshot", {
          modelFamily: fam,
          selectedArmId,
          protectEditedPreview
        })
        if (res?.["ok"] === true && typeof res["snapshot"] === "object" && res["snapshot"] !== null) {
          return AppMsg.SurgeryStudioSnapshotSynced({
            snapshot: res["snapshot"] as SurgeryStudioSnapshot,
            poppedOut: res["poppedOut"] === true
          })
        }
        return AppMsg.SurgeryStudioSnapshotSynced({ snapshot: fallback, poppedOut: false })
      } catch (err) {
        recordNonFatalError("web/surgery-studio", err, "fetch-snapshot")
        return AppMsg.SurgeryStudioSnapshotSynced({ snapshot: fallback, poppedOut: false })
      }
    })
)

export const setSurgeryStudioPopoutCmd = Command.make(
  "openagents/SetSurgeryStudioPopout",
  {
    args: {
      poppedOut: Schema.Boolean
    }
  },
  ({ poppedOut }) =>
    Effect.promise<AppMsg>(async () => {
      if (!isElectronLocalModelHost()) {
        return AppMsg.SurgeryStudioPopoutSettled({ poppedOut: false })
      }
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SurgeryStudioPopoutSettled({ poppedOut: false })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("surgeryStudioSetPopout", {
          poppedOut
        })
        return AppMsg.SurgeryStudioPopoutSettled({ poppedOut: res?.["poppedOut"] === true })
      } catch (err) {
        recordNonFatalError("web/surgery-studio", err, "set-popout")
        return AppMsg.SurgeryStudioPopoutSettled({ poppedOut: false })
      }
    })
)

export const hotSwapSurgeryArmCmd = Command.make(
  "openagents/HotSwapSurgeryArm",
  {
    args: {
      armId: Schema.Literals(["arm1_base", "arm2_spellbreaker", "arm3_psionic"]),
      modelFamily: Schema.String,
      adapterPath: Schema.NullOr(Schema.String),
      baseModelSha256: Schema.String
    }
  },
  ({ armId, modelFamily, adapterPath, baseModelSha256 }) =>
    Effect.promise<AppMsg>(async () => {
      const fam: SurgeryModelFamily = (SURGERY_MODEL_FAMILIES as ReadonlyArray<string>).includes(
        modelFamily
      )
        ? (modelFamily as SurgeryModelFamily)
        : "qwen4"
      if (!isElectronLocalModelHost()) {
        return AppMsg.SurgeryStudioHotSwapSettled({
          ok: false,
          note: "Live --lora hot-swap requires OpenAgents Desktop with local Psionic serving."
        })
      }
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SurgeryStudioHotSwapSettled({
          ok: false,
          note: "Desktop IPC bridge unavailable."
        })
      }
      try {
        if (armId === "arm1_base") {
          const res = await bridge.invokeIde<Record<string, unknown>>(
            "localModelSetSurgicalLora",
            { spec: null }
          )
          return AppMsg.SurgeryStudioHotSwapSettled({
            ok: res?.["ok"] === true,
            note:
              res?.["ok"] === true
                ? "Reverted local serve to untouched Stock Base (0 LoRA overhead)."
                : String(res?.["error"] ?? "Failed to unload active LoRA.")
          })
        }

        if (!adapterPath || adapterPath.trim().length === 0) {
          return AppMsg.SurgeryStudioHotSwapSettled({
            ok: false,
            note: "Adapter weights not yet downloaded locally for this arm."
          })
        }
        const snap = makeDefaultSurgeryStudioSnapshot({ modelFamily: fam, selectedArmId: armId })
        const arm = snap.arms.find((a) => a.armId === armId)
        if (!arm) {
          return AppMsg.SurgeryStudioHotSwapSettled({ ok: false, note: "Unknown arm." })
        }
        const manifest = buildArmManifest(arm, baseModelSha256, fam)
        const res = await bridge.invokeIde<Record<string, unknown>>(
          "localModelSetSurgicalLora",
          {
            spec: {
              adapterPath,
              manifest,
              baseModelSha256
            },
            ensureRunning: false,
            fallbackRestart: true
          }
        )
        return AppMsg.SurgeryStudioHotSwapSettled({
          ok: res?.["ok"] === true,
          note:
            res?.["ok"] === true
              ? `Hot-loaded ${arm.shortLabel} via fail-closed POST /v1/lora.`
              : String(res?.["error"] ?? "Fail-closed admission refused adapter.")
        })
      } catch (err) {
        return AppMsg.SurgeryStudioHotSwapSettled({
          ok: false,
          note: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const commissionSurgeryJobCmd = Command.make(
  "openagents/CommissionSurgeryJob",
  {
    args: {
      modelFamily: Schema.String,
      objectiveProfile: Schema.String,
      baseModelSha256: Schema.String,
      varKeep: Schema.Number,
      maxRank: Schema.Number,
      maxKlNats: Schema.Number,
      usdCapCents: Schema.Number
    }
  },
  (args) =>
    Effect.promise<AppMsg>(async () => {
      const fam: SurgeryModelFamily = (SURGERY_MODEL_FAMILIES as ReadonlyArray<string>).includes(
        args.modelFamily
      )
        ? (args.modelFamily as SurgeryModelFamily)
        : "qwen4"
      const localFallbackJob = {
        jobId: `surg_${fam}_${Date.now().toString(36)}`,
        modelFamily: fam,
        objectiveProfile: args.objectiveProfile,
        usdCapCents: args.usdCapCents,
        varKeep: args.varKeep,
        maxRank: args.maxRank,
        maxKlNats: args.maxKlNats,
        status: "queued" as const,
        createdAtMs: Date.now()
      }
      if (!isElectronLocalModelHost()) {
        return AppMsg.SurgeryStudioJobCommissioned({
          ok: true,
          note: `Queued ${localFallbackJob.jobId} ($${(args.usdCapCents / 100).toFixed(2)} cap).`,
          job: localFallbackJob
        })
      }
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SurgeryStudioJobCommissioned({
          ok: true,
          note: `Queued ${localFallbackJob.jobId}.`,
          job: localFallbackJob
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>(
          "surgeryStudioCommissionJob",
          args
        )
        const job =
          typeof res?.["job"] === "object" && res["job"] !== null
            ? (res["job"] as typeof localFallbackJob)
            : localFallbackJob
        return AppMsg.SurgeryStudioJobCommissioned({
          ok: res?.["ok"] === true,
          note:
            res?.["ok"] === true
              ? `Commissioned ${job.jobId} ($${(job.usdCapCents / 100).toFixed(2)} cap).`
              : String(res?.["error"] ?? "Failed to queue surgical job."),
          job
        })
      } catch (err) {
        return AppMsg.SurgeryStudioJobCommissioned({
          ok: false,
          note: err instanceof Error ? err.message : String(err),
          job: localFallbackJob
        })
      }
    })
)
