import {
  canApplySafeBoundaryOta,
  decodePsb1Continuation,
  encodePsb1Snapshot,
  isAdmittedOtaAssetPath,
  OTA_HEALTH_WINDOW_MS,
  OTA_MAX_QUARANTINE_STRIKES
} from "@openagentsinc/coalesce"
import { Schema } from "effect"
import { DEMO_RUNTIME_FINGERPRINT } from "../shared/demoSchemas.ts"

export const OtaActionIdSchema = Schema.Literals([
  "stage_pmu1",
  "swap_psb1",
  "inject_bad_wgsl",
  "second_strike",
  "reset"
])
export type OtaActionId = typeof OtaActionIdSchema.Type

export const OtaSimStateSchema = Schema.Struct({
  embeddedBundle: Schema.String,
  activeSlot: Schema.Literals(["embedded", "active_ota"]),
  activeBundle: Schema.String,
  stagedBundle: Schema.NullOr(Schema.String),
  strikes: Schema.Number,
  quarantinedBundle: Schema.NullOr(Schema.String),
  quarantinedShaderDigest: Schema.NullOr(Schema.String),
  watchdogWindowMs: Schema.Number,
  wgslStatus: Schema.Literals(["ok", "failed"]),
  composerDraft: Schema.String,
  scrollOffsetPt: Schema.Number,
  psb1EnvelopeBytes: Schema.Number,
  psb1Restored: Schema.Boolean,
  lastEvent: Schema.String
})
export type OtaSimState = typeof OtaSimStateSchema.Type

const INITIAL_DRAFT = "Preserve WebGPU orb uniforms across OTA swap"

function roundTripPsb1Draft(draft: string, scrollOffsetPt: number): {
  readonly byteLength: number
  readonly restoredDraft: string
  readonly safeBoundary: boolean
} {
  const encoded = encodePsb1Snapshot({
    schemaVersion: 1,
    runtimeFingerprint: DEMO_RUNTIME_FINGERPRINT,
    activeSessionId: "sess_coalesce_01",
    composerDraft: draft,
    scrollOffsetPt,
    isFollowingTail: true
  })
  const safeBoundary = canApplySafeBoundaryOta({
    voiceActive: false,
    turnActive: false,
    approvalPending: false,
    hasUnsentDraft: draft.length > 0,
    psb1SnapshotPersisted: encoded.byteLength > 16
  })
  const decoded = decodePsb1Continuation(encoded, {
    expectedRuntimeFingerprint: DEMO_RUNTIME_FINGERPRINT
  })
  return {
    byteLength: encoded.byteLength,
    restoredDraft: decoded.composerDraft,
    safeBoundary
  }
}

export const INITIAL_OTA_SIM_STATE: OtaSimState = (() => {
  const psb1 = roundTripPsb1Draft(INITIAL_DRAFT, 360)
  return {
    embeddedBundle: "pmu1-gen-40",
    activeSlot: "active_ota",
    activeBundle: "pmu1-gen-41",
    stagedBundle: null,
    strikes: 0,
    quarantinedBundle: null,
    quarantinedShaderDigest: null,
    watchdogWindowMs: OTA_HEALTH_WINDOW_MS,
    wgslStatus: "ok",
    composerDraft: psb1.restoredDraft,
    scrollOffsetPt: 360,
    psb1EnvelopeBytes: psb1.byteLength,
    psb1Restored: true,
    lastEvent: "Active slot pmu1-gen-41 healthy (Ed25519 verified, 0 strikes)."
  }
})()

export function stepOtaSimulation(
  state: OtaSimState,
  action: OtaActionId
): OtaSimState {
  const draft = state.composerDraft.trim().length > 0 ? state.composerDraft : INITIAL_DRAFT
  const psb1 = roundTripPsb1Draft(draft, state.scrollOffsetPt)
  const wgslAssetAdmitted =
    isAdmittedOtaAssetPath("assets/presence-orb.wgsl") &&
    !isAdmittedOtaAssetPath("native/illegal.wasm")

  if (action === "reset") {
    return {
      ...INITIAL_OTA_SIM_STATE,
      composerDraft: psb1.restoredDraft,
      psb1EnvelopeBytes: psb1.byteLength
    }
  }

  if (action === "stage_pmu1") {
    return {
      ...state,
      stagedBundle: "pmu1-gen-42",
      strikes: 0,
      wgslStatus: "ok",
      composerDraft: psb1.restoredDraft,
      psb1EnvelopeBytes: psb1.byteLength,
      psb1Restored: true,
      lastEvent: `Staged signed pmu1-gen-42 (.wgsl admitted: ${String(wgslAssetAdmitted)}, .wasm/.dylib blocked).`
    }
  }

  if (action === "swap_psb1") {
    const promoted = state.stagedBundle ?? "pmu1-gen-42"
    return {
      ...state,
      activeSlot: "active_ota",
      activeBundle: promoted === "pmu1-gen-43" ? "pmu1-gen-42" : promoted,
      stagedBundle: null,
      strikes: 0,
      wgslStatus: "ok",
      composerDraft: psb1.restoredDraft,
      psb1EnvelopeBytes: psb1.byteLength,
      psb1Restored: psb1.safeBoundary,
      lastEvent: `Promoted pmu1-gen-42 in 30s window; PSB1 (${psb1.byteLength} B FNV-1a-64) restored draft intact.`
    }
  }

  if (action === "inject_bad_wgsl") {
    const healthyFallback =
      state.activeBundle === "pmu1-gen-43" ? "pmu1-gen-42" : state.activeBundle
    return {
      ...state,
      activeSlot: "active_ota",
      activeBundle: healthyFallback,
      stagedBundle: "pmu1-gen-43",
      strikes: 1,
      wgslStatus: "failed",
      composerDraft: psb1.restoredDraft,
      psb1EnvelopeBytes: psb1.byteLength,
      psb1Restored: true,
      lastEvent: `Strike 1/${OTA_MAX_QUARANTINE_STRIKES}: pmu1-gen-43 WGSL compile failed in 30s window -> rolled back to ${healthyFallback} with PSB1 draft preserved.`
    }
  }

  // action === "second_strike"
  const healthyFallback =
    state.activeBundle === "pmu1-gen-43" ? "pmu1-gen-42" : state.activeBundle
  return {
    ...state,
    activeSlot: "active_ota",
    activeBundle: healthyFallback,
    stagedBundle: null,
    strikes: OTA_MAX_QUARANTINE_STRIKES,
    quarantinedBundle: "pmu1-gen-43",
    quarantinedShaderDigest: "sha256:bad_wgsl_43",
    wgslStatus: "failed",
    composerDraft: psb1.restoredDraft,
    psb1EnvelopeBytes: psb1.byteLength,
    psb1Restored: true,
    lastEvent: `Strike ${OTA_MAX_QUARANTINE_STRIKES}/${OTA_MAX_QUARANTINE_STRIKES}: pmu1-gen-43 + sha256:bad_wgsl_43 permanently quarantined; ${healthyFallback} active & PSB1 draft intact.`
  }
}

export function updateOtaDraftState(state: OtaSimState, nextDraft: string): OtaSimState {
  const psb1 = roundTripPsb1Draft(nextDraft, state.scrollOffsetPt)
  return {
    ...state,
    composerDraft: psb1.restoredDraft,
    psb1EnvelopeBytes: psb1.byteLength,
    psb1Restored: psb1.safeBoundary
  }
}

export function formatOtaLedgerJson(state: OtaSimState): string {
  return JSON.stringify(
    {
      envelopeFormat: "PMU1-v1",
      runtimeFingerprint: `${DEMO_RUNTIME_FINGERPRINT.slice(0, 16)}…`,
      slots: {
        embedded: state.embeddedBundle,
        active_ota: state.activeBundle,
        staged_ota: state.stagedBundle
      },
      healthWindowMs: state.watchdogWindowMs,
      strikes: `${state.strikes}/${OTA_MAX_QUARANTINE_STRIKES}`,
      wgslCompilation: state.wgslStatus,
      quarantined:
        state.quarantinedBundle !== null
          ? {
              bundle: state.quarantinedBundle,
              shaderDigest: state.quarantinedShaderDigest
            }
          : null,
      psb1Continuation: {
        magic: "PSB1",
        envelopeBytes: state.psb1EnvelopeBytes,
        scrollOffsetPt: state.scrollOffsetPt,
        composerDraft: state.composerDraft
      }
    },
    null,
    2
  )
}
