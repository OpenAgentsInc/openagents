/**
 * Pure `#authority` Admission, Mode S2 Split Topology, Asia Spillover, and Replica Wait Policies
 * for Unified 4-Plane `oa-fleet-router` (`openagents#14647`).
 */
import type { MeshPrivacyTier } from "@openagentsinc/shared/mesh.ts"
import {
  FLEET_GPU_MAX_CTX_TOKENS,
  FLEET_TPU_EXTENDED_MAX_CTX_TOKENS,
  FLEET_TPU_MAX_CTX_TOKENS,
  PYLON_PROD_MASK_DENSE_SPLIT,
  PYLON_PROD_MASK_REMOTE_WHOLE,
  PYLON_PROD_MASK_SPARSE_EXPERT,
  type AsiaSupervisorMode,
  type FleetAtLevel,
  type FleetBackendTier,
  type FleetModelFamily,
  type FleetOwnedNodeCandidate,
  type FleetPylonSwarmCandidate,
  type FleetRequestPriority,
  type FleetSwarmMode,
  type SelectedFleetCandidate
} from "./inferenceUpstreamDispatch.ts"

export const DEFAULT_MAX_AFFINITY_WAIT_MS = 250
export const COLD_LORA_RELOAD_PENALTY_MS = 2_150
export const DEFAULT_US_QUEUE_SPILLOVER_THRESHOLD = 8
export const DEFAULT_HEALTH_POLL_INTERVAL_MS = 5_000
export const ASIA_CALM_DRAIN_HYSTERESIS_SEC = 600
export const US_SUSTAINED_HIGH_LOAD_SEC = 60
export const FLEET_TPU_SWARM_OVERFLOW_LOAD_PCT = 80
export const FLEET_RSI_MAX_IDLE_LOAD_PCT = 65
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
  | "refuse_rsi_busy"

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

/**
 * Pure TypeScript mirror of `#authority` `fr_admit_rsi_idle_eval` in
 * `runtime/gateway/fleet-router-policy.coax` (`#14716`).
 * Admits `P3_offline_eval_rsi` ONLY onto idle (`loadPct < 65`, `queueDepth === 0`,
 * `!wakingFromBackfill`) backends while preserving all 4-plane Zero Downgrade invariants.
 */
export const admitRsiIdleEval = (input: {
  readonly nodeTier: FleetBackendTier
  readonly healthy: boolean
  readonly reqIsPrivate: boolean
  readonly reqRequireZdr: boolean
  readonly reqMinAtLevel: number
  readonly estimatedCtx: number
  readonly nodeMaxCtx: number
  readonly nodeLoadPct: number
  readonly queueDepth: number
  readonly wakingFromBackfill: boolean
  readonly ownerAllowlisted: boolean
  readonly peerAtLevel: number
  readonly peerZdrCapable: boolean
  readonly peerStrikes: number
}): FleetAdmitVerdict => {
  if (
    input.nodeLoadPct < 0 ||
    input.nodeLoadPct >= FLEET_RSI_MAX_IDLE_LOAD_PCT ||
    input.queueDepth !== 0 ||
    input.wakingFromBackfill
  ) {
    return "refuse_rsi_busy"
  }
  return fleetPlaneAdmitsV2({
    nodeTier: input.nodeTier,
    healthy: input.healthy,
    reqIsPrivate: input.reqIsPrivate,
    reqRequireZdr: input.reqRequireZdr,
    reqMinAtLevel: input.reqMinAtLevel,
    estimatedCtx: input.estimatedCtx,
    nodeMaxCtx: input.nodeMaxCtx,
    priority: "P0_interactive_paid",
    ownerAllowlisted: input.ownerAllowlisted,
    peerAtLevel: input.peerAtLevel,
    peerZdrCapable: input.peerZdrCapable,
    peerStrikes: input.peerStrikes
  })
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
  const asiaBusy = !input.asiaServeReady || !input.asiaHealthy || input.asiaLoadPct >= threshold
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
    return (
      (p.productMask & wantMask) !== 0 ||
      (p.productMask & (PYLON_PROD_MASK_DENSE_SPLIT | PYLON_PROD_MASK_SPARSE_EXPERT)) !== 0 ||
      p.swarmMode === "S2_split"
    )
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
