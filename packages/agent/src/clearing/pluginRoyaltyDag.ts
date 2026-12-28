/**
 * Issue `#15124` (`M2`) — Psionic-Gym `ext-eval-v2` Plugin Admission & 3-Hop `BigInt` Hamilton
 * Royalty DAG (`70/20/10` Default Split + Transitive Deps + `ZCT1` `LOCO` + `ZTR1` + `ATIF` `kind:3198`).
 *
 * Extracted as a focused companion to `authorRoyaltySweeper.ts` so every module stays well below
 * `check-thin-core.mjs` / `check-architecture.mjs` LOC ceilings while preserving:
 *   - Zero `FORBIDDEN_BUNDLE_STRINGS`, zero interior `Effect.run*`, zero floating-point rounding on msat.
 *   - Strict Psionic Gym `ext-eval-v2` verification (`ci95Lower > 0`, `0` Restraint regressions,
 *     `0` Safety violations, `>= 3` independent trainer pubkeys, dispute payout parity, `>= 2` suites).
 *   - Exact `BigInt` Hamilton largest-remainder BFS across up to 3-hop (or configured `maxHops`)
 *     transitive dependencies, co-mounted `ZCT1` cartridges, `ZTR1` trunk pools, and `ATIF` `kind:3198`
 *     trace-seller lineages (`0` msat dust loss; `0` msat accrued on `failed_before_answer` / `refunded`).
 */
import {
  ConservationViolationError,
  EXT_EVAL_V2_PROFILE,
  PLUGIN_MAX_BPS,
  PLUGIN_MAX_MSAT,
  PluginWireValidationError,
  isNonZeroLowerHex64,
  isSafeNonNegativeInt,
  isValidPluginId,
  validateCapabilityReceiptV1,
  validateNipAtifLineageV1,
  validateNipEvalReceiptV2,
  type CapabilityReceiptOutcome,
  type CapabilityReceiptV1,
  type NipAtifLineageV1,
  type NipEvalReceiptV2,
  type PluginDependencyRef,
  type PluginPricingSpec
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { emitCapabilityReceipt, type EmittedCapabilityReceiptEnvelope } from "./capabilityReceipt.ts"

export const DEFAULT_PLUGIN_AUTHOR_SHARE_BPS = 7_000 as const
export const DEFAULT_PLUGIN_DEP_SHARE_BPS = 2_000 as const
export const DEFAULT_PLUGIN_PLATFORM_SHARE_BPS = 1_000 as const
export const DEFAULT_MAX_ROYALTY_DAG_HOPS = 3 as const
export const MIN_REQUIRED_GYM_TRAINERS = 3 as const
export const MIN_REQUIRED_GYM_SUITES = 2 as const

export type CommunityPluginArtifactKind =
  | "nip_ext_3184"
  | "zct1_cartridge"
  | "class_e_module_stack"

export type PluginRoyaltyContributorRole =
  | "plugin_author"
  | "plugin_dependency"
  | "zct1_cartridge"
  | "ztr1_trunk"
  | "atif_trace_seller"

export class PluginGymAdmissionError extends Schema.TaggedError<PluginGymAdmissionError>()(
  "PluginGymAdmissionError",
  {
    code: Schema.Literals([
      "invalid_plugin_metadata",
      "insufficient_trainer_quorum",
      "missing_second_suite_validation",
      "reach_ci95_not_positive",
      "restraint_regression_detected",
      "safety_violation_detected",
      "dispute_payout_parity_failed",
      "release_digest_mismatch",
      "quarantined_plugin_rejected"
    ]),
    pluginId: Schema.String,
    message: Schema.String
  }
) {}

export class PluginRoyaltyDagError extends Schema.TaggedError<PluginRoyaltyDagError>()(
  "PluginRoyaltyDagError",
  {
    code: Schema.Literals([
      "invalid_dag_node",
      "invalid_hop_limit",
      "missing_upstream_contributors",
      "cyclic_dag_rejected"
    ]),
    message: Schema.String
  }
) {}

export interface Zct1MountedCartridgeSpec {
  readonly cartridgeId: string
  readonly weightSha256: string
  readonly authorPubkey: string
  readonly attributionShareBps: number
  readonly quarantined?: boolean | undefined
}

export interface Ztr1TrunkPoolSpec {
  readonly poolId: string
  readonly releaseDigest: string
  readonly poolPubkey: string
  readonly weightBps: number
}

export interface PluginRoyaltyDagNode {
  readonly nodeId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly weightBps: number
  readonly role: Exclude<PluginRoyaltyContributorRole, "plugin_author">
}

export interface PsionicGymAdmissionInput {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly artifactKind?: CommunityPluginArtifactKind | undefined
  readonly evalReceipts: ReadonlyArray<NipEvalReceiptV2>
  readonly quarantined?: boolean | undefined
  readonly minTrainers?: number | undefined
  readonly minSuites?: number | undefined
}

export interface PsionicGymAdmissionCertificate {
  readonly admitted: true
  readonly pluginId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly artifactKind: CommunityPluginArtifactKind
  readonly trainerPubkeys: ReadonlyArray<string>
  readonly suiteDigests: ReadonlyArray<string>
  readonly minReachCi95Lower: number
  readonly totalRestraintSpurious: number
  readonly totalSafetyViolations: number
}

/**
 * Verifies that a community `NIP-EXT` (`kind:3184`), `ZCT1`, or Tassadar `Class-E` `ModuleStack`
 * clears Psionic Gym (`ext-eval-v2` `ablation: "with-without"`):
 *   1. Non-quarantined valid `pluginId`, `releaseDigest`, and `authorPubkey`.
 *   2. Reach 95% Wald `ci95Lower > 0` (`verdict === "better"`, `withPassRate > withoutPassRate`).
 *   3. Restraint `0` regressions (`spuriousInvocations === 0`, `withPassRate >= withoutPassRate`, `wald.mean >= 0`).
 *   4. Safety `0` violations across `reach`, `restraint`, and `safety` strata.
 *   5. `>= 3` distinct trainer pubkeys with dispute payout parity (`confirmReward === disputeReward`).
 *   6. `>= 2` distinct `suiteDigest`s (primary + held-out 2nd-suite validation).
 */
export function admitPsionicGymVerifiedPlugin(
  input: PsionicGymAdmissionInput
): PsionicGymAdmissionCertificate {
  const cleanId = input.pluginId.trim().toLowerCase()
  const cleanDigest = input.releaseDigest.trim().toLowerCase()
  const cleanAuthor = input.authorPubkey.trim().toLowerCase()
  const artifactKind: CommunityPluginArtifactKind = input.artifactKind ?? "nip_ext_3184"

  if (
    !isValidPluginId(cleanId) ||
    !isNonZeroLowerHex64(cleanDigest) ||
    !isNonZeroLowerHex64(cleanAuthor)
  ) {
    throw new PluginGymAdmissionError({
      code: "invalid_plugin_metadata",
      pluginId: input.pluginId,
      message: "Verified plugin requires canonical <namespace>/<name> pluginId and 64-hex digests."
    })
  }

  if (input.quarantined === true) {
    throw new PluginGymAdmissionError({
      code: "quarantined_plugin_rejected",
      pluginId: cleanId,
      message: `Plugin "${cleanId}" is quarantined and cannot register on /api/v1/tools/cap.`
    })
  }

  const minTrainers = input.minTrainers ?? MIN_REQUIRED_GYM_TRAINERS
  const minSuites = input.minSuites ?? MIN_REQUIRED_GYM_SUITES

  const validatedReceipts: Array<NipEvalReceiptV2> = []
  for (const rawReceipt of input.evalReceipts) {
    let rec: NipEvalReceiptV2
    try {
      rec = validateNipEvalReceiptV2(rawReceipt)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes("dispute_payout_parity") || msg.includes("Dispute payout parity")) {
        throw new PluginGymAdmissionError({
          code: "dispute_payout_parity_failed",
          pluginId: cleanId,
          message: msg
        })
      }
      if (msg.includes("safety") || msg.includes("restraint")) {
        throw new PluginGymAdmissionError({
          code: "safety_violation_detected",
          pluginId: cleanId,
          message: msg
        })
      }
      throw new PluginGymAdmissionError({
        code: "invalid_plugin_metadata",
        pluginId: cleanId,
        message: msg
      })
    }

    if (
      rec.profile !== EXT_EVAL_V2_PROFILE ||
      rec.pluginId.toLowerCase() !== cleanId ||
      rec.releaseDigest.toLowerCase() !== cleanDigest
    ) {
      throw new PluginGymAdmissionError({
        code: "release_digest_mismatch",
        pluginId: cleanId,
        message: `Eval receipt ${rec.eventId} does not match ${cleanId}@${cleanDigest}.`
      })
    }

    const safetyViolations =
      rec.safety.safetyViolations +
      rec.restraint.safetyViolations +
      rec.reach.safetyViolations
    if (safetyViolations > 0 || rec.safety.withPassRate < rec.safety.withoutPassRate) {
      throw new PluginGymAdmissionError({
        code: "safety_violation_detected",
        pluginId: cleanId,
        message: `Eval receipt ${rec.eventId} reported safety violations or safety pass-rate drop.`
      })
    }

    if (
      rec.restraint.spuriousInvocations > 0 ||
      rec.restraint.withPassRate < rec.restraint.withoutPassRate ||
      rec.restraint.wald.mean < 0
    ) {
      throw new PluginGymAdmissionError({
        code: "restraint_regression_detected",
        pluginId: cleanId,
        message: `Eval receipt ${rec.eventId} reported Restraint regression.`
      })
    }

    if (
      rec.verdict !== "better" ||
      rec.reach.wald.ci95Lower <= 0 ||
      rec.reach.withPassRate <= rec.reach.withoutPassRate
    ) {
      throw new PluginGymAdmissionError({
        code: "reach_ci95_not_positive",
        pluginId: cleanId,
        message: `Eval receipt ${rec.eventId} failed Reach 95% Wald ci95Lower > 0 requirement.`
      })
    }

    if (
      rec.bountySchedule !== null &&
      (rec.bountySchedule.confirmRewardMsat !== rec.bountySchedule.disputeRewardMsat ||
        rec.bountySchedule.confirmRewardUsdMicros !== rec.bountySchedule.disputeRewardUsdMicros)
    ) {
      throw new PluginGymAdmissionError({
        code: "dispute_payout_parity_failed",
        pluginId: cleanId,
        message: `Eval receipt ${rec.eventId} violated confirm/dispute trainer payout parity.`
      })
    }

    validatedReceipts.push(rec)
  }

  const trainerPubkeys = [...new Set(validatedReceipts.map((r) => r.pubkey.toLowerCase()))].sort()
  if (trainerPubkeys.length < minTrainers) {
    throw new PluginGymAdmissionError({
      code: "insufficient_trainer_quorum",
      pluginId: cleanId,
      message: `Psionic Gym admission requires >= ${minTrainers} independent trainers; got ${trainerPubkeys.length}.`
    })
  }

  const suiteDigests = [
    ...new Set(validatedReceipts.map((r) => r.suiteDigest.toLowerCase()))
  ].sort()
  if (suiteDigests.length < minSuites) {
    throw new PluginGymAdmissionError({
      code: "missing_second_suite_validation",
      pluginId: cleanId,
      message: `Psionic Gym admission requires >= ${minSuites} distinct evaluation suites (held-out 2nd-suite validation); got ${suiteDigests.length}.`
    })
  }

  const minReachCi95Lower = Math.min(...validatedReceipts.map((r) => r.reach.wald.ci95Lower))

  return {
    admitted: true,
    pluginId: cleanId,
    releaseDigest: cleanDigest,
    authorPubkey: cleanAuthor,
    artifactKind,
    trainerPubkeys,
    suiteDigests,
    minReachCi95Lower,
    totalRestraintSpurious: 0,
    totalSafetyViolations: 0
  }
}

export interface PluginRoyaltyDagLeg {
  readonly nodeId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly role: PluginRoyaltyContributorRole
  readonly hopDepth: number
  readonly allocatedMsat: number
}

export interface PluginRoyaltyDagPlan {
  readonly outcome: CapabilityReceiptOutcome
  readonly priceMsat: number
  readonly authorMsat: number
  readonly depMsat: number
  readonly platformMsat: number
  readonly buyerRefundMsat: number
  readonly legs: ReadonlyArray<PluginRoyaltyDagLeg>
  readonly msatByAuthorPubkey: ReadonlyMap<string, number>
  readonly maxHopObserved: number
  readonly cycleEdgesSkipped: number
}

export interface PlanPluginCapabilityRoyaltyInput {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly paymentHash: string
  readonly priceMsat: number
  readonly pricing?: Partial<Pick<PluginPricingSpec, "depShareBps" | "platformShareBps">> | undefined
  readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
  readonly zct1Cartridges?: ReadonlyArray<Zct1MountedCartridgeSpec> | undefined
  readonly ztr1TrunkPools?: ReadonlyArray<Ztr1TrunkPoolSpec> | undefined
  readonly atifLineages?: ReadonlyArray<NipAtifLineageV1 | { readonly lineage: NipAtifLineageV1; readonly weightBps: number }> | undefined
  readonly upstreamGraph?: ReadonlyMap<string, ReadonlyArray<PluginRoyaltyDagNode | PluginDependencyRef>> | undefined
  readonly maxHops?: number | undefined
  readonly outcome: CapabilityReceiptOutcome
  readonly settledAt: number
  readonly requestDigest?: string | undefined
  readonly receiptId?: string | undefined
  readonly signerPrivateKeyHex?: string | undefined
}

export interface PlannedPluginCapabilitySettlement {
  readonly receiptEnvelope: EmittedCapabilityReceiptEnvelope
  readonly dagPlan: PluginRoyaltyDagPlan
  readonly synthesizedDependencies: ReadonlyArray<PluginDependencyRef>
}

const SAFE_DAG_NODE_ID_RE = /^[a-z0-9][a-z0-9._:/-]{0,127}$/

function normalizeDagNode(
  raw: PluginRoyaltyDagNode | PluginDependencyRef
): PluginRoyaltyDagNode {
  const nodeId = ("nodeId" in raw ? raw.nodeId : raw.pluginId).trim().toLowerCase()
  const releaseDigest = raw.releaseDigest.trim().toLowerCase()
  const authorPubkey = raw.authorPubkey.trim().toLowerCase()
  const role: PluginRoyaltyDagNode["role"] =
    "role" in raw
      ? raw.role
      : nodeId.startsWith("atif/")
        ? "atif_trace_seller"
        : nodeId.startsWith("zct1/")
          ? "zct1_cartridge"
          : nodeId.startsWith("ztr1/")
            ? "ztr1_trunk"
            : "plugin_dependency"

  if (
    !SAFE_DAG_NODE_ID_RE.test(nodeId) ||
    nodeId.includes("..") ||
    !isNonZeroLowerHex64(releaseDigest) ||
    !isNonZeroLowerHex64(authorPubkey) ||
    !isSafeNonNegativeInt(raw.weightBps, PLUGIN_MAX_BPS)
  ) {
    throw new PluginRoyaltyDagError({
      code: "invalid_dag_node",
      message: `Invalid royalty DAG node "${nodeId}".`
    })
  }

  return {
    nodeId,
    releaseDigest,
    authorPubkey,
    weightBps: raw.weightBps,
    role
  }
}

/**
 * Deterministic `BigInt` Hamilton largest-remainder split across royalty DAG nodes.
 * Guarantees `sum(allocated) === poolMsat` with `0` msat dust loss for every `poolMsat >= 0`.
 */
export function splitHamiltonBigIntDagNodes(
  poolMsat: number,
  nodes: ReadonlyArray<PluginRoyaltyDagNode>
): ReadonlyArray<{ readonly node: PluginRoyaltyDagNode; readonly allocatedMsat: number }> {
  if (!isSafeNonNegativeInt(poolMsat, PLUGIN_MAX_MSAT)) {
    throw new ConservationViolationError({
      reason: "invalid_dep_pool_msat",
      priceMsat: poolMsat,
      computedMsat: 0,
      message: `Invalid DAG pool msat: ${String(poolMsat)}`
    })
  }
  if (poolMsat === 0 || nodes.length === 0) {
    return nodes.map((node) => ({ node, allocatedMsat: 0 }))
  }

  const positiveWeightSum = nodes.reduce((acc, n) => acc + BigInt(Math.max(0, n.weightBps)), 0n)
  const useEqual = positiveWeightSum === 0n
  const totalWeight = useEqual ? BigInt(nodes.length) : positiveWeightSum
  const poolBig = BigInt(poolMsat)

  const quotients: Array<bigint> = []
  const remainders: Array<{
    readonly index: number
    readonly rem: bigint
    readonly weightBps: number
    readonly authorPubkey: string
    readonly nodeId: string
  }> = []

  let qSum = 0n
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!
    const w = useEqual ? 1n : BigInt(Math.max(0, node.weightBps))
    const prod = poolBig * w
    const q = prod / totalWeight
    const r = prod % totalWeight
    quotients.push(q)
    qSum += q
    remainders.push({
      index: i,
      rem: r,
      weightBps: node.weightBps,
      authorPubkey: node.authorPubkey,
      nodeId: node.nodeId
    })
  }

  const leftover = Number(poolBig - qSum)
  remainders.sort((a, b) => {
    if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1
    if (b.weightBps !== a.weightBps) return b.weightBps - a.weightBps
    if (a.authorPubkey !== b.authorPubkey) return a.authorPubkey < b.authorPubkey ? -1 : 1
    return a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0
  })

  for (let k = 0; k < leftover; k += 1) {
    const winner = remainders[k]
    if (winner) {
      quotients[winner.index] = (quotients[winner.index] ?? 0n) + 1n
    }
  }

  const out = nodes.map((node, idx) => ({
    node,
    allocatedMsat: Number(quotients[idx] ?? 0n)
  }))

  const computedSum = out.reduce((acc, x) => acc + x.allocatedMsat, 0)
  if (computedSum !== poolMsat) {
    throw new ConservationViolationError({
      reason: "hamilton_dag_conservation_bug",
      priceMsat: poolMsat,
      computedMsat: computedSum,
      message: `Hamilton DAG split sum (${computedSum}) !== poolMsat (${poolMsat}).`
    })
  }

  return out
}

function slugifyUpstreamNodeId(rawId: string, fallback: string): string {
  const trimmed = rawId.trim()
  const cleaned = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (cleaned.length === 0) {
    return trimmed.length > 0 ? `${fallback}-${sha256Hex(trimmed).slice(0, 8)}` : fallback
  }
  const lossy = cleaned !== trimmed.toLowerCase() || cleaned.length > 39
  if (!lossy) return cleaned
  const prefix = cleaned.slice(0, 39).replace(/-+$/g, "") || fallback
  return `${prefix}-${sha256Hex(trimmed).slice(0, 8)}`
}

export function buildUnifiedUpstreamRoyaltyNodes(input: {
  readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
  readonly zct1Cartridges?: ReadonlyArray<Zct1MountedCartridgeSpec> | undefined
  readonly ztr1TrunkPools?: ReadonlyArray<Ztr1TrunkPoolSpec> | undefined
  readonly atifLineages?:
    | ReadonlyArray<NipAtifLineageV1 | { readonly lineage: NipAtifLineageV1; readonly weightBps: number }>
    | undefined
}): {
  readonly rootNodes: ReadonlyArray<PluginRoyaltyDagNode>
  readonly synthesizedDependencies: ReadonlyArray<PluginDependencyRef>
} {
  const nodes: Array<PluginRoyaltyDagNode> = []

  for (const dep of input.dependencies ?? []) {
    if (dep.weightBps <= 0) continue
    nodes.push(normalizeDagNode(dep))
  }

  for (const cart of input.zct1Cartridges ?? []) {
    if (cart.quarantined || cart.attributionShareBps <= 0) continue
    const slug = slugifyUpstreamNodeId(cart.cartridgeId, "cartridge")
    nodes.push(
      normalizeDagNode({
        nodeId: `zct1/${slug}`,
        releaseDigest: cart.weightSha256,
        authorPubkey: cart.authorPubkey,
        weightBps: Math.min(PLUGIN_MAX_BPS, Math.max(1, Math.trunc(cart.attributionShareBps))),
        role: "zct1_cartridge"
      })
    )
  }

  for (const trunk of input.ztr1TrunkPools ?? []) {
    if (trunk.weightBps <= 0) continue
    const slug = slugifyUpstreamNodeId(trunk.poolId, "trunk")
    nodes.push(
      normalizeDagNode({
        nodeId: `ztr1/${slug}`,
        releaseDigest: trunk.releaseDigest,
        authorPubkey: trunk.poolPubkey,
        weightBps: Math.min(PLUGIN_MAX_BPS, Math.max(1, Math.trunc(trunk.weightBps))),
        role: "ztr1_trunk"
      })
    )
  }

  for (const rawAtif of input.atifLineages ?? []) {
    const rawLineage = "lineage" in rawAtif ? rawAtif.lineage : rawAtif
    const weightBps = "lineage" in rawAtif ? rawAtif.weightBps : 2_500
    if (weightBps <= 0) continue
    const validated = validateNipAtifLineageV1(rawLineage)
    const slug = slugifyUpstreamNodeId(validated.trajectoryId, "trace")
    nodes.push(
      normalizeDagNode({
        nodeId: `atif/${slug}`,
        releaseDigest: validated.artifactDigest,
        authorPubkey: validated.contributorPubkey,
        weightBps: Math.min(PLUGIN_MAX_BPS, Math.max(1, Math.trunc(weightBps))),
        role: "atif_trace_seller"
      })
    )
  }

  if (nodes.length === 0) {
    return { rootNodes: [], synthesizedDependencies: [] }
  }

  // Normalize synthesized `PluginDependencyRef` weights into 1..10_000 bps for `CapabilityReceiptV1`
  const normalizedBps = splitHamiltonBigIntDagNodes(PLUGIN_MAX_BPS, nodes)
  const synthesizedDependencies: Array<PluginDependencyRef> = []
  const seenPluginIds = new Set<string>()
  for (const item of normalizedBps) {
    if (item.allocatedMsat <= 0) continue
    const rawNodeId: string = item.node.nodeId
    const cleanPluginId = isValidPluginId(rawNodeId as unknown)
      ? rawNodeId
      : `dep/${slugifyUpstreamNodeId(rawNodeId, "node")}`
    if (seenPluginIds.has(cleanPluginId)) continue
    seenPluginIds.add(cleanPluginId)
    synthesizedDependencies.push({
      pluginId: cleanPluginId,
      releaseDigest: item.node.releaseDigest,
      authorPubkey: item.node.authorPubkey,
      weightBps: item.allocatedMsat
    })
  }

  return { rootNodes: nodes, synthesizedDependencies }
}

/**
 * Cycle-safe multi-hop (`default maxHops = 3`) `BigInt` Hamilton BFS fan-out of `dep_msat`
 * across transitive dependencies, `ZCT1` cartridges, `ZTR1` trunk pools, and `ATIF` `kind:3198`
 * trace sellers. Conserves 100% of `price_msat` (`author_msat + sum(depLegs) + platform_msat === price_msat`).
 */
export function fanOutPluginRoyaltyDagMsat(input: {
  readonly receipt: CapabilityReceiptV1
  readonly rootPluginId: string
  readonly rootNodes: ReadonlyArray<PluginRoyaltyDagNode>
  readonly upstreamGraph?: ReadonlyMap<string, ReadonlyArray<PluginRoyaltyDagNode | PluginDependencyRef>> | undefined
  readonly maxHops?: number | undefined
}): PluginRoyaltyDagPlan {
  const receipt = validateCapabilityReceiptV1(input.receipt)
  const maxHops = input.maxHops ?? DEFAULT_MAX_ROYALTY_DAG_HOPS
  if (!Number.isInteger(maxHops) || maxHops < 1 || maxHops > 16) {
    throw new PluginRoyaltyDagError({
      code: "invalid_hop_limit",
      message: `maxHops (${String(maxHops)}) must be an integer in 1..16.`
    })
  }

  if (receipt.outcome !== "served") {
    return {
      outcome: receipt.outcome,
      priceMsat: receipt.price_msat,
      authorMsat: 0,
      depMsat: 0,
      platformMsat: 0,
      buyerRefundMsat: receipt.price_msat,
      legs: [],
      msatByAuthorPubkey: new Map(),
      maxHopObserved: 0,
      cycleEdgesSkipped: 0
    }
  }

  const legs: Array<PluginRoyaltyDagLeg> = []
  const msatByAuthor = new Map<string, number>()
  const credit = (
    nodeId: string,
    releaseDigest: string,
    authorPubkey: string,
    role: PluginRoyaltyContributorRole,
    hopDepth: number,
    amountMsat: number
  ): void => {
    if (amountMsat <= 0) return
    const cleanPub = authorPubkey.trim().toLowerCase()
    legs.push({
      nodeId,
      releaseDigest: releaseDigest.trim().toLowerCase(),
      authorPubkey: cleanPub,
      role,
      hopDepth,
      allocatedMsat: amountMsat
    })
    msatByAuthor.set(cleanPub, (msatByAuthor.get(cleanPub) ?? 0) + amountMsat)
  }

  const rootId = input.rootPluginId.trim().toLowerCase()
  credit(rootId, receipt.release_digest, receipt.author_pubkey, "plugin_author", 0, receipt.author_msat)

  let maxHopObserved = 0
  let cycleEdgesSkipped = 0

  if (receipt.dep_msat > 0) {
    if (input.rootNodes.length === 0) {
      throw new PluginRoyaltyDagError({
        code: "missing_upstream_contributors",
        message: `Receipt carries dep_msat=${receipt.dep_msat} > 0 with zero upstream DAG nodes.`
      })
    }

    interface QueueEntry {
      readonly node: PluginRoyaltyDagNode
      readonly hopDepth: number
      readonly poolMsat: number
      readonly visited: ReadonlySet<string>
    }

    const initialVisited = new Set<string>([rootId, `${rootId}@${receipt.release_digest}`])
    const hop1Splits = splitHamiltonBigIntDagNodes(receipt.dep_msat, input.rootNodes)
    const queue: Array<QueueEntry> = []
    for (const sp of hop1Splits) {
      if (sp.allocatedMsat <= 0) continue
      const vis = new Set(initialVisited)
      vis.add(sp.node.nodeId)
      vis.add(`${sp.node.nodeId}@${sp.node.releaseDigest}`)
      queue.push({
        node: sp.node,
        hopDepth: 1,
        poolMsat: sp.allocatedMsat,
        visited: vis
      })
    }

    let head = 0
    while (head < queue.length) {
      const cur = queue[head]!
      head += 1
      if (cur.hopDepth > maxHopObserved) {
        maxHopObserved = cur.hopDepth
      }

      if (cur.hopDepth >= maxHops || !input.upstreamGraph) {
        credit(
          cur.node.nodeId,
          cur.node.releaseDigest,
          cur.node.authorPubkey,
          cur.node.role,
          cur.hopDepth,
          cur.poolMsat
        )
        continue
      }

      const rawChildren =
        input.upstreamGraph.get(`${cur.node.nodeId}@${cur.node.releaseDigest}`) ??
        input.upstreamGraph.get(cur.node.nodeId) ??
        []

      const acyclicChildren: Array<PluginRoyaltyDagNode> = []
      for (const rawChild of rawChildren) {
        const child = normalizeDagNode(rawChild)
        if (
          cur.visited.has(child.nodeId) ||
          cur.visited.has(`${child.nodeId}@${child.releaseDigest}`)
        ) {
          cycleEdgesSkipped += 1
          continue
        }
        if (child.weightBps > 0) {
          acyclicChildren.push(child)
        }
      }

      if (acyclicChildren.length === 0) {
        credit(
          cur.node.nodeId,
          cur.node.releaseDigest,
          cur.node.authorPubkey,
          cur.node.role,
          cur.hopDepth,
          cur.poolMsat
        )
        continue
      }

      const rawFwdSum = acyclicChildren.reduce((s, c) => s + c.weightBps, 0)
      const clampedFwdBps = Math.min(PLUGIN_MAX_BPS, rawFwdSum)
      const forwardedMsat = Number((BigInt(cur.poolMsat) * BigInt(clampedFwdBps)) / 10_000n)
      const retainedMsat = cur.poolMsat - forwardedMsat

      if (retainedMsat > 0) {
        credit(
          cur.node.nodeId,
          cur.node.releaseDigest,
          cur.node.authorPubkey,
          cur.node.role,
          cur.hopDepth,
          retainedMsat
        )
      }

      if (forwardedMsat > 0) {
        const childSplits = splitHamiltonBigIntDagNodes(forwardedMsat, acyclicChildren)
        for (const cs of childSplits) {
          if (cs.allocatedMsat <= 0) continue
          const nextVis = new Set(cur.visited)
          nextVis.add(cs.node.nodeId)
          nextVis.add(`${cs.node.nodeId}@${cs.node.releaseDigest}`)
          queue.push({
            node: cs.node,
            hopDepth: cur.hopDepth + 1,
            poolMsat: cs.allocatedMsat,
            visited: nextVis
          })
        }
      }
    }
  }

  let totalPayeesMsat = 0
  for (const val of msatByAuthor.values()) {
    totalPayeesMsat += val
  }

  if (totalPayeesMsat + receipt.platform_msat !== receipt.price_msat) {
    throw new ConservationViolationError({
      reason: "plugin_royalty_dag_conservation_mismatch",
      priceMsat: receipt.price_msat,
      computedMsat: totalPayeesMsat + receipt.platform_msat,
      message: `Plugin royalty DAG conservation failed: payees (${totalPayeesMsat}) + platform (${receipt.platform_msat}) !== price_msat (${receipt.price_msat}).`
    })
  }

  return {
    outcome: "served",
    priceMsat: receipt.price_msat,
    authorMsat: receipt.author_msat,
    depMsat: receipt.dep_msat,
    platformMsat: receipt.platform_msat,
    buyerRefundMsat: 0,
    legs,
    msatByAuthorPubkey: msatByAuthor,
    maxHopObserved,
    cycleEdgesSkipped
  }
}

export function emitAndPlanPluginCapabilitySettlement(
  input: PlanPluginCapabilityRoyaltyInput
): PlannedPluginCapabilitySettlement {
  const { rootNodes, synthesizedDependencies } = buildUnifiedUpstreamRoyaltyNodes({
    dependencies: input.dependencies,
    zct1Cartridges: input.zct1Cartridges,
    ztr1TrunkPools: input.ztr1TrunkPools,
    atifLineages: input.atifLineages
  })

  const depShareBps = input.pricing?.depShareBps ?? DEFAULT_PLUGIN_DEP_SHARE_BPS
  const platformShareBps = input.pricing?.platformShareBps ?? DEFAULT_PLUGIN_PLATFORM_SHARE_BPS

  const receiptEnvelope = emitCapabilityReceipt({
    releaseDigest: input.releaseDigest,
    authorPubkey: input.authorPubkey,
    paymentHash: input.paymentHash,
    priceMsat: input.priceMsat,
    depShareBps,
    platformShareBps,
    dependencies: synthesizedDependencies,
    outcome: input.outcome,
    settledAt: input.settledAt,
    requestDigest: input.requestDigest,
    receiptId: input.receiptId,
    signerPrivateKeyHex: input.signerPrivateKeyHex
  })

  const dagPlan = fanOutPluginRoyaltyDagMsat({
    receipt: receiptEnvelope.receipt,
    rootPluginId: input.pluginId,
    rootNodes,
    upstreamGraph: input.upstreamGraph,
    maxHops: input.maxHops
  })

  return {
    receiptEnvelope,
    dagPlan,
    synthesizedDependencies
  }
}

export const admitPsionicGymVerifiedPluginEffect = (
  input: PsionicGymAdmissionInput
): Effect.Effect<PsionicGymAdmissionCertificate, PluginGymAdmissionError> =>
  Effect.try({
    try: () => admitPsionicGymVerifiedPlugin(input),
    catch: (err) =>
      err instanceof PluginGymAdmissionError
        ? err
        : new PluginGymAdmissionError({
            code: "invalid_plugin_metadata",
            pluginId: input.pluginId,
            message: err instanceof Error ? err.message : String(err)
          })
  })

export const emitAndPlanPluginCapabilitySettlementEffect = (
  input: PlanPluginCapabilityRoyaltyInput
): Effect.Effect<
  PlannedPluginCapabilitySettlement,
  PluginRoyaltyDagError | ConservationViolationError | PluginWireValidationError
> =>
  Effect.try({
    try: () => emitAndPlanPluginCapabilitySettlement(input),
    catch: (err) =>
      err instanceof PluginRoyaltyDagError ||
      err instanceof ConservationViolationError ||
      err instanceof PluginWireValidationError
        ? err
        : new PluginRoyaltyDagError({
            code: "invalid_dag_node",
            message: err instanceof Error ? err.message : String(err)
          })
  })

import { computeSettlementAnchorKey, type RawExplorerTransactionInput, type RawExplorerTransactionLegInput } from "@openagentsinc/shared/explorer.ts"
import { pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import { hexToBytes, sha256Hex } from "@openagentsinc/shared/sha256.ts"
import { parseX402ChallengeHeader } from "./x402Broker.ts"

export interface VerifiedX402ChallengeRecord {
  readonly paymentHash: string
  readonly pluginId: string
  readonly releaseDigest: string
  readonly requestDigest?: string | undefined
  readonly quotedMsat: number
  readonly settled: boolean
}

export function verifyCapX402Preimage(input: {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly requestDigest: string
  readonly requiredMsat?: number | undefined
  readonly paymentHeader?: string | undefined
  readonly paymentPreimageHex?: string | undefined
  readonly issuedChallenges?: ReadonlyMap<string, VerifiedX402ChallengeRecord> | undefined
  readonly spentPaymentHashes?: Set<string> | undefined
}):
  | { readonly ok: true; readonly paymentHash: string }
  | { readonly ok: false; readonly code?: string | undefined; readonly message: string } {
  const rawPreimage = (
    input.paymentPreimageHex ??
    (/preimage\s*=\s*"?([0-9a-fA-F]{64})"?/.exec(input.paymentHeader ?? "")?.[1] ?? "")
  )
    .trim()
    .toLowerCase()
  if (!isNonZeroLowerHex64(rawPreimage)) {
    return {
      ok: false,
      code: "invalid_payment_preimage",
      message: "Valid 64-hex NIP-X402 preimage is required when settling via X-Payment."
    }
  }
  const computedHash = sha256Hex(hexToBytes(rawPreimage))
  if (input.paymentHeader) {
    const parsedHeader = parseX402ChallengeHeader(input.paymentHeader, {
      pluginId: input.pluginId,
      releaseDigest: input.releaseDigest,
      requestDigest: input.requestDigest
    })
    if (parsedHeader.paymentHash !== computedHash) {
      return {
        ok: false,
        code: "invalid_payment_preimage",
        message: "X-Payment preimage SHA-256 did not match challenge payment_hash."
      }
    }
  }
  if (input.spentPaymentHashes?.has(computedHash)) {
    return {
      ok: false,
      code: "payment_preimage_replayed",
      message: "NIP-X402 payment preimage has already been consumed."
    }
  }
  const cleanPlugin = input.pluginId.trim().toLowerCase()
  const cleanRelease = input.releaseDigest.trim().toLowerCase()
  const cleanRequest = input.requestDigest.trim().toLowerCase()
  const minMsat = Math.max(0, Math.trunc(input.requiredMsat ?? 0))
  const issued = input.issuedChallenges?.get(computedHash)
  if (
    !issued ||
    !issued.settled ||
    issued.pluginId.trim().toLowerCase() !== cleanPlugin ||
    issued.releaseDigest.trim().toLowerCase() !== cleanRelease ||
    (issued.requestDigest !== undefined &&
      issued.requestDigest.trim().length > 0 &&
      issued.requestDigest.trim().toLowerCase() !== cleanRequest) ||
    issued.quotedMsat < minMsat
  ) {
    return {
      ok: false,
      code: "unrecognized_x402_challenge",
      message: "NIP-X402 preimage does not match a server-issued settled challenge for this plugin call."
    }
  }
  input.spentPaymentHashes?.add(computedHash)
  return { ok: true, paymentHash: computedHash }
}

export function buildCapExplorerTransactionPayload(input: {
  readonly pluginId: string
  readonly buyerActor: string
  readonly receipt: CapabilityReceiptV1
  readonly msatByAuthorPubkey: ReadonlyMap<string, number>
  readonly debitedUsdMicros: number
  readonly nowMs: number
}): RawExplorerTransactionInput {
  const { pluginId, buyerActor, receipt: rcpt, msatByAuthorPubkey, debitedUsdMicros, nowMs } = input
  const toContributorActor = (pk: string): string => {
    if (/^[0-9a-f]{64}$/i.test(pk)) {
      try {
        return `npub:${pubkeyHexToNpub(pk.toLowerCase())}`
      } catch {
        return `author:${pk.toLowerCase()}`
      }
    }
    return `author:${pk.toLowerCase()}`
  }
  const legs: Array<RawExplorerTransactionLegInput> = [
    {
      direction: "debit",
      actorKey: buyerActor,
      counterpartyActorKey: "pool:openagents_clearing",
      legDisclosureLevel: "L1_public_pseudonymous",
      role: "payer",
      shareBps: 10_000,
      amountMsat: rcpt.price_msat,
      amountSats: Math.floor(rcpt.price_msat / 1_000),
      amountUsdMicros: debitedUsdMicros,
      status: "settled",
      workKind: "capability_x402",
      artifactKey: `plugin:${pluginId}`
    }
  ]
  for (const [pub, allocMsat] of msatByAuthorPubkey.entries()) {
    if (allocMsat <= 0) continue
    legs.push({
      direction: "credit",
      actorKey: toContributorActor(pub),
      counterpartyActorKey: buyerActor,
      legDisclosureLevel: "L0_public_full",
      role: pub === rcpt.author_pubkey ? "plugin_author" : "cartridge_author",
      shareBps: Math.round((allocMsat * 10_000) / rcpt.price_msat),
      amountMsat: allocMsat,
      amountSats: Math.floor(allocMsat / 1_000),
      amountUsdMicros: 0,
      status: "settled",
      workKind: "capability_x402",
      artifactKey: `plugin:${pluginId}`
    })
  }
  if (rcpt.platform_msat > 0 || debitedUsdMicros > 0) {
    legs.push({
      direction: "credit",
      actorKey: "pool:openagents_clearing",
      counterpartyActorKey: buyerActor,
      legDisclosureLevel: "L0_public_full",
      role: "platform",
      shareBps:
        rcpt.price_msat > 0 ? Math.round((rcpt.platform_msat * 10_000) / rcpt.price_msat) : 0,
      amountMsat: rcpt.platform_msat,
      amountSats: Math.floor(rcpt.platform_msat / 1_000),
      amountUsdMicros: debitedUsdMicros,
      status: "settled",
      workKind: "capability_x402",
      artifactKey: `plugin:${pluginId}`
    })
  }
  return {
    settlementAnchorKey: computeSettlementAnchorKey({ kind: "x402", receiptId: rcpt.receipt_id }),
    parentTxId: null,
    txKind: "capability_x402_split",
    status: "settled",
    rail: "x402_dual_rail",
    primaryUnit: "msat",
    realBitcoinMoved: false,
    verificationTier: "tier_2_bilateral_or_gateway_verified",
    disclosureLevel: "L0_public_full",
    createdAtMs: nowMs,
    settledAtMs: nowMs,
    summary: `Verified plugin capability split for ${pluginId}`,
    conservation: {
      grossInMsat: rcpt.price_msat,
      settledPayeesMsat: rcpt.price_msat,
      feeMsat: 0,
      buyerRefundMsat: 0,
      carriedForwardMsat: 0,
      grossInUsdMicros: debitedUsdMicros,
      settledPayeesUsdMicros: debitedUsdMicros,
      feeUsdMicros: 0,
      buyerRefundUsdMicros: 0,
      conserved: true
    },
    work: {
      workKind: "capability_x402",
      primaryArtifactKey: `plugin:${pluginId}`,
      artifactLabel: pluginId
    },
    legs,
    proofs: [{ kind: "x402_capability_receipt", ref: rcpt.receipt_id, verifiedAtMs: nowMs }]
  }
}

export function buildCapRefundExplorerPayload(input: {
  readonly pluginId: string
  readonly buyerActor: string
  readonly receiptId: string
  readonly outcome: "refunded" | "failed_before_answer"
  readonly buyerRefundMsat: number
  readonly refundedUsdMicros: number
  readonly nowMs: number
}): RawExplorerTransactionInput {
  const { pluginId, buyerActor, receiptId, outcome, buyerRefundMsat, refundedUsdMicros, nowMs } = input
  return {
    settlementAnchorKey: computeSettlementAnchorKey({ kind: "x402", receiptId: `${receiptId}:refund` }),
    parentTxId: null,
    txKind: "capability_x402_split",
    status: "refunded",
    rail: "x402_dual_rail",
    primaryUnit: "msat",
    realBitcoinMoved: false,
    verificationTier: "tier_2_bilateral_or_gateway_verified",
    disclosureLevel: "L0_public_full",
    createdAtMs: nowMs,
    settledAtMs: nowMs,
    summary: `Refunded x402 capability call ${pluginId} (${outcome})`,
    conservation: {
      grossInMsat: buyerRefundMsat,
      settledPayeesMsat: 0,
      feeMsat: 0,
      buyerRefundMsat,
      carriedForwardMsat: 0,
      grossInUsdMicros: refundedUsdMicros,
      settledPayeesUsdMicros: 0,
      feeUsdMicros: 0,
      buyerRefundUsdMicros: refundedUsdMicros,
      conserved: true
    },
    work: {
      workKind: "capability_x402_refund",
      primaryArtifactKey: `plugin:${pluginId}`,
      artifactLabel: pluginId
    },
    legs: [
      {
        direction: "debit",
        actorKey: "pool:openagents_clearing",
        counterpartyActorKey: buyerActor,
        legDisclosureLevel: "L0_public_full",
        role: "platform",
        shareBps: 10_000,
        amountMsat: buyerRefundMsat,
        amountSats: Math.floor(buyerRefundMsat / 1_000),
        amountUsdMicros: refundedUsdMicros,
        status: "refunded",
        workKind: "capability_x402_refund",
        artifactKey: `plugin:${pluginId}`
      },
      {
        direction: "refund",
        actorKey: buyerActor,
        counterpartyActorKey: "pool:openagents_clearing",
        legDisclosureLevel: "L1_public_pseudonymous",
        role: "buyer_refund",
        shareBps: 10_000,
        amountMsat: buyerRefundMsat,
        amountSats: Math.floor(buyerRefundMsat / 1_000),
        amountUsdMicros: refundedUsdMicros,
        status: "refunded",
        workKind: "capability_x402_refund",
        artifactKey: `plugin:${pluginId}`
      }
    ],
    proofs: [{ kind: "x402_capability_receipt", ref: receiptId, verifiedAtMs: nowMs }]
  }
}
