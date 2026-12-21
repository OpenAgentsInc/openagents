import { Data, Effect } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import type { MeshPrivacyTier } from "@openagentsinc/shared/mesh.ts"
import { applyVertexThinkingConfig } from "@openagentsinc/shared/vertex-thoughts.ts"
import type { SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { resolveRequestOrigin } from "../../mcp/OAuthServer.ts"
import type { AuthPrincipal } from "../Auth.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import { buildChildProcessEnv } from "../ServerEnvConfig.ts"
import {
  FleetTcoWakeupError,
  type FleetTcoWakeupControllerApi,
  type PrometheusEndpointConfig,
  type TcoPlaneName
} from "./fleetTcoWakeupController.ts"
import {
  FLEET_GPU_MAX_CTX_TOKENS,
  FLEET_INKLING_BASE_MAX_CTX_TOKENS,
  type DispatchSwarmCandidateFn,
  type FleetBackendConfig,
  type FleetModelFamily,
  type SelectedFleetCandidate,
  type SwarmAuditEnvelope
} from "./inferenceUpstreamDispatch.ts"
import type { MoaExecVerifierFn } from "./meshMoaCoordinator.ts"
import type { NostrRelayPublisherApi } from "./nostrRelayPublisher.ts"
import type { OaciSwarmDispatcher } from "./oaciSwarmDispatch.ts"
import {
  parseFleetModelSelector,
  type FleetAtLevel,
  type FleetRequestPriority,
  type FleetSwarmMode,
  type ModeS2SplitPlan,
  type OaFleetRouter
} from "./oaFleetRouter.ts"
import {
  extractLatestUserQuery,
  FreeTierRateLimiter,
  hasWebSearchEnabled,
  INKLING_2_MINI_64K_MODEL_ID,
  INKLING_2_MINI_BASE_MODEL_ID,
  INKLING_2_MINI_MODEL_ID,
  INKLING_64K_MAX_CTX_TOKENS,
  INKLING_64K_MAX_OUTPUT_TOKENS,
  PlaygroundCheckpointRegistry,
  resolveBaseModelFamily,
  type PlaygroundCheckpointRecord
} from "./playgroundCheckpoints.ts"
import type { InferenceSplitTiming, PooledUpstreamClient } from "./upstreamPool.ts"

export interface SwarmIr7CheckVerdict {
  readonly verdict: "PA_VERDICT_PASS" | "PA_VERDICT_STRIKE"
  readonly verdictEvent?: SignedNostrEvent | undefined
  readonly reason?: string | undefined
}

export type SwarmIr7CheckerFn = (
  envelope: SwarmAuditEnvelope
) => Effect.Effect<SwarmIr7CheckVerdict> | Promise<SwarmIr7CheckVerdict>

export interface ModeS2SplitHeaderOverlay {
  readonly dispatchCandidates: ReadonlyArray<SelectedFleetCandidate>
  readonly requestHeaders: Readonly<Record<string, string>>
  readonly responseHeaders: Readonly<Record<string, string>>
}

export const buildModeS2SplitDispatchOverlay = (
  candidates: ReadonlyArray<SelectedFleetCandidate>,
  splitPlan: ModeS2SplitPlan | undefined
): ModeS2SplitHeaderOverlay => {
  if (!splitPlan || !splitPlan.ok || splitPlan.stages.length === 0) {
    return {
      dispatchCandidates: candidates,
      requestHeaders: {},
      responseHeaders: {}
    }
  }
  const topologyGenStr = String(splitPlan.topologyGen)
  const upstreamStagesJson = JSON.stringify(splitPlan.stages)
  const publicStagesJson = JSON.stringify(
    splitPlan.stages.map((s) => ({
      stageIndex: s.stageIndex,
      pylonId: s.pylonId,
      layerStart: s.layerStart,
      layerEnd: s.layerEnd,
      atLevel: s.atLevel,
      rttMs: s.rttMs
    }))
  )
  return {
    dispatchCandidates: candidates.length > 0 ? [candidates[0]!] : [],
    requestHeaders: {
      "x-psionic-topology-gen": topologyGenStr,
      "x-psionic-split-stages": upstreamStagesJson
    },
    responseHeaders: {
      "x-oa-topology-gen": topologyGenStr,
      "x-oa-split-stages": publicStagesJson
    }
  }
}

export const buildPrometheusEndpointsFromFleetBackends = (
  backends: ReadonlyArray<FleetBackendConfig>
): ReadonlyArray<PrometheusEndpointConfig> =>
  backends
    .filter((b) => b.metricsUrl.trim().length > 0)
    .map((b): PrometheusEndpointConfig => {
      const plane: TcoPlaneName =
        b.tier === "owned"
          ? "PLANE_0_OWNED"
          : b.tier === "tee_gpu"
            ? "PLANE_1_CLOUD_TEE"
            : b.tier === "tpu_us" || b.tier === "tpu_asia"
              ? "PLANE_2_CLOUD_TPU"
              : "PLANE_3_PYLON_SWARM"
      return {
        nodeId: b.id,
        plane,
        metricsUrl: b.metricsUrl,
        maxSlots: b.maxSlots
      }
    })

export const makeWakeupBeaconPublisher = (
  nostrPublisher: NostrRelayPublisherApi
): ((event: SignedNostrEvent) => Effect.Effect<void, FleetTcoWakeupError>) => {
  return (event) =>
    nostrPublisher.publishSignedEvent(event).pipe(
      Effect.flatMap((res) =>
        res.relaysAcked > 0 || res.relaysAttempted === 0
          ? Effect.void
          : Effect.fail(
              new FleetTcoWakeupError({
                code: "BEACON_PUBLISH_FAILED",
                message: `No Nostr relay accepted kind ${event.kind} wakeup beacon (${res.eventId}).`
              })
            )
      ),
      Effect.mapError((err) =>
        err instanceof FleetTcoWakeupError
          ? err
          : new FleetTcoWakeupError({
              code: "BEACON_PUBLISH_FAILED",
              message: err instanceof Error ? err.message : String(err)
            })
      )
    )
}

export class InferenceGatewayError extends Data.TaggedError("InferenceGatewayError")<{
  readonly message: string
}> {}

export const CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID = "openagents/pq4a-confidential" as const
export const PSIONIC_QWEN4_FLEET_MODEL_ID = "openagents/pq4a" as const
export const CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL = "qwen4-35b-a3b" as const
export const PSIONIC_DEEPSEEK_V41_MODEL_ID = "openagents/psionic-deepseek-v41-1214" as const
export const PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID = "openagents/psionic-deepseek-v41-1214-uncensored" as const
export const CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MODEL_ID = "openagents/psionic-deepseek-v41-1214-confidential" as const
export const CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MAYA_MODEL_ID = "openagents/psionic-deepseek-v41-1214-maya-confidential" as const
export const PSIONIC_DEEPSEEK_V41_UPSTREAM_MODEL = "deepseek-v4.1-flash-1214" as const
export const MUSE_GLIMMER_1_5_MODEL_ID = "openagents/muse-glimmer-1.5" as const
export const CONFIDENTIAL_MUSE_GLIMMER_1_5_MODEL_ID = "openagents/muse-glimmer-1.5-confidential" as const

export const isMuseGlimmerModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    clean === MUSE_GLIMMER_1_5_MODEL_ID ||
    clean === CONFIDENTIAL_MUSE_GLIMMER_1_5_MODEL_ID ||
    clean === "muse-glimmer-1.5" ||
    clean === "muse-glimmer-1.5-confidential" ||
    clean === "confidential/muse-glimmer-1.5" ||
    clean === "openagents/muse-glimmer" ||
    clean === "muse-glimmer" ||
    clean === "openagents/glimmer-1.5" ||
    clean === "openagents/glimmer"
  )
}

export const isPsionicDeepseekUncensoredModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    clean === PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID ||
    clean === "psionic-deepseek-v41-1214-uncensored" ||
    clean === "openagents/deepseek-v4.1-flash-1214-uncensored" ||
    clean === "deepseek-v4.1-flash-1214-uncensored" ||
    clean === "benthecarman/deepseek-v4.1-flash-1214-uncensored" ||
    clean === "openagents/psionic-deepseek-v41-uncensored" ||
    clean === "psionic-deepseek-v41-uncensored" ||
    clean === "cloud/psionic-deepseek-v41-1214-uncensored" ||
    clean === "psionic/deepseek-v4.1-flash-1214-uncensored" ||
    clean === "deepseek-v4.1-flash-uncensored" ||
    clean === "deepseek-v41-flash-uncensored" ||
    clean === "deepseek-v41-uncensored"
  )
}

export const isConfidentialPsionicDeepseekExactModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    clean === CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MODEL_ID ||
    clean === "psionic-deepseek-v41-1214-confidential" ||
    clean === "confidential/psionic-deepseek-v41-1214" ||
    clean === "openagents/psionic-deepseek-v41-confidential" ||
    clean === "psionic-deepseek-v41-confidential" ||
    clean === "deepseek-v4.1-flash-1214-confidential"
  )
}

export const isConfidentialPsionicDeepseekMayaModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    clean === CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MAYA_MODEL_ID ||
    clean === "psionic-deepseek-v41-1214-maya-confidential" ||
    clean === "confidential/psionic-deepseek-v41-1214-maya" ||
    clean === "openagents/psionic-deepseek-v41-maya-confidential" ||
    clean === "psionic-deepseek-v41-maya-confidential" ||
    clean === "deepseek-v4.1-flash-1214-maya-confidential" ||
    clean === "deepseek-v4.1-flash-1214-maya"
  )
}

export const isConfidentialPsionicModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    clean === CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID ||
    clean === "pq4a-confidential" ||
    clean === "confidential/pq4a" ||
    clean === "pq4a-tee" ||
    clean === "confidential/psionic-qwen4" ||
    clean === "confidential/psionic-qwen4-35b-a3b" ||
    isMuseGlimmerModel(clean)
  )
}

export const isPsionicDeepseekModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    isConfidentialPsionicDeepseekExactModel(clean) ||
    isConfidentialPsionicDeepseekMayaModel(clean) ||
    isPsionicDeepseekUncensoredModel(clean) ||
    clean === PSIONIC_DEEPSEEK_V41_MODEL_ID ||
    clean === "psionic-deepseek-v41-1214" ||
    clean === "cloud/psionic-deepseek-v41-1214" ||
    clean === "openagents/psionic-deepseek-v41" ||
    clean === "psionic-deepseek-v41" ||
    clean === "cloud/psionic-deepseek-v41" ||
    clean === "psionic/deepseek-v4.1-flash-1214" ||
    clean === PSIONIC_DEEPSEEK_V41_UPSTREAM_MODEL ||
    clean === "deepseek-ai/deepseek-v4.1-flash-1214" ||
    clean === "psionic/deepseek-v4.1-flash-1017" ||
    clean === "deepseek-v4.1-flash-1017" ||
    clean === "deepseek-ai/deepseek-v4.1-flash-1017" ||
    clean === "deepseek-v4.1-flash" ||
    clean === "deepseek-v41-flash" ||
    clean === "deepseek-v41"
  )
}

export const isInklingModel = (model: string): boolean => {
  const raw = model.trim().toLowerCase()
  const clean = raw.startsWith("openagents/") ? raw.slice("openagents/".length) : raw
  return (
    clean === INKLING_2_MINI_64K_MODEL_ID ||
    clean === INKLING_2_MINI_MODEL_ID ||
    clean === "inkling-2-mini-1m" ||
    clean === "psionic/inkling-2-mini" ||
    clean === "psionic/inkling-2-mini-64k" ||
    clean === "psionic/inkling-2-mini-1m" ||
    clean === "inkling-2-mini-uncensored-lora" ||
    clean === "inkling-2-mini-uncensored-maple" ||
    clean === "inkling-2-mini-uncensored-q4k" ||
    clean === "inkling-2-mini-uncensored-iq3s" ||
    clean === "inkling-2-mini-uncensored-iq2m" ||
    clean === "inkling-2-mini-abliterated-mix16g" ||
    clean === "inkling-2-mini-abliterated-mix12g" ||
    clean === INKLING_2_MINI_BASE_MODEL_ID ||
    clean === "psionic/inkling-2-mini-base"
  )
}

export const isCheckpointModelSlug = (model: string): boolean =>
  model.trim().toLowerCase().startsWith("ckpt:")

export const isPsionicFleetModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    isConfidentialPsionicModel(clean) ||
    isPsionicDeepseekModel(clean) ||
    isInklingModel(clean) ||
    isMuseGlimmerModel(clean) ||
    isCheckpointModelSlug(clean) ||
    clean === PSIONIC_QWEN4_FLEET_MODEL_ID ||
    clean === "pq4a" ||
    clean === "openagents/pq4a" ||
    clean === "cloud/pq4a" ||
    clean === "psionic-qwen4" ||
    clean === "openagents/psionic-qwen4" ||
    clean === "cloud/psionic-qwen4" ||
    clean === "psionic/qwen4-35b-a3b" ||
    clean === "qwen4-35b-a3b" ||
    clean === "qwen4-35b" ||
    clean === "qwen4-35b-a3b-q4" ||
    clean === "qwen4-35b-a3b-q4km" ||
    clean === "qwen4-35b-a3b-iq2xs" ||
    clean === "qwen4-35b-a3b-q8_0" ||
    clean === "mesh-moa" ||
    clean === "openagents/mesh-moa" ||
    clean === "psionic/mesh-moa"
  )
}

const STATIC_MODEL_QUANT_HINTS: Readonly<Record<string, string>> = {
  "qwen4-35b-a3b-q4km": "Q4_K_M",
  "qwen4-35b-a3b-iq2xs": "UD-IQ2_XS",
  "qwen4-35b-a3b-q8_0": "Q8_0",
  "inkling-2-mini-uncensored-q4k": "AD-Q4_K",
  "inkling-2-mini-uncensored-iq3s": "AD-IQ3_S",
  "inkling-2-mini-uncensored-iq2m": "AD-IQ2_M"
}

const STATIC_MODEL_LORA_DEFAULTS: Readonly<Record<string, string>> = {
  "inkling-2-mini-uncensored-lora": "inkling-2-mini-uncensored-lora",
  "inkling-2-mini-uncensored-maple": "inkling-2-mini-uncensored-maple"
}

export const INFERENCE_MODEL_MAP: Readonly<Record<string, string>> = {
  openagents: "google/gemini-4-neon",
  "openagents/cloud": "google/gemini-4-neon",
  "agent-q/agent-q": "google/gemini-4-neon",
  "agent-q": "google/gemini-4-neon",
  "google/gemini-4-neon": "google/gemini-4-neon",
  "gemini-4-neon": "google/gemini-4-neon",
  "google/gemini-4-carbon": "google/gemini-4-carbon",
  "gemini-4-carbon": "google/gemini-4-carbon",
  "google/gemini-helium": "google/gemini-helium",
  "gemini-helium": "google/gemini-helium",
  helium: "google/gemini-helium",
  "google/gemini-4-hydrogen": "google/gemini-4-hydrogen",
  "gemini-4-hydrogen": "google/gemini-4-hydrogen",
  "google/gemini-4-argon": "google/gemini-4-argon",
  "gemini-4-argon": "google/gemini-4-argon",
  "google/gemini-3.8-flash": "google/gemini-3.8-flash",
  "gemini-3.8-flash": "google/gemini-3.8-flash",
  "openagents/pq4a-confidential": CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  "pq4a-confidential": CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  "confidential/pq4a": CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  "pq4a-tee": CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  "confidential/psionic-qwen4": CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  "confidential/psionic-qwen4-35b-a3b": CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  "openagents/pq4a": PSIONIC_QWEN4_FLEET_MODEL_ID,
  pq4a: PSIONIC_QWEN4_FLEET_MODEL_ID,
  "cloud/pq4a": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "psionic-qwen4": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "openagents/psionic-qwen4": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "cloud/psionic-qwen4": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "psionic/qwen4-35b-a3b": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "qwen4-35b-a3b": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "qwen4-35b": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "qwen4-35b-a3b-q4": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "qwen4-35b-a3b-q4km": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "qwen4-35b-a3b-iq2xs": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "qwen4-35b-a3b-q8_0": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "mesh-moa": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "openagents/mesh-moa": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "psionic/mesh-moa": PSIONIC_QWEN4_FLEET_MODEL_ID,
  "openagents/muse-glimmer-1.5": MUSE_GLIMMER_1_5_MODEL_ID,
  "openagents/muse-glimmer-1.5-confidential": MUSE_GLIMMER_1_5_MODEL_ID,
  "muse-glimmer-1.5": MUSE_GLIMMER_1_5_MODEL_ID,
  "muse-glimmer-1.5-confidential": MUSE_GLIMMER_1_5_MODEL_ID,
  "confidential/muse-glimmer-1.5": MUSE_GLIMMER_1_5_MODEL_ID,
  "openagents/muse-glimmer": MUSE_GLIMMER_1_5_MODEL_ID,
  "muse-glimmer": MUSE_GLIMMER_1_5_MODEL_ID,
  "openagents/glimmer-1.5": MUSE_GLIMMER_1_5_MODEL_ID,
  "openagents/glimmer": MUSE_GLIMMER_1_5_MODEL_ID,
  "openagents/psionic-deepseek-v41-1214-confidential": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "psionic-deepseek-v41-1214-confidential": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "confidential/psionic-deepseek-v41-1214": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "openagents/psionic-deepseek-v41-confidential": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "psionic-deepseek-v41-confidential": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-v4.1-flash-1214-confidential": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "openagents/psionic-deepseek-v41-1214-maya-confidential": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MAYA_MODEL_ID,
  "psionic-deepseek-v41-1214-maya-confidential": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MAYA_MODEL_ID,
  "confidential/psionic-deepseek-v41-1214-maya": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MAYA_MODEL_ID,
  "openagents/psionic-deepseek-v41-maya-confidential": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MAYA_MODEL_ID,
  "psionic-deepseek-v41-maya-confidential": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MAYA_MODEL_ID,
  "deepseek-v4.1-flash-1214-maya-confidential": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MAYA_MODEL_ID,
  "deepseek-v4.1-flash-1214-maya": CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MAYA_MODEL_ID,
  "openagents/psionic-deepseek-v41-1214-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "psionic-deepseek-v41-1214-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "openagents/deepseek-v4.1-flash-1214-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "deepseek-v4.1-flash-1214-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "benthecarman/deepseek-v4.1-flash-1214-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "openagents/psionic-deepseek-v41-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "psionic-deepseek-v41-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "cloud/psionic-deepseek-v41-1214-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "psionic/deepseek-v4.1-flash-1214-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "deepseek-v4.1-flash-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "deepseek-v41-flash-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "deepseek-v41-uncensored": PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
  "openagents/psionic-deepseek-v41-1214": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "psionic-deepseek-v41-1214": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "cloud/psionic-deepseek-v41-1214": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "psionic-deepseek-v41": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "openagents/psionic-deepseek-v41": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "cloud/psionic-deepseek-v41": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "psionic/deepseek-v4.1-flash-1214": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-v4.1-flash-1214": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-ai/deepseek-v4.1-flash-1214": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "psionic/deepseek-v4.1-flash-1017": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-v4.1-flash-1017": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-ai/deepseek-v4.1-flash-1017": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-v4.1-flash": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-v41-flash": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "deepseek-v41": PSIONIC_DEEPSEEK_V41_MODEL_ID,
  "openagents/inkling-2-mini-64k": INKLING_2_MINI_64K_MODEL_ID,
  "inkling-2-mini-64k": INKLING_2_MINI_64K_MODEL_ID,
  "psionic/inkling-2-mini-64k": INKLING_2_MINI_64K_MODEL_ID,
  "inkling-2-mini": INKLING_2_MINI_MODEL_ID,
  "openagents/inkling-2-mini-1m": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-1m": INKLING_2_MINI_MODEL_ID,
  "psionic/inkling-2-mini-1m": INKLING_2_MINI_MODEL_ID,
  "psionic/inkling-2-mini": INKLING_2_MINI_MODEL_ID,
  "openagents/inkling-2-mini": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-uncensored-lora": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-uncensored-maple": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-uncensored-q4k": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-uncensored-iq3s": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-uncensored-iq2m": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-abliterated-mix16g": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-abliterated-mix12g": INKLING_2_MINI_MODEL_ID,
  "inkling-2-mini-base": INKLING_2_MINI_BASE_MODEL_ID,
  "psionic/inkling-2-mini-base": INKLING_2_MINI_BASE_MODEL_ID,
  "openagents/inkling-2-mini-base": INKLING_2_MINI_BASE_MODEL_ID
}

export const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store, private",
      "x-content-type-options": "nosniff"
    }
  }).pipe(Effect.orDie)

export const buildExpectedRequestUrl = (req: HttpServerRequest.HttpServerRequest): string => {
  const candidate =
    typeof req.originalUrl === "string" &&
    (req.originalUrl.startsWith("https://") || req.originalUrl.startsWith("http://"))
      ? req.originalUrl
      : req.url
  if (candidate.startsWith("https://") || candidate.startsWith("http://")) return candidate
  const origin = resolveRequestOrigin(req.headers)
  const pathPart = candidate.startsWith("/") ? candidate : `/${candidate}`
  return `${origin}${pathPart}`
}

export const bindClientDisconnectAbort = (
  req: HttpServerRequest.HttpServerRequest,
  controller: AbortController
): (() => void) => {
  const rawSource = (req as { readonly source?: unknown }).source
  const clientSignal =
    typeof rawSource === "object" &&
    rawSource !== null &&
    "signal" in rawSource &&
    typeof (rawSource as { readonly signal?: unknown }).signal === "object" &&
    (rawSource as { readonly signal?: AbortSignal | null }).signal !== null &&
    typeof (rawSource as { readonly signal: AbortSignal }).signal.addEventListener === "function"
      ? (rawSource as { readonly signal: AbortSignal }).signal
      : undefined
  if (!clientSignal) {
    return () => {}
  }
  if (clientSignal.aborted) {
    controller.abort()
    return () => {}
  }
  const onClientAbort = (): void => {
    controller.abort()
  }
  const detach = (): void => {
    clientSignal.removeEventListener("abort", onClientAbort)
  }
  clientSignal.addEventListener("abort", onClientAbort, { once: true })
  controller.signal.addEventListener("abort", detach, { once: true })
  return detach
}

const parseHexPubkeySet = (raw: string | undefined): ReadonlySet<string> => {
  const out = new Set<string>()
  if (!raw) return out
  for (const part of raw.split(",")) {
    const trimmed = part.trim().toLowerCase()
    if (/^[0-9a-f]{64}$/.test(trimmed)) out.add(trimmed)
  }
  return out
}

export const isPrincipalAuthorizedForInference = (
  principal: AuthPrincipal,
  env: Readonly<Record<string, string | undefined>> = buildChildProcessEnv()
): boolean => {
  if (principal.authMethod === "dev_local") return true
  if (
    principal.meshApiKeyScopes !== undefined &&
    !principal.meshApiKeyScopes.includes("mesh:inference")
  ) {
    return false
  }
  if (principal.authMethod === "bearer" || principal.authMethod === "session_cookie") {
    return Boolean(
      (principal.workosUserId && principal.workosUserId.trim().length > 0) ||
        (principal.accountId && principal.accountId.trim().length > 0)
    )
  }
  if (principal.authMethod === "nip98") {
    const pk = (principal.nostrPubkey ?? "").trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(pk)) return false
    const allowed = new Set<string>([
      ...parseHexPubkeySet(env["OA_ADMIN_PUBKEYS"]),
      ...parseHexPubkeySet(env["OA_INFERENCE_PUBKEYS"])
    ])
    return allowed.has(pk)
  }
  return false
}

export type InferenceUpstreamTarget = "vertex" | "confidential_psionic" | "psionic_fleet"

export interface NormalizedInferenceRequest {
  readonly upstreamBody: Record<string, unknown>
  readonly model: string
  readonly rawBaseModel: string
  readonly modelFamily: FleetModelFamily
  readonly upstreamModelName: string
  readonly maxCtxTokens: number
  readonly isFreeTier: boolean
  readonly supportsVision: boolean
  readonly webSearchEnabled: boolean
  readonly webSearchQuery: string
  readonly resolvedCheckpoint?: PlaygroundCheckpointRecord | undefined
  readonly stream: boolean
  readonly isPrivate: boolean
  readonly preferOwned: boolean
  readonly targetPrivateHostId?: string | undefined
  readonly effectiveMinTier: MeshPrivacyTier
  readonly minAtLevel: FleetAtLevel
  readonly explicitSwarmMode: FleetSwarmMode | null
  readonly upstreamTarget: InferenceUpstreamTarget
  readonly requireZdr: boolean
  readonly requestedLoraId?: string | undefined
  readonly quantHint?: string | undefined
  readonly requestedPriority?: FleetRequestPriority | undefined
  readonly moaFanout?: number | undefined
  readonly modelParamsB?: number | undefined
}

export interface NormalizedCompletionsRequest {
  readonly upstreamBody: Record<string, unknown>
  readonly model: string
  readonly rawBaseModel: string
  readonly modelFamily: FleetModelFamily
  readonly upstreamModelName: string
  readonly maxCtxTokens: number
  readonly estimatedPromptTokens: number
  readonly resolvedCheckpoint?: PlaygroundCheckpointRecord | undefined
  readonly stream: boolean
  readonly isPrivate: boolean
  readonly preferOwned: boolean
  readonly targetPrivateHostId?: string | undefined
  readonly effectiveMinTier: MeshPrivacyTier
  readonly minAtLevel: FleetAtLevel
  readonly explicitSwarmMode: FleetSwarmMode | null
  readonly requireZdr: boolean
  readonly requestedLoraId?: string | undefined
  readonly quantHint?: string | undefined
  readonly requestedPriority?: FleetRequestPriority | undefined
  readonly moaFanout?: number | undefined
  readonly modelParamsB?: number | undefined
}

const stripInlineImagesForTextOnlyUpstream = (
  messages: ReadonlyArray<unknown>
): ReadonlyArray<unknown> =>
  messages.map((msg) => {
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return msg
    const rec = msg as Record<string, unknown>
    const content = rec["content"]
    if (!Array.isArray(content)) return msg
    let mutated = false
    const nextContent = content.map((part) => {
      if (typeof part !== "object" || part === null || Array.isArray(part)) return part
      const partRec = part as Record<string, unknown>
      const partType =
        typeof partRec["type"] === "string" ? partRec["type"].trim().toLowerCase() : ""
      if (partType === "image_url" || partType === "input_image" || partType === "file") {
        mutated = true
        return {
          type: "text",
          text: "[Attachment omitted: Confidential Cloud Psionic Qwen 4 Abliterated is text-only]"
        }
      }
      return part
    })
    return mutated ? { ...rec, content: nextContent } : msg
  })

const stripGatewayWebSearchTools = (tools: ReadonlyArray<unknown>): ReadonlyArray<unknown> =>
  tools.filter((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return true
    const typeStr =
      typeof (item as Record<string, unknown>)["type"] === "string"
        ? String((item as Record<string, unknown>)["type"]).trim().toLowerCase()
        : ""
    return typeStr !== "web_search" && typeStr !== "web_search_preview"
  })

const resolveModelDescriptor = (input: {
  readonly requestedModel: string
  readonly endpointKind: "chat" | "completions"
  readonly checkpointRegistry?: PlaygroundCheckpointRegistry | undefined
  readonly orgId?: string | undefined
  readonly extraCheckpoints?: ReadonlyArray<PlaygroundCheckpointRecord> | undefined
}):
  | {
      readonly ok: true
      readonly canonicalModel: string
      readonly upstreamModelName: string
      readonly modelFamily: FleetModelFamily
      readonly maxCtxTokens: number
      readonly maxOutputTokens: number
      readonly isFreeTier: boolean
      readonly forceZdr: boolean
      readonly supportsVision: boolean
      readonly checkpoint?: PlaygroundCheckpointRecord | undefined
    }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } => {
  const lower = input.requestedModel.trim().toLowerCase()
  if (lower.startsWith("ckpt:")) {
    const registry = input.checkpointRegistry ?? new PlaygroundCheckpointRegistry()
    const ckpt = registry.resolveForOrg(
      input.requestedModel,
      input.orgId ?? "",
      input.extraCheckpoints
    )
    if (!ckpt) {
      return {
        ok: false,
        status: 404,
        code: "checkpoint_not_found",
        error: `Checkpoint "${input.requestedModel}" was not found for this organization.`
      }
    }
    if (ckpt.quarantineStatus === "quarantined") {
      return {
        ok: false,
        status: 403,
        code: "checkpoint_quarantined",
        error: `Checkpoint "${ckpt.id}" is quarantined and cannot be served.`
      }
    }
    if (input.endpointKind === "chat" && ckpt.mode === "completions") {
      return {
        ok: false,
        status: 400,
        code: "raw_base_requires_completions",
        error: `Checkpoint "${ckpt.id}" is a raw completions adapter; call POST /api/v1/completions instead.`
      }
    }
    const baseSpec = resolveBaseModelFamily(ckpt.baseModel)
    const modelFamily: FleetModelFamily = baseSpec?.modelFamily ?? ckpt.modelFamily
    return {
      ok: true,
      canonicalModel: ckpt.id,
      upstreamModelName: baseSpec?.upstreamModel ?? ckpt.baseModel,
      modelFamily,
      maxCtxTokens: baseSpec?.maxCtxTokens ?? FLEET_GPU_MAX_CTX_TOKENS,
      maxOutputTokens: 16_384,
      isFreeTier: false,
      forceZdr: isConfidentialPsionicModel(ckpt.baseModel),
      supportsVision: baseSpec?.supportsVision ?? false,
      checkpoint: ckpt
    }
  }

  if (lower === "parakeet-tdt-0.6b-v3" || lower.startsWith("cohere-transcribe-")) {
    return {
      ok: false,
      status: 400,
      code: "audio_transcription_model_requires_asr_endpoint",
      error: `Model "${input.requestedModel}" is a speech-to-text ASR model. Use POST /api/audio/transcriptions instead of chat/text completions.`
    }
  }

  const mapped =
    INFERENCE_MODEL_MAP[lower] ??
    (lower.startsWith("openagents/")
      ? INFERENCE_MODEL_MAP[lower.slice("openagents/".length)]
      : INFERENCE_MODEL_MAP[`openagents/${lower}`])
  if (!mapped) {
    return {
      ok: false,
      status: 400,
      code: "unsupported_model",
      error: "this route does not serve that model"
    }
  }

  if (mapped === INKLING_2_MINI_64K_MODEL_ID) {
    return {
      ok: true,
      canonicalModel: INKLING_2_MINI_64K_MODEL_ID,
      upstreamModelName: INKLING_2_MINI_MODEL_ID,
      modelFamily: "inkling2_mini",
      maxCtxTokens: INKLING_64K_MAX_CTX_TOKENS,
      maxOutputTokens: INKLING_64K_MAX_OUTPUT_TOKENS,
      isFreeTier: false,
      forceZdr: true,
      supportsVision: true
    }
  }

  if (mapped === INKLING_2_MINI_MODEL_ID) {
    return {
      ok: true,
      canonicalModel: INKLING_2_MINI_MODEL_ID,
      upstreamModelName: INKLING_2_MINI_MODEL_ID,
      modelFamily: "inkling2_mini",
      maxCtxTokens: FLEET_GPU_MAX_CTX_TOKENS,
      maxOutputTokens: 16_384,
      isFreeTier: false,
      forceZdr: false,
      supportsVision: true
    }
  }

  if (mapped === INKLING_2_MINI_BASE_MODEL_ID) {
    if (input.endpointKind === "chat") {
      return {
        ok: false,
        status: 400,
        code: "raw_base_requires_completions",
        error:
          "inkling-2-mini-base is a raw base completion model. Use POST /api/v1/completions instead of /api/v1/chat/completions."
      }
    }
    return {
      ok: true,
      canonicalModel: INKLING_2_MINI_BASE_MODEL_ID,
      upstreamModelName: INKLING_2_MINI_BASE_MODEL_ID,
      modelFamily: "inkling2_mini_base",
      maxCtxTokens: FLEET_INKLING_BASE_MAX_CTX_TOKENS,
      maxOutputTokens: 16_384,
      isFreeTier: false,
      forceZdr: true,
      supportsVision: false
    }
  }

  if (
    mapped === CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MODEL_ID ||
    mapped === CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MAYA_MODEL_ID
  ) {
    if (input.endpointKind === "completions") {
      return {
        ok: false,
        status: 400,
        code: "unsupported_model",
        error: `Model "${mapped}" does not support raw /api/v1/completions.`
      }
    }
    const isMaya = mapped === CONFIDENTIAL_PSIONIC_DEEPSEEK_V41_MAYA_MODEL_ID
    return {
      ok: true,
      canonicalModel: mapped,
      upstreamModelName: mapped,
      modelFamily: isMaya ? "deepseek_v41_maya" : "deepseek_v41",
      maxCtxTokens: 131_072,
      maxOutputTokens: 16_384,
      isFreeTier: false,
      forceZdr: true,
      supportsVision: false
    }
  }

  if (mapped === PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID) {
    if (input.endpointKind === "completions") {
      return {
        ok: false,
        status: 400,
        code: "unsupported_model",
        error: `Model "${mapped}" does not support raw /api/v1/completions.`
      }
    }
    return {
      ok: true,
      canonicalModel: PSIONIC_DEEPSEEK_V41_UNCENSORED_MODEL_ID,
      upstreamModelName: PSIONIC_DEEPSEEK_V41_UPSTREAM_MODEL,
      modelFamily: "deepseek_v41_uncensored",
      maxCtxTokens: FLEET_GPU_MAX_CTX_TOKENS,
      maxOutputTokens: 16_384,
      isFreeTier: false,
      forceZdr: false,
      supportsVision: false
    }
  }

  if (mapped === PSIONIC_DEEPSEEK_V41_MODEL_ID) {
    if (input.endpointKind === "completions") {
      return {
        ok: false,
        status: 400,
        code: "unsupported_model",
        error: `Model "${mapped}" does not support raw /api/v1/completions.`
      }
    }
    return {
      ok: true,
      canonicalModel: PSIONIC_DEEPSEEK_V41_MODEL_ID,
      upstreamModelName: PSIONIC_DEEPSEEK_V41_UPSTREAM_MODEL,
      modelFamily: "deepseek_v41",
      maxCtxTokens: 131_072,
      maxOutputTokens: 16_384,
      isFreeTier: false,
      forceZdr: false,
      supportsVision: false
    }
  }

  if (mapped === MUSE_GLIMMER_1_5_MODEL_ID) {
    if (input.endpointKind === "completions") {
      return {
        ok: false,
        status: 400,
        code: "unsupported_model",
        error: `Model "${mapped}" does not support raw /api/v1/completions.`
      }
    }
    return {
      ok: true,
      canonicalModel: MUSE_GLIMMER_1_5_MODEL_ID,
      upstreamModelName: MUSE_GLIMMER_1_5_MODEL_ID,
      modelFamily: "muse_glimmer",
      maxCtxTokens: 32_768,
      maxOutputTokens: 16_384,
      isFreeTier: false,
      forceZdr: true,
      supportsVision: true
    }
  }

  const isPsionic = isPsionicFleetModel(mapped)
  if (input.endpointKind === "completions" && !isPsionic) {
    return {
      ok: false,
      status: 400,
      code: "unsupported_model",
      error: `Model "${mapped}" does not support raw /api/v1/completions.`
    }
  }

  const heliumUpstreamOverride =
    mapped === "google/gemini-helium"
      ? process.env["OA_HELIUM_UPSTREAM_MODEL"]?.trim() || undefined
      : undefined

  return {
    ok: true,
    canonicalModel: mapped,
    upstreamModelName: isPsionic
      ? CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL
      : (heliumUpstreamOverride ?? mapped),
    modelFamily: "qwen4",
    maxCtxTokens: FLEET_GPU_MAX_CTX_TOKENS,
    maxOutputTokens: isPsionic ? 16_384 : 65_536,
    isFreeTier: false,
    forceZdr: isConfidentialPsionicModel(mapped),
    supportsVision: true
  }
}

export const normalizeInferenceRequestBody = (
  raw: unknown,
  opts?: {
    readonly headerMinTier?: string | undefined
    readonly keyMinTier?: MeshPrivacyTier | undefined
    readonly checkpointRegistry?: PlaygroundCheckpointRegistry | undefined
    readonly orgId?: string | undefined
    readonly extraCheckpoints?: ReadonlyArray<PlaygroundCheckpointRecord> | undefined
  }
):
  | { readonly ok: true; readonly value: NormalizedInferenceRequest }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "a Chat Completions request needs a JSON object body"
    }
  }
  const rec = raw as Record<string, unknown>
  const messages = rec["messages"]
  if (!Array.isArray(messages) || messages.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "a Chat Completions request needs messages"
    }
  }
  const rawModel = typeof rec["model"] === "string" ? rec["model"].trim() : ""
  const parsedSelector = parseFleetModelSelector({
    rawModel,
    headerMinTier: opts?.headerMinTier,
    keyMinTier: opts?.keyMinTier
  })
  if (!parsedSelector.ok) {
    return {
      ok: false,
      status: 400,
      code: parsedSelector.code,
      error: parsedSelector.error
    }
  }
  const requestedModel = parsedSelector.value.baseModel.toLowerCase()
  const resolved = resolveModelDescriptor({
    requestedModel: parsedSelector.value.baseModel,
    endpointKind: "chat",
    checkpointRegistry: opts?.checkpointRegistry,
    orgId: opts?.orgId,
    extraCheckpoints: opts?.extraCheckpoints
  })
  if (!resolved.ok) return resolved

  const extraBodyRec =
    typeof rec["extra_body"] === "object" &&
    rec["extra_body"] !== null &&
    !Array.isArray(rec["extra_body"])
      ? (rec["extra_body"] as Record<string, unknown>)
      : null

  const isPrivate = parsedSelector.value.isPrivate || extraBodyRec?.["private"] === true
  const preferOwned = extraBodyRec?.["prefer_owned"] === true
  const targetPrivateHostId =
    typeof extraBodyRec?.["private_host_id"] === "string" &&
    (extraBodyRec["private_host_id"] as string).trim().length > 0
      ? (extraBodyRec["private_host_id"] as string).trim()
      : undefined

  const forceFleetBySelector = isPrivate || parsedSelector.value.explicitSwarmMode !== null
  const upstreamModel =
    forceFleetBySelector && !isPsionicFleetModel(resolved.canonicalModel)
      ? PSIONIC_QWEN4_FLEET_MODEL_ID
      : resolved.canonicalModel

  const isStrictConfidentialPsionic = isConfidentialPsionicModel(upstreamModel)
  const isAnyPsionic = isPsionicFleetModel(upstreamModel)
  const effectiveUpstreamModelName =
    forceFleetBySelector && !isPsionicFleetModel(resolved.canonicalModel)
      ? CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL
      : resolved.upstreamModelName
  const requireZdr =
    isStrictConfidentialPsionic ||
    resolved.forceZdr ||
    rec["zdr"] === true ||
    extraBodyRec?.["zdr"] === true
  const explicitLoraId =
    typeof rec["lora_id"] === "string" && rec["lora_id"].trim().length > 0
      ? rec["lora_id"].trim()
      : typeof extraBodyRec?.["lora_id"] === "string" &&
          (extraBodyRec["lora_id"] as string).trim().length > 0
        ? (extraBodyRec["lora_id"] as string).trim()
        : undefined
  const requestedLoraId =
    resolved.checkpoint?.id ?? explicitLoraId ?? STATIC_MODEL_LORA_DEFAULTS[requestedModel]
  const quantHint = STATIC_MODEL_QUANT_HINTS[requestedModel]
  const rawPriority =
    typeof extraBodyRec?.["priority"] === "string" ? extraBodyRec["priority"].trim() : ""
  const requestedPriority: FleetRequestPriority | undefined =
    rawPriority === "P0_interactive_paid" ||
    rawPriority === "P1_interactive_spillover" ||
    rawPriority === "P2_surgical_lora_train" ||
    rawPriority === "P3_offline_eval_rsi"
      ? rawPriority
      : undefined
  const rawMoaFanout = extraBodyRec?.["moa_fanout"] ?? rec["moa_fanout"]
  const moaFanout =
    typeof rawMoaFanout === "number" && Number.isFinite(rawMoaFanout) && rawMoaFanout >= 2
      ? Math.trunc(rawMoaFanout)
      : undefined
  const rawModelParamsB = extraBodyRec?.["model_params_b"] ?? rec["model_params_b"]
  const inferredParamsMatch = requestedModel.match(/(?:^|[-_/])(\d{2,4})b(?:$|[-_/])/i)
  const modelParamsB =
    typeof rawModelParamsB === "number" && Number.isFinite(rawModelParamsB) && rawModelParamsB > 0
      ? Math.trunc(rawModelParamsB)
      : inferredParamsMatch?.[1] !== undefined
        ? Number.parseInt(inferredParamsMatch[1], 10)
        : undefined
  const stream = rec["stream"] === true
  const rawCap =
    typeof rec["max_tokens"] === "number" && Number.isFinite(rec["max_tokens"])
      ? rec["max_tokens"]
      : typeof rec["max_completion_tokens"] === "number" &&
          Number.isFinite(rec["max_completion_tokens"])
        ? rec["max_completion_tokens"]
        : 8192
  const maxTokens = Math.max(1, Math.min(resolved.maxOutputTokens, Math.trunc(rawCap)))
  const webSearchEnabled = hasWebSearchEnabled(rec)
  const webSearchQuery = webSearchEnabled ? extractLatestUserQuery(rec) : ""

  const upstreamBody: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rec)) {
    if (
      key === "store" ||
      key === "max_completion_tokens" ||
      key === "user" ||
      key === "zdr" ||
      key === "prompt_tokens_hint" ||
      key === "web_search" ||
      key === "web_search_query" ||
      key === "moa_fanout" ||
      key === "model_params_b"
    ) {
      continue
    }
    if (isAnyPsionic && key === "extra_body") continue
    upstreamBody[key] = value
  }
  upstreamBody["model"] = effectiveUpstreamModelName
  upstreamBody["max_tokens"] = maxTokens
  if (isAnyPsionic && requestedLoraId !== undefined) {
    upstreamBody["lora_id"] = requestedLoraId
  }
  if (isAnyPsionic && upstreamBody["cache_prompt"] === undefined) {
    upstreamBody["cache_prompt"] = true
  }
  if (isAnyPsionic && !resolved.supportsVision && Array.isArray(upstreamBody["messages"])) {
    upstreamBody["messages"] = stripInlineImagesForTextOnlyUpstream(upstreamBody["messages"])
  }
  if (Array.isArray(upstreamBody["tools"])) {
    const cleanedTools = stripGatewayWebSearchTools(upstreamBody["tools"])
    if (cleanedTools.length === 0) {
      delete upstreamBody["tools"]
    } else if (cleanedTools.length > 1) {
      const toolNameOf = (item: unknown): string => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) return ""
        const itemRec = item as Record<string, unknown>
        const fn = itemRec["function"]
        if (typeof fn === "object" && fn !== null && !Array.isArray(fn)) {
          const fnName = (fn as Record<string, unknown>)["name"]
          if (typeof fnName === "string") return fnName
        }
        return typeof itemRec["name"] === "string" ? itemRec["name"] : ""
      }
      upstreamBody["tools"] = [...cleanedTools].sort((a, b) =>
        toolNameOf(a).localeCompare(toolNameOf(b))
      )
    } else {
      upstreamBody["tools"] = cleanedTools
    }
  }
  if (!isAnyPsionic) {
    applyVertexThinkingConfig(upstreamBody, rec)
  }
  if (stream) {
    const existingOpts =
      typeof rec["stream_options"] === "object" &&
      rec["stream_options"] !== null &&
      !Array.isArray(rec["stream_options"])
        ? (rec["stream_options"] as Record<string, unknown>)
        : {}
    upstreamBody["stream_options"] = { ...existingOpts, include_usage: true }
  }
  return {
    ok: true,
    value: {
      upstreamBody,
      model: upstreamModel,
      rawBaseModel: requestedModel,
      modelFamily: resolved.modelFamily,
      upstreamModelName: effectiveUpstreamModelName,
      maxCtxTokens: resolved.maxCtxTokens,
      isFreeTier: resolved.isFreeTier,
      supportsVision: resolved.supportsVision,
      webSearchEnabled,
      webSearchQuery,
      ...(resolved.checkpoint !== undefined ? { resolvedCheckpoint: resolved.checkpoint } : {}),
      stream,
      isPrivate,
      preferOwned,
      ...(targetPrivateHostId !== undefined ? { targetPrivateHostId } : {}),
      effectiveMinTier: parsedSelector.value.effectiveMinTier,
      minAtLevel: parsedSelector.value.minAtLevel,
      explicitSwarmMode: parsedSelector.value.explicitSwarmMode,
      upstreamTarget: isStrictConfidentialPsionic
        ? "confidential_psionic"
        : isAnyPsionic
          ? "psionic_fleet"
          : "vertex",
      requireZdr,
      ...(requestedLoraId !== undefined ? { requestedLoraId } : {}),
      ...(quantHint !== undefined ? { quantHint } : {}),
      ...(requestedPriority !== undefined ? { requestedPriority } : {}),
      ...(moaFanout !== undefined ? { moaFanout } : {}),
      ...(modelParamsB !== undefined ? { modelParamsB } : {})
    }
  }
}

export const normalizeCompletionsRequestBody = (
  raw: unknown,
  opts?: {
    readonly headerMinTier?: string | undefined
    readonly keyMinTier?: MeshPrivacyTier | undefined
    readonly checkpointRegistry?: PlaygroundCheckpointRegistry | undefined
    readonly orgId?: string | undefined
    readonly extraCheckpoints?: ReadonlyArray<PlaygroundCheckpointRecord> | undefined
  }
):
  | { readonly ok: true; readonly value: NormalizedCompletionsRequest }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "a Completions request needs a JSON object body"
    }
  }
  const rec = raw as Record<string, unknown>
  const prompt = rec["prompt"]
  const isStringPrompt = typeof prompt === "string" && prompt.length > 0
  const isTokenArrayPrompt =
    Array.isArray(prompt) &&
    prompt.length > 0 &&
    prompt.every((tok) => typeof tok === "number" && Number.isInteger(tok) && tok >= 0)
  if (!isStringPrompt && !isTokenArrayPrompt) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "a Completions request needs a non-empty prompt (string or integer token array)"
    }
  }

  const rawModel = typeof rec["model"] === "string" ? rec["model"].trim() : ""
  const parsedSelector = parseFleetModelSelector({
    rawModel,
    headerMinTier: opts?.headerMinTier,
    keyMinTier: opts?.keyMinTier
  })
  if (!parsedSelector.ok) {
    return {
      ok: false,
      status: 400,
      code: parsedSelector.code,
      error: parsedSelector.error
    }
  }

  const resolved = resolveModelDescriptor({
    requestedModel: parsedSelector.value.baseModel,
    endpointKind: "completions",
    checkpointRegistry: opts?.checkpointRegistry,
    orgId: opts?.orgId,
    extraCheckpoints: opts?.extraCheckpoints
  })
  if (!resolved.ok) return resolved

  const extraBodyRec =
    typeof rec["extra_body"] === "object" &&
    rec["extra_body"] !== null &&
    !Array.isArray(rec["extra_body"])
      ? (rec["extra_body"] as Record<string, unknown>)
      : null

  const isPrivate = parsedSelector.value.isPrivate || extraBodyRec?.["private"] === true
  const preferOwned = extraBodyRec?.["prefer_owned"] === true
  const targetPrivateHostId =
    typeof extraBodyRec?.["private_host_id"] === "string" &&
    (extraBodyRec["private_host_id"] as string).trim().length > 0
      ? (extraBodyRec["private_host_id"] as string).trim()
      : undefined

  const explicitLoraId =
    typeof rec["lora_id"] === "string" && rec["lora_id"].trim().length > 0
      ? rec["lora_id"].trim()
      : typeof extraBodyRec?.["lora_id"] === "string" &&
          (extraBodyRec["lora_id"] as string).trim().length > 0
        ? (extraBodyRec["lora_id"] as string).trim()
        : undefined
  const requestedLoraId =
    resolved.checkpoint?.id ??
    explicitLoraId ??
    STATIC_MODEL_LORA_DEFAULTS[parsedSelector.value.baseModel.toLowerCase()]
  const quantHint = STATIC_MODEL_QUANT_HINTS[parsedSelector.value.baseModel.toLowerCase()]
  const rawPriority =
    typeof extraBodyRec?.["priority"] === "string" ? extraBodyRec["priority"].trim() : ""
  const requestedPriority: FleetRequestPriority | undefined =
    rawPriority === "P0_interactive_paid" ||
    rawPriority === "P1_interactive_spillover" ||
    rawPriority === "P2_surgical_lora_train" ||
    rawPriority === "P3_offline_eval_rsi"
      ? rawPriority
      : undefined

  const stream = rec["stream"] === true
  const rawCap =
    typeof rec["max_tokens"] === "number" && Number.isFinite(rec["max_tokens"])
      ? rec["max_tokens"]
      : 1024
  const maxTokens = Math.max(1, Math.min(resolved.maxOutputTokens, Math.trunc(rawCap)))
  const explicitHint = rec["prompt_tokens_hint"]
  const estimatedPromptTokens =
    typeof explicitHint === "number" && Number.isFinite(explicitHint) && explicitHint >= 0
      ? Math.trunc(explicitHint)
      : isTokenArrayPrompt
        ? (prompt as ReadonlyArray<number>).length
        : Math.max(1, Math.ceil((prompt as string).length / 3.5))

  if (estimatedPromptTokens > resolved.maxCtxTokens) {
    return {
      ok: false,
      status: 400,
      code: "context_exceeded",
      error: `Estimated prompt context (${estimatedPromptTokens} tokens) exceeds "${resolved.canonicalModel}" limit (${resolved.maxCtxTokens} tokens).`
    }
  }

  const upstreamBody: Record<string, unknown> = {
    model: resolved.upstreamModelName,
    prompt,
    max_tokens: maxTokens,
    stream
  }
  if (typeof rec["temperature"] === "number" && Number.isFinite(rec["temperature"])) {
    upstreamBody["temperature"] = rec["temperature"]
  }
  if (typeof rec["top_p"] === "number" && Number.isFinite(rec["top_p"])) {
    upstreamBody["top_p"] = rec["top_p"]
  }
  if (typeof rec["top_k"] === "number" && Number.isFinite(rec["top_k"])) {
    upstreamBody["top_k"] = Math.trunc(rec["top_k"])
  }
  if (typeof rec["stop"] === "string" || Array.isArray(rec["stop"])) {
    upstreamBody["stop"] = rec["stop"]
  }
  if (typeof rec["echo"] === "boolean") {
    upstreamBody["echo"] = rec["echo"]
  }
  if (typeof rec["logprobs"] === "number" && Number.isFinite(rec["logprobs"])) {
    upstreamBody["logprobs"] = Math.max(0, Math.min(20, Math.trunc(rec["logprobs"])))
  }
  if (typeof rec["seed"] === "number" && Number.isFinite(rec["seed"])) {
    upstreamBody["seed"] = Math.trunc(rec["seed"])
  }
  if (requestedLoraId !== undefined) {
    upstreamBody["lora_id"] = requestedLoraId
  }
  if (stream) {
    const existingOpts =
      typeof rec["stream_options"] === "object" &&
      rec["stream_options"] !== null &&
      !Array.isArray(rec["stream_options"])
        ? (rec["stream_options"] as Record<string, unknown>)
        : {}
    upstreamBody["stream_options"] = { ...existingOpts, include_usage: true }
  }

  return {
    ok: true,
    value: {
      upstreamBody,
      model: resolved.canonicalModel,
      rawBaseModel: parsedSelector.value.baseModel.toLowerCase(),
      modelFamily: resolved.modelFamily,
      upstreamModelName: resolved.upstreamModelName,
      maxCtxTokens: resolved.maxCtxTokens,
      estimatedPromptTokens,
      ...(resolved.checkpoint !== undefined ? { resolvedCheckpoint: resolved.checkpoint } : {}),
      stream,
      isPrivate,
      preferOwned,
      ...(targetPrivateHostId !== undefined ? { targetPrivateHostId } : {}),
      effectiveMinTier: parsedSelector.value.effectiveMinTier,
      minAtLevel: parsedSelector.value.minAtLevel,
      explicitSwarmMode: parsedSelector.value.explicitSwarmMode,
      requireZdr:
        isConfidentialPsionicModel(resolved.canonicalModel) ||
        rec["zdr"] === true ||
        extraBodyRec?.["zdr"] === true,
      ...(requestedLoraId !== undefined ? { requestedLoraId } : {}),
      ...(quantHint !== undefined ? { quantHint } : {}),
      ...(requestedPriority !== undefined ? { requestedPriority } : {})
    }
  }
}

export const DEFAULT_INFERENCE_SSE_KEEPALIVE_MS = 15_000
export const STREAM_INTERRUPTED_ERROR_CODE = "stream_interrupted"
export const STREAM_INTERRUPTED_ERROR_MESSAGE =
  "Upstream inference stream interrupted before completion (timeout or connection reset)."

export interface InferenceRoutesOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly pooledClient?: PooledUpstreamClient | undefined
  readonly fleetRouter?: OaFleetRouter | undefined
  readonly oaciDispatcher?: OaciSwarmDispatcher | undefined
  readonly nostrPublisher?: NostrRelayPublisherApi | undefined
  readonly convexAdmin?: ConvexAdminClientApi | null | undefined
  readonly ir7Checker?: SwarmIr7CheckerFn | undefined
  readonly validatorAccountId?: string | undefined
  readonly tcoWakeupController?: FleetTcoWakeupControllerApi | undefined
  readonly checkpointRegistry?: PlaygroundCheckpointRegistry | undefined
  readonly freeTierRateLimiter?: FreeTierRateLimiter | undefined
  readonly freeTierMaxRequestsPerMinute?: number | undefined
  readonly dispatchSwarmCandidate?: DispatchSwarmCandidateFn | undefined
  readonly moaExecVerifier?: MoaExecVerifierFn | undefined
  readonly moaHedgeDelayMs?: number | undefined
  readonly enableFleetHealthPolling?: boolean | undefined
  readonly fleetHealthPollIntervalMs?: number | undefined
  readonly onTimingSample?: ((sample: InferenceSplitTiming) => void) | undefined
  readonly maxDecodedBytes?: number | undefined
  readonly sseKeepaliveIntervalMs?: number | undefined
  readonly servedTier?: MeshPrivacyTier | undefined
}

export const resolveCheckpointOrgId = (
  principal: AuthPrincipal,
  requestedTeamId: string
): string => {
  if (requestedTeamId.length > 0) return requestedTeamId
  if (principal.organizationId && principal.organizationId.trim().length > 0) {
    return principal.organizationId.trim()
  }
  return principal.accountId.trim()
}

export const extractClientRateLimitKey = (
  req: HttpServerRequest.HttpServerRequest,
  principal: AuthPrincipal
): string => {
  if (principal.accountId.trim().length > 0 && principal.authMethod !== "dev_local") {
    return `acct:${principal.accountId.trim()}`
  }
  const rawForwarded = req.headers["x-forwarded-for"]
  const forwardedIp =
    typeof rawForwarded === "string" ? (rawForwarded.split(",")[0] ?? "").trim() : ""
  if (forwardedIp.length > 0) return `ip:${forwardedIp}`
  const realIp = req.headers["x-real-ip"]
  if (typeof realIp === "string" && realIp.trim().length > 0) return `ip:${realIp.trim()}`
  return `acct:${principal.accountId.trim() || "anonymous"}`
}
