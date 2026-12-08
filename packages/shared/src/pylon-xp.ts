// Firm reason: 6 (Pure isomorphic TypeScript NIP-XP Pylon XP verifiers, RFC-002 AtLevel multipliers, idempotency keys, and PA_VERDICT_PASS / PA_VERDICT_STRIKE event codecs #14555)
/**
 * OpenAgents Pylon XP (`NIP-XP` `pylon-serve`, `pylon-split-stage`, `pylon-check`) Primitives.
 *
 * Strictly isomorphic (browser + WKWebView + Worker + Electron + Node safe; zero `.wasm`, zero `node:*`).
 * Preserves NIP-XP's Two-Ledger & v1.0 USD-Only UI Separation:
 *  - Ledger 1 (`NIP-XP`): Non-spendable, third-party-verified, revocable (`kind: 3194`) reputation.
 *    Self-reported provider claims NEVER mint XP.
 *  - Ledger 2 (Convex USD-Micro Credits — USD only in v1 UI): Buyer-funded metered payouts remain
 *    strictly isolated from capped promotional credit pools.
 */
import * as Schema from "effect/Schema"
import {
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "./nip-schnorr.ts"
import { SWARM_XP_KINDS, SWARM_XP_MAX_AWARD_XP } from "./swarm-xp.ts"

export const PYLON_POOLED_PRODUCT_IDS = [
  "psionic.cluster.inference.pooled.remote_whole_request",
  "psionic.cluster.inference.pooled.replicated",
  "psionic.cluster.inference.pooled.dense_split",
  "psionic.cluster.inference.pooled.sparse_expert"
] as const

export type PylonPooledProductId = (typeof PYLON_POOLED_PRODUCT_IDS)[number]

export const PYLON_SPLIT_PRODUCT_IDS: ReadonlyArray<PylonPooledProductId> = [
  "psionic.cluster.inference.pooled.dense_split",
  "psionic.cluster.inference.pooled.sparse_expert"
]

export const PYLON_AT_LEVELS = [
  "open",
  "hardened-os",
  "measured-bare-metal",
  "tee-gpu",
  "tee-cloud"
] as const

export type PylonAtLevel = (typeof PYLON_AT_LEVELS)[number]

export const PylonAtLevelSchema = Schema.Literals([
  "open",
  "hardened-os",
  "measured-bare-metal",
  "tee-gpu",
  "tee-cloud"
])

export const PYLON_XP_RULES = [
  "pylon-serve",
  "pylon-split-stage",
  "pylon-check"
] as const

export type PylonXpRule = (typeof PYLON_XP_RULES)[number]

export const PylonXpRuleSchema = Schema.Literals([
  "pylon-serve",
  "pylon-split-stage",
  "pylon-check"
])

export const PYLON_XP_KINDS = {
  receipt: 3201,
  verdict: 30211,
  award: SWARM_XP_KINDS.award,
  revocation: SWARM_XP_KINDS.revocation,
  keyLink: SWARM_XP_KINDS.keyLink
} as const

export type PylonAuditVerdict = "PA_VERDICT_PASS" | "PA_VERDICT_STRIKE"

export const PylonAuditVerdictSchema = Schema.Literals([
  "PA_VERDICT_PASS",
  "PA_VERDICT_STRIKE"
])

/**
 * RFC-002 `AtLevel` Pylon XP multipliers expressed in integer percent
 * (`100 = 1.0x`, `150 = 1.5x`, `225 = 2.25x`, `300 = 3.0x`).
 */
export const PYLON_AT_LEVEL_MULTIPLIER_PCT: Readonly<Record<PylonAtLevel, number>> = {
  open: 100,
  "hardened-os": 150,
  "measured-bare-metal": 225,
  "tee-gpu": 300,
  "tee-cloud": 300
}

export const PYLON_AT_LEVEL_MULTIPLIERS: Readonly<Record<PylonAtLevel, number>> = {
  open: 1.0,
  "hardened-os": 1.5,
  "measured-bare-metal": 2.25,
  "tee-gpu": 3.0,
  "tee-cloud": 3.0
}

export const PYLON_XP_DEFAULT_BASE_SERVE = 40
export const PYLON_XP_DEFAULT_BASE_SPLIT_STAGE = 32
export const PYLON_XP_DEFAULT_BASE_CHECK = 25

const HEX_64_RE = /^[0-9a-f]{64}$/
const SAFE_ID_RE = /^[A-Za-z0-9._:/-]{4,128}$/

export function isPylonAtLevel(value: unknown): value is PylonAtLevel {
  return typeof value === "string" && (PYLON_AT_LEVELS as ReadonlyArray<string>).includes(value)
}

export function isPylonPooledProductId(value: unknown): value is PylonPooledProductId {
  return (
    typeof value === "string" &&
    (PYLON_POOLED_PRODUCT_IDS as ReadonlyArray<string>).includes(value)
  )
}

export function isPylonSplitProductId(value: unknown): value is PylonPooledProductId {
  return (
    typeof value === "string" &&
    (PYLON_SPLIT_PRODUCT_IDS as ReadonlyArray<string>).includes(value)
  )
}

/** Computes exact integer tier-weighted Pylon XP (`open = 1.0x`, `hardened-os = 1.5x`, `measured-bare-metal = 2.25x`, `tee-gpu/tee-cloud = 3.0x`). */
export function computePylonTierMultipliedXp(baseXp: number, atLevel: PylonAtLevel): number {
  const safeBase = Math.max(0, Math.trunc(Number.isFinite(baseXp) ? baseXp : 0))
  const pct = PYLON_AT_LEVEL_MULTIPLIER_PCT[atLevel]
  return Math.min(SWARM_XP_MAX_AWARD_XP, Math.floor((safeBase * pct) / 100))
}

export function derivePylonServeUniquenessKey(receiptId: string, providerPubkey: string): string {
  return `pylon-serve:${receiptId}:provider:${providerPubkey}`
}

export function derivePylonSplitStageUniquenessKey(
  receiptId: string,
  stageIndex: number,
  providerPubkey: string
): string {
  return `pylon-split-stage:${receiptId}:stage:${stageIndex}:provider:${providerPubkey}`
}

export function derivePylonCheckUniquenessKey(verdictId: string, checkerPubkey: string): string {
  return `pylon-check:${verdictId}:checker:${checkerPubkey}`
}

export interface PylonReceiptEventBody {
  readonly v: 1
  readonly type: "pylon-receipt"
  readonly receipt_id: string
  readonly provider_pubkey: string
  readonly model: string
  readonly at_level: PylonAtLevel
  readonly product_id: PylonPooledProductId
  readonly stage_index: number
  readonly stage_count: number
  readonly tokens_total: number
  readonly base_xp: number
  readonly buyer_account_id?: string | undefined
  readonly buyer_spend_micros?: number | undefined
}

export interface PylonVerdictEventBody {
  readonly v: 1
  readonly type: "pylon-verdict"
  readonly verdict_id: string
  readonly receipt_id: string
  readonly provider_pubkey: string
  readonly verdict: PylonAuditVerdict
  readonly at_level: PylonAtLevel
  readonly ir7_commit_sha256: string
  readonly base_xp?: number | undefined
  readonly reason?: string | undefined
}

export interface PylonXpAwardBody {
  readonly v: 1
  readonly requires: ReadonlyArray<string>
  readonly type: "award"
  readonly xp_class: "pylon"
  readonly rule: PylonXpRule
  readonly key: string
  readonly receipt_id: string
  readonly verdict_id: string
  readonly at_level: PylonAtLevel
  readonly product_id?: PylonPooledProductId | undefined
  readonly accepted_at: number
  readonly evidence: ReadonlyArray<{
    readonly id: string
    readonly pubkey: string
    readonly kind: number
  }>
  readonly awardees: ReadonlyArray<{
    readonly role: "provider" | "split-stage" | "checker"
    readonly pubkey: string
    readonly xp: number
  }>
}

export function buildPylonReceiptEvent(
  buyerPrivateKeyHex: string,
  body: PylonReceiptEventBody,
  createdAtSec: number
): SignedNostrEvent {
  return signNostrEvent(
    {
      kind: PYLON_XP_KINDS.receipt,
      created_at: Math.trunc(createdAtSec),
      tags: [
        ["t", "oa:pylon:receipt:v1"],
        ["d", body.receipt_id],
        ["p", body.provider_pubkey],
        ["tier", body.at_level],
        ["product", body.product_id]
      ],
      content: JSON.stringify(body)
    },
    buyerPrivateKeyHex
  )
}

export function buildPylonVerdictEvent(
  checkerPrivateKeyHex: string,
  body: PylonVerdictEventBody,
  createdAtSec: number
): SignedNostrEvent {
  return signNostrEvent(
    {
      kind: PYLON_XP_KINDS.verdict,
      created_at: Math.trunc(createdAtSec),
      tags: [
        ["t", "oa:pylon:verdict:v1"],
        ["d", body.verdict_id],
        ["receipt", body.receipt_id],
        ["p", body.provider_pubkey],
        ["verdict", body.verdict]
      ],
      content: JSON.stringify(body)
    },
    checkerPrivateKeyHex
  )
}

export function buildPylonXpAwardEvent(
  refereePrivateKeyHex: string,
  body: PylonXpAwardBody,
  createdAtSec: number
): SignedNostrEvent {
  const tags: Array<Array<string>> = [
    ["t", "oa:xp:award:v1"],
    ["t", `oa:xp:rule:${body.rule}`],
    ["d", body.key],
    ["receipt", body.receipt_id],
    ...body.evidence.map((ev) => ["e", ev.id]),
    ...body.awardees.map((aw) => ["p", aw.pubkey])
  ]
  return signNostrEvent(
    {
      kind: PYLON_XP_KINDS.award,
      created_at: Math.trunc(createdAtSec),
      tags,
      content: JSON.stringify(body)
    },
    refereePrivateKeyHex
  )
}

/**
 * Verifies a buyer-signed `kind: 3201` inference completion receipt fail-closed.
 * Never accepts self-reported provider receipts (`event.pubkey === body.provider_pubkey`).
 */
export function parseAndVerifyPylonReceiptEvent(
  event: SignedNostrEvent
): { readonly ok: true; readonly body: PylonReceiptEventBody } | { readonly ok: false; readonly reason: string } {
  if (event.kind !== PYLON_XP_KINDS.receipt) {
    return { ok: false, reason: "wrong_kind" }
  }
  if (!verifyNostrEvent(event).ok) {
    return { ok: false, reason: "invalid_signature" }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(event.content)
  } catch {
    return { ok: false, reason: "invalid_json" }
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "invalid_body" }
  }
  const b = parsed as Record<string, unknown>
  if (b["v"] !== 1 || b["type"] !== "pylon-receipt") {
    return { ok: false, reason: "invalid_type" }
  }
  const receiptId = b["receipt_id"]
  const providerPubkey = b["provider_pubkey"]
  const model = b["model"]
  const atLevel = b["at_level"]
  const productId = b["product_id"]
  const stageIndex = b["stage_index"]
  const stageCount = b["stage_count"]
  const tokensTotal = b["tokens_total"]
  const baseXp = b["base_xp"]
  const buyerAccountId = b["buyer_account_id"]
  const buyerSpendMicros = b["buyer_spend_micros"]

  if (typeof receiptId !== "string" || !SAFE_ID_RE.test(receiptId)) {
    return { ok: false, reason: "invalid_receipt_id" }
  }
  if (typeof providerPubkey !== "string" || !HEX_64_RE.test(providerPubkey)) {
    return { ok: false, reason: "invalid_provider_pubkey" }
  }
  if (event.pubkey === providerPubkey) {
    return { ok: false, reason: "self_report_forbidden" }
  }
  if (typeof model !== "string" || model.trim().length === 0 || model.length > 128) {
    return { ok: false, reason: "invalid_model" }
  }
  if (!isPylonAtLevel(atLevel)) {
    return { ok: false, reason: "invalid_at_level" }
  }
  if (!isPylonPooledProductId(productId)) {
    return { ok: false, reason: "invalid_product_id" }
  }
  if (
    typeof stageIndex !== "number" ||
    !Number.isInteger(stageIndex) ||
    stageIndex < 0 ||
    typeof stageCount !== "number" ||
    !Number.isInteger(stageCount) ||
    stageCount < 1 ||
    stageIndex >= stageCount
  ) {
    return { ok: false, reason: "invalid_stage_bounds" }
  }
  if (typeof tokensTotal !== "number" || !Number.isInteger(tokensTotal) || tokensTotal <= 0) {
    return { ok: false, reason: "invalid_tokens_total" }
  }
  if (
    typeof baseXp !== "number" ||
    !Number.isInteger(baseXp) ||
    baseXp < 1 ||
    baseXp > SWARM_XP_MAX_AWARD_XP
  ) {
    return { ok: false, reason: "invalid_base_xp" }
  }
  if (
    buyerAccountId !== undefined &&
    (typeof buyerAccountId !== "string" || buyerAccountId.trim().length === 0)
  ) {
    return { ok: false, reason: "invalid_buyer_account_id" }
  }
  if (
    buyerSpendMicros !== undefined &&
    (typeof buyerSpendMicros !== "number" ||
      !Number.isInteger(buyerSpendMicros) ||
      buyerSpendMicros < 0)
  ) {
    return { ok: false, reason: "invalid_buyer_spend_micros" }
  }

  return {
    ok: true,
    body: {
      v: 1,
      type: "pylon-receipt",
      receipt_id: receiptId,
      provider_pubkey: providerPubkey,
      model: model.trim(),
      at_level: atLevel,
      product_id: productId,
      stage_index: stageIndex,
      stage_count: stageCount,
      tokens_total: tokensTotal,
      base_xp: baseXp,
      ...(buyerAccountId !== undefined ? { buyer_account_id: buyerAccountId } : {}),
      ...(buyerSpendMicros !== undefined ? { buyer_spend_micros: buyerSpendMicros } : {})
    }
  }
}

/**
 * Verifies an independent checker's `kind: 30211` IR7 audit verdict fail-closed.
 * Rejects self-checking (`event.pubkey === body.provider_pubkey`) and invalid signatures.
 */
export function parseAndVerifyPylonVerdictEvent(
  event: SignedNostrEvent
): { readonly ok: true; readonly body: PylonVerdictEventBody } | { readonly ok: false; readonly reason: string } {
  if (event.kind !== PYLON_XP_KINDS.verdict) {
    return { ok: false, reason: "wrong_kind" }
  }
  if (!verifyNostrEvent(event).ok) {
    return { ok: false, reason: "invalid_signature" }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(event.content)
  } catch {
    return { ok: false, reason: "invalid_json" }
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "invalid_body" }
  }
  const b = parsed as Record<string, unknown>
  if (b["v"] !== 1 || b["type"] !== "pylon-verdict") {
    return { ok: false, reason: "invalid_type" }
  }
  const verdictId = b["verdict_id"]
  const receiptId = b["receipt_id"]
  const providerPubkey = b["provider_pubkey"]
  const verdict = b["verdict"]
  const atLevel = b["at_level"]
  const ir7Commit = b["ir7_commit_sha256"]
  const baseXp = b["base_xp"]
  const reason = b["reason"]

  if (typeof verdictId !== "string" || !SAFE_ID_RE.test(verdictId)) {
    return { ok: false, reason: "invalid_verdict_id" }
  }
  if (typeof receiptId !== "string" || !SAFE_ID_RE.test(receiptId)) {
    return { ok: false, reason: "invalid_receipt_id" }
  }
  if (typeof providerPubkey !== "string" || !HEX_64_RE.test(providerPubkey)) {
    return { ok: false, reason: "invalid_provider_pubkey" }
  }
  if (event.pubkey === providerPubkey) {
    return { ok: false, reason: "self_check_forbidden" }
  }
  if (verdict !== "PA_VERDICT_PASS" && verdict !== "PA_VERDICT_STRIKE") {
    return { ok: false, reason: "invalid_verdict" }
  }
  if (!isPylonAtLevel(atLevel)) {
    return { ok: false, reason: "invalid_at_level" }
  }
  if (typeof ir7Commit !== "string" || !HEX_64_RE.test(ir7Commit)) {
    return { ok: false, reason: "invalid_ir7_commit_sha256" }
  }
  if (
    baseXp !== undefined &&
    (typeof baseXp !== "number" ||
      !Number.isInteger(baseXp) ||
      baseXp < 1 ||
      baseXp > SWARM_XP_MAX_AWARD_XP)
  ) {
    return { ok: false, reason: "invalid_base_xp" }
  }
  if (reason !== undefined && typeof reason !== "string") {
    return { ok: false, reason: "invalid_reason" }
  }

  return {
    ok: true,
    body: {
      v: 1,
      type: "pylon-verdict",
      verdict_id: verdictId,
      receipt_id: receiptId,
      provider_pubkey: providerPubkey,
      verdict,
      at_level: atLevel,
      ir7_commit_sha256: ir7Commit,
      ...(baseXp !== undefined ? { base_xp: baseXp } : {}),
      ...(reason !== undefined ? { reason } : {})
    }
  }
}
