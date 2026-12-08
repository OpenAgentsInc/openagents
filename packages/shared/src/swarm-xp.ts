// Firm reason: 6 (Pure isomorphic TypeScript NIP-XP swarm-seed verifier, BEP 52 16 KiB Merkle block-proof verifier, trainer-curve-v1 level engine, keyed-tracker HTTPS policy, and Pro USD credit reward math #14534 #14535)
/**
 * OpenAgents Torrent Seeding XP (`NIP-XP` `swarm-seed` rule) & Pro USD Credit Reward Primitives.
 *
 * Strictly isomorphic (browser + WKWebView + Worker + Electron + Node safe; zero `.wasm`, zero `node:*`).
 * Preserves NIP-XP's Two-Ledger Separation:
 *  - Ledger 1 (`NIP-XP`): Non-spendable, Schnorr-signed reputation derived from verified third-party checks.
 *  - Ledger 2 (Pro USD Credits): Separate, budget-bounded promotional USD-micro grants (never sats/BTC in v1 UI).
 */
import { Option } from "effect"
import * as Schema from "effect/Schema"

const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeJsonRecordOption = Schema.decodeUnknownOption(JsonRecordSchema)
import {
  generateNostrKeypair,
  getPublicKeyHex,
  pubkeyHexToNpub,
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "./nip-schnorr.ts"
import {
  bytesToHex,
  concatBytes,
  hexToBytes,
  sha256Bytes,
  utf8Encode
} from "./sha256.ts"

export const BEP52_BLOCK_BYTES = 16_384
export const SWARM_XP_DEFAULT_CHALLENGE_BLOCKS = 8
export const SWARM_XP_MAX_BURST_MS = 750
export const SWARM_XP_MAX_AWARD_XP = 1_000
export const SWARM_XP_CREDIT_EXPIRY_DAYS = 30
export const SWARM_XP_CREDIT_EXPIRY_MS = SWARM_XP_CREDIT_EXPIRY_DAYS * 86_400_000
export const SWARM_XP_MONTHLY_ACCOUNT_CAP_MICROS = 25_000_000 // $25.00/mo per account & GitHub ID
export const SWARM_XP_GLOBAL_MONTHLY_POOL_MICROS = 5_000_000_000 // $5,000.00/mo global circuit breaker
export const SWARM_XP_OPENAGENTS_REFEREE_PUBKEY =
  "650a2a22df20b1567b07b7ee069e7c4a7f5569b187844ff394870c424a75b5c7"

export const SWARM_XP_KINDS = {
  quest: 30193,
  award: 3193,
  revocation: 3194,
  checkLabel: 1985,
  deliveryReceipt: 3202,
  profile: 13193,
  keyLink: 13195,
  card: 30194
} as const

export const SWARM_XP_NAMESPACE = "openagents.swarm" as const
export const SWARM_XP_CURVE_NAME = "trainer-curve-v1" as const

const HEX_64_RE = /^[0-9a-f]{64}$/
const HEX_NONCE_RE = /^[0-9a-f]{16,64}$/
const EPOCH_RE = /^[0-9A-Za-z._-]{4,32}$/
const ZERO_HASH_32 = new Uint8Array(32)

// ============================================================================
// 1. Keyed Tracker Transport Security Guard (Wave XP-0, #14535)
// ============================================================================

const isLoopbackHost = (hostname: string): boolean => {
  const lower = hostname.toLowerCase()
  return lower === "127.0.0.1" || lower === "localhost" || lower === "::1" || lower === "[::1]"
}

/**
 * Returns true if a tracker URL carries a passkey path segment (e.g. `:6970/<token>/announce`),
 * credentials in userinfo, or secret query parameters.
 */
export function isKeyedTrackerUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return true
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return true
  }
  if (parsed.port === "6970") {
    return true
  }
  const p = parsed.pathname
  if (p === "" || p === "/" || p === "/announce" || p === "/scrape") {
    return false
  }
  return true
}

/**
 * Enforces HTTPS (`https://`) for any keyed/authenticated tracker URL (e.g. PirateFace `:6970/<passkey>`),
 * preventing tracker passkeys from traversing the wire in plaintext HTTP.
 * Public unkeyed trackers (`udp://...`, `http://tracker.pirateface.co:6969/announce`) and loopback test servers remain allowed.
 */
export function validateTrackerTransportUrl(rawUrl: string): {
  readonly ok: boolean
  readonly reason?: string | undefined
} {
  const trimmed = rawUrl.trim()
  if (!trimmed) return { ok: false, reason: "empty_url" }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: "invalid_url" }
  }
  if (parsed.protocol === "udp:") {
    return isKeyedTrackerUrl(trimmed)
      ? { ok: false, reason: "keyed_tracker_over_udp_forbidden" }
      : { ok: true }
  }
  if (parsed.protocol === "https:") {
    return { ok: true }
  }
  if (parsed.protocol === "http:") {
    if (isLoopbackHost(parsed.hostname)) {
      return { ok: true }
    }
    if (isKeyedTrackerUrl(trimmed)) {
      return { ok: false, reason: "keyed_tracker_requires_https" }
    }
    return { ok: true }
  }
  return { ok: false, reason: "unsupported_scheme" }
}

// ============================================================================
// 2. BEP 52 16 KiB SHA-256 Merkle Tree & Proof Primitives
// ============================================================================

const nextPowerOfTwo = (n: number): number => {
  if (n <= 1) return 1
  let p = 1
  while (p < n) p *= 2
  return p
}

/** Computes the 32-byte SHA-256 hash of a single 16 KiB (or final short) BEP 52 block. */
export function hashBep52Block(blockBytes: Uint8Array): Uint8Array {
  return sha256Bytes(blockBytes)
}

/**
 * Builds the full BEP 52 SHA-256 Merkle tree layers from ordered 32-byte block leaf hashes.
 * Per BEP 52, non-power-of-two leaf counts are padded with 32-byte zero hashes.
 * `layers[0]` is the padded leaf layer; `layers[layers.length - 1][0]` is the `piecesRoot`.
 */
export function buildBep52MerkleLayers(
  leafHashes: ReadonlyArray<Uint8Array>
): ReadonlyArray<ReadonlyArray<Uint8Array>> {
  if (leafHashes.length === 0) {
    return [[ZERO_HASH_32]]
  }
  const paddedLen = nextPowerOfTwo(leafHashes.length)
  const leaves: Array<Uint8Array> = new Array(paddedLen)
  for (let i = 0; i < paddedLen; i++) {
    if (i < leafHashes.length) {
      const h = leafHashes[i]!
      if (h.length !== 32) {
        throw new Error(`BEP 52 leaf hash ${i} must be 32 bytes (got ${h.length}).`)
      }
      leaves[i] = h
    } else {
      leaves[i] = ZERO_HASH_32
    }
  }
  const layers: Array<ReadonlyArray<Uint8Array>> = [leaves]
  let current: ReadonlyArray<Uint8Array> = leaves
  while (current.length > 1) {
    const next: Array<Uint8Array> = new Array(current.length / 2)
    for (let i = 0; i < current.length; i += 2) {
      next[i / 2] = sha256Bytes(concatBytes(current[i]!, current[i + 1]!))
    }
    layers.push(next)
    current = next
  }
  return layers
}

/** Computes the canonical 64-hex BEP 52 `piecesRoot` for a raw file byte buffer. */
export function computeBep52PiecesRootFromBytes(fileBytes: Uint8Array): {
  readonly piecesRoot: string
  readonly totalBlocks: number
  readonly leafHashes: ReadonlyArray<Uint8Array>
  readonly layers: ReadonlyArray<ReadonlyArray<Uint8Array>>
} {
  const totalBlocks = Math.max(1, Math.ceil(fileBytes.length / BEP52_BLOCK_BYTES))
  const leafHashes: Array<Uint8Array> = new Array(totalBlocks)
  for (let i = 0; i < totalBlocks; i++) {
    const start = i * BEP52_BLOCK_BYTES
    const end = Math.min(fileBytes.length, start + BEP52_BLOCK_BYTES)
    leafHashes[i] = sha256Bytes(fileBytes.subarray(start, end))
  }
  const layers = buildBep52MerkleLayers(leafHashes)
  const rootBytes = layers[layers.length - 1]![0]!
  return {
    piecesRoot: bytesToHex(rootBytes),
    totalBlocks,
    leafHashes,
    layers
  }
}

export interface Bep52BlockProof {
  readonly blockIndex: number
  readonly blockBase64: string
  readonly siblings: ReadonlyArray<string>
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === "function") {
    let bin = ""
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
      const slice = bytes.subarray(i, Math.min(bytes.length, i + chunk))
      bin += String.fromCharCode(...slice)
    }
    return btoa(bin)
  }
  const B = (globalThis as { Buffer?: { from: (b: Uint8Array) => { toString: (e: string) => string } } }).Buffer
  if (B) return B.from(bytes).toString("base64")
  throw new Error("Base64 encoding unavailable in this runtime.")
}

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof atob === "function") {
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i)
    }
    return out
  }
  const B = (globalThis as { Buffer?: { from: (s: string, e: string) => Uint8Array } }).Buffer
  if (B) return new Uint8Array(B.from(b64, "base64"))
  throw new Error("Base64 decoding unavailable in this runtime.")
}

/** Builds a BEP 52 Merkle sibling proof for `blockIndex` from precomputed `layers`. */
export function buildBep52BlockProof(input: {
  readonly layers: ReadonlyArray<ReadonlyArray<Uint8Array>>
  readonly blockIndex: number
  readonly blockBytes: Uint8Array
}): Bep52BlockProof {
  const leaves = input.layers[0]
  if (!leaves || input.blockIndex < 0 || input.blockIndex >= leaves.length) {
    throw new Error(`Block index ${input.blockIndex} out of range.`)
  }
  const siblings: Array<string> = []
  let idx = input.blockIndex
  for (let level = 0; level < input.layers.length - 1; level++) {
    const sibIdx = idx ^ 1
    const sibHash = input.layers[level]![sibIdx] ?? ZERO_HASH_32
    siblings.push(bytesToHex(sibHash))
    idx >>= 1
  }
  return {
    blockIndex: input.blockIndex,
    blockBase64: bytesToBase64(input.blockBytes),
    siblings
  }
}

/** Verifies a 16 KiB BEP 52 block and its sibling Merkle path against `piecesRoot`. */
export function verifyBep52BlockProof(input: {
  readonly piecesRoot: string
  readonly totalBlocks: number
  readonly blockIndex: number
  readonly blockBytes: Uint8Array
  readonly siblings: ReadonlyArray<string>
}): boolean {
  if (!HEX_64_RE.test(input.piecesRoot)) return false
  if (!Number.isInteger(input.totalBlocks) || input.totalBlocks < 1) return false
  if (!Number.isInteger(input.blockIndex) || input.blockIndex < 0 || input.blockIndex >= input.totalBlocks) {
    return false
  }
  if (input.blockBytes.length > BEP52_BLOCK_BYTES) return false
  if (input.blockIndex < input.totalBlocks - 1 && input.blockBytes.length !== BEP52_BLOCK_BYTES) {
    return false
  }
  const paddedLen = nextPowerOfTwo(input.totalBlocks)
  const expectedDepth = paddedLen <= 1 ? 0 : Math.round(Math.log2(paddedLen))
  if (input.siblings.length !== expectedDepth) return false

  let current = sha256Bytes(input.blockBytes)
  let idx = input.blockIndex
  for (let level = 0; level < input.siblings.length; level++) {
    const sibHex = input.siblings[level]!
    if (!HEX_64_RE.test(sibHex)) return false
    const sib = hexToBytes(sibHex)
    current = (idx & 1) === 0
      ? sha256Bytes(concatBytes(current, sib))
      : sha256Bytes(concatBytes(sib, current))
    idx >>= 1
  }
  return bytesToHex(current) === input.piecesRoot
}

// ============================================================================
// 3. `trainer-curve-v1` Leveling & Scarcity / Pro Credit Math
// ============================================================================

export interface TrainerLevelSnapshot {
  readonly curve: typeof SWARM_XP_CURVE_NAME
  readonly level: number
  readonly totalXp: number
  readonly currentLevelFloorXp: number
  readonly nextLevelThresholdXp: number
  readonly progressRatio: number
}

/** Cumulative XP required to reach level `n` under `trainer-curve-v1`: `floor(100 * n^1.5)`. */
export function trainerCurveThresholdXp(level: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0
  return Math.floor(100 * Math.pow(Math.trunc(level), 1.5))
}

export function computeTrainerLevel(totalXpInput: number): TrainerLevelSnapshot {
  const totalXp = Math.max(0, Math.trunc(Number.isFinite(totalXpInput) ? totalXpInput : 0))
  let level = 0
  while (trainerCurveThresholdXp(level + 1) <= totalXp && level < 10_000) {
    level += 1
  }
  const floorXp = trainerCurveThresholdXp(level)
  const nextXp = trainerCurveThresholdXp(level + 1)
  const span = Math.max(1, nextXp - floorXp)
  const progressRatio = Math.min(1, Math.max(0, (totalXp - floorXp) / span))
  return {
    curve: SWARM_XP_CURVE_NAME,
    level,
    totalXp,
    currentLevelFloorXp: floorXp,
    nextLevelThresholdXp: nextXp,
    progressRatio
  }
}

export type SwarmModelTier = "S" | "A" | "B"

export interface SwarmModelTierSpec {
  readonly tier: SwarmModelTier
  readonly minBytes: number
  readonly baseWeeklyXp: number
  readonly scarcityBonusXp: number
  readonly scarcitySeederThreshold: number
}

export const SWARM_MODEL_TIER_SPECS: Readonly<Record<SwarmModelTier, SwarmModelTierSpec>> = {
  S: {
    tier: "S",
    minBytes: 25_000_000_000,
    baseWeeklyXp: 120,
    scarcityBonusXp: 60,
    scarcitySeederThreshold: 5
  },
  A: {
    tier: "A",
    minBytes: 8_000_000_000,
    baseWeeklyXp: 80,
    scarcityBonusXp: 40,
    scarcitySeederThreshold: 5
  },
  B: {
    tier: "B",
    minBytes: 0,
    baseWeeklyXp: 40,
    scarcityBonusXp: 20,
    scarcitySeederThreshold: 5
  }
}

export function classifySwarmModelTier(expectedBytes: number): SwarmModelTier {
  if (expectedBytes >= SWARM_MODEL_TIER_SPECS.S.minBytes) return "S"
  if (expectedBytes >= SWARM_MODEL_TIER_SPECS.A.minBytes) return "A"
  return "B"
}

export function computeSwarmQuestXp(expectedBytes: number, observedSeeders: number): number {
  const spec = SWARM_MODEL_TIER_SPECS[classifySwarmModelTier(expectedBytes)]
  const scarce = observedSeeders >= 0 && observedSeeders < spec.scarcitySeederThreshold
  return Math.min(SWARM_XP_MAX_AWARD_XP, spec.baseWeeklyXp + (scarce ? spec.scarcityBonusXp : 0))
}

export interface SwarmSeedMilestoneSpec {
  readonly id: string
  readonly title: string
  readonly requiredSwarmXp: number
  readonly rewardMicros: number
  readonly expiryDays: number
}

export const SWARM_SEED_MILESTONES: ReadonlyArray<SwarmSeedMilestoneSpec> = [
  {
    id: "swarm_milestone_first_seed",
    title: "First Verified Seed",
    requiredSwarmXp: 40,
    rewardMicros: 2_000_000, // $2.00
    expiryDays: SWARM_XP_CREDIT_EXPIRY_DAYS
  },
  {
    id: "swarm_milestone_lvl2_seeder",
    title: "Sustained Seeder (300 XP)",
    requiredSwarmXp: 300,
    rewardMicros: 5_000_000, // $5.00
    expiryDays: SWARM_XP_CREDIT_EXPIRY_DAYS
  },
  {
    id: "swarm_milestone_lvl5_seeder",
    title: "Mesh Pillar (1,100 XP)",
    requiredSwarmXp: 1_100,
    rewardMicros: 15_000_000, // $15.00
    expiryDays: SWARM_XP_CREDIT_EXPIRY_DAYS
  }
]

/** Computes weekly recurring Pro USD credit stipend (in USD micros) for verified weekly `swarm-seed` XP. */
export function computeWeeklySwarmRewardMicros(weeklyVerifiedXp: number): number {
  const xp = Math.max(0, Math.trunc(weeklyVerifiedXp))
  if (xp >= 300) return 6_250_000 // $6.25/wk ($25/mo cap)
  if (xp >= 120) return 3_000_000 // $3.00/wk ($12/mo)
  if (xp >= 40) return 1_000_000 // $1.00/wk ($4/mo)
  return 0
}

/** ISO week epoch label (`YYYY-Www`, UTC), e.g. `2026-W50`. */
export function formatUtcIsoWeekEpoch(nowMs: number): string {
  const d = new Date(nowMs)
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const dayNum = utc.getUTCDay() || 7
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1))
  const weekNo = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7)
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`
}

export function formatUtcDayKey(unixSec: number): string {
  const d = new Date(unixSec * 1000)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`
}

// ============================================================================
// 4. NIP-XP `swarm-seed` Event Schemas, Signing & Verification
// ============================================================================

export interface SwarmSeedQuestBody {
  readonly v: 1
  readonly requires: ReadonlyArray<string>
  readonly type: "quest"
  readonly id: string
  readonly version: number
  readonly season: {
    readonly id: string
    readonly opens_at: number
    readonly closes_at: number
  }
  readonly title: string
  readonly objective: string
  readonly completions: "per-awardee"
  readonly max_awards: number
  readonly acceptance: {
    readonly rule: "swarm-seed"
    readonly btmh: string
    readonly pieces_root: string
    readonly epoch: string
    readonly checkers: ReadonlyArray<string>
    readonly min_passes: number
    readonly min_distinct_days: number
    readonly max_fail_ratio_bps: number
    readonly min_delivery_receipts: number
    readonly min_spacing_sec?: number | undefined
  }
  readonly reference: null
  readonly award: {
    readonly seeder: number
  }
}

export interface SwarmCheckLabelBody {
  readonly v: 1
  readonly type: "swarm-check"
  readonly btmh: string
  readonly pieces_root: string
  readonly seeder: string
  readonly epoch: string
  readonly checked_at: number
  readonly challenge_nonce: string
  readonly blocks_verified: number
  readonly burst_ms: number
  readonly observed_seeders: number
  readonly verdict: "seed-pass" | "seed-fail"
}

export interface SwarmSeedAwardBody {
  readonly v: 1
  readonly requires: ReadonlyArray<string>
  readonly type: "award"
  readonly quest: {
    readonly id: string
    readonly pubkey: string
    readonly kind: 30193
    readonly coordinate: string
  }
  readonly key: string
  readonly accepted_at: number
  readonly evidence: ReadonlyArray<{
    readonly id: string
    readonly pubkey: string
    readonly kind: number
  }>
  readonly awardees: ReadonlyArray<{
    readonly role: "seeder"
    readonly pubkey: string
    readonly xp: number
  }>
}

export interface SwarmRevocationBody {
  readonly v: 1
  readonly requires: ReadonlyArray<string>
  readonly type: "revocation"
  readonly award: {
    readonly id: string
    readonly pubkey: string
    readonly kind: 3193
  }
  readonly reason: string
}

export interface SwarmKeyLinkBody {
  readonly v: 1
  readonly requires: ReadonlyArray<string>
  readonly type: "link"
  readonly trainer: string
  readonly account_id?: string | undefined
}

export function deriveSwarmSeedUniquenessKey(
  epoch: string,
  btmh: string,
  seederPubkey: string
): string {
  return `swarm-seed:${epoch}:${btmh}:seeder:${seederPubkey}`
}

export function buildSwarmQuestCoordinate(refereePubkey: string, questId: string, version: number): string {
  return `30193:${refereePubkey}:${questId}@${version}`
}

export function buildSwarmSeedQuestEvent(
  refereePrivateKeyHex: string,
  body: SwarmSeedQuestBody,
  createdAtSec: number
): SignedNostrEvent {
  const dTag = `${body.id}@${body.version}`
  return signNostrEvent(
    {
      kind: SWARM_XP_KINDS.quest,
      created_at: Math.trunc(createdAtSec),
      tags: [
        ["d", dTag],
        ["t", "oa:xp:quest:v1"],
        ["t", `oa:xp:season:${body.season.id.toLowerCase()}`],
        ["t", "oa:xp:rule:swarm-seed"],
        ["x", body.acceptance.btmh]
      ],
      content: JSON.stringify(body)
    },
    refereePrivateKeyHex
  )
}

export function buildSwarmCheckLabelEvent(
  checkerPrivateKeyHex: string,
  body: SwarmCheckLabelBody,
  createdAtSec: number
): SignedNostrEvent {
  return signNostrEvent(
    {
      kind: SWARM_XP_KINDS.checkLabel,
      created_at: Math.trunc(createdAtSec),
      tags: [
        ["L", SWARM_XP_NAMESPACE],
        ["l", body.verdict, SWARM_XP_NAMESPACE],
        ["p", body.seeder],
        ["x", body.btmh],
        ["d", body.epoch]
      ],
      content: JSON.stringify(body)
    },
    checkerPrivateKeyHex
  )
}

export function buildSwarmSeedAwardEvent(
  refereePrivateKeyHex: string,
  body: SwarmSeedAwardBody,
  createdAtSec: number
): SignedNostrEvent {
  const tags: Array<Array<string>> = [
    ["t", "oa:xp:award:v1"],
    ["a", body.quest.coordinate],
    ["e", body.quest.id],
    ...body.evidence.map((ev) => ["e", ev.id]),
    ...body.awardees.map((aw) => ["p", aw.pubkey])
  ]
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

export function buildSwarmRevocationEvent(
  refereePrivateKeyHex: string,
  body: SwarmRevocationBody,
  createdAtSec: number
): SignedNostrEvent {
  return signNostrEvent(
    {
      kind: SWARM_XP_KINDS.revocation,
      created_at: Math.trunc(createdAtSec),
      tags: [
        ["t", "oa:xp:revocation:v1"],
        ["e", body.award.id]
      ],
      content: JSON.stringify(body)
    },
    refereePrivateKeyHex
  )
}

export function buildSwarmKeyLinkEvent(
  seederPrivateKeyHex: string,
  input: {
    readonly trainerPubkey: string
    readonly accountId?: string | undefined
    readonly createdAtSec: number
  }
): SignedNostrEvent {
  const body: SwarmKeyLinkBody = {
    v: 1,
    requires: [],
    type: "link",
    trainer: input.trainerPubkey,
    ...(input.accountId ? { account_id: input.accountId } : {})
  }
  return signNostrEvent(
    {
      kind: SWARM_XP_KINDS.keyLink,
      created_at: Math.trunc(input.createdAtSec),
      tags: [
        ["t", "oa:xp:link:v1"],
        ["p", input.trainerPubkey]
      ],
      content: JSON.stringify(body)
    },
    seederPrivateKeyHex
  )
}

/** Signs a live challenge response binding `challengeId`, `challengeNonce`, `btmh`, and block proof hashes. */
export function buildSwarmChallengeResponseEvent(
  seederPrivateKeyHex: string,
  input: {
    readonly challengeId: string
    readonly challengeNonce: string
    readonly btmh: string
    readonly piecesRoot: string
    readonly proofRootDigest: string
    readonly createdAtSec: number
  }
): SignedNostrEvent {
  return signNostrEvent(
    {
      kind: 27236, // Ephemeral challenge proof event (never stored on public relays)
      created_at: Math.trunc(input.createdAtSec),
      tags: [
        ["t", "oa:swarm:challenge-response:v1"],
        ["x", input.btmh],
        ["d", input.challengeId]
      ],
      content: JSON.stringify({
        v: 1,
        type: "swarm-challenge-response",
        challenge_id: input.challengeId,
        challenge_nonce: input.challengeNonce,
        btmh: input.btmh,
        pieces_root: input.piecesRoot,
        proof_root_digest: input.proofRootDigest
      })
    },
    seederPrivateKeyHex
  )
}

/** Computes a deterministic SHA-256 commitment over ordered block proofs for challenge signing. */
export function computeProofBatchDigest(proofs: ReadonlyArray<Bep52BlockProof>): string {
  const canonical = proofs
    .map((p) => `${p.blockIndex}:${p.blockBase64}:${p.siblings.join(",")}`)
    .join("|")
  return bytesToHex(sha256Bytes(utf8Encode(canonical)))
}

export function parseAndVerifySwarmCheckLabel(
  event: SignedNostrEvent
): { readonly ok: true; readonly body: SwarmCheckLabelBody } | { readonly ok: false; readonly reason: string } {
  if (event.kind !== SWARM_XP_KINDS.checkLabel) {
    return { ok: false, reason: "wrong_kind" }
  }
  if (!verifyNostrEvent(event).ok) {
    return { ok: false, reason: "invalid_signature" }
  }
  const decoded = decodeJsonRecordOption(event.content)
  if (Option.isNone(decoded)) {
    return { ok: false, reason: "invalid_json" }
  }
  const parsed: unknown = decoded.value
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "invalid_body" }
  }
  const b = parsed as Record<string, unknown>
  if (b["v"] !== 1 || b["type"] !== "swarm-check") return { ok: false, reason: "invalid_type" }
  const btmh = b["btmh"]
  const piecesRoot = b["pieces_root"]
  const seeder = b["seeder"]
  const epoch = b["epoch"]
  const checkedAt = b["checked_at"]
  const nonce = b["challenge_nonce"]
  const blocksVerified = b["blocks_verified"]
  const burstMs = b["burst_ms"]
  const observedSeeders = b["observed_seeders"]
  const verdict = b["verdict"]

  if (typeof btmh !== "string" || !HEX_64_RE.test(btmh)) return { ok: false, reason: "invalid_btmh" }
  if (typeof piecesRoot !== "string" || !HEX_64_RE.test(piecesRoot)) return { ok: false, reason: "invalid_pieces_root" }
  if (typeof seeder !== "string" || !HEX_64_RE.test(seeder)) return { ok: false, reason: "invalid_seeder" }
  if (seeder === event.pubkey) return { ok: false, reason: "self_check_forbidden" }
  if (typeof epoch !== "string" || !EPOCH_RE.test(epoch)) return { ok: false, reason: "invalid_epoch" }
  if (typeof checkedAt !== "number" || !Number.isInteger(checkedAt) || checkedAt < 0) return { ok: false, reason: "invalid_checked_at" }
  if (typeof nonce !== "string" || !HEX_NONCE_RE.test(nonce)) return { ok: false, reason: "invalid_nonce" }
  if (typeof blocksVerified !== "number" || !Number.isInteger(blocksVerified) || blocksVerified < 0 || blocksVerified > 64) {
    return { ok: false, reason: "invalid_blocks_verified" }
  }
  if (typeof burstMs !== "number" || !Number.isInteger(burstMs) || burstMs < 0 || burstMs > 60_000) {
    return { ok: false, reason: "invalid_burst_ms" }
  }
  if (typeof observedSeeders !== "number" || !Number.isInteger(observedSeeders) || observedSeeders < 0) {
    return { ok: false, reason: "invalid_observed_seeders" }
  }
  if (verdict !== "seed-pass" && verdict !== "seed-fail") return { ok: false, reason: "invalid_verdict" }

  const hasL = event.tags.some((t) => t[0] === "L" && t[1] === SWARM_XP_NAMESPACE)
  const hasl = event.tags.some((t) => t[0] === "l" && t[1] === verdict && t[2] === SWARM_XP_NAMESPACE)
  const hasP = event.tags.some((t) => t[0] === "p" && t[1] === seeder)
  const hasX = event.tags.some((t) => t[0] === "x" && t[1] === btmh)
  if (!hasL || !hasl || !hasP || !hasX) {
    return { ok: false, reason: "tag_body_mismatch" }
  }

  return {
    ok: true,
    body: {
      v: 1,
      type: "swarm-check",
      btmh,
      pieces_root: piecesRoot,
      seeder,
      epoch,
      checked_at: checkedAt,
      challenge_nonce: nonce,
      blocks_verified: blocksVerified,
      burst_ms: burstMs,
      observed_seeders: observedSeeders,
      verdict
    }
  }
}

export function parseAndVerifySwarmQuest(
  event: SignedNostrEvent
): { readonly ok: true; readonly body: SwarmSeedQuestBody; readonly coordinate: string } | { readonly ok: false; readonly reason: string } {
  if (event.kind !== SWARM_XP_KINDS.quest) return { ok: false, reason: "wrong_kind" }
  if (!verifyNostrEvent(event).ok) return { ok: false, reason: "invalid_signature" }
  const decoded = decodeJsonRecordOption(event.content)
  if (Option.isNone(decoded)) {
    return { ok: false, reason: "invalid_json" }
  }
  const parsed: unknown = decoded.value
  if (!parsed || typeof parsed !== "object") return { ok: false, reason: "invalid_body" }
  const b = parsed as Record<string, unknown>
  if (b["v"] !== 1 || b["type"] !== "quest" || b["completions"] !== "per-awardee") {
    return { ok: false, reason: "invalid_quest_envelope" }
  }
  const reqs = b["requires"]
  if (!Array.isArray(reqs) || reqs.length !== 0) return { ok: false, reason: "unsupported_requires" }
  const id = b["id"]
  const version = b["version"]
  const maxAwards = b["max_awards"]
  const season = b["season"] as Record<string, unknown> | undefined
  const acc = b["acceptance"] as Record<string, unknown> | undefined
  const award = b["award"] as Record<string, unknown> | undefined
  if (typeof id !== "string" || id.length < 3 || id.length > 128) return { ok: false, reason: "invalid_id" }
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) return { ok: false, reason: "invalid_version" }
  if (typeof maxAwards !== "number" || !Number.isInteger(maxAwards) || maxAwards < 1 || maxAwards > 10_000) {
    return { ok: false, reason: "invalid_max_awards" }
  }
  if (!season || typeof season["id"] !== "string" || typeof season["opens_at"] !== "number" || typeof season["closes_at"] !== "number" || season["closes_at"] <= season["opens_at"]) {
    return { ok: false, reason: "invalid_season" }
  }
  if (!acc || acc["rule"] !== "swarm-seed") return { ok: false, reason: "unsupported_rule" }
  if (typeof acc["btmh"] !== "string" || !HEX_64_RE.test(acc["btmh"])) return { ok: false, reason: "invalid_btmh" }
  if (typeof acc["pieces_root"] !== "string" || !HEX_64_RE.test(acc["pieces_root"])) return { ok: false, reason: "invalid_pieces_root" }
  if (typeof acc["epoch"] !== "string" || !EPOCH_RE.test(acc["epoch"])) return { ok: false, reason: "invalid_epoch" }
  const checkers = acc["checkers"]
  if (!Array.isArray(checkers) || checkers.length === 0 || !checkers.every((c) => typeof c === "string" && HEX_64_RE.test(c))) {
    return { ok: false, reason: "invalid_checkers" }
  }
  const minPasses = acc["min_passes"]
  const minDays = acc["min_distinct_days"]
  const maxFailBps = acc["max_fail_ratio_bps"]
  if (typeof minPasses !== "number" || !Number.isInteger(minPasses) || minPasses < 1) return { ok: false, reason: "invalid_min_passes" }
  if (typeof minDays !== "number" || !Number.isInteger(minDays) || minDays < 1) return { ok: false, reason: "invalid_min_days" }
  if (typeof maxFailBps !== "number" || !Number.isInteger(maxFailBps) || maxFailBps < 0 || maxFailBps > 10_000) {
    return { ok: false, reason: "invalid_max_fail_bps" }
  }
  if (!award || typeof award["seeder"] !== "number" || !Number.isInteger(award["seeder"]) || award["seeder"] < 1 || award["seeder"] > SWARM_XP_MAX_AWARD_XP) {
    return { ok: false, reason: "invalid_award_xp" }
  }
  const coordinate = buildSwarmQuestCoordinate(event.pubkey, id, version)
  return {
    ok: true,
    body: b as unknown as SwarmSeedQuestBody,
    coordinate
  }
}

export interface SwarmCheckQualificationResult {
  readonly qualified: boolean
  readonly passCount: number
  readonly failCount: number
  readonly distinctDays: number
  readonly failRatioBps: number
  readonly qualifyingPassIds: ReadonlyArray<string>
  readonly reason?: string | undefined
}

/**
 * Evaluates a seeder's check labels against a frozen `swarm-seed` quest.
 * Enforces: trusted checkers, no self-checks, exact btmh/piecesRoot/epoch, season window,
 * `blocks_verified >= 8`, `burst_ms <= 750`, distinct `challenge_nonce`, spacing, distinct UTC days, and max fail ratio.
 */
export function evaluateSwarmSeedChecks(input: {
  readonly quest: SwarmSeedQuestBody
  readonly seederPubkey: string
  readonly checkEvents: ReadonlyArray<SignedNostrEvent>
}): SwarmCheckQualificationResult {
  const checkerSet = new Set(input.quest.acceptance.checkers)
  const minSpacingSec = input.quest.acceptance.min_spacing_sec ?? 0
  const validPasses: Array<{ readonly id: string; readonly checkedAt: number; readonly nonce: string }> = []
  let failCount = 0
  const seenNonces = new Set<string>()
  const seenEventIds = new Set<string>()

  for (const ev of input.checkEvents) {
    if (seenEventIds.has(ev.id)) continue
    seenEventIds.add(ev.id)
    if (!checkerSet.has(ev.pubkey)) continue
    const parsed = parseAndVerifySwarmCheckLabel(ev)
    if (!parsed.ok) continue
    const b = parsed.body
    if (b.seeder !== input.seederPubkey) continue
    if (b.btmh !== input.quest.acceptance.btmh) continue
    if (b.pieces_root !== input.quest.acceptance.pieces_root) continue
    if (b.epoch !== input.quest.acceptance.epoch) continue
    if (b.checked_at < input.quest.season.opens_at || b.checked_at > input.quest.season.closes_at) continue
    if (seenNonces.has(b.challenge_nonce)) continue
    seenNonces.add(b.challenge_nonce)

    if (b.verdict === "seed-fail") {
      failCount += 1
      continue
    }
    if (b.blocks_verified < SWARM_XP_DEFAULT_CHALLENGE_BLOCKS || b.burst_ms > SWARM_XP_MAX_BURST_MS) {
      failCount += 1
      continue
    }
    validPasses.push({ id: ev.id, checkedAt: b.checked_at, nonce: b.challenge_nonce })
  }

  validPasses.sort((a, b) => a.checkedAt - b.checkedAt)
  const spacedPasses: Array<{ readonly id: string; readonly checkedAt: number }> = []
  for (const p of validPasses) {
    const prev = spacedPasses[spacedPasses.length - 1]
    if (!prev || p.checkedAt - prev.checkedAt >= minSpacingSec) {
      spacedPasses.push(p)
    }
  }

  const days = new Set<string>()
  for (const p of spacedPasses) {
    days.add(formatUtcDayKey(p.checkedAt))
  }

  const total = spacedPasses.length + failCount
  const failRatioBps = total === 0 ? 0 : Math.floor((failCount * 10_000) / total)
  const passCount = spacedPasses.length
  const distinctDays = days.size

  if (passCount < input.quest.acceptance.min_passes) {
    return {
      qualified: false,
      passCount,
      failCount,
      distinctDays,
      failRatioBps,
      qualifyingPassIds: spacedPasses.map((p) => p.id),
      reason: "insufficient_passes"
    }
  }
  if (distinctDays < input.quest.acceptance.min_distinct_days) {
    return {
      qualified: false,
      passCount,
      failCount,
      distinctDays,
      failRatioBps,
      qualifyingPassIds: spacedPasses.map((p) => p.id),
      reason: "insufficient_distinct_days"
    }
  }
  if (failRatioBps > input.quest.acceptance.max_fail_ratio_bps) {
    return {
      qualified: false,
      passCount,
      failCount,
      distinctDays,
      failRatioBps,
      qualifyingPassIds: spacedPasses.map((p) => p.id),
      reason: "fail_ratio_exceeded"
    }
  }

  return {
    qualified: true,
    passCount,
    failCount,
    distinctDays,
    failRatioBps,
    qualifyingPassIds: spacedPasses.map((p) => p.id)
  }
}

export interface DerivedSwarmAwardRecord {
  readonly awardEventId: string
  readonly refereePubkey: string
  readonly questId: string
  readonly questCoordinate: string
  readonly uniquenessKey: string
  readonly seederPubkey: string
  readonly btmh: string
  readonly epoch: string
  readonly xp: number
  readonly acceptedAt: number
}

export interface DerivedSwarmXpLedger {
  readonly xpByPubkey: Readonly<Record<string, number>>
  readonly countedAwards: ReadonlyArray<DerivedSwarmAwardRecord>
  readonly revokedAwardIds: ReadonlyArray<string>
  readonly conflicts: ReadonlyArray<string>
  readonly refusals: ReadonlyArray<{ readonly eventId: string; readonly reason: string }>
}

/**
 * Pure NIP-XP ledger derivation for `swarm-seed` quests, awards, checks, and revocations.
 * Follows NIP-XP §Deriving a ledger: verifies every signature, drops revoked awards,
 * rejects duplicate uniqueness keys (conflicts count for no one), and re-checks evidence.
 */
export function deriveSwarmXpLedger(input: {
  readonly trustedReferees: ReadonlyArray<string>
  readonly questEvents: ReadonlyArray<SignedNostrEvent>
  readonly checkEvents: ReadonlyArray<SignedNostrEvent>
  readonly awardEvents: ReadonlyArray<SignedNostrEvent>
  readonly revocationEvents: ReadonlyArray<SignedNostrEvent>
}): DerivedSwarmXpLedger {
  const refereeSet = new Set(input.trustedReferees)
  const refusals: Array<{ readonly eventId: string; readonly reason: string }> = []
  const conflicts: Array<string> = []

  // 1. Validate quests and detect address rewrites.
  const questsById = new Map<string, { readonly event: SignedNostrEvent; readonly body: SwarmSeedQuestBody; readonly coordinate: string }>()
  const coordEvents = new Map<string, Set<string>>()
  for (const qe of input.questEvents) {
    if (!refereeSet.has(qe.pubkey)) continue
    const parsed = parseAndVerifySwarmQuest(qe)
    if (!parsed.ok) {
      refusals.push({ eventId: qe.id, reason: `quest:${parsed.reason}` })
      continue
    }
    questsById.set(qe.id, { event: qe, body: parsed.body, coordinate: parsed.coordinate })
    const set = coordEvents.get(parsed.coordinate) ?? new Set<string>()
    set.add(qe.id)
    coordEvents.set(parsed.coordinate, set)
  }
  const conflictedCoords = new Set<string>()
  for (const [coord, ids] of coordEvents.entries()) {
    if (ids.size > 1) {
      conflictedCoords.add(coord)
      conflicts.push(`quest_rewrite:${coord}`)
    }
  }

  // 2. Validate revocations (must be signed by award's referee).
  const revokedByReferee = new Map<string, Set<string>>()
  const revokedIds = new Set<string>()
  for (const re of input.revocationEvents) {
    if (!refereeSet.has(re.pubkey) || re.kind !== SWARM_XP_KINDS.revocation) continue
    if (!verifyNostrEvent(re).ok) {
      refusals.push({ eventId: re.id, reason: "revocation:invalid_signature" })
      continue
    }
    const decodedRev = decodeJsonRecordOption(re.content)
    if (Option.isNone(decodedRev)) {
      refusals.push({ eventId: re.id, reason: "revocation:invalid_json" })
      continue
    }
    const b = decodedRev.value as Partial<SwarmRevocationBody>
    if (b.v !== 1 || b.type !== "revocation" || !b.award || b.award.pubkey !== re.pubkey || !HEX_64_RE.test(b.award.id ?? "")) {
      refusals.push({ eventId: re.id, reason: "revocation:invalid_body" })
      continue
    }
    const set = revokedByReferee.get(re.pubkey) ?? new Set<string>()
    set.add(b.award.id)
    revokedByReferee.set(re.pubkey, set)
    revokedIds.add(b.award.id)
  }

  // 3. Index check events by ID.
  const checksById = new Map<string, SignedNostrEvent>()
  for (const ce of input.checkEvents) {
    checksById.set(ce.id, ce)
  }

  // 4. Validate each non-revoked award.
  const surviving: Array<DerivedSwarmAwardRecord> = []
  const seenAwardIds = new Set<string>()
  for (const ae of input.awardEvents) {
    if (seenAwardIds.has(ae.id)) continue
    seenAwardIds.add(ae.id)
    if (!refereeSet.has(ae.pubkey) || ae.kind !== SWARM_XP_KINDS.award) continue
    if (revokedByReferee.get(ae.pubkey)?.has(ae.id)) continue
    if (!verifyNostrEvent(ae).ok) {
      refusals.push({ eventId: ae.id, reason: "award:invalid_signature" })
      continue
    }
    const decodedAward = decodeJsonRecordOption(ae.content)
    if (Option.isNone(decodedAward)) {
      refusals.push({ eventId: ae.id, reason: "award:invalid_json" })
      continue
    }
    const body = decodedAward.value as unknown as SwarmSeedAwardBody
    if (body.v !== 1 || body.type !== "award" || !Array.isArray(body.requires) || body.requires.length !== 0) {
      refusals.push({ eventId: ae.id, reason: "award:invalid_envelope" })
      continue
    }
    if (!body.quest || body.quest.pubkey !== ae.pubkey || body.quest.kind !== SWARM_XP_KINDS.quest) {
      refusals.push({ eventId: ae.id, reason: "award:referee_mismatch" })
      continue
    }
    const q = questsById.get(body.quest.id)
    if (!q || q.coordinate !== body.quest.coordinate) {
      refusals.push({ eventId: ae.id, reason: "award:quest_not_found" })
      continue
    }
    if (conflictedCoords.has(q.coordinate)) {
      refusals.push({ eventId: ae.id, reason: "award:quest_conflicted" })
      continue
    }
    if (!Array.isArray(body.awardees) || body.awardees.length !== 1) {
      refusals.push({ eventId: ae.id, reason: "award:invalid_awardees" })
      continue
    }
    const aw = body.awardees[0]!
    if (aw.role !== "seeder" || !HEX_64_RE.test(aw.pubkey) || aw.xp !== q.body.award.seeder) {
      refusals.push({ eventId: ae.id, reason: "award:xp_or_role_mismatch" })
      continue
    }
    const expectedKey = deriveSwarmSeedUniquenessKey(q.body.acceptance.epoch, q.body.acceptance.btmh, aw.pubkey)
    if (body.key !== expectedKey) {
      refusals.push({ eventId: ae.id, reason: "award:uniqueness_key_mismatch" })
      continue
    }
    if (body.accepted_at < q.body.season.opens_at || body.accepted_at > q.body.season.closes_at) {
      refusals.push({ eventId: ae.id, reason: "award:outside_season" })
      continue
    }
    const citedChecks: Array<SignedNostrEvent> = []
    let missingEvidence = false
    for (const ref of body.evidence ?? []) {
      const found = checksById.get(ref.id)
      if (!found) {
        missingEvidence = true
        break
      }
      citedChecks.push(found)
    }
    if (missingEvidence) {
      refusals.push({ eventId: ae.id, reason: "award:missing_evidence" })
      continue
    }
    const evalRes = evaluateSwarmSeedChecks({
      quest: q.body,
      seederPubkey: aw.pubkey,
      checkEvents: citedChecks
    })
    if (!evalRes.qualified) {
      refusals.push({ eventId: ae.id, reason: `award:rule_failed:${evalRes.reason ?? "unknown"}` })
      continue
    }

    surviving.push({
      awardEventId: ae.id,
      refereePubkey: ae.pubkey,
      questId: q.event.id,
      questCoordinate: q.coordinate,
      uniquenessKey: body.key,
      seederPubkey: aw.pubkey,
      btmh: q.body.acceptance.btmh,
      epoch: q.body.acceptance.epoch,
      xp: aw.xp,
      acceptedAt: body.accepted_at
    })
  }

  // 5. Group by (referee, uniquenessKey) & quest max_awards to reject equivocation conflicts.
  const byKey = new Map<string, Array<DerivedSwarmAwardRecord>>()
  const byQuest = new Map<string, Array<DerivedSwarmAwardRecord>>()
  for (const rec of surviving) {
    const gk = `${rec.refereePubkey}:${rec.uniquenessKey}`
    const arr = byKey.get(gk) ?? []
    arr.push(rec)
    byKey.set(gk, arr)

    const qa = byQuest.get(rec.questId) ?? []
    qa.push(rec)
    byQuest.set(rec.questId, qa)
  }

  const blockedKeys = new Set<string>()
  for (const [gk, arr] of byKey.entries()) {
    if (arr.length > 1) {
      blockedKeys.add(gk)
      conflicts.push(`duplicate_key:${gk}`)
    }
  }
  const blockedQuests = new Set<string>()
  for (const [qid, arr] of byQuest.entries()) {
    const q = questsById.get(qid)
    if (q && arr.length > q.body.max_awards) {
      blockedQuests.add(qid)
      conflicts.push(`max_awards_exceeded:${qid}`)
    }
  }

  const countedAwards: Array<DerivedSwarmAwardRecord> = []
  const xpByPubkey: Record<string, number> = {}
  for (const rec of surviving) {
    const gk = `${rec.refereePubkey}:${rec.uniquenessKey}`
    if (blockedKeys.has(gk) || blockedQuests.has(rec.questId)) continue
    countedAwards.push(rec)
    xpByPubkey[rec.seederPubkey] = (xpByPubkey[rec.seederPubkey] ?? 0) + rec.xp
  }

  return {
    xpByPubkey,
    countedAwards,
    revokedAwardIds: Array.from(revokedIds),
    conflicts,
    refusals
  }
}

// ============================================================================
// 5. Shared API Schemas & Identity Helper Exports
// ============================================================================

export { generateNostrKeypair, getPublicKeyHex, pubkeyHexToNpub, signNostrEvent, verifyNostrEvent }

export const SwarmXpQuestProgressSchema = Schema.Struct({
  questId: Schema.String,
  title: Schema.String,
  btmh: Schema.String,
  piecesRoot: Schema.String,
  epoch: Schema.String,
  tier: Schema.Literals(["S", "A", "B"]),
  awardXp: Schema.Number,
  passCount: Schema.Number,
  minPasses: Schema.Number,
  distinctDays: Schema.Number,
  minDistinctDays: Schema.Number,
  awarded: Schema.Boolean,
  awardEventId: Schema.NullOr(Schema.String)
})
export type SwarmXpQuestProgress = typeof SwarmXpQuestProgressSchema.Type

export const SwarmXpGrantRecordSchema = Schema.Struct({
  grantId: Schema.String,
  grantType: Schema.String,
  reason: Schema.String,
  amountMicros: Schema.Number,
  grantedAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  revoked: Schema.Boolean
})
export type SwarmXpGrantRecord = typeof SwarmXpGrantRecordSchema.Type

export const SwarmXpStatusSnapshotSchema = Schema.Struct({
  accountId: Schema.String,
  epoch: Schema.String,
  refereePubkey: Schema.String,
  checkerPubkey: Schema.String,
  linkedSeederPubkeys: Schema.Array(Schema.String),
  totalXp: Schema.Number,
  weeklyXp: Schema.Number,
  level: Schema.Number,
  curve: Schema.String,
  currentLevelFloorXp: Schema.Number,
  nextLevelThresholdXp: Schema.Number,
  progressRatio: Schema.Number,
  quests: Schema.Array(SwarmXpQuestProgressSchema),
  verifiedAwardsCount: Schema.Number,
  revokedAwardsCount: Schema.Number,
  claimableRewardMicros: Schema.Number,
  monthlyEarnedMicros: Schema.Number,
  monthlyCapMicros: Schema.Number,
  globalPoolRemainingMicros: Schema.Number,
  creditBalanceUsdMicros: Schema.Number,
  grants: Schema.Array(SwarmXpGrantRecordSchema),
  pirateXp: Schema.optional(Schema.Number),
  pylonXp: Schema.optional(Schema.Number),
  pylonAwardsCount: Schema.optional(Schema.Number),
  promoClaimsHalted: Schema.optional(Schema.Boolean),
  buyerFundedPayoutMicros: Schema.optional(Schema.Number)
})
export type SwarmXpStatusSnapshot = typeof SwarmXpStatusSnapshotSchema.Type
