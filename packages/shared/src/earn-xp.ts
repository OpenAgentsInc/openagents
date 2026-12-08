/**
 * OpenAgents Multi-Class NIP-XP Engine & Confidential Inference Tier Primitives (#14586).
 *
 * Strictly isomorphic pure TypeScript (zero `.wasm`, zero `node:*`; safe across Browser,
 * iOS WKWebView, Electron, Worker, and Node).
 *
 * Preserves NIP-XP Two-Ledger Separation:
 *  - Ledger 1 (`NIP-XP`): Non-spendable, Schnorr-signed reputation across all 5 classes
 *    (`pirate`, `pylon`, `wizard`, `rogue`, `builder`) leveled with `trainer-curve-v1`.
 *  - Ledger 2 (Pro USD Credits): USD-only credits in v1.0 UI (never Bitcoin/sats/Lightning).
 */
import * as Schema from "effect/Schema"
import {
  computeTrainerLevel,
  signNostrEvent,
  SWARM_XP_CURVE_NAME,
  SWARM_XP_KINDS,
  SWARM_XP_MAX_AWARD_XP,
  verifyNostrEvent,
  type TrainerLevelSnapshot
} from "./swarm-xp.ts"
import type { SignedNostrEvent } from "./nip-schnorr.ts"

// Re-export every existing swarm-xp.ts symbol unchanged for 100% backward compatibility.
export * from "./swarm-xp.ts"

// ============================================================================
// 1. Multi-Class XP Taxonomy & Confidential Attestation Tiers (AtLevel)
// ============================================================================

export const XP_CLASSES = ["pirate", "pylon", "wizard", "rogue", "builder"] as const
export type XpClass = (typeof XP_CLASSES)[number]
export const XpClassSchema = Schema.Literals(XP_CLASSES)

export const AT_LEVELS = [
  "open",
  "hardened-os",
  "measured-bare-metal",
  "tee",
  "tee-gpu",
  "tee-cloud"
] as const
export type AtLevel = (typeof AT_LEVELS)[number]
export const AtLevelSchema = Schema.Literals(AT_LEVELS)

export const EARN_XP_RULES = [
  "swarm-seed",
  "pylon-serve",
  "pylon-split-stage",
  "pylon-check",
  "surgery-forge",
  "eval-check",
  "eval-adopt",
  "rogue-audit",
  "reproduce",
  "att-rebuild",
  "kb-transfer",
  "playtest"
] as const
export type EarnXpRule = (typeof EARN_XP_RULES)[number]
export const EarnXpRuleSchema = Schema.Literals(EARN_XP_RULES)

export const ROGUE_SCOPE_SCHEMA_ID = "oa:rogue-scope:v1" as const
export const EARN_ROGUE_SCOPE_KIND = 30195 as const

const HEX_64_RE = /^[0-9a-f]{64}$/
const HEX_128_RE = /^[0-9a-f]{128}$/
const TOKEN_CLEAN_RE = /^[\x21-\x7e]+$/

export function isXpClass(value: unknown): value is XpClass {
  return typeof value === "string" && (XP_CLASSES as ReadonlyArray<string>).includes(value)
}

export function isAtLevel(value: unknown): value is AtLevel {
  return typeof value === "string" && (AT_LEVELS as ReadonlyArray<string>).includes(value)
}

export function isEarnXpRule(value: unknown): value is EarnXpRule {
  return typeof value === "string" && (EARN_XP_RULES as ReadonlyArray<string>).includes(value)
}

export function ruleToXpClass(rule: EarnXpRule): XpClass {
  switch (rule) {
    case "swarm-seed":
      return "pirate"
    case "pylon-serve":
    case "pylon-split-stage":
    case "pylon-check":
      return "pylon"
    case "surgery-forge":
    case "eval-check":
    case "eval-adopt":
      return "wizard"
    case "rogue-audit":
    case "reproduce":
      return "rogue"
    case "att-rebuild":
    case "kb-transfer":
    case "playtest":
      return "builder"
  }
}

export interface AtLevelSpec {
  readonly atLevel: AtLevel
  readonly rank: number
  readonly tierNumber: 1 | 2 | 3 | 4
  readonly label: string
  readonly multiplier: number
  readonly multiplierBps: number
}

export const AT_LEVEL_SPECS: Readonly<Record<AtLevel, AtLevelSpec>> = {
  open: {
    atLevel: "open",
    rank: 1,
    tierNumber: 1,
    label: "Tier 1 · Standard",
    multiplier: 1.0,
    multiplierBps: 10_000
  },
  "hardened-os": {
    atLevel: "hardened-os",
    rank: 2,
    tierNumber: 2,
    label: "Tier 2 · Hardened OS",
    multiplier: 1.5,
    multiplierBps: 15_000
  },
  "measured-bare-metal": {
    atLevel: "measured-bare-metal",
    rank: 3,
    tierNumber: 3,
    label: "Tier 3 · Bare Metal",
    multiplier: 2.25,
    multiplierBps: 22_500
  },
  tee: {
    atLevel: "tee",
    rank: 4,
    tierNumber: 4,
    label: "Tier 4 · Confidential TEE",
    multiplier: 3.0,
    multiplierBps: 30_000
  },
  "tee-gpu": {
    atLevel: "tee-gpu",
    rank: 5,
    tierNumber: 4,
    label: "Tier 4 · Confidential GPU",
    multiplier: 3.0,
    multiplierBps: 30_000
  },
  "tee-cloud": {
    atLevel: "tee-cloud",
    rank: 6,
    tierNumber: 4,
    label: "Tier 4 · Confidential Cloud",
    multiplier: 3.0,
    multiplierBps: 30_000
  }
}

export function getAtLevelTierNumber(atLevel: AtLevel): 1 | 2 | 3 | 4 {
  return AT_LEVEL_SPECS[atLevel].tierNumber
}

export function getAtLevelMultiplier(atLevel: AtLevel): number {
  return AT_LEVEL_SPECS[atLevel].multiplier
}

export function getAtLevelMultiplierBps(atLevel: AtLevel): number {
  return AT_LEVEL_SPECS[atLevel].multiplierBps
}

export function compareAtLevels(a: AtLevel, b: AtLevel): number {
  return AT_LEVEL_SPECS[a].rank - AT_LEVEL_SPECS[b].rank
}

export function meetsMinAtLevel(deviceTier: AtLevel, minTier: AtLevel): boolean {
  return AT_LEVEL_SPECS[deviceTier].rank >= AT_LEVEL_SPECS[minTier].rank
}

/**
 * Applies the deterministic Confidential Inference tier XP multiplier (`1.0×`, `1.5×`, `2.25×`, `3.0×`)
 * using integer basis-point arithmetic capped at `SWARM_XP_MAX_AWARD_XP`.
 */
export function applyTierXpMultiplier(baseXp: number, atLevel: AtLevel): number {
  if (!Number.isFinite(baseXp) || baseXp <= 0) return 0
  const bps = AT_LEVEL_SPECS[atLevel].multiplierBps
  const scaled = Math.floor((Math.trunc(baseXp) * bps) / 10_000)
  return Math.min(SWARM_XP_MAX_AWARD_XP, Math.max(0, scaled))
}

// ============================================================================
// 2. Canonical Anti-Farming Uniqueness Keys Across All 5 Classes
// ============================================================================

export function derivePylonServeUniquenessKey(
  epoch: string,
  tier: AtLevel,
  model: string,
  nodePubkey: string
): string {
  return `pylon-serve:${epoch}:${tier}:${model}:node:${nodePubkey}`
}

export function derivePylonSplitStageUniquenessKey(
  epoch: string,
  tier: AtLevel,
  model: string,
  stageIndex: number,
  nodePubkey: string
): string {
  return `pylon-split-stage:${epoch}:${tier}:${model}:stage:${Math.trunc(stageIndex)}:node:${nodePubkey}`
}

export function derivePylonCheckUniquenessKey(
  epoch: string,
  tier: AtLevel,
  targetNodePubkey: string,
  checkerPubkey: string
): string {
  return `pylon-check:${epoch}:${tier}:${targetNodePubkey}:checker:${checkerPubkey}`
}

export function deriveSurgeryForgeUniquenessKey(
  baseSha: string,
  objective: string,
  adapterSha: string,
  role: "forger" | "checker",
  pubkey: string
): string {
  return `surgery-forge:${baseSha}:${objective}:${adapterSha}:${role}:${pubkey}`
}

export function deriveRogueAuditUniquenessKey(
  scopeId: string,
  findingSha: string,
  role: "auditor" | "reproducer",
  pubkey: string
): string {
  return `rogue-audit:${scopeId}:${findingSha}:${role}:${pubkey}`
}

export function deriveAttRebuildUniquenessKey(
  releaseEventId: string,
  builderPubkey: string
): string {
  return `att-rebuild:${releaseEventId}:builder:${builderPubkey}`
}

export type EarnUniquenessKeyInput =
  | {
      readonly rule: "swarm-seed"
      readonly epoch: string
      readonly btmh: string
      readonly seederPubkey: string
    }
  | {
      readonly rule: "pylon-serve"
      readonly epoch: string
      readonly tier: AtLevel
      readonly model: string
      readonly nodePubkey: string
    }
  | {
      readonly rule: "pylon-split-stage"
      readonly epoch: string
      readonly tier: AtLevel
      readonly model: string
      readonly stageIndex: number
      readonly nodePubkey: string
    }
  | {
      readonly rule: "pylon-check"
      readonly epoch: string
      readonly tier: AtLevel
      readonly targetNodePubkey: string
      readonly checkerPubkey: string
    }
  | {
      readonly rule: "surgery-forge"
      readonly baseSha: string
      readonly objective: string
      readonly adapterSha: string
      readonly role: "forger" | "checker"
      readonly pubkey: string
    }
  | {
      readonly rule: "rogue-audit"
      readonly scopeId: string
      readonly findingSha: string
      readonly role: "auditor" | "reproducer"
      readonly pubkey: string
    }
  | {
      readonly rule: "att-rebuild"
      readonly releaseEventId: string
      readonly builderPubkey: string
    }

export function deriveEarnUniquenessKey(input: EarnUniquenessKeyInput): string {
  switch (input.rule) {
    case "swarm-seed":
      return `swarm-seed:${input.epoch}:${input.btmh}:seeder:${input.seederPubkey}`
    case "pylon-serve":
      return derivePylonServeUniquenessKey(input.epoch, input.tier, input.model, input.nodePubkey)
    case "pylon-split-stage":
      return derivePylonSplitStageUniquenessKey(
        input.epoch,
        input.tier,
        input.model,
        input.stageIndex,
        input.nodePubkey
      )
    case "pylon-check":
      return derivePylonCheckUniquenessKey(
        input.epoch,
        input.tier,
        input.targetNodePubkey,
        input.checkerPubkey
      )
    case "surgery-forge":
      return deriveSurgeryForgeUniquenessKey(
        input.baseSha,
        input.objective,
        input.adapterSha,
        input.role,
        input.pubkey
      )
    case "rogue-audit":
      return deriveRogueAuditUniquenessKey(
        input.scopeId,
        input.findingSha,
        input.role,
        input.pubkey
      )
    case "att-rebuild":
      return deriveAttRebuildUniquenessKey(input.releaseEventId, input.builderPubkey)
  }
}

// ============================================================================
// 3. Strict Rogue `oa:rogue-scope:v1` Target Authorization Manifest Validator
// ============================================================================

export const RogueScopeManifestSchema = Schema.Struct({
  schema: Schema.Literal(ROGUE_SCOPE_SCHEMA_ID),
  scopeId: Schema.String,
  ownerPubkey: Schema.String,
  authorizedTargets: Schema.Array(Schema.String),
  issuedAt: Schema.Number,
  expiresAt: Schema.Number,
  sandboxIsolated: Schema.Boolean,
  signatureHex: Schema.String
})
export type RogueScopeManifest = typeof RogueScopeManifestSchema.Type

export type RogueScopeValidationResult =
  | { readonly ok: true; readonly scopeId: string; readonly matchedTarget: string }
  | { readonly ok: false; readonly reason: string }

/**
 * Signs a canonical `oa:rogue-scope:v1` Target Authorization Manifest as a Nostr event
 * using BIP-340 Schnorr signing (isomorphic pure TS, zero `.wasm`).
 */
export function buildRogueScopeManifestEvent(
  ownerPrivateKeyHex: string,
  manifest: Omit<RogueScopeManifest, "signatureHex">,
  createdAtSec: number
): { readonly event: SignedNostrEvent; readonly manifest: RogueScopeManifest } {
  const event = signNostrEvent(
    {
      kind: EARN_ROGUE_SCOPE_KIND,
      created_at: Math.trunc(createdAtSec),
      tags: [
        ["d", manifest.scopeId],
        ["t", ROGUE_SCOPE_SCHEMA_ID],
        ...manifest.authorizedTargets.map((target) => ["target", target])
      ],
      content: JSON.stringify({
        schema: manifest.schema,
        scopeId: manifest.scopeId,
        ownerPubkey: manifest.ownerPubkey,
        authorizedTargets: manifest.authorizedTargets,
        issuedAt: manifest.issuedAt,
        expiresAt: manifest.expiresAt,
        sandboxIsolated: manifest.sandboxIsolated
      })
    },
    ownerPrivateKeyHex
  )
  return {
    event,
    manifest: {
      ...manifest,
      ownerPubkey: event.pubkey,
      signatureHex: event.sig
    }
  }
}

/**
 * Fail-closed validator for `oa:rogue-scope:v1` Rogue authorization manifests.
 * Refuses missing/malformed schemas, wildcard open-internet targets, expired/unissued manifests,
 * non-sandboxed execution, out-of-scope targets, or invalid BIP-340 signatures.
 */
export function validateRogueScopeManifest(input: {
  readonly manifest: RogueScopeManifest
  readonly requestedTarget: string
  readonly nowSec: number
  readonly signedEvent?: SignedNostrEvent | undefined
}): RogueScopeValidationResult {
  const m = input.manifest
  if (m.schema !== ROGUE_SCOPE_SCHEMA_ID) {
    return { ok: false, reason: "invalid_schema" }
  }
  if (!m.scopeId || m.scopeId.length > 64 || !TOKEN_CLEAN_RE.test(m.scopeId)) {
    return { ok: false, reason: "invalid_scope_id" }
  }
  if (!HEX_64_RE.test(m.ownerPubkey)) {
    return { ok: false, reason: "invalid_owner_pubkey" }
  }
  if (!HEX_128_RE.test(m.signatureHex)) {
    return { ok: false, reason: "invalid_signature" }
  }
  if (
    !Number.isInteger(m.issuedAt) ||
    m.issuedAt < 1 ||
    !Number.isInteger(m.expiresAt) ||
    m.expiresAt <= m.issuedAt
  ) {
    return { ok: false, reason: "invalid_validity_window" }
  }
  if (!Number.isFinite(input.nowSec) || input.nowSec < m.issuedAt) {
    return { ok: false, reason: "scope_not_yet_valid" }
  }
  if (input.nowSec > m.expiresAt) {
    return { ok: false, reason: "scope_expired" }
  }
  if (m.sandboxIsolated !== true) {
    return { ok: false, reason: "sandbox_required" }
  }
  if (!Array.isArray(m.authorizedTargets) || m.authorizedTargets.length === 0) {
    return { ok: false, reason: "unauthorized_scope" }
  }
  for (const target of m.authorizedTargets) {
    if (!target || target.length > 256 || !TOKEN_CLEAN_RE.test(target) || target.includes("*")) {
      return { ok: false, reason: "invalid_authorized_target" }
    }
  }
  if (
    !input.requestedTarget ||
    input.requestedTarget.length > 256 ||
    !TOKEN_CLEAN_RE.test(input.requestedTarget)
  ) {
    return { ok: false, reason: "unauthorized_scope" }
  }
  if (!m.authorizedTargets.includes(input.requestedTarget)) {
    return { ok: false, reason: "unauthorized_scope" }
  }

  if (input.signedEvent !== undefined) {
    const ev = input.signedEvent
    if (ev.kind !== EARN_ROGUE_SCOPE_KIND) {
      return { ok: false, reason: "wrong_event_kind" }
    }
    if (ev.pubkey !== m.ownerPubkey || ev.sig !== m.signatureHex) {
      return { ok: false, reason: "signature_manifest_mismatch" }
    }
    if (!verifyNostrEvent(ev).ok) {
      return { ok: false, reason: "invalid_signature" }
    }
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(ev.content) as Record<string, unknown>
    } catch {
      return { ok: false, reason: "invalid_event_content" }
    }
    if (
      parsed["schema"] !== ROGUE_SCOPE_SCHEMA_ID ||
      parsed["scopeId"] !== m.scopeId ||
      parsed["ownerPubkey"] !== m.ownerPubkey ||
      parsed["issuedAt"] !== m.issuedAt ||
      parsed["expiresAt"] !== m.expiresAt ||
      parsed["sandboxIsolated"] !== true ||
      !Array.isArray(parsed["authorizedTargets"]) ||
      !(parsed["authorizedTargets"] as ReadonlyArray<unknown>).includes(input.requestedTarget)
    ) {
      return { ok: false, reason: "event_content_mismatch" }
    }
  }

  return { ok: true, scopeId: m.scopeId, matchedTarget: input.requestedTarget }
}

// ============================================================================
// 4. Multi-Class `deriveEarnXpLedger()` Engine (`trainer-curve-v1`)
// ============================================================================

export interface EarnXpAwardRecord {
  readonly awardEventId: string
  readonly refereePubkey: string
  readonly recipientPubkey: string
  readonly xpClass: XpClass
  readonly rule: EarnXpRule
  readonly uniquenessKey: string
  readonly xp: number
  readonly atLevel?: AtLevel | undefined
  readonly artifactDigest?: string | undefined
  readonly acceptedAt: number
}

export interface EarnClassXpSummary {
  readonly xpClass: XpClass
  readonly totalXp: number
  readonly level: TrainerLevelSnapshot
  readonly awardCount: number
  readonly highestAtLevel: AtLevel | null
}

export interface EarnPubkeyXpSummary {
  readonly pubkey: string
  readonly totalXp: number
  readonly overallLevel: TrainerLevelSnapshot
  readonly byClass: Readonly<Record<XpClass, EarnClassXpSummary>>
  readonly highestAtLevel: AtLevel | null
}

export interface DerivedEarnXpLedger {
  readonly curve: typeof SWARM_XP_CURVE_NAME
  readonly totalXp: number
  readonly overallLevel: TrainerLevelSnapshot
  readonly byClass: Readonly<Record<XpClass, EarnClassXpSummary>>
  readonly byPubkey: Readonly<Record<string, EarnPubkeyXpSummary>>
  readonly countedAwards: ReadonlyArray<EarnXpAwardRecord>
  readonly revokedAwardIds: ReadonlyArray<string>
  readonly conflicts: ReadonlyArray<string>
  readonly refusals: ReadonlyArray<{ readonly awardEventId: string; readonly reason: string }>
}

const buildClassSummaryRecord = (
  awards: ReadonlyArray<EarnXpAwardRecord>
): {
  readonly byClass: Readonly<Record<XpClass, EarnClassXpSummary>>
  readonly highestAtLevel: AtLevel | null
} => {
  const totals: Record<XpClass, number> = {
    pirate: 0,
    pylon: 0,
    wizard: 0,
    rogue: 0,
    builder: 0
  }
  const counts: Record<XpClass, number> = {
    pirate: 0,
    pylon: 0,
    wizard: 0,
    rogue: 0,
    builder: 0
  }
  const highestByClass: Record<XpClass, AtLevel | null> = {
    pirate: null,
    pylon: null,
    wizard: null,
    rogue: null,
    builder: null
  }
  let globalHighest: AtLevel | null = null

  for (const aw of awards) {
    totals[aw.xpClass] += aw.xp
    counts[aw.xpClass] += 1
    if (aw.atLevel !== undefined) {
      const prev = highestByClass[aw.xpClass]
      if (prev === null || compareAtLevels(aw.atLevel, prev) > 0) {
        highestByClass[aw.xpClass] = aw.atLevel
      }
      if (globalHighest === null || compareAtLevels(aw.atLevel, globalHighest) > 0) {
        globalHighest = aw.atLevel
      }
    }
  }

  const byClass = {} as Record<XpClass, EarnClassXpSummary>
  for (const cls of XP_CLASSES) {
    byClass[cls] = {
      xpClass: cls,
      totalXp: totals[cls],
      level: computeTrainerLevel(totals[cls]),
      awardCount: counts[cls],
      highestAtLevel: highestByClass[cls]
    }
  }

  return { byClass, highestAtLevel: globalHighest }
}

/**
 * Pure multi-class NIP-XP ledger derivation across all 5 classes (`pirate`, `pylon`, `wizard`,
 * `rogue`, `builder`), deriving both per-class and overall `trainer-curve-v1` (`floor(100 * n^1.5)`)
 * levels while enforcing:
 *  - Trusted referee allowlist (when supplied)
 *  - No self-awards (`recipientPubkey !== refereePubkey`)
 *  - Rule-to-class consistency (`ruleToXpClass(rule) === xpClass`)
 *  - `kind: 3194` revocation exclusion
 *  - Equivocation / duplicate `(refereePubkey, uniquenessKey)` conflict rejection (conflicts count for no one)
 */
export function deriveEarnXpLedger(input: {
  readonly awards: ReadonlyArray<EarnXpAwardRecord>
  readonly revokedAwardIds?: ReadonlyArray<string> | undefined
  readonly trustedReferees?: ReadonlyArray<string> | undefined
}): DerivedEarnXpLedger {
  const revokedSet = new Set(input.revokedAwardIds ?? [])
  const refereeSet =
    input.trustedReferees !== undefined ? new Set(input.trustedReferees) : null
  const refusals: Array<{ readonly awardEventId: string; readonly reason: string }> = []
  const conflicts: Array<string> = []
  const seenEventIds = new Set<string>()
  const surviving: Array<EarnXpAwardRecord> = []

  for (const aw of input.awards) {
    if (seenEventIds.has(aw.awardEventId)) continue
    seenEventIds.add(aw.awardEventId)

    if (revokedSet.has(aw.awardEventId)) continue
    if (refereeSet !== null && !refereeSet.has(aw.refereePubkey)) {
      refusals.push({ awardEventId: aw.awardEventId, reason: "untrusted_referee" })
      continue
    }
    if (!HEX_64_RE.test(aw.refereePubkey) || !HEX_64_RE.test(aw.recipientPubkey)) {
      refusals.push({ awardEventId: aw.awardEventId, reason: "invalid_pubkey" })
      continue
    }
    if (aw.recipientPubkey === aw.refereePubkey) {
      refusals.push({ awardEventId: aw.awardEventId, reason: "self_award_forbidden" })
      continue
    }
    if (!isXpClass(aw.xpClass)) {
      refusals.push({ awardEventId: aw.awardEventId, reason: "invalid_xp_class" })
      continue
    }
    if (!isEarnXpRule(aw.rule)) {
      refusals.push({ awardEventId: aw.awardEventId, reason: "invalid_rule" })
      continue
    }
    if (ruleToXpClass(aw.rule) !== aw.xpClass) {
      refusals.push({ awardEventId: aw.awardEventId, reason: "rule_class_mismatch" })
      continue
    }
    if (aw.atLevel !== undefined && !isAtLevel(aw.atLevel)) {
      refusals.push({ awardEventId: aw.awardEventId, reason: "invalid_at_level" })
      continue
    }
    if (!aw.uniquenessKey || aw.uniquenessKey.length > 256) {
      refusals.push({ awardEventId: aw.awardEventId, reason: "invalid_uniqueness_key" })
      continue
    }
    if (!Number.isInteger(aw.xp) || aw.xp < 1 || aw.xp > SWARM_XP_MAX_AWARD_XP) {
      refusals.push({ awardEventId: aw.awardEventId, reason: "invalid_xp_amount" })
      continue
    }
    if (!Number.isInteger(aw.acceptedAt) || aw.acceptedAt < 0) {
      refusals.push({ awardEventId: aw.awardEventId, reason: "invalid_accepted_at" })
      continue
    }
    surviving.push(aw)
  }

  // Group by (refereePubkey, uniquenessKey) to reject equivocation conflicts.
  const byKey = new Map<string, Array<EarnXpAwardRecord>>()
  for (const aw of surviving) {
    const gk = `${aw.refereePubkey}:${aw.uniquenessKey}`
    const arr = byKey.get(gk) ?? []
    arr.push(aw)
    byKey.set(gk, arr)
  }
  const blockedKeys = new Set<string>()
  for (const [gk, arr] of byKey.entries()) {
    if (arr.length > 1) {
      blockedKeys.add(gk)
      conflicts.push(`duplicate_key:${gk}`)
    }
  }

  const countedAwards: Array<EarnXpAwardRecord> = []
  const awardsByPubkey = new Map<string, Array<EarnXpAwardRecord>>()
  let totalXp = 0

  for (const aw of surviving) {
    const gk = `${aw.refereePubkey}:${aw.uniquenessKey}`
    if (blockedKeys.has(gk)) continue
    countedAwards.push(aw)
    totalXp += aw.xp
    const list = awardsByPubkey.get(aw.recipientPubkey) ?? []
    list.push(aw)
    awardsByPubkey.set(aw.recipientPubkey, list)
  }

  const globalSummary = buildClassSummaryRecord(countedAwards)
  const byPubkey: Record<string, EarnPubkeyXpSummary> = {}
  for (const [pk, list] of awardsByPubkey.entries()) {
    const pkTotal = list.reduce((sum, item) => sum + item.xp, 0)
    const pkClass = buildClassSummaryRecord(list)
    byPubkey[pk] = {
      pubkey: pk,
      totalXp: pkTotal,
      overallLevel: computeTrainerLevel(pkTotal),
      byClass: pkClass.byClass,
      highestAtLevel: pkClass.highestAtLevel
    }
  }

  return {
    curve: SWARM_XP_CURVE_NAME,
    totalXp,
    overallLevel: computeTrainerLevel(totalXp),
    byClass: globalSummary.byClass,
    byPubkey,
    countedAwards,
    revokedAwardIds: Array.from(revokedSet),
    conflicts,
    refusals
  }
}

export interface MultiClassAwardEventBody {
  readonly v: 1
  readonly type: "award"
  readonly xp_class: XpClass
  readonly rule: EarnXpRule
  readonly key: string
  readonly recipient: string
  readonly xp: number
  readonly accepted_at: number
  readonly at_level?: AtLevel | undefined
  readonly artifact_digest?: string | undefined
}

/** Signs a multi-class NIP-XP `kind: 3193` award event via pure TS BIP-340 Schnorr. */
export function buildMultiClassAwardEvent(
  refereePrivateKeyHex: string,
  body: MultiClassAwardEventBody,
  createdAtSec: number
): SignedNostrEvent {
  const tags: Array<Array<string>> = [
    ["t", "oa:xp:award:v1"],
    ["t", `oa:xp:class:${body.xp_class}`],
    ["t", `oa:xp:rule:${body.rule}`],
    ["p", body.recipient]
  ]
  if (body.at_level !== undefined) {
    tags.push(["t", `oa:att:level:${body.at_level}`])
  }
  return signNostrEvent(
    {
      kind: SWARM_XP_KINDS.award,
      created_at: Math.trunc(createdAtSec),
      tags,
      content: JSON.stringify(body)
    },
    refereePrivateKeyHex
  )
}

/**
 * Verifies signed BIP-340 Nostr `kind: 3193` awards and `kind: 3194` revocations and derives
 * the multi-class Earn XP ledger.
 */
export function deriveEarnXpLedgerFromEvents(input: {
  readonly trustedReferees: ReadonlyArray<string>
  readonly awardEvents: ReadonlyArray<SignedNostrEvent>
  readonly revocationEvents?: ReadonlyArray<SignedNostrEvent> | undefined
}): DerivedEarnXpLedger {
  const refereeSet = new Set(input.trustedReferees)
  const revokedByReferee = new Map<string, Set<string>>()
  const revokedIds: Array<string> = []
  const preRefusals: Array<{ readonly awardEventId: string; readonly reason: string }> = []

  for (const re of input.revocationEvents ?? []) {
    if (!refereeSet.has(re.pubkey) || re.kind !== SWARM_XP_KINDS.revocation) continue
    if (!verifyNostrEvent(re).ok) {
      preRefusals.push({ awardEventId: re.id, reason: "revocation:invalid_signature" })
      continue
    }
    try {
      const b = JSON.parse(re.content) as {
        readonly v?: unknown
        readonly type?: unknown
        readonly award?: { readonly id?: unknown; readonly pubkey?: unknown }
      }
      if (
        b.v !== 1 ||
        b.type !== "revocation" ||
        !b.award ||
        b.award.pubkey !== re.pubkey ||
        typeof b.award.id !== "string" ||
        !HEX_64_RE.test(b.award.id)
      ) {
        continue
      }
      const set = revokedByReferee.get(re.pubkey) ?? new Set<string>()
      set.add(b.award.id)
      revokedByReferee.set(re.pubkey, set)
      revokedIds.push(b.award.id)
    } catch {
      preRefusals.push({ awardEventId: re.id, reason: "revocation:invalid_json" })
    }
  }

  const parsedAwards: Array<EarnXpAwardRecord> = []
  for (const ae of input.awardEvents) {
    if (ae.kind !== SWARM_XP_KINDS.award) continue
    if (!refereeSet.has(ae.pubkey)) {
      preRefusals.push({ awardEventId: ae.id, reason: "untrusted_referee" })
      continue
    }
    if (revokedByReferee.get(ae.pubkey)?.has(ae.id)) continue
    if (!verifyNostrEvent(ae).ok) {
      preRefusals.push({ awardEventId: ae.id, reason: "invalid_signature" })
      continue
    }
    let b: Record<string, unknown>
    try {
      b = JSON.parse(ae.content) as Record<string, unknown>
    } catch {
      preRefusals.push({ awardEventId: ae.id, reason: "invalid_json" })
      continue
    }
    if (b["v"] !== 1 || b["type"] !== "award") {
      preRefusals.push({ awardEventId: ae.id, reason: "invalid_envelope" })
      continue
    }
    const xpClass = b["xp_class"]
    const rule = b["rule"]
    const key = b["key"]
    const recipient = b["recipient"]
    const xp = b["xp"]
    const acceptedAt = b["accepted_at"]
    const atLevel = b["at_level"]
    const artifactDigest = b["artifact_digest"]
    if (
      !isXpClass(xpClass) ||
      !isEarnXpRule(rule) ||
      typeof key !== "string" ||
      typeof recipient !== "string" ||
      typeof xp !== "number" ||
      typeof acceptedAt !== "number"
    ) {
      preRefusals.push({ awardEventId: ae.id, reason: "invalid_body" })
      continue
    }
    parsedAwards.push({
      awardEventId: ae.id,
      refereePubkey: ae.pubkey,
      recipientPubkey: recipient,
      xpClass,
      rule,
      uniquenessKey: key,
      xp,
      ...(isAtLevel(atLevel) ? { atLevel } : {}),
      ...(typeof artifactDigest === "string" ? { artifactDigest } : {}),
      acceptedAt
    })
  }

  const ledger = deriveEarnXpLedger({
    awards: parsedAwards,
    revokedAwardIds: revokedIds,
    trustedReferees: input.trustedReferees
  })
  return {
    ...ledger,
    refusals: [...preRefusals, ...ledger.refusals]
  }
}

export const EarnClassSummarySchema = Schema.Struct({
  xpClass: XpClassSchema,
  totalXp: Schema.Number,
  level: Schema.Number,
  currentLevelFloorXp: Schema.Number,
  nextLevelThresholdXp: Schema.Number,
  progressRatio: Schema.Number,
  awardCount: Schema.Number,
  highestAtLevel: Schema.NullOr(AtLevelSchema)
})
export type EarnClassSummarySnapshot = typeof EarnClassSummarySchema.Type
