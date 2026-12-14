/**
 * Unified 4-Plane `oa-fleet-router` v2 (`OO-01` / `IE-13` / `DM-01` — `openagents#14647`).
 *
 * Mirrors every `#authority` invariant in `runtime/gateway/fleet-router-policy.coax` and
 * `runtime/local/pylon-route-policy.coax` across all 4 native OpenAgents compute planes
 * (`PLANE_0_OWNED`, `PLANE_1_CLOUD_TEE`, `PLANE_2_CLOUD_TPU`, `PLANE_3_PYLON_SWARM` —
 * strictly zero external third-party `Mesh-LLM` integration).
 */
import crypto from "node:crypto"
import { Duration, Effect, Scope } from "effect"
import { MESH_PRIVACY_TIER_RANK, type MeshPrivacyTier } from "@openagentsinc/shared/mesh.ts"
import {
  DEFAULT_FLEET_HEALTH_MAX_STALE_MS,
  DEFAULT_FLEET_HEALTH_TIMEOUT_MS,
  runEnsureFreshFleetHealthEffect,
  type EnsureFreshFleetHealthOptions,
  type FleetHealthConvexClient
} from "./fleetHealthSwr.ts"
import {
  admitSignedCacheAffinity,
  atLevelToMeshTier,
  buildFleetBackendsFromEnv,
  computePrefixAffinityKey,
  DEFAULT_FLEET_MODEL_FAMILY,
  deriveBaseOriginEndpoint,
  deriveTenantCacheSalt,
  estimateChatPromptTokens,
  resolvePsionicSaltSecret,
  FLEET_GPU_MAX_CTX_TOKENS,
  FLEET_INKLING_BASE_MAX_CTX_TOKENS,
  FLEET_TPU_EXTENDED_MAX_CTX_TOKENS,
  FLEET_TPU_MAX_CTX_TOKENS,
  logicalPlaneOfTier,
  meshTierToAtLevel,
  normalizeChatCompletionsUrl,
  parseFleetModelFamily,
  parseFleetModelSelector,
  parseFleetReplicaSpecs,
  parsePsionicHealthPayload,
  projectOwnedHostCandidates,
  PYLON_GOSSIP_MAX_SKEW_MS,
  PYLON_GOSSIP_MAX_TTL_MS,
  PYLON_PROD_MASK_DENSE_SPLIT,
  PYLON_PROD_MASK_REMOTE_WHOLE,
  PYLON_PROD_MASK_REPLICATED,
  PYLON_PROD_MASK_SPARSE_EXPERT,
  resolveEffectiveTpuMaxCtx,
  type AsiaSupervisorMode,
  type FleetAtLevel,
  type FleetBackendConfig,
  type FleetBackendTier,
  type FleetComputePlane,
  type FleetGpuProfile,
  type FleetModelFamily,
  type FleetOwnedNodeCandidate,
  type FleetPylonSwarmCandidate,
  type FleetRequestPriority,
  type FleetRouteReason,
  type FleetSwarmMode,
  type InflightTurnLease,
  type ParsedBackendHealthSnapshot,
  type ParsedFleetSelector,
  type ParseFleetSelectorResult,
  type SelectedFleetCandidate,
  type SignedCacheAffinityHint
} from "./inferenceUpstreamDispatch.ts"

export {
  admitSignedCacheAffinity,
  atLevelToMeshTier,
  buildFleetBackendsFromEnv,
  computePrefixAffinityKey,
  DEFAULT_FLEET_MODEL_FAMILY,
  deriveTenantCacheSalt,
  estimateChatPromptTokens,
  resolvePsionicSaltSecret,
  FLEET_GPU_MAX_CTX_TOKENS,
  FLEET_INKLING_BASE_MAX_CTX_TOKENS,
  FLEET_TPU_EXTENDED_MAX_CTX_TOKENS,
  FLEET_TPU_MAX_CTX_TOKENS,
  logicalPlaneOfTier,
  meshTierToAtLevel,
  parseFleetModelFamily,
  parseFleetModelSelector,
  parseFleetReplicaSpecs,
  parsePsionicHealthPayload,
  projectOwnedHostCandidates,
  PYLON_GOSSIP_MAX_SKEW_MS,
  PYLON_GOSSIP_MAX_TTL_MS,
  PYLON_PROD_MASK_DENSE_SPLIT,
  PYLON_PROD_MASK_REMOTE_WHOLE,
  PYLON_PROD_MASK_REPLICATED,
  PYLON_PROD_MASK_SPARSE_EXPERT,
  resolveEffectiveTpuMaxCtx,
  type AsiaSupervisorMode,
  type FleetAtLevel,
  type FleetBackendConfig,
  type FleetBackendTier,
  type FleetComputePlane,
  type FleetGpuProfile,
  type FleetModelFamily,
  type FleetOwnedNodeCandidate,
  type FleetPylonSwarmCandidate,
  type FleetRequestPriority,
  type FleetRouteReason,
  type FleetSwarmMode,
  type InflightTurnLease,
  type ParsedBackendHealthSnapshot,
  type ParsedFleetSelector,
  type ParseFleetSelectorResult,
  type SelectedFleetCandidate,
  type SignedCacheAffinityHint
}
export {
  DEFAULT_FLEET_HEALTH_MAX_STALE_MS,
  DEFAULT_FLEET_HEALTH_TIMEOUT_MS,
  type EnsureFreshFleetHealthOptions,
  type FleetHealthConvexClient
}

export const DEFAULT_MAX_AFFINITY_WAIT_MS = 250
export const COLD_LORA_RELOAD_PENALTY_MS = 2_150
export const DEFAULT_US_QUEUE_SPILLOVER_THRESHOLD = 8
export const DEFAULT_HEALTH_POLL_INTERVAL_MS = 5_000
export const ASIA_CALM_DRAIN_HYSTERESIS_SEC = 600
export const US_SUSTAINED_HIGH_LOAD_SEC = 60
export const FLEET_TPU_SWARM_OVERFLOW_LOAD_PCT = 80
export const FLEET_P0_SWARM_MIN_XP_LEVEL = 2
export const FLEET_P0_SWARM_MAX_TTFT_MS = 600
export const HSM_STAGES_MIN = 2
export const HSM_STAGES_MAX = 8
export const HSM_P0_MAX_RTT_MS = 15
export const HSM_BATCH_MAX_RTT_MS = 80
export const HSM_MIN_SPLIT_PARAMS_B = 70
export const PYLON_PROD_DENSE_SPLIT = "psionic.cluster.inference.pooled.dense_split" as const
export const PYLON_PROD_SPARSE_EXPERT = "psionic.cluster.inference.pooled.sparse_expert" as const

export type ModeS2SplitProduct = typeof PYLON_PROD_DENSE_SPLIT | typeof PYLON_PROD_SPARSE_EXPERT

export type ModeS2SplitAdmitVerdict =
  | "ok"
  | "refuse_bad_input"
  | "refuse_bad_stages"
  | "refuse_bad_layers"
  | "refuse_fits_single_node"
  | "refuse_high_rtt_use_moa"
  | "refuse_p0_rtt_exceeded"
  | "refuse_unverified_stage"
  | "refuse_private_scope"
  | "refuse_tier_downgrade"
  | "refuse_stage_not_ready"
  | "refuse_priority"

export interface ModeS2SplitStageAssignment {
  readonly stageIndex: number
  readonly pylonId: string
  readonly endpointUrl: string
  readonly layerStart: number
  readonly layerEnd: number
  readonly atLevel: FleetAtLevel
  readonly rttMs: number
}

export interface ModeS2SplitPlan {
  readonly ok: boolean
  readonly verdict: ModeS2SplitAdmitVerdict
  readonly productId: ModeS2SplitProduct
  readonly topologyGen: number
  readonly maxHopRttMs: number
  readonly totalLayers: number
  readonly stages: ReadonlyArray<ModeS2SplitStageAssignment>
  readonly reason: string
}

export type FleetAdmitVerdict =
  | "ok"
  | "refuse_unhealthy"
  | "refuse_priority"
  | "refuse_context"
  | "refuse_private_scope"
  | "refuse_zdr_or_tier"
  | "refuse_peer_strikes"
  | "refuse_swarm_latency_or_mode"
  | "refuse_invalid_plane"

export interface FleetBackendRuntimeState {
  healthy: boolean
  unhealthySinceMs: number | null
  consecutiveFailures: number
  reportedActiveSlots: number
  reportedMaxSlots: number
  reportedQueueDepth: number
  reportedP95TtftMs: number
  wakingFromBackfill: boolean
  asiaServeReady: boolean
  warmLoras: Set<string>
  modelFamily?: FleetModelFamily | undefined
  supportsCompletions?: boolean | undefined
  supportsVision?: boolean | undefined
  supportsDynamicLora?: boolean | undefined
  inflightPrefillTokens: number
  inflightDecodeSlots: number
  lastHealthCheckMs: number
}

export interface FleetRouterSelectInput {
  readonly requireTee: boolean
  readonly requireZdr?: boolean | undefined
  readonly isPrivate?: boolean | undefined
  readonly preferOwned?: boolean | undefined
  readonly targetPrivateHostId?: string | undefined
  readonly accountId?: string | undefined
  readonly effectiveMinTier: MeshPrivacyTier
  readonly minAtLevel?: FleetAtLevel | undefined
  readonly explicitSwarmMode?: FleetSwarmMode | null | undefined
  readonly expectedModelMerkleRoot?: string | undefined
  readonly estimatedPromptTokens: number
  readonly affinityKey: string
  readonly modelFamily?: FleetModelFamily | undefined
  readonly requireCompletions?: boolean | undefined
  readonly requireDynamicLora?: boolean | undefined
  readonly requestedLoraId?: string | undefined
  readonly priority?: FleetRequestPriority | undefined
  readonly preferredZone?: string | undefined
  readonly modelParamsB?: number | undefined
  readonly totalLayers?: number | undefined
  readonly vramRequiredBytes?: number | undefined
  readonly singleNodeVramBytes?: number | undefined
  readonly preferredSplitProduct?: ModeS2SplitProduct | undefined
  readonly ownedNodes?: ReadonlyArray<FleetOwnedNodeCandidate> | undefined
  readonly swarmPylons?: ReadonlyArray<FleetPylonSwarmCandidate> | undefined
}

export type FleetRouteErrorCode =
  | "inference_not_configured"
  | "priority_rejected"
  | "context_exceeded"
  | "private_host_unavailable"
  | "private_scope_refused"
  | "min_tier_unsatisfied"
  | "split_rtt_refused"

export interface FleetRoutePlan {
  readonly ok: boolean
  readonly candidates: ReadonlyArray<SelectedFleetCandidate>
  readonly splitPlan?: ModeS2SplitPlan | undefined
  readonly asiaMode: AsiaSupervisorMode
  readonly spilloverActive: boolean
  readonly swarmOverflowActive?: boolean | undefined
  readonly errorCode?: FleetRouteErrorCode | undefined
  readonly errorStatus?: number | undefined
  readonly errorMessage?: string | undefined
}

export const fleetNodeAdmitsRequest = (input: {
  readonly nodeTier: FleetBackendTier
  readonly healthy: boolean
  readonly requireTee: boolean
  readonly estimatedCtx: number
  readonly priority: FleetRequestPriority
}): boolean => {
  if (!input.healthy || input.estimatedCtx < 0) return false
  if (input.priority !== "P0_interactive_paid" && input.priority !== "P1_interactive_spillover") {
    return false
  }
  if (input.nodeTier === "tee_gpu") return input.estimatedCtx <= FLEET_GPU_MAX_CTX_TOKENS
  if (input.nodeTier === "tpu_us" || input.nodeTier === "tpu_asia") {
    return !input.requireTee && input.estimatedCtx <= FLEET_TPU_MAX_CTX_TOKENS
  }
  return false
}

/**
 * Pure `#authority` mirror of `fr_plane_admits_v2` (`runtime/gateway/fleet-router-policy.coax`).
 */
export const fleetPlaneAdmitsV2 = (input: {
  readonly nodeTier: FleetBackendTier
  readonly healthy: boolean
  readonly reqIsPrivate: boolean
  readonly reqRequireZdr: boolean
  readonly reqMinAtLevel: number
  readonly estimatedCtx: number
  readonly nodeMaxCtx: number
  readonly priority: FleetRequestPriority
  readonly ownerAllowlisted: boolean
  readonly peerAtLevel: number
  readonly peerZdrCapable: boolean
  readonly peerStrikes: number
}): FleetAdmitVerdict => {
  if (input.reqMinAtLevel < 1 || input.reqMinAtLevel > 4) return "refuse_zdr_or_tier"
  if (
    input.estimatedCtx < 0 ||
    input.nodeMaxCtx <= 0 ||
    input.estimatedCtx > FLEET_GPU_MAX_CTX_TOKENS
  ) {
    return "refuse_context"
  }
  if (!input.healthy) return "refuse_unhealthy"

  const isInteractiveOnly =
    input.priority === "P0_interactive_paid" || input.priority === "P1_interactive_spillover"
  const isAsyncAllowed = isInteractiveOnly || input.priority === "P2_surgical_lora_train"

  if (input.nodeTier === "owned") {
    if (!input.ownerAllowlisted) return "refuse_private_scope"
    if (!isAsyncAllowed) return "refuse_priority"
    return input.estimatedCtx <= input.nodeMaxCtx ? "ok" : "refuse_context"
  }
  if (input.reqIsPrivate) return "refuse_private_scope"

  if (input.nodeTier === "tee_gpu") {
    if (!isInteractiveOnly) return "refuse_priority"
    return input.estimatedCtx <= input.nodeMaxCtx ? "ok" : "refuse_context"
  }
  if (input.nodeTier === "tpu_us" || input.nodeTier === "tpu_asia") {
    if (!isInteractiveOnly) return "refuse_priority"
    if (input.reqRequireZdr || input.reqMinAtLevel > 1) return "refuse_zdr_or_tier"
    return input.estimatedCtx <= input.nodeMaxCtx &&
      input.estimatedCtx <= FLEET_TPU_EXTENDED_MAX_CTX_TOKENS
      ? "ok"
      : "refuse_context"
  }
  if (input.nodeTier === "pylon_swarm") {
    if (!isAsyncAllowed) return "refuse_priority"
    if (input.peerStrikes !== 0) return "refuse_peer_strikes"
    const needLevel = input.reqRequireZdr ? 4 : input.reqMinAtLevel
    if (input.peerAtLevel < needLevel || input.peerAtLevel > 4) return "refuse_zdr_or_tier"
    if (input.reqRequireZdr && !input.peerZdrCapable) return "refuse_zdr_or_tier"
    return input.estimatedCtx <= input.nodeMaxCtx ? "ok" : "refuse_context"
  }
  return "refuse_invalid_plane"
}

export const shouldTpuOverflowToSwarm = (input: {
  readonly usHealthy: boolean
  readonly usLoadPct: number
  readonly asiaServeReady: boolean
  readonly asiaHealthy: boolean
  readonly asiaLoadPct: number
  readonly overflowLoadPct?: number | undefined
}): boolean => {
  const threshold = Math.max(
    50,
    Math.min(95, Math.trunc(input.overflowLoadPct ?? FLEET_TPU_SWARM_OVERFLOW_LOAD_PCT))
  )
  const usBusy = !input.usHealthy || input.usLoadPct >= threshold
  const asiaBusy =
    !input.asiaServeReady ||
    !input.asiaHealthy ||
    input.asiaLoadPct >= threshold
  return usBusy && asiaBusy
}

export const swarmPeerAdmitsTurn = (input: {
  readonly swarmMode: FleetSwarmMode
  readonly explicitModeRequested: boolean
  readonly isTpuOverflow: boolean
  readonly priority: FleetRequestPriority
  readonly pylonXpLevel: number
  readonly peerStrikes: number
  readonly merkleMatches: boolean
  readonly estimatedTtftMs: number
}): FleetAdmitVerdict => {
  if (
    input.priority !== "P0_interactive_paid" &&
    input.priority !== "P1_interactive_spillover" &&
    input.priority !== "P2_surgical_lora_train"
  ) {
    return "refuse_priority"
  }
  if (input.peerStrikes !== 0) return "refuse_peer_strikes"
  if (!input.merkleMatches || input.estimatedTtftMs < 0) return "refuse_swarm_latency_or_mode"
  if (input.priority === "P0_interactive_paid") {
    if (input.isTpuOverflow) {
      if (
        input.swarmMode !== "S1_whole" ||
        input.pylonXpLevel < FLEET_P0_SWARM_MIN_XP_LEVEL ||
        input.estimatedTtftMs > FLEET_P0_SWARM_MAX_TTFT_MS
      ) {
        return "refuse_swarm_latency_or_mode"
      }
    } else if (input.swarmMode !== "S1_whole" && !input.explicitModeRequested) {
      return "refuse_swarm_latency_or_mode"
    }
  }
  return "ok"
}

export const inferSwarmModeOfCandidate = (peer: FleetPylonSwarmCandidate): FleetSwarmMode => {
  if (peer.swarmMode !== undefined) return peer.swarmMode
  if ((peer.productMask & PYLON_PROD_MASK_REMOTE_WHOLE) !== 0) return "S1_whole"
  if (
    (peer.productMask & PYLON_PROD_MASK_DENSE_SPLIT) !== 0 ||
    (peer.productMask & PYLON_PROD_MASK_SPARSE_EXPERT) !== 0
  ) {
    return "S2_split"
  }
  return "S1_whole"
}

/**
 * Pure `#authority` mirror of `hsm_admit_split_topology`
 * (`psionic/lib/mesh/hybrid-split-moa.coax`, `OO-11` / `psionic#1242`).
 */
export const admitModeS2SplitTopology = (input: {
  readonly priority: FleetRequestPriority
  readonly modelParamsB: number
  readonly vramRequiredBytes?: number | undefined
  readonly singleNodeVramBytes?: number | undefined
  readonly explicitSplitRequested?: boolean | undefined
  readonly totalLayers: number
  readonly maxHopRttMs: number
  readonly reqIsPrivate: boolean
  readonly reqRequireZdr: boolean
  readonly reqMinAtLevel: FleetAtLevel
  readonly stages: ReadonlyArray<{
    readonly layerStart: number
    readonly layerEnd: number
    readonly verified: boolean
    readonly privateAllowlisted: boolean
    readonly atLevel: number
    readonly zdrCapable: boolean
    readonly ready: boolean
  }>
}): ModeS2SplitAdmitVerdict => {
  if (
    input.priority !== "P0_interactive_paid" &&
    input.priority !== "P1_interactive_spillover" &&
    input.priority !== "P2_surgical_lora_train"
  ) {
    return "refuse_priority"
  }
  if (!Number.isFinite(input.maxHopRttMs) || input.maxHopRttMs < 0) return "refuse_bad_input"
  if (input.reqMinAtLevel < 1 || input.reqMinAtLevel > 4) return "refuse_bad_input"

  const nStages = input.stages.length
  if (nStages < HSM_STAGES_MIN || nStages > HSM_STAGES_MAX) return "refuse_bad_stages"
  if (input.totalLayers < nStages || input.totalLayers > 128) return "refuse_bad_layers"

  const exceedsSingleVram =
    input.vramRequiredBytes !== undefined &&
    input.singleNodeVramBytes !== undefined &&
    input.vramRequiredBytes > input.singleNodeVramBytes
  if (
    input.explicitSplitRequested !== true &&
    input.modelParamsB < HSM_MIN_SPLIT_PARAMS_B &&
    !exceedsSingleVram
  ) {
    return "refuse_fits_single_node"
  }

  if (input.maxHopRttMs >= HSM_BATCH_MAX_RTT_MS) return "refuse_high_rtt_use_moa"
  if (input.priority === "P0_interactive_paid" && input.maxHopRttMs >= HSM_P0_MAX_RTT_MS) {
    return "refuse_p0_rtt_exceeded"
  }

  let expectedStart = 0
  for (const st of input.stages) {
    if (st.layerStart !== expectedStart || st.layerEnd <= st.layerStart) {
      return "refuse_bad_layers"
    }
    expectedStart = st.layerEnd
  }
  if (expectedStart !== input.totalLayers) return "refuse_bad_layers"

  const effectiveMinAt: number = input.reqRequireZdr ? 4 : input.reqMinAtLevel
  for (const st of input.stages) {
    if (!st.verified) return "refuse_unverified_stage"
    if (input.reqIsPrivate && !st.privateAllowlisted) return "refuse_private_scope"
    if (st.atLevel < effectiveMinAt || st.atLevel > 4) return "refuse_tier_downgrade"
    if (input.reqRequireZdr && !st.zdrCapable) return "refuse_tier_downgrade"
    if (!st.ready) return "refuse_stage_not_ready"
  }
  return "ok"
}

export const planModeS2SplitRoute = (input: {
  readonly candidates: ReadonlyArray<FleetPylonSwarmCandidate>
  readonly priority: FleetRequestPriority
  readonly reqIsPrivate: boolean
  readonly reqRequireZdr: boolean
  readonly reqMinAtLevel: FleetAtLevel
  readonly estimatedPromptTokens: number
  readonly expectedModelMerkleRoot?: string | undefined
  readonly modelParamsB?: number | undefined
  readonly vramRequiredBytes?: number | undefined
  readonly singleNodeVramBytes?: number | undefined
  readonly totalLayers?: number | undefined
  readonly explicitSplitRequested?: boolean | undefined
  readonly preferredProduct?: ModeS2SplitProduct | undefined
  readonly topologyGen?: number | undefined
}): ModeS2SplitPlan => {
  const totalLayers = Math.max(HSM_STAGES_MIN, Math.min(128, Math.trunc(input.totalLayers ?? 64)))
  const modelParamsB = input.modelParamsB ?? HSM_MIN_SPLIT_PARAMS_B
  const topologyGen = Math.max(1, Math.trunc(input.topologyGen ?? 1))
  const wantProduct: ModeS2SplitProduct = input.preferredProduct ?? PYLON_PROD_DENSE_SPLIT
  const wantMask =
    wantProduct === PYLON_PROD_SPARSE_EXPERT
      ? PYLON_PROD_MASK_SPARSE_EXPERT
      : PYLON_PROD_MASK_DENSE_SPLIT

  const healthySplitPeers = input.candidates.filter((p) => {
    if (!p.healthy || p.strikes !== 0) return false
    if (input.estimatedPromptTokens > p.maxCtxTokens) return false
    if (
      input.expectedModelMerkleRoot !== undefined &&
      input.expectedModelMerkleRoot.length > 0 &&
      p.modelMerkleRoot !== input.expectedModelMerkleRoot
    ) {
      return false
    }
    const hasSplitProduct =
      (p.productMask & wantMask) !== 0 ||
      (p.productMask & (PYLON_PROD_MASK_DENSE_SPLIT | PYLON_PROD_MASK_SPARSE_EXPERT)) !== 0 ||
      p.swarmMode === "S2_split"
    return hasSplitProduct
  })

  if (healthySplitPeers.length < HSM_STAGES_MIN) {
    return {
      ok: false,
      verdict: "refuse_bad_stages",
      productId: wantProduct,
      topologyGen,
      maxHopRttMs: 0,
      totalLayers,
      stages: [],
      reason: `Mode S2 split requires at least ${HSM_STAGES_MIN} healthy split-capable Pylons (found ${healthySplitPeers.length}).`
    }
  }

  const effectiveMinAt = input.reqRequireZdr ? 4 : input.reqMinAtLevel
  const tierQualified = healthySplitPeers.filter(
    (p) => p.atLevel >= effectiveMinAt && (!input.reqRequireZdr || p.zdrCapable)
  )
  if (tierQualified.length < HSM_STAGES_MIN) {
    return {
      ok: false,
      verdict: "refuse_tier_downgrade",
      productId: wantProduct,
      topologyGen,
      maxHopRttMs: 0,
      totalLayers,
      stages: [],
      reason: `Uniform AtLevel >= ${effectiveMinAt} failed across Mode S2 split stages (only ${tierQualified.length} of ${healthySplitPeers.length} Pylons qualify).`
    }
  }

  // Sort by lowest inter-stage RTT first (unknown RTT treated as 999 ms fail-closed!), then highest XP
  const sorted = [...tierQualified].sort((a, b) => {
    const rttA = a.rttMs ?? 999
    const rttB = b.rttMs ?? 999
    if (rttA !== rttB) return rttA - rttB
    return b.pylonXpLevel - a.pylonXpLevel
  })

  const rttLimit =
    input.priority === "P0_interactive_paid" ? HSM_P0_MAX_RTT_MS : HSM_BATCH_MAX_RTT_MS
  const lowRttPeers = sorted.filter((p) => (p.rttMs ?? 999) < rttLimit)
  const chosenPeers =
    lowRttPeers.length >= HSM_STAGES_MIN
      ? lowRttPeers.slice(0, Math.min(HSM_STAGES_MAX, lowRttPeers.length))
      : sorted.slice(0, HSM_STAGES_MIN)

  const maxHopRttMs = chosenPeers.reduce((acc, p) => Math.max(acc, p.rttMs ?? 999), 0)
  const nStages = chosenPeers.length
  const baseLayers = Math.floor(totalLayers / nStages)
  const remainder = totalLayers % nStages
  let cursor = 0
  const stages: Array<ModeS2SplitStageAssignment> = chosenPeers.map((p, idx) => {
    const span = baseLayers + (idx < remainder ? 1 : 0)
    const layerStart = cursor
    const layerEnd = cursor + span
    cursor = layerEnd
    return {
      stageIndex: idx,
      pylonId: p.pylonId,
      endpointUrl: p.endpointUrl,
      layerStart,
      layerEnd,
      atLevel: p.atLevel,
      rttMs: p.rttMs ?? 999
    }
  })

  const resolvedProduct: ModeS2SplitProduct = chosenPeers.every(
    (p) => (p.productMask & PYLON_PROD_MASK_SPARSE_EXPERT) !== 0
  )
    ? input.preferredProduct === PYLON_PROD_DENSE_SPLIT
      ? PYLON_PROD_DENSE_SPLIT
      : PYLON_PROD_SPARSE_EXPERT
    : PYLON_PROD_DENSE_SPLIT

  const verdict = admitModeS2SplitTopology({
    priority: input.priority,
    modelParamsB,
    vramRequiredBytes: input.vramRequiredBytes,
    singleNodeVramBytes: input.singleNodeVramBytes,
    explicitSplitRequested: input.explicitSplitRequested,
    totalLayers,
    maxHopRttMs,
    reqIsPrivate: input.reqIsPrivate,
    reqRequireZdr: input.reqRequireZdr,
    reqMinAtLevel: input.reqMinAtLevel,
    stages: stages.map((st, idx) => {
      const peer = chosenPeers[idx]!
      return {
        layerStart: st.layerStart,
        layerEnd: st.layerEnd,
        verified: peer.healthy && peer.strikes === 0,
        privateAllowlisted: !input.reqIsPrivate,
        atLevel: peer.atLevel,
        zdrCapable: peer.zdrCapable,
        ready: peer.healthy
      }
    })
  })

  if (verdict !== "ok") {
    const reason =
      verdict === "refuse_high_rtt_use_moa"
        ? `Mode S2 split refused fail-closed: max inter-stage hop RTT ${maxHopRttMs}ms >= ${HSM_BATCH_MAX_RTT_MS}ms WAN ceiling (use Mode S3 model: "mesh-moa").`
        : verdict === "refuse_p0_rtt_exceeded"
          ? `Mode S2 P0 interactive split refused fail-closed: max inter-stage hop RTT ${maxHopRttMs}ms >= ${HSM_P0_MAX_RTT_MS}ms interactive ceiling.`
          : `Mode S2 split refused fail-closed (${verdict}).`
    return {
      ok: false,
      verdict,
      productId: resolvedProduct,
      topologyGen,
      maxHopRttMs,
      totalLayers,
      stages: [],
      reason
    }
  }

  return {
    ok: true,
    verdict: "ok",
    productId: resolvedProduct,
    topologyGen,
    maxHopRttMs,
    totalLayers,
    stages,
    reason: `Admitted ${nStages}-stage ${resolvedProduct} (maxHopRttMs=${maxHopRttMs}ms, uniform AtLevel>=${effectiveMinAt}).`
  }
}

export const shouldAsiaSpillover = (input: {
  readonly usHealthy: boolean
  readonly usConsecFailures: number
  readonly usWakingFromBackfill: boolean
  readonly usLoadPct: number
  readonly usQueueDepth: number
  readonly queueThreshold: number
  readonly usSustainedHighSec: number
}): boolean => {
  if (!input.usHealthy || input.usConsecFailures >= 2 || input.usWakingFromBackfill) return true
  if (input.usLoadPct >= 85 || input.usSustainedHighSec >= US_SUSTAINED_HIGH_LOAD_SEC) return true
  return input.queueThreshold > 0 && input.usQueueDepth > input.queueThreshold
}

export const nextAsiaSupervisorMode = (input: {
  readonly currentMode: AsiaSupervisorMode
  readonly spilloverNeeded: boolean
  readonly asiaServeReady: boolean
  readonly calmSec: number
  readonly usLoadPct: number
  readonly usP95TtftMs: number
}): AsiaSupervisorMode => {
  if (input.spilloverNeeded) {
    return input.asiaServeReady ? "SERVE_SPILLOVER" : "WAKING_SPILLOVER"
  }
  if (input.currentMode === "TRAIN_PRIMARY") return "TRAIN_PRIMARY"
  if (
    input.calmSec >= ASIA_CALM_DRAIN_HYSTERESIS_SEC &&
    input.usLoadPct <= 40 &&
    input.usP95TtftMs < 350
  ) {
    return "TRAIN_PRIMARY"
  }
  return input.asiaServeReady ? "SERVE_SPILLOVER" : "WAKING_SPILLOVER"
}

export const computeReplicaWaitMs = (input: {
  readonly inflightPrefillTokens: number
  readonly prefillTps: number
  readonly activeDecodeSlots: number
  readonly decodeSlotWeightMs: number
  readonly queueDepth: number
  readonly queuePenaltyMs: number
  readonly needsLora: boolean
  readonly loraWarm: boolean
}): number => {
  const tok = Math.max(0, Math.trunc(input.inflightPrefillTokens))
  const tps = input.prefillTps > 0 ? Math.trunc(input.prefillTps) : 1_000
  const dec =
    Math.max(0, Math.trunc(input.activeDecodeSlots)) *
    Math.max(0, Math.trunc(input.decodeSlotWeightMs))
  const queue =
    Math.max(0, Math.trunc(input.queueDepth)) * Math.max(0, Math.trunc(input.queuePenaltyMs))
  const lora = input.needsLora && !input.loraWarm ? COLD_LORA_RELOAD_PENALTY_MS : 0
  return Math.floor((tok * 1_000) / tps) + dec + queue + lora
}

export const preferStickyReplica = (input: {
  readonly stickyEligible: boolean
  readonly stickyLoadPct: number
  readonly stickyWaitMs: number
  readonly bestWaitMs: number
  readonly maxAffinityWaitMs?: number | undefined
}): boolean => {
  const budget = input.maxAffinityWaitMs ?? DEFAULT_MAX_AFFINITY_WAIT_MS
  if (!input.stickyEligible || input.stickyLoadPct >= 95) return false
  return input.stickyWaitMs - input.bestWaitMs <= budget
}

const hashToUint32 = (input: string): number =>
  crypto.createHash("sha256").update(input).digest().readUInt32BE(0)

export interface OaFleetRouterOptions {
  readonly backends: ReadonlyArray<FleetBackendConfig>
  readonly maxAffinityWaitMs?: number | undefined
  readonly usQueueSpilloverThreshold?: number | undefined
  readonly unhealthyCooldownMs?: number | undefined
  readonly tpuMaxCtxTokens?: number | undefined
  readonly tpuOverflowPct?: number | undefined
  readonly expectedModelMerkleRoot?: string | undefined
  readonly nowMs?: (() => number) | undefined
}

const makeFreshState = (maxSlots: number): FleetBackendRuntimeState => ({
  healthy: true,
  unhealthySinceMs: null,
  consecutiveFailures: 0,
  reportedActiveSlots: 0,
  reportedMaxSlots: Math.max(1, maxSlots),
  reportedQueueDepth: 0,
  reportedP95TtftMs: 0,
  wakingFromBackfill: false,
  asiaServeReady: true,
  warmLoras: new Set<string>(),
  inflightPrefillTokens: 0,
  inflightDecodeSlots: 0,
  lastHealthCheckMs: 0
})

export class OaFleetRouter {
  private readonly backends: ReadonlyArray<FleetBackendConfig>
  private readonly states = new Map<string, FleetBackendRuntimeState>()
  private readonly maxAffinityWaitMs: number
  private readonly usQueueThreshold: number
  private readonly unhealthyCooldownMs: number
  private readonly tpuMaxCtxTokens: number
  private readonly defaultModelMerkleRoot: string | undefined
  private readonly nowMs: () => number
  private tpuOverflowPct: number
  private hydratedHealthFromConvex = false
  private asiaMode: AsiaSupervisorMode = "TRAIN_PRIMARY"
  private usSustainedHighSec = 0
  private asiaCalmSec = 0
  private lastSupervisorTickMs: number | null = null

  constructor(options: OaFleetRouterOptions) {
    this.backends = options.backends
    this.maxAffinityWaitMs = options.maxAffinityWaitMs ?? DEFAULT_MAX_AFFINITY_WAIT_MS
    this.usQueueThreshold = options.usQueueSpilloverThreshold ?? DEFAULT_US_QUEUE_SPILLOVER_THRESHOLD
    this.unhealthyCooldownMs = options.unhealthyCooldownMs ?? 10_000
    this.tpuMaxCtxTokens = resolveEffectiveTpuMaxCtx(options.tpuMaxCtxTokens)
    this.tpuOverflowPct = Math.max(
      50,
      Math.min(95, Math.trunc(options.tpuOverflowPct ?? FLEET_TPU_SWARM_OVERFLOW_LOAD_PCT))
    )
    this.defaultModelMerkleRoot = options.expectedModelMerkleRoot
    this.nowMs = options.nowMs ?? (() => performance.timeOrigin + performance.now())
    const initialNow = this.nowMs()
    for (const b of this.backends) {
      const st = makeFreshState(b.maxSlots)
      st.lastHealthCheckMs = initialNow
      if (b.warmLoras && b.warmLoras.length > 0) st.warmLoras = new Set(b.warmLoras)
      if (b.modelFamily !== undefined) st.modelFamily = b.modelFamily
      if (b.supportsCompletions !== undefined) st.supportsCompletions = b.supportsCompletions
      if (b.supportsVision !== undefined) st.supportsVision = b.supportsVision
      if (b.supportsDynamicLora !== undefined) st.supportsDynamicLora = b.supportsDynamicLora
      this.states.set(b.id, st)
    }
  }

  getBackends(): ReadonlyArray<FleetBackendConfig> {
    return this.backends
  }

  getTpuOverflowPct(): number {
    return this.tpuOverflowPct
  }

  setTpuOverflowPct(pct: number): void {
    if (!Number.isFinite(pct)) return
    this.tpuOverflowPct = Math.max(50, Math.min(95, Math.trunc(pct)))
  }

  getAsiaSupervisorMode(): AsiaSupervisorMode {
    return this.asiaMode
  }

  getBackendState(backendId: string): Readonly<FleetBackendRuntimeState> | null {
    return this.states.get(backendId) ?? null
  }

  private ensureDynamicState(
    backend: FleetBackendConfig,
    opts: {
      readonly healthy: boolean
      readonly activeSlots?: number | undefined
      readonly maxSlots?: number | undefined
      readonly queueDepth?: number | undefined
      readonly inflightPrefillTokens?: number | undefined
      readonly warmLoras?: ReadonlyArray<string> | undefined
    }
  ): FleetBackendRuntimeState {
    let st = this.states.get(backend.id)
    if (!st) {
      st = makeFreshState(opts.maxSlots ?? backend.maxSlots)
      this.states.set(backend.id, st)
    }
    if (!opts.healthy) st.healthy = false
    else if (st.unhealthySinceMs === null) st.healthy = true
    if (opts.activeSlots !== undefined) st.reportedActiveSlots = Math.max(0, opts.activeSlots)
    if (opts.maxSlots !== undefined) st.reportedMaxSlots = Math.max(1, opts.maxSlots)
    if (opts.queueDepth !== undefined) st.reportedQueueDepth = Math.max(0, opts.queueDepth)
    if (opts.warmLoras !== undefined) st.warmLoras = new Set(opts.warmLoras)
    if (opts.inflightPrefillTokens !== undefined && st.inflightPrefillTokens === 0) {
      st.inflightPrefillTokens = Math.max(0, opts.inflightPrefillTokens)
    }
    return st
  }

  private effectiveActiveSlots(st: FleetBackendRuntimeState): number {
    return Math.max(st.reportedActiveSlots, st.inflightDecodeSlots)
  }

  private computeLoadPct(b: FleetBackendConfig, st: FleetBackendRuntimeState): number {
    const cap = Math.max(1, st.reportedMaxSlots || b.maxSlots)
    const active = this.effectiveActiveSlots(st) + (st.inflightPrefillTokens > 0 ? 1 : 0)
    return Math.min(100, Math.floor((active * 100) / cap))
  }

  private computeTokenLoadRatio(b: FleetBackendConfig, st: FleetBackendRuntimeState): number {
    const slotCap = Math.max(1, st.reportedMaxSlots || b.maxSlots)
    return (
      (st.inflightPrefillTokens + 4 * this.effectiveActiveSlots(st) + st.reportedQueueDepth * 64) /
      (slotCap * 256)
    )
  }

  private computeWaitMs(
    b: FleetBackendConfig,
    st: FleetBackendRuntimeState,
    requestedLoraId: string | undefined
  ): number {
    const needsLora = typeof requestedLoraId === "string" && requestedLoraId.trim().length > 0
    const loraWarm = needsLora ? st.warmLoras.has(requestedLoraId.trim()) : true
    return computeReplicaWaitMs({
      inflightPrefillTokens: st.inflightPrefillTokens,
      prefillTps: b.prefillTps,
      activeDecodeSlots: this.effectiveActiveSlots(st),
      decodeSlotWeightMs: b.decodeSlotWeightMs,
      queueDepth: st.reportedQueueDepth,
      queuePenaltyMs: b.queuePenaltyMs,
      needsLora,
      loraWarm
    })
  }

  applyHealthSnapshot(
    backendId: string,
    snapshot: ParsedBackendHealthSnapshot,
    elapsedTickSec?: number
  ): void {
    const st = this.states.get(backendId)
    const cfg = this.backends.find((b) => b.id === backendId)
    if (!st || !cfg) return
    st.lastHealthCheckMs = this.nowMs()
    if (snapshot.healthy) {
      st.healthy = true
      st.unhealthySinceMs = null
      st.consecutiveFailures = 0
    } else {
      st.consecutiveFailures += 1
      if (st.consecutiveFailures >= 2 || cfg.tier === "tee_gpu") {
        st.healthy = false
        if (st.unhealthySinceMs === null) st.unhealthySinceMs = st.lastHealthCheckMs
      }
    }
    if (snapshot.activeSlots !== undefined) st.reportedActiveSlots = snapshot.activeSlots
    if (snapshot.maxSlots !== undefined) st.reportedMaxSlots = snapshot.maxSlots
    if (snapshot.queueDepth !== undefined) st.reportedQueueDepth = snapshot.queueDepth
    if (snapshot.p95TtftMs !== undefined) st.reportedP95TtftMs = snapshot.p95TtftMs
    if (snapshot.wakingFromBackfill !== undefined) st.wakingFromBackfill = snapshot.wakingFromBackfill
    if (snapshot.asiaServeReady !== undefined) st.asiaServeReady = snapshot.asiaServeReady
    if (snapshot.warmLoras !== undefined) st.warmLoras = new Set(snapshot.warmLoras)
    if (snapshot.modelFamily !== undefined) st.modelFamily = snapshot.modelFamily
    if (snapshot.supportsCompletions !== undefined) {
      st.supportsCompletions = snapshot.supportsCompletions
    }
    if (snapshot.supportsVision !== undefined) st.supportsVision = snapshot.supportsVision
    if (snapshot.supportsDynamicLora !== undefined) {
      st.supportsDynamicLora = snapshot.supportsDynamicLora
    }
    this.recomputeSupervisorState(elapsedTickSec)
  }

  private backendMatchesCapabilities(
    backend: FleetBackendConfig,
    input: FleetRouterSelectInput
  ): boolean {
    const st = this.states.get(backend.id)
    if (input.modelFamily !== undefined) {
      const backendFamily = st?.modelFamily ?? backend.modelFamily ?? DEFAULT_FLEET_MODEL_FAMILY
      if (backendFamily !== input.modelFamily) return false
    }
    if (input.requireCompletions === true) {
      const supportsComp = st?.supportsCompletions ?? backend.supportsCompletions ?? true
      if (!supportsComp) return false
    }
    if (input.requireDynamicLora === true) {
      const supportsLora = st?.supportsDynamicLora ?? backend.supportsDynamicLora ?? true
      if (!supportsLora) return false
    }
    return true
  }

  private recomputeSupervisorState(explicitDeltaSec?: number): void {
    const now = this.nowMs()
    const deltaSec =
      explicitDeltaSec !== undefined
        ? Math.max(0, explicitDeltaSec)
        : this.lastSupervisorTickMs === null
          ? 0
          : Math.max(0, Math.floor((now - this.lastSupervisorTickMs) / 1_000))
    this.lastSupervisorTickMs = now
    const primaryUs = this.backends.find((b) => b.tier === "tpu_us")
    if (!primaryUs) return
    const usSt = this.states.get(primaryUs.id)!
    const usLoadPct = this.computeLoadPct(primaryUs, usSt)
    if (usLoadPct >= 75 || usSt.reportedP95TtftMs > 800) this.usSustainedHighSec += deltaSec
    else this.usSustainedHighSec = 0

    const spillover = shouldAsiaSpillover({
      usHealthy: usSt.healthy,
      usConsecFailures: usSt.consecutiveFailures,
      usWakingFromBackfill: usSt.wakingFromBackfill,
      usLoadPct,
      usQueueDepth: usSt.reportedQueueDepth,
      queueThreshold: this.usQueueThreshold,
      usSustainedHighSec: this.usSustainedHighSec
    })
    if (
      !spillover &&
      usSt.healthy &&
      usSt.consecutiveFailures === 0 &&
      !usSt.wakingFromBackfill &&
      usLoadPct <= 40 &&
      usSt.reportedP95TtftMs < 350
    ) {
      this.asiaCalmSec += deltaSec
    } else if (spillover) {
      this.asiaCalmSec = 0
    }
    const asiaNode = this.backends.find((b) => b.tier === "tpu_asia")
    const asiaReady = asiaNode ? (this.states.get(asiaNode.id)?.asiaServeReady ?? false) : false
    this.asiaMode = nextAsiaSupervisorMode({
      currentMode: this.asiaMode,
      spilloverNeeded: spillover,
      asiaServeReady: asiaReady,
      calmSec: this.asiaCalmSec,
      usLoadPct,
      usP95TtftMs: usSt.reportedP95TtftMs
    })
  }

  private resolveServedTierAndHeader(
    backend: FleetBackendConfig,
    effectiveMinTier: MeshPrivacyTier
  ): { readonly servedTier: MeshPrivacyTier; readonly teeHeaderValue: string | null } {
    if (backend.tier === "owned") {
      const served =
        MESH_PRIVACY_TIER_RANK[effectiveMinTier] > MESH_PRIVACY_TIER_RANK["private"]
          ? effectiveMinTier
          : "private"
      return { servedTier: served, teeHeaderValue: "owner-private-plane0" }
    }
    if (backend.tier === "tee_gpu") {
      return {
        servedTier: "tee",
        teeHeaderValue:
          backend.gpuProfile === "g4-sev" ? "amd-sev+nvidia-blackwell-cc" : "intel-tdx+nvidia-h100-cc"
      }
    }
    if (backend.tier === "pylon_swarm" && backend.pylonMeta) {
      const lvl = backend.pylonMeta.atLevel
      return {
        servedTier: atLevelToMeshTier(lvl),
        teeHeaderValue: lvl === 4 ? "openagents.att.v2+pylon-tee-gpu" : null
      }
    }
    return { servedTier: "private", teeHeaderValue: null }
  }

  private rankPool(
    pool: ReadonlyArray<FleetBackendConfig>,
    input: FleetRouterSelectInput,
    nowMs: number,
    baseReason: FleetRouteReason
  ): ReadonlyArray<SelectedFleetCandidate> {
    const activePool = pool.filter((b) => b.canaryWeight > 0)
    if (activePool.length === 0) return []

    const requestedLoraClean =
      typeof input.requestedLoraId === "string" && input.requestedLoraId.trim().length > 0
        ? input.requestedLoraId.trim()
        : null

    const scored = activePool.map((backend) => {
      const st = this.states.get(backend.id) ?? makeFreshState(backend.maxSlots)
      const waitMs = this.computeWaitMs(backend, st, input.requestedLoraId)
      const zonePenaltyMs = input.preferredZone && backend.zone !== input.preferredZone ? 5 : 0
      const effectiveWaitMs = waitMs + zonePenaltyMs
      const loadPct = this.computeLoadPct(backend, st)
      const tokenLoadRatio = this.computeTokenLoadRatio(backend, st)
      const loraWarm = requestedLoraClean !== null ? st.warmLoras.has(requestedLoraClean) : false
      const signedHint = backend.pylonMeta?.signedCacheAffinity
      const hasSignedCacheHit =
        signedHint !== undefined &&
        admitSignedCacheAffinity({ hint: signedHint, nowMs }) &&
        signedHint.prefixHashes.includes(input.affinityKey)
      const rendezvousScore = hasSignedCacheHit
        ? 0xffff_ffff
        : hashToUint32(`${input.affinityKey}:${backend.id}`)
      const { servedTier, teeHeaderValue } = this.resolveServedTierAndHeader(
        backend,
        input.effectiveMinTier
      )
      return {
        plane: logicalPlaneOfTier(backend.tier),
        backend,
        effectiveWaitMs,
        loadPct,
        tokenLoadRatio,
        rendezvousScore,
        hasSignedCacheHit,
        loraWarm,
        servedTier,
        teeHeaderValue
      }
    })

    if (scored.length === 1) {
      const only = scored[0]!
      return [
        {
          plane: only.plane,
          backend: only.backend,
          servedTier: only.servedTier,
          teeHeaderValue: only.teeHeaderValue,
          tokenLoadRatio: only.tokenLoadRatio,
          estimatedWaitMs: only.effectiveWaitMs,
          stickyHit: true,
          routeReason:
            only.backend.tier === "tee_gpu" && baseReason === "tee_least_loaded"
              ? "tee_sticky"
              : only.hasSignedCacheHit
                ? "pylon_swarm_sticky"
                : baseReason
        }
      ]
    }

    const byLeastLoaded = [...scored].sort((a, b) =>
      a.effectiveWaitMs !== b.effectiveWaitMs
        ? a.effectiveWaitMs - b.effectiveWaitMs
        : a.tokenLoadRatio !== b.tokenLoadRatio
          ? a.tokenLoadRatio - b.tokenLoadRatio
          : b.rendezvousScore - a.rendezvousScore
    )
    const bestWaitMs = byLeastLoaded[0]!.effectiveWaitMs
    const firstWeight = scored[0]!.backend.canaryWeight
    const hasDistinctWeights = scored.some((s) => s.backend.canaryWeight !== firstWeight)

    let primaryPick = byLeastLoaded[0]!
    let stickyUsed = false
    let primaryReason: FleetRouteReason = baseReason

    const warmLoraCandidates =
      requestedLoraClean !== null ? scored.filter((s) => s.loraWarm) : []
    const stickySearchPool = warmLoraCandidates.length > 0 ? warmLoraCandidates : scored

    if (hasDistinctWeights && warmLoraCandidates.length === 0) {
      const totalWeight = scored.reduce((acc, s) => acc + s.backend.canaryWeight, 0)
      const bucket = hashToUint32(`canary:${input.affinityKey}`) % Math.max(1, totalWeight)
      let cursor = 0
      let weightedTarget = scored[0]!
      for (const s of scored) {
        cursor += s.backend.canaryWeight
        if (bucket < cursor) {
          weightedTarget = s
          break
        }
      }
      if (
        preferStickyReplica({
          stickyEligible: true,
          stickyLoadPct: weightedTarget.loadPct,
          stickyWaitMs: weightedTarget.effectiveWaitMs,
          bestWaitMs,
          maxAffinityWaitMs: this.maxAffinityWaitMs
        })
      ) {
        primaryPick = weightedTarget
        stickyUsed = true
        primaryReason =
          weightedTarget.backend.tier === "tee_gpu" ? "tee_canary_weighted" : baseReason
      }
    } else {
      const stickyCandidate = [...stickySearchPool].sort(
        (a, b) => b.rendezvousScore - a.rendezvousScore
      )[0]!
      if (
        preferStickyReplica({
          stickyEligible: true,
          stickyLoadPct: stickyCandidate.loadPct,
          stickyWaitMs: stickyCandidate.effectiveWaitMs,
          bestWaitMs,
          maxAffinityWaitMs: this.maxAffinityWaitMs
        })
      ) {
        primaryPick = stickyCandidate
        stickyUsed = true
        primaryReason =
          stickyCandidate.backend.tier === "tee_gpu" && baseReason === "tee_least_loaded"
            ? "tee_sticky"
            : stickyCandidate.backend.tier === "pylon_swarm"
              ? "pylon_swarm_sticky"
              : baseReason
      }
    }

    return [
      {
        plane: primaryPick.plane,
        backend: primaryPick.backend,
        servedTier: primaryPick.servedTier,
        teeHeaderValue: primaryPick.teeHeaderValue,
        tokenLoadRatio: primaryPick.tokenLoadRatio,
        estimatedWaitMs: primaryPick.effectiveWaitMs,
        stickyHit: stickyUsed,
        routeReason: primaryReason
      },
      ...byLeastLoaded
        .filter((s) => s.backend.id !== primaryPick.backend.id)
        .map((s) => ({
          plane: s.plane,
          backend: s.backend,
          servedTier: s.servedTier,
          teeHeaderValue: s.teeHeaderValue,
          tokenLoadRatio: s.tokenLoadRatio,
          estimatedWaitMs: s.effectiveWaitMs,
          stickyHit: false,
          routeReason: baseReason
        }))
    ]
  }

  private materializeOwnedConfigs(
    nodes: ReadonlyArray<FleetOwnedNodeCandidate> | undefined,
    targetHostId: string | undefined
  ): { readonly eligible: ReadonlyArray<FleetBackendConfig>; readonly sawScopeRefusal: boolean } {
    if (!nodes || nodes.length === 0) return { eligible: [], sawScopeRefusal: false }
    let sawScopeRefusal = false
    const eligible: Array<FleetBackendConfig> = []
    for (const node of nodes) {
      if (
        targetHostId !== undefined &&
        targetHostId.length > 0 &&
        node.id !== targetHostId &&
        node.id !== `owned:${targetHostId}`
      ) {
        continue
      }
      if (!node.ownerAllowlisted) {
        sawScopeRefusal = true
        continue
      }
      const chatUrl = normalizeChatCompletionsUrl(node.endpointUrl)
      const cfg: FleetBackendConfig = {
        id: node.id,
        tier: "owned",
        ...(node.modelFamily !== undefined ? { modelFamily: node.modelFamily } : {}),
        ...(node.supportsCompletions !== undefined
          ? { supportsCompletions: node.supportsCompletions }
          : {}),
        ...(node.supportsVision !== undefined ? { supportsVision: node.supportsVision } : {}),
        ...(node.supportsDynamicLora !== undefined
          ? { supportsDynamicLora: node.supportsDynamicLora }
          : {}),
        chatCompletionsUrl: chatUrl,
        healthUrl: deriveBaseOriginEndpoint(chatUrl, "/health"),
        metricsUrl: deriveBaseOriginEndpoint(chatUrl, "/metrics"),
        token: (node.token ?? "").trim(),
        zone: node.zone ?? "tailnet-private",
        canaryWeight: 100,
        maxSlots: Math.max(1, node.maxSlots ?? 4),
        maxCtxTokens: node.maxCtxTokens,
        prefillTps: Math.max(100, node.prefillTps ?? 1_200),
        decodeSlotWeightMs: 14,
        queuePenaltyMs: 25,
        ownerAccountId: node.accountId,
        ...(node.hostAuth !== undefined ? { hostAuth: node.hostAuth } : {})
      }
      this.ensureDynamicState(cfg, {
        healthy: node.healthy,
        activeSlots: node.activeSlots,
        maxSlots: node.maxSlots,
        queueDepth: node.queueDepth,
        warmLoras: node.warmLoras
      })
      eligible.push(cfg)
    }
    return { eligible, sawScopeRefusal }
  }

  private materializeSwarmConfigs(
    pylons: ReadonlyArray<FleetPylonSwarmCandidate> | undefined
  ): ReadonlyArray<FleetBackendConfig> {
    if (!pylons || pylons.length === 0) return []
    return pylons.map((p) => {
      const chatUrl = normalizeChatCompletionsUrl(p.endpointUrl)
      const cfg: FleetBackendConfig = {
        id: p.pylonId,
        tier: "pylon_swarm",
        ...(p.modelFamily !== undefined ? { modelFamily: p.modelFamily } : {}),
        ...(p.supportsCompletions !== undefined
          ? { supportsCompletions: p.supportsCompletions }
          : {}),
        ...(p.supportsVision !== undefined ? { supportsVision: p.supportsVision } : {}),
        ...(p.supportsDynamicLora !== undefined
          ? { supportsDynamicLora: p.supportsDynamicLora }
          : {}),
        chatCompletionsUrl: chatUrl,
        healthUrl: deriveBaseOriginEndpoint(chatUrl, "/health"),
        metricsUrl: deriveBaseOriginEndpoint(chatUrl, "/metrics"),
        token: (p.token ?? "").trim(),
        zone: p.region,
        canaryWeight: 100,
        maxSlots: Math.max(1, p.maxSlots ?? 16),
        maxCtxTokens: p.maxCtxTokens,
        prefillTps: Math.max(100, p.prefillTps ?? 1_500),
        decodeSlotWeightMs: 16,
        queuePenaltyMs: 30,
        pylonMeta: p
      }
      this.ensureDynamicState(cfg, {
        healthy: p.healthy,
        activeSlots: p.activeSlots,
        maxSlots: p.maxSlots,
        queueDepth: p.queueDepth,
        inflightPrefillTokens: p.inflightPrefillTokens,
        warmLoras: p.warmLoras
      })
      return cfg
    })
  }

  private failPlan(
    errorCode: FleetRouteErrorCode,
    errorStatus: number,
    errorMessage: string
  ): FleetRoutePlan {
    return {
      ok: false,
      candidates: [],
      asiaMode: this.asiaMode,
      spilloverActive: false,
      errorCode,
      errorStatus,
      errorMessage
    }
  }

  selectRoutePlan(input: FleetRouterSelectInput): FleetRoutePlan {
    const priority = input.priority ?? "P0_interactive_paid"
    const isPrivate = input.isPrivate === true
    const reqRequireZdr = input.requireZdr ?? input.requireTee
    const reqMinAtLevel: FleetAtLevel =
      input.minAtLevel ?? (input.requireTee ? 4 : meshTierToAtLevel(input.effectiveMinTier))
    const explicitMode = input.explicitSwarmMode ?? null
    const expectedMerkle = input.expectedModelMerkleRoot ?? this.defaultModelMerkleRoot

    if (priority === "P3_offline_eval_rsi") {
      return this.failPlan(
        "priority_rejected",
        429,
        `Priority "${priority}" cannot be scheduled onto serving routes.`
      )
    }
    if (input.estimatedPromptTokens > FLEET_GPU_MAX_CTX_TOKENS) {
      return this.failPlan(
        "context_exceeded",
        400,
        `Estimated prompt context (${input.estimatedPromptTokens} tokens) exceeds maximum fleet window (${FLEET_GPU_MAX_CTX_TOKENS}).`
      )
    }

    const now = this.nowMs()
    for (const st of this.states.values()) {
      if (
        !st.healthy &&
        st.unhealthySinceMs !== null &&
        now - st.unhealthySinceMs >= this.unhealthyCooldownMs
      ) {
        st.healthy = true
        st.unhealthySinceMs = null
        st.consecutiveFailures = 1
      }
    }
    this.recomputeSupervisorState(0)

    const ownedMaterialized = this.materializeOwnedConfigs(input.ownedNodes, input.targetPrivateHostId)
    const admittedOwned = ownedMaterialized.eligible.filter(
      (b) =>
        this.backendMatchesCapabilities(b, input) &&
        fleetPlaneAdmitsV2({
          nodeTier: "owned",
          healthy: this.states.get(b.id)!.healthy,
          reqIsPrivate: isPrivate,
          reqRequireZdr,
          reqMinAtLevel,
          estimatedCtx: input.estimatedPromptTokens,
          nodeMaxCtx: b.maxCtxTokens ?? FLEET_TPU_MAX_CTX_TOKENS,
          priority,
          ownerAllowlisted: true,
          peerAtLevel: 4,
          peerZdrCapable: true,
          peerStrikes: 0
        }) === "ok"
    )

    // 1. @private / @incognito -> STRICTLY PLANE_0_OWNED ONLY; fail closed (403 / 404).
    if (isPrivate) {
      if (admittedOwned.length > 0) {
        return {
          ok: true,
          candidates: this.rankPool(admittedOwned, input, now, "owned_private"),
          asiaMode: this.asiaMode,
          spilloverActive: false
        }
      }
      return ownedMaterialized.sawScopeRefusal
        ? this.failPlan(
            "private_scope_refused",
            403,
            "Forbidden: target @private node is not in this account's PLANE_0_OWNED allowlist."
          )
        : this.failPlan(
            "private_host_unavailable",
            404,
            "No online, capable PLANE_0_OWNED host is available for @private routing."
          )
    }

    const swarmConfigs = this.materializeSwarmConfigs(input.swarmPylons).filter((b) =>
      this.backendMatchesCapabilities(b, input)
    )
    const filterSwarmPool = (isTpuOverflow: boolean): ReadonlyArray<FleetBackendConfig> =>
      swarmConfigs.filter((b) => {
        const meta = b.pylonMeta!
        if (
          fleetPlaneAdmitsV2({
            nodeTier: "pylon_swarm",
            healthy: this.states.get(b.id)!.healthy,
            reqIsPrivate: false,
            reqRequireZdr,
            reqMinAtLevel,
            estimatedCtx: input.estimatedPromptTokens,
            nodeMaxCtx: meta.maxCtxTokens,
            priority,
            ownerAllowlisted: false,
            peerAtLevel: meta.atLevel,
            peerZdrCapable: meta.zdrCapable,
            peerStrikes: meta.strikes
          }) !== "ok"
        ) {
          return false
        }
        const peerMode = inferSwarmModeOfCandidate(meta)
        if (explicitMode === "S3_moa") {
          // Mode S3 fans out concurrently across independent Mode S1 (whole-request) Pylons;
          // high WAN RTT (>= 80ms) is explicitly welcome because there are 0 per-token WAN hops.
          if (peerMode === "S2_split") return false
        } else if (explicitMode !== null && peerMode !== explicitMode) {
          return false
        }
        const merkleOk =
          expectedMerkle === undefined ||
          expectedMerkle.length === 0 ||
          meta.modelMerkleRoot === expectedMerkle
        return (
          swarmPeerAdmitsTurn({
            swarmMode: explicitMode === "S3_moa" ? "S3_moa" : peerMode,
            explicitModeRequested: explicitMode !== null,
            isTpuOverflow,
            priority,
            pylonXpLevel: meta.pylonXpLevel,
            peerStrikes: meta.strikes,
            merkleMatches: merkleOk,
            estimatedTtftMs: meta.estimatedTtftMs
          }) === "ok"
        )
      })

    if (
      priority === "P2_surgical_lora_train" &&
      admittedOwned.length === 0 &&
      swarmConfigs.length === 0
    ) {
      return this.failPlan(
        "priority_rejected",
        429,
        `Priority "${priority}" cannot be scheduled onto interactive serving slots.`
      )
    }

    const rankedPreferredOwned =
      input.preferOwned === true && admittedOwned.length > 0
        ? this.rankPool(admittedOwned, input, now, "owned_preferred")
        : []

    const eligibleTee = this.backends.filter(
      (b) =>
        b.tier === "tee_gpu" &&
        this.backendMatchesCapabilities(b, input) &&
        fleetPlaneAdmitsV2({
          nodeTier: "tee_gpu",
          healthy: this.states.get(b.id)!.healthy,
          reqIsPrivate: false,
          reqRequireZdr,
          reqMinAtLevel,
          estimatedCtx: input.estimatedPromptTokens,
          nodeMaxCtx: b.maxCtxTokens ?? FLEET_GPU_MAX_CTX_TOKENS,
          priority,
          ownerAllowlisted: false,
          peerAtLevel: 4,
          peerZdrCapable: true,
          peerStrikes: 0
        }) === "ok"
    )

    // 2. Mode S2 Hybrid Stage/Expert Split (`@split` or `>= 70B` model exceeding single node)
    const wantsModeS2Split =
      explicitMode === "S2_split" ||
      ((input.modelParamsB ?? 0) >= HSM_MIN_SPLIT_PARAMS_B &&
        explicitMode === null &&
        (input.swarmPylons?.length ?? 0) >= HSM_STAGES_MIN)
    if (wantsModeS2Split) {
      const splitPlan = planModeS2SplitRoute({
        candidates: input.swarmPylons ?? [],
        priority,
        reqIsPrivate: isPrivate,
        reqRequireZdr,
        reqMinAtLevel,
        estimatedPromptTokens: input.estimatedPromptTokens,
        expectedModelMerkleRoot: expectedMerkle,
        modelParamsB: input.modelParamsB,
        vramRequiredBytes: input.vramRequiredBytes,
        singleNodeVramBytes: input.singleNodeVramBytes,
        totalLayers: input.totalLayers,
        explicitSplitRequested: explicitMode === "S2_split",
        preferredProduct: input.preferredSplitProduct
      })
      if (!splitPlan.ok) {
        const isRttRefusal =
          splitPlan.verdict === "refuse_high_rtt_use_moa" ||
          splitPlan.verdict === "refuse_p0_rtt_exceeded"
        return {
          ok: false,
          candidates: [],
          splitPlan,
          asiaMode: this.asiaMode,
          spilloverActive: false,
          errorCode: isRttRefusal ? "split_rtt_refused" : "min_tier_unsatisfied",
          errorStatus: 422,
          errorMessage: splitPlan.reason
        }
      }
      const byId = new Map(swarmConfigs.map((cfg) => [cfg.id, cfg]))
      const stageConfigs = splitPlan.stages
        .map((st) => byId.get(st.pylonId))
        .filter((cfg): cfg is FleetBackendConfig => cfg !== undefined)
      const stageCandidates: Array<SelectedFleetCandidate> = stageConfigs.map((cfg, idx) => {
        const st = this.states.get(cfg.id) ?? makeFreshState(cfg.maxSlots)
        const { servedTier, teeHeaderValue } = this.resolveServedTierAndHeader(
          cfg,
          input.effectiveMinTier
        )
        return {
          plane: 3,
          backend: cfg,
          servedTier,
          teeHeaderValue,
          tokenLoadRatio: this.computeTokenLoadRatio(cfg, st),
          estimatedWaitMs: this.computeWaitMs(cfg, st, input.requestedLoraId),
          stickyHit: idx === 0,
          routeReason: "pylon_explicit_mode"
        }
      })
      return {
        ok: true,
        candidates: stageCandidates,
        splitPlan,
        asiaMode: this.asiaMode,
        spilloverActive: false
      }
    }

    // 2b. Explicit Mode S3 (`@moa`, `mesh-moa`) -> PLANE_3_PYLON_SWARM independent Mode S1 Pylons.
    if (explicitMode !== null) {
      const directModeSwarm = filterSwarmPool(false)
      if (directModeSwarm.length > 0) {
        return {
          ok: true,
          candidates: this.rankPool(directModeSwarm, input, now, "pylon_explicit_mode"),
          asiaMode: this.asiaMode,
          spilloverActive: false
        }
      }
      return this.failPlan(
        "min_tier_unsatisfied",
        422,
        `No healthy PLANE_3_PYLON_SWARM peers satisfy explicit swarm mode "${explicitMode}".`
      )
    }

    // 3. Sovereign Attested Mesh Tiers (`@tier:hardened-os` / `@tier:measured-bare-metal`)
    if (!reqRequireZdr && (reqMinAtLevel === 2 || reqMinAtLevel === 3)) {
      const combined = [
        ...rankedPreferredOwned,
        ...this.rankPool(filterSwarmPool(false), input, now, "pylon_sovereign_tier"),
        ...this.rankPool(eligibleTee, input, now, "tee_least_loaded")
      ]
      if (combined.length > 0) {
        return { ok: true, candidates: combined, asiaMode: this.asiaMode, spilloverActive: false }
      }
      const hasAnyNodes = this.backends.length > 0 || swarmConfigs.length > 0
      return this.failPlan(
        hasAnyNodes ? "min_tier_unsatisfied" : "inference_not_configured",
        hasAnyNodes ? 422 : 503,
        `No healthy PLANE_3_PYLON_SWARM (AtLevel >= ${reqMinAtLevel}) or PLANE_1_CLOUD_TEE node satisfies "${input.effectiveMinTier}".`
      )
    }

    const mustAvoidTpu =
      reqRequireZdr ||
      reqMinAtLevel >= 4 ||
      input.requireTee ||
      input.estimatedPromptTokens > this.tpuMaxCtxTokens

    // 4. Hard Zero Downgrade Boundary (`--zdr`, `@tier:tee`, `confidential/psionic-qwen4`, `> tpuMaxCtx`)
    if (mustAvoidTpu) {
      const strictCandidates = [
        ...rankedPreferredOwned,
        ...this.rankPool(eligibleTee, input, now, "tee_least_loaded"),
        ...this.rankPool(filterSwarmPool(false), input, now, "pylon_sovereign_tier")
      ]
      if (strictCandidates.length > 0) {
        return {
          ok: true,
          candidates: strictCandidates,
          asiaMode: this.asiaMode,
          spilloverActive: false
        }
      }
      const fallbackTee = this.backends.filter(
        (b) =>
          b.tier === "tee_gpu" &&
          this.backendMatchesCapabilities(b, input) &&
          b.canaryWeight > 0 &&
          priority !== "P2_surgical_lora_train"
      )
      if (fallbackTee.length > 0) {
        return {
          ok: true,
          candidates: this.rankPool(fallbackTee, input, now, "tee_least_loaded"),
          asiaMode: this.asiaMode,
          spilloverActive: false
        }
      }
      const hasNonQualifyingPeers =
        this.backends.some(
          (b) =>
            this.backendMatchesCapabilities(b, input) &&
            (b.tier === "tpu_us" || b.tier === "tpu_asia")
        ) || swarmConfigs.length > 0
      const familyLabel =
        input.modelFamily === "inkling2_mini_base"
          ? "Inkling 2 Mini Base"
          : input.modelFamily === "inkling2_mini"
            ? "Inkling 2 Mini"
            : input.modelFamily === "deepseek_v41"
              ? "Psionic DeepSeek V4.1 Flash"
              : input.modelFamily && input.modelFamily !== "qwen4"
                ? `Psionic "${input.modelFamily}"`
                : "Confidential Cloud Psionic Qwen 4 Abliterated"
      const missingBackendHint =
        input.modelFamily === "inkling2_mini_base"
          ? `${familyLabel} backend is not configured (set PSIONIC_INKLING_BASE_URL or OA_INKLING_BASE_URL to a running psionic-inkling-serve --base-model endpoint).`
          : input.modelFamily === "inkling2_mini"
            ? `${familyLabel} backend is not configured (set PSIONIC_INKLING_URL / OA_INKLING_URL or PSIONIC_INKLING_MINI_URL / OA_INKLING_MINI_URL to a running psionic-inkling-serve endpoint).`
            : input.modelFamily === "deepseek_v41"
              ? `${familyLabel} backend is not configured (set OA_TPU_DEEPSEEK_URL or OA_TPU_DEEPSEEK_URLS to a running psionic-deepseek-tpu-serve endpoint; Plane 2 Cloud TPU does not serve --zdr / @tier:tee).`
              : `${familyLabel} or AtLevel=4 TEE Pylon is required.`
      return this.failPlan(
        hasNonQualifyingPeers ? "min_tier_unsatisfied" : "inference_not_configured",
        hasNonQualifyingPeers ? 422 : 503,
        hasNonQualifyingPeers
          ? input.modelFamily === "deepseek_v41"
            ? `${familyLabel} runs on Plane 2 Cloud TPU (non-TEE) and cannot satisfy --zdr or @tier:tee.`
            : `${familyLabel} or AtLevel=4 TEE Pylon is required.`
          : missingBackendHint
      )
    }

    // 5. Standard Open / Private (`<= tpuMaxCtx`): US -> Asia -> Mode S1 XP>=2 Pylon -> Wake TEE
    const eligibleUs = this.backends.filter((b) => {
      const st = this.states.get(b.id)!
      return (
        b.tier === "tpu_us" &&
        this.backendMatchesCapabilities(b, input) &&
        !st.wakingFromBackfill &&
        fleetPlaneAdmitsV2({
          nodeTier: "tpu_us",
          healthy: st.healthy,
          reqIsPrivate: false,
          reqRequireZdr: false,
          reqMinAtLevel,
          estimatedCtx: input.estimatedPromptTokens,
          nodeMaxCtx: b.maxCtxTokens ?? this.tpuMaxCtxTokens,
          priority,
          ownerAllowlisted: false,
          peerAtLevel: 1,
          peerZdrCapable: false,
          peerStrikes: 0
        }) === "ok"
      )
    })
    const eligibleAsia = this.backends.filter((b) => {
      const st = this.states.get(b.id)!
      return (
        b.tier === "tpu_asia" &&
        this.backendMatchesCapabilities(b, input) &&
        st.asiaServeReady &&
        fleetPlaneAdmitsV2({
          nodeTier: "tpu_asia",
          healthy: st.healthy,
          reqIsPrivate: false,
          reqRequireZdr: false,
          reqMinAtLevel,
          estimatedCtx: input.estimatedPromptTokens,
          nodeMaxCtx: b.maxCtxTokens ?? this.tpuMaxCtxTokens,
          priority,
          ownerAllowlisted: false,
          peerAtLevel: 1,
          peerZdrCapable: false,
          peerStrikes: 0
        }) === "ok"
      )
    })

    const usConfigured = this.backends.filter(
      (b) => b.tier === "tpu_us" && this.backendMatchesCapabilities(b, input)
    )
    let usSaturatedOrDown = usConfigured.length === 0 || eligibleUs.length === 0
    let maxUsLoadPct = 0
    if (eligibleUs.length > 0) {
      const allSaturated = eligibleUs.every((b) => {
        const st = this.states.get(b.id)!
        const ld = this.computeLoadPct(b, st)
        if (ld > maxUsLoadPct) maxUsLoadPct = ld
        return shouldAsiaSpillover({
          usHealthy: st.healthy,
          usConsecFailures: st.consecutiveFailures,
          usWakingFromBackfill: st.wakingFromBackfill,
          usLoadPct: ld,
          usQueueDepth: st.reportedQueueDepth,
          queueThreshold: this.usQueueThreshold,
          usSustainedHighSec: this.usSustainedHighSec
        })
      })
      if (allSaturated) usSaturatedOrDown = true
    }

    let maxAsiaLoadPct = 0
    for (const b of eligibleAsia) {
      const ld = this.computeLoadPct(b, this.states.get(b.id)!)
      if (ld > maxAsiaLoadPct) maxAsiaLoadPct = ld
    }

    const swarmOverflowNeeded = shouldTpuOverflowToSwarm({
      usHealthy: eligibleUs.length > 0,
      usLoadPct: maxUsLoadPct,
      asiaServeReady: eligibleAsia.length > 0,
      asiaHealthy: eligibleAsia.length > 0,
      asiaLoadPct: maxAsiaLoadPct,
      overflowLoadPct: this.tpuOverflowPct
    })

    const rankedOverflowSwarm = this.rankPool(filterSwarmPool(true), input, now, "pylon_swarm_overflow")
    const rankedUs = this.rankPool(eligibleUs, input, now, "tpu_us_primary")
    const rankedAsia = this.rankPool(eligibleAsia, input, now, "tpu_asia_spillover")
    const rankedWakeTee = this.rankPool(eligibleTee, input, now, "tee_wake_absorption")

    const ordered: Array<SelectedFleetCandidate> = [...rankedPreferredOwned]
    if (swarmOverflowNeeded) {
      ordered.push(...rankedOverflowSwarm, ...rankedWakeTee, ...rankedAsia, ...rankedUs)
    } else if (usSaturatedOrDown) {
      ordered.push(...rankedAsia, ...rankedOverflowSwarm, ...rankedUs, ...rankedWakeTee)
    } else {
      ordered.push(...rankedUs, ...rankedAsia, ...rankedOverflowSwarm, ...rankedWakeTee)
    }

    if (ordered.length > 0) {
      return {
        ok: true,
        candidates: ordered,
        asiaMode: this.asiaMode,
        spilloverActive: usSaturatedOrDown && rankedAsia.length > 0,
        swarmOverflowActive: swarmOverflowNeeded && rankedOverflowSwarm.length > 0
      }
    }

    if (priority === "P2_surgical_lora_train") {
      return this.failPlan(
        "priority_rejected",
        429,
        `Priority "${priority}" has no eligible PLANE_0_OWNED or PLANE_3_PYLON_SWARM capacity.`
      )
    }

    const anyConfigured = this.backends.filter(
      (b) => b.canaryWeight > 0 && this.backendMatchesCapabilities(b, input)
    )
    if (anyConfigured.length > 0) {
      return {
        ok: true,
        candidates: this.rankPool(anyConfigured, input, now, "tpu_us_primary"),
        asiaMode: this.asiaMode,
        spilloverActive: usSaturatedOrDown
      }
    }

    return this.failPlan(
      "inference_not_configured",
      503,
      input.modelFamily === "deepseek_v41"
        ? "Psionic DeepSeek V4.1 Flash TPU backend is not configured (set OA_TPU_DEEPSEEK_URL or OA_TPU_DEEPSEEK_URLS)."
        : input.modelFamily && input.modelFamily !== "qwen4"
          ? `No Psionic fleet upstreams are configured for model family "${input.modelFamily}".`
          : "Psionic fleet upstreams are not configured on this control plane."
    )
  }

  beginInflightTurn(backendId: string, estimatedPromptTokens: number): InflightTurnLease {
    const st = this.states.get(backendId)
    const safePromptTok = Math.max(0, Math.trunc(estimatedPromptTokens))
    if (st) st.inflightPrefillTokens += safePromptTok
    let transitionedToDecode = false
    let released = false
    return {
      backendId,
      markFirstToken: () => {
        if (released || transitionedToDecode || !st) return
        transitionedToDecode = true
        st.inflightPrefillTokens = Math.max(0, st.inflightPrefillTokens - safePromptTok)
        st.inflightDecodeSlots += 1
      },
      release: (outcome) => {
        if (released) return
        released = true
        if (st) {
          if (!transitionedToDecode) {
            st.inflightPrefillTokens = Math.max(0, st.inflightPrefillTokens - safePromptTok)
          } else {
            st.inflightDecodeSlots = Math.max(0, st.inflightDecodeSlots - 1)
          }
        }
        this.recordBackendOutcome(backendId, outcome.ok, outcome.status)
      }
    }
  }

  recordBackendOutcome(backendId: string, ok: boolean, status: number): void {
    const st = this.states.get(backendId)
    if (!st) return
    if (ok && status >= 200 && status < 500 && status !== 429) {
      st.healthy = true
      st.unhealthySinceMs = null
      st.consecutiveFailures = 0
      return
    }
    if (!ok || status === 502 || status === 503 || status === 504 || status === 0) {
      st.consecutiveFailures += 1
      if (st.consecutiveFailures >= 2 || status === 0 || status === 502) {
        st.healthy = false
        if (st.unhealthySinceMs === null) st.unhealthySinceMs = this.nowMs()
      }
      this.recomputeSupervisorState(0)
    }
  }

  async pollHealthOnce(fetchImpl: typeof fetch): Promise<void> {
    await Promise.all(
      this.backends.map(async (b) => {
        const headers: Record<string, string> =
          b.token.length > 0 ? { authorization: `Bearer ${b.token}` } : {}
        try {
          const res = await fetchImpl(b.healthUrl, { method: "GET", headers })
          const body = await res.text()
          this.applyHealthSnapshot(b.id, parsePsionicHealthPayload(res.status, body), 5)
        } catch {
          this.applyHealthSnapshot(b.id, { healthy: false }, 5)
        }
      })
    )
  }

  ensureFreshHealth(
    fetchImpl: typeof fetch,
    opts?: EnsureFreshFleetHealthOptions
  ): Effect.Effect<number> {
    return runEnsureFreshFleetHealthEffect({
      backends: this.backends,
      getLastCheckMs: (id) => this.states.get(id)?.lastHealthCheckMs ?? 0,
      applySnapshot: (id, snap, checkedAtMs) => {
        this.applyHealthSnapshot(id, snap, 5)
        const st = this.states.get(id)
        if (st) st.lastHealthCheckMs = checkedAtMs
      },
      hydratedFromConvex: this.hydratedHealthFromConvex,
      markHydratedFromConvex: () => {
        this.hydratedHealthFromConvex = true
      },
      nowMs: this.nowMs,
      fetchImpl,
      opts
    })
  }

  startHealthPollFiber(
    fetchImpl: typeof fetch,
    intervalMs = DEFAULT_HEALTH_POLL_INTERVAL_MS
  ) {
    const safeInterval = Math.max(250, Math.trunc(intervalMs))
    return Effect.forkScoped(
      Effect.forever(
        Effect.sleep(Duration.millis(safeInterval)).pipe(
          Effect.andThen(
            Effect.tryPromise({
              try: () => this.pollHealthOnce(fetchImpl),
              catch: () => "poll_failed" as const
            }).pipe(Effect.ignore)
          )
        )
      )
    )
  }

  startHealthPollIfScoped(
    fetchImpl: typeof fetch,
    intervalMs = DEFAULT_HEALTH_POLL_INTERVAL_MS
  ): Effect.Effect<void> {
    const safeInterval = Math.max(250, Math.trunc(intervalMs))
    const loop = Effect.forever(
      Effect.sleep(Duration.millis(safeInterval)).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: () => this.pollHealthOnce(fetchImpl),
            catch: () => "poll_failed" as const
          }).pipe(Effect.ignore)
        )
      )
    )
    return Effect.serviceOption(Scope.Scope).pipe(
      Effect.flatMap((scopeOpt) =>
        scopeOpt._tag === "Some"
          ? Effect.forkIn(loop, scopeOpt.value).pipe(Effect.asVoid)
          : Effect.void
      )
    )
  }
}
