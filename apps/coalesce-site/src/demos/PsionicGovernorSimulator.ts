import {
  admitMobileModelLoad,
  MHP_MIB,
  OPENAGENTS_CLOUD_API_V1_BASE,
  runDeterministicAndBioRedact,
  validateOpenAgentsCloudBaseUrl,
  type MobileMemVerdict,
  type PsionicExecutionTier
} from "@openagentsinc/coalesce"
import { Schema } from "effect"

export const PsionicWorkloadIdSchema = Schema.Literals([
  "fezealot_gate",
  "parakeet_asr",
  "long_context_code"
])
export type PsionicWorkloadId = typeof PsionicWorkloadIdSchema.Type

export const PsionicHwConditionSchema = Schema.Literals([
  "nominal",
  "fair_thermal",
  "jetsam_over_45",
  "offline"
])
export type PsionicHwCondition = typeof PsionicHwConditionSchema.Type

export const PsionicGovernorStateSchema = Schema.Struct({
  workload: PsionicWorkloadIdSchema,
  hwCondition: PsionicHwConditionSchema,
  simulateLengthFinish: Schema.Boolean
})
export type PsionicGovernorState = typeof PsionicGovernorStateSchema.Type

export const INITIAL_PSIONIC_GOVERNOR_STATE: PsionicGovernorState = {
  workload: "fezealot_gate",
  hwCondition: "nominal",
  simulateLengthFinish: false
}

export interface PsionicWorkloadOption {
  readonly id: PsionicWorkloadId
  readonly label: string
  readonly modelName: string
}

export const PSIONIC_WORKLOAD_OPTIONS: ReadonlyArray<PsionicWorkloadOption> = [
  {
    id: "fezealot_gate",
    label: "FeZealotQ8 Gate <5ms",
    modelName: "zealot-gate-96m-q8-v1"
  },
  {
    id: "parakeet_asr",
    label: "Parakeet ASR",
    modelName: "parakeet-tdt-0.6b-pq8"
  },
  {
    id: "long_context_code",
    label: "Long-context code",
    modelName: "qwen4-35b-a3b / gemini-4-carbon"
  }
]

export interface PsionicHwOption {
  readonly id: PsionicHwCondition
  readonly label: string
}

export const PSIONIC_HW_OPTIONS: ReadonlyArray<PsionicHwOption> = [
  { id: "nominal", label: "Nominal" },
  { id: "fair_thermal", label: "Fair thermal" },
  { id: "jetsam_over_45", label: "Jetsam >45%" },
  { id: "offline", label: "Offline" }
]

export interface PsionicGovernorInspection {
  readonly activeTier: PsionicExecutionTier
  readonly tierLabel: string
  readonly admissionVerdict: MobileMemVerdict
  readonly budgetMib: number
  readonly maxSafeCtx: number
  readonly endpoint: string
  readonly latencyLabel: string
  readonly privacyPosture: string
  readonly finishReason: "stop" | "length"
  readonly droppedToolCalls: number
  readonly executedTools: number
  readonly toolSafetyVerdict: string
  readonly receiptJson: string
}

export function evaluatePsionicGovernor(
  state: PsionicGovernorState
): PsionicGovernorInspection {
  const hw =
    state.hwCondition === "nominal"
      ? {
          availableJetsamBytes: 2_048 * MHP_MIB,
          workingSetBytes: 1_536 * MHP_MIB,
          thermalState: 0,
          pairedHostReachable: true,
          cloudReachable: true
        }
      : state.hwCondition === "fair_thermal"
        ? {
            availableJetsamBytes: 1_536 * MHP_MIB,
            workingSetBytes: 1_152 * MHP_MIB,
            thermalState: 1,
            pairedHostReachable: state.workload !== "long_context_code",
            cloudReachable: true
          }
        : state.hwCondition === "jetsam_over_45"
          ? {
              availableJetsamBytes: 320 * MHP_MIB,
              workingSetBytes: 512 * MHP_MIB,
              thermalState: 2,
              pairedHostReachable: state.workload !== "long_context_code",
              cloudReachable: true
            }
          : {
              availableJetsamBytes: 2_048 * MHP_MIB,
              workingSetBytes: 1_536 * MHP_MIB,
              thermalState: 0,
              pairedHostReachable: false,
              cloudReachable: false
            }

  const reqSpec =
    state.workload === "fezealot_gate"
      ? {
          baseDirtyBytes: 32 * MHP_MIB,
          kvBytesPerToken: 4_096,
          requestedCtxTokens: 2_048
        }
      : state.workload === "parakeet_asr"
        ? {
            baseDirtyBytes: 48 * MHP_MIB,
            kvBytesPerToken: 8_192,
            requestedCtxTokens: 4_096
          }
        : state.hwCondition === "offline"
          ? {
              // Offline compact PQ4A edge pack with CPU lazy-mmap PLE
              baseDirtyBytes: 128 * MHP_MIB,
              kvBytesPerToken: 16_384,
              requestedCtxTokens: 4_096
            }
          : {
              baseDirtyBytes: 768 * MHP_MIB,
              kvBytesPerToken: 32_768,
              requestedCtxTokens: 65_536
            }

  const adm = admitMobileModelLoad({
    availableJetsamBytes: hw.availableJetsamBytes,
    workingSetBytes: hw.workingSetBytes,
    baseDirtyBytes: reqSpec.baseDirtyBytes,
    kvBytesPerToken: reqSpec.kvBytesPerToken,
    requestedCtxTokens: reqSpec.requestedCtxTokens,
    thermalState: hw.thermalState
  })

  const activeTier: PsionicExecutionTier =
    adm.verdict === "admitted"
      ? "LocalOnDevice"
      : hw.pairedHostReachable
        ? "PairedHost"
        : "OpenAgentsCloud"

  const cloudGoverned = validateOpenAgentsCloudBaseUrl(OPENAGENTS_CLOUD_API_V1_BASE)
  const localRedact = runDeterministicAndBioRedact(
    "Approve tool run on invoice $48.00 with key sk-live-demo99secret000000"
  )

  const tierLabel =
    activeTier === "LocalOnDevice"
      ? "LocalOnDevice"
      : activeTier === "PairedHost"
        ? "PairedHost (Mode 1)"
        : "OpenAgentsCloud (/api/v1)"

  const endpoint =
    activeTier === "LocalOnDevice"
      ? state.workload === "parakeet_asr"
        ? "parakeet-metal / Vulkan · clean mmap"
        : state.workload === "long_context_code"
          ? "qwen4-edge-pq4a · CPU lazy-mmap PLE"
          : "zealot-q8-simd-v1 · Metal / Vulkan"
      : activeTier === "PairedHost"
        ? "wss://studio-mac.local:4301 (OA3E v3)"
        : OPENAGENTS_CLOUD_API_V1_BASE

  const latencyLabel =
    activeTier === "LocalOnDevice"
      ? state.workload === "fezealot_gate"
        ? state.hwCondition === "fair_thermal"
          ? "4.4 ms"
          : "3.1 ms"
        : state.workload === "parakeet_asr"
          ? "10 ms tick"
          : "28 tok/s"
      : activeTier === "PairedHost"
        ? "14 ms LAN"
        : "64 ms TEE"

  const privacyPosture =
    activeTier === "LocalOnDevice"
      ? "0 network bytes · airplane-safe"
      : activeTier === "PairedHost"
        ? "OA3E PQ E2EE · 0 cloud bytes"
        : `Scrubbed (${localRedact.redactionCount} secret) · governed /api/v1`

  const finishReason: "stop" | "length" = state.simulateLengthFinish ? "length" : "stop"
  const droppedToolCalls = state.simulateLengthFinish ? 1 : 0
  const executedTools = state.simulateLengthFinish ? 0 : 1
  const toolSafetyVerdict = state.simulateLengthFinish
    ? 'Dropped 1 truncated call -> ToolInputError("truncated_by_length")'
    : "Complete arguments verified -> 1 tool executed"

  const budgetMib = Math.round(adm.budgetBytes / MHP_MIB)
  const receiptJson = JSON.stringify(
    {
      workload: state.workload,
      hardware: state.hwCondition,
      mhpVerdict: adm.verdict,
      dirtyCapMib: budgetMib,
      maxSafeCtx: adm.maxSafeCtx,
      routedTier: activeTier,
      endpoint,
      cloudApiGoverned: cloudGoverned,
      preOutboundRedactions: activeTier === "OpenAgentsCloud" ? localRedact.redactionCount : 0,
      finishReason,
      droppedToolCalls,
      executedTools,
      ...(state.simulateLengthFinish
        ? { error: "ToolInputError: truncated_by_length" }
        : {})
    },
    null,
    2
  )

  return {
    activeTier,
    tierLabel,
    admissionVerdict: adm.verdict,
    budgetMib,
    maxSafeCtx: adm.maxSafeCtx,
    endpoint,
    latencyLabel,
    privacyPosture,
    finishReason,
    droppedToolCalls,
    executedTools,
    toolSafetyVerdict,
    receiptJson
  }
}
