// Firm reason: 6 (Effect UI update handlers for the Behavioral Surgery 3D Studio: 5 modes, multi-family selector, 3-arm observatory, fail-closed hot-swap, and marketplace commissioning).
import {
  SURGERY_MODEL_FAMILIES,
  type SurgeryModelFamily,
  type SurgeryStudioSnapshot
} from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import {
  commissionSurgeryJobCmd,
  fetchSurgeryStudioSnapshotCmd,
  hotSwapSurgeryArmCmd,
  resolveEffectiveSurgerySnapshot,
  setSurgeryStudioPopoutCmd
} from "../surgeryStudioHelpers.ts"
import { defineAppUpdateHandlers } from "./types.ts"
import type { AppModel } from "../schemas.ts"

export const tryHandleVizOrSurgerySlash = <
  Ctx extends { readonly model: AppModel; readonly evolve: (patch: Partial<AppModel>) => unknown }
>(
  $: Ctx,
  prompt: string
): ReturnType<Ctx["evolve"]> | null => {
  const trimmed = prompt.trim()
  if (trimmed === "/viz") {
    return (
      $.model.rightPaneMode === "qwen4_inference"
        ? $.evolve({ rightPaneMode: "closed" as const, rightPaneExpanded: false })
        : $.evolve({
            activeView: "chat" as const,
            settingsOpen: false,
            rightPaneMode: "qwen4_inference" as const
          })
    ) as ReturnType<Ctx["evolve"]>
  }
  if (trimmed === "/surgery") {
    return (
      $.model.rightPaneMode === "surgery_studio"
        ? $.evolve({ rightPaneMode: "closed" as const, rightPaneExpanded: false })
        : $.evolve({
            activeView: "chat" as const,
            settingsOpen: false,
            rightPaneMode: "surgery_studio" as const
          })
    ) as ReturnType<Ctx["evolve"]>
  }
  return null
}

export const surgeryStudioHandlers = defineAppUpdateHandlers({
  ToggledSurgeryStudio: ($) => {
    const nextMode =
      $.model.rightPaneMode === "surgery_studio"
        ? ("closed" as const)
        : ("surgery_studio" as const)
    const nextModel = {
      ...$.model,
      rightPaneMode: nextMode,
      ...(nextMode === "surgery_studio"
        ? { activeView: "chat" as const, settingsOpen: false }
        : { rightPaneExpanded: false })
    }
    if (nextMode === "surgery_studio") {
      return $.set(nextModel).run(
        fetchSurgeryStudioSnapshotCmd.make({
          modelFamily: $.model.surgeryStudioFamily,
          selectedArmId: $.model.surgeryStudioArmId,
          protectEditedPreview: $.model.surgeryStudioProtectEdited
        })
      )
    }
    return nextModel
  },

  OpenedSurgeryStudio: ($, { mode, armId }) => {
    const nextArm = armId ?? $.model.surgeryStudioArmId
    const nextMode = mode ?? $.model.surgeryStudioMode
    return $.set({
      ...$.model,
      activeView: "chat" as const,
      settingsOpen: false,
      rightPaneMode: "surgery_studio" as const,
      surgeryStudioMode: nextMode,
      surgeryStudioArmId: nextArm,
      surgeryStudioSubpanel: "inspector" as const
    }).run(
      fetchSurgeryStudioSnapshotCmd.make({
        modelFamily: $.model.surgeryStudioFamily,
        selectedArmId: nextArm,
        protectEditedPreview: $.model.surgeryStudioProtectEdited
      })
    )
  },

  ClosedSurgeryStudio: ($) => ({
    ...$.model,
    rightPaneMode:
      $.model.rightPaneMode === "surgery_studio" ? ("closed" as const) : $.model.rightPaneMode,
    rightPaneExpanded:
      $.model.rightPaneMode === "surgery_studio" ? false : $.model.rightPaneExpanded
  }),

  SurgeryStudioSelectedMode: ($, { mode, layerIndex }) => ({
    ...$.model,
    surgeryStudioMode: mode,
    ...(layerIndex !== undefined
      ? { surgeryStudioSelectedLayer: Math.max(0, Math.min(61, Math.round(layerIndex))) }
      : {})
  }),

  SurgeryStudioSelectedFamily: ($, { modelFamily }) => {
    const fam: SurgeryModelFamily = (SURGERY_MODEL_FAMILIES as ReadonlyArray<string>).includes(
      modelFamily
    )
      ? (modelFamily as SurgeryModelFamily)
      : "qwen4"
    return $.set({
      ...$.model,
      surgeryStudioFamily: fam,
      surgeryStudioSelectedLayer: 3,
      surgeryStudioStatusNote: null
    }).run(
      fetchSurgeryStudioSnapshotCmd.make({
        modelFamily: fam,
        selectedArmId: $.model.surgeryStudioArmId,
        protectEditedPreview: $.model.surgeryStudioProtectEdited
      })
    )
  },

  SurgeryStudioSelectedArm: ($, { armId }) =>
    $.set({
      ...$.model,
      surgeryStudioArmId: armId,
      surgeryStudioStatusNote: null
    }).run(
      fetchSurgeryStudioSnapshotCmd.make({
        modelFamily: $.model.surgeryStudioFamily,
        selectedArmId: armId,
        protectEditedPreview: $.model.surgeryStudioProtectEdited
      })
    ),

  SurgeryStudioSelectedLayer: ($, { layerIndex }) => ({
    ...$.model,
    surgeryStudioSelectedLayer: Math.max(0, Math.min(61, Math.round(layerIndex))),
    surgeryStudioMode: "surface" as const
  }),

  SurgeryStudioToggledProtectEdited: ($) => {
    const next = !$.model.surgeryStudioProtectEdited
    return $.set({
      ...$.model,
      surgeryStudioProtectEdited: next
    }).run(
      fetchSurgeryStudioSnapshotCmd.make({
        modelFamily: $.model.surgeryStudioFamily,
        selectedArmId: $.model.surgeryStudioArmId,
        protectEditedPreview: next
      })
    )
  },

  SurgeryStudioToggledAccent: ($) => ({
    ...$.model,
    surgeryStudioAccent:
      $.model.surgeryStudioAccent === "cyan" ? ("monochrome" as const) : ("cyan" as const)
  }),

  SurgeryStudioToggledFreeze: ($) => ({
    ...$.model,
    surgeryStudioFrozen: !$.model.surgeryStudioFrozen
  }),

  SurgeryStudioToggledLabels: ($) => ({
    ...$.model,
    surgeryStudioShowLabels: !$.model.surgeryStudioShowLabels
  }),

  SurgeryStudioToggledDetails: ($, { open }) => ({
    ...$.model,
    surgeryStudioDetailsOpen: open
  }),

  SurgeryStudioSwitchedSubpanel: ($, { subpanel }) => ({
    ...$.model,
    surgeryStudioSubpanel: subpanel
  }),

  SurgeryStudioRequestedPopout: ($, { poppedOut }) =>
    $.set($.model).run(setSurgeryStudioPopoutCmd.make({ poppedOut })),

  SurgeryStudioPopoutSettled: ($, { poppedOut }) => ({
    ...$.model,
    surgeryStudioPoppedOut: poppedOut,
    ...(poppedOut && $.model.rightPaneMode === "surgery_studio"
      ? { rightPaneMode: "closed" as const, rightPaneExpanded: false }
      : {})
  }),

  SurgeryStudioSnapshotSynced: ($, { snapshot, poppedOut }) => ({
    ...$.model,
    surgeryStudioSnapshot: snapshot as SurgeryStudioSnapshot,
    surgeryStudioPoppedOut: poppedOut
  }),

  SurgeryStudioRequestedHotSwap: ($, { armId }) => {
    const snap = resolveEffectiveSurgerySnapshot($.model)
    const arm = snap.arms.find((a) => a.armId === armId)
    return $.set({
      ...$.model,
      surgeryStudioArmId: armId,
      surgeryStudioHotSwapBusy: true,
      surgeryStudioStatusNote: null
    }).run(
      hotSwapSurgeryArmCmd.make({
        armId,
        modelFamily: snap.modelFamily,
        adapterPath: arm?.adapterPath ?? null,
        baseModelSha256: snap.baseModelSha256
      })
    )
  },

  SurgeryStudioHotSwapSettled: ($, { ok, note }) =>
    $.set({
      ...$.model,
      surgeryStudioHotSwapBusy: false,
      surgeryStudioStatusNote: note
    }).run(
      ...(ok
        ? [
            fetchSurgeryStudioSnapshotCmd.make({
              modelFamily: $.model.surgeryStudioFamily,
              selectedArmId: $.model.surgeryStudioArmId,
              protectEditedPreview: $.model.surgeryStudioProtectEdited
            })
          ]
        : [])
    ),

  SurgeryStudioSubmittedCommission: ($, { objectiveProfile, varKeep, maxRank, maxKlNats, usdCapCents }) => {
    const snap = resolveEffectiveSurgerySnapshot($.model)
    return $.set({
      ...$.model,
      surgeryStudioStatusNote: "Queueing surgical run..."
    }).run(
      commissionSurgeryJobCmd.make({
        modelFamily: snap.modelFamily,
        objectiveProfile,
        baseModelSha256: snap.baseModelSha256,
        varKeep,
        maxRank,
        maxKlNats,
        usdCapCents
      })
    )
  },

  SurgeryStudioJobCommissioned: ($, { note, job }) => {
    const cur = resolveEffectiveSurgerySnapshot($.model)
    const nextSnap: SurgeryStudioSnapshot = {
      ...cur,
      recentCommissionedJobs: [
        job,
        ...cur.recentCommissionedJobs.filter((j) => j.jobId !== job.jobId)
      ].slice(0, 12)
    }
    return {
      ...$.model,
      surgeryStudioSnapshot: nextSnap,
      surgeryStudioStatusNote: note
    }
  }
})
