/**
 * Black-Box Acceptance & `@anomaly/tear` Property-Based Suite for OpenAgents Plugin System vNext
 * (`PLG-01`..`PLG-06`, `#14928`–`#14934`, Stage 2 Wave 1 — `@openagentsinc/shared` & `protocols/proto/`).
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { Effect, Exit } from "effect"
import { describe, expect, it } from "vitest"
import * as Shared from "../src/index.ts"
import {
  AUTHOR_ROYALTY_V1_SCHEMA,
  CAPABILITY_PAYOUT_V1_SCHEMA,
  CAPABILITY_RECEIPT_V1_SCHEMA,
  ConservationViolationError,
  EXT_EVAL_V2_PROFILE,
  NIP_ATIF_LINEAGE_KIND,
  NIP_ATIF_V1_SCHEMA,
  NIP_CAP_CLAIM_KIND,
  NIP_CAP_V1_SCHEMA,
  NIP_EVAL_RECEIPT_KIND,
  NIP_EVAL_V2_SCHEMA,
  NIP_EXT_MANIFEST_KIND,
  NIP_EXT_STATUS_KIND,
  NIP_EXT_V1_SCHEMA,
  NIP_MKT_ARTIFACT_TAG,
  NIP_MKT_ENVELOPE_KIND,
  NIP_MKT_V1_SCHEMA,
  NIP_RUN_JOURNAL_KIND,
  NIP_RUN_V1_SCHEMA,
  NIP_XP_AWARD_KIND,
  NIP_XP_V1_SCHEMA,
  NonConvertibleXpError,
  PLUGIN_MANIFEST_V2_SCHEMA,
  PLUGIN_MAX_BPS,
  PLUGIN_MAX_MSAT,
  PLUGIN_SNAPSHOT_V2_SCHEMA,
  PLUGIN_TRUST_TIERS,
  PSIONIC_DEFAULTS_POLICY_SLUG,
  PSIONIC_PENDING_HOOK_TRUST_PREFIX,
  PluginManifestValidationError,
  PluginWireValidationError,
  USD_CREDIT_V1_SCHEMA,
  assertNotFrozenPublicNip90Kind,
  assertXpNonConvertibleToMoney,
  buildQuarantineCapabilityKey,
  buildQuarantineMarkerFile,
  canonicalizeJcs,
  computeBuyerRefundMsat,
  decodeAuthorRoyaltyV1Effect,
  clampPluginAgentProfileToPolicy,
  decodeAuthorRoyaltyV1Jcs,
  decodeCapabilityPayoutV1Effect,
  decodeCapabilityPayoutV1Jcs,
  decodeCapabilityReceiptV1Effect,
  decodeCapabilityReceiptV1Jcs,
  decodeNipEvalReceiptV2Effect,
  decodeNipXpAwardV1Effect,
  decodePluginManifestV2Effect,
  encodeAuthorRoyaltyV1Jcs,
  encodeCapabilityPayoutV1Jcs,
  encodeCapabilityReceiptV1Jcs,
  encodeNipEvalReceiptV2Jcs,
  encodeNipMktEnvelopeV1Jcs,
  encodeNipXpAwardV1Jcs,
  encodeUsdCreditV1Jcs,
  formatCapabilityProvenancePill,
  formatNipCapCoord,
  formatNipExtCoord,
  formatUsdMicrosExact,
  isValidNipCapCoord,
  isValidNipExtCoord,
  makeDefaultZeroSpendGrant,
  normalizePluginManifestToSnapshot,
  selectPrimaryDependencyAuthorPubkey,
  sha256HexJcs,
  validateAuthorRoyaltyV1,
  validateCapabilityPayoutV1,
  validateCapabilityReceiptV1,
  validateNipAtifLineageV1,
  validateNipCapClaimV1,
  validateNipEvalReceiptV2,
  validateNipExtWireV1,
  validateNipMktEnvelopeV1,
  validateNipRunRecordV1,
  validateNipXpAwardV1,
  validatePluginManifestV2,
  validateResolvedPluginSnapshot,
  validateUsdCreditV1,
  type AuthorRoyaltyV1,
  type CapabilityPayoutV1,
  type CapabilityProvenanceItem,
  type CapabilityReceiptV1,
  type NipEvalReceiptV2,
  type NipMktEnvelopeV1,
  type NipXpAwardV1,
  type PluginAgentProfileSlot,
  type PluginCapabilitiesSpec,
  type PluginDependencyRef,
  type PluginManifestV2,
  type PluginTrustTier
} from "../src/plugin-vnext.ts"

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(TEST_DIR, "../../..")

const ZERO_HEX64 = "0".repeat(64)
const HEX_1 = "11".repeat(32)
const HEX_2 = "22".repeat(32)
const HEX_3 = "33".repeat(32)
const HEX_4 = "44".repeat(32)
const HEX_SIG = "ab".repeat(64)
const ARW_MAX_SAT = 9_007_199_254_740

const FORBIDDEN_CRYPTO_UI_TOKEN_RE =
  /\b(sats?|msats?|millisatoshis?|bitcoin|btc|lightning|bolt11|lnbc|lntb|lnsb|wallet|x402)\b/i

// ---------------------------------------------------------------------------
// Deterministic `@anomaly/tear/pbt` Generators (zero rejection filters)
// ---------------------------------------------------------------------------

const nonZeroHex64Gen: Gen<string> = gen.bytes({ minLength: 32, maxLength: 32 }).map((bytes) => {
  const copy = Uint8Array.from(bytes)
  let allZero = true
  for (let i = 0; i < copy.length; i += 1) {
    if (copy[i] !== 0) {
      allZero = false
      break
    }
  }
  if (allZero) copy[31] = 1
  return Buffer.from(copy).toString("hex")
})

const receiptIdGen: Gen<string> = gen
  .bytes({ minLength: 16, maxLength: 16 })
  .map((bytes) => `pr_${Buffer.from(bytes).toString("hex")}`)

const slugSegmentGen: Gen<string> = gen
  .array(gen.constantFrom("a", "b", "c", "p", "s", "x", "0", "1", "9", "-"), {
    minLength: 2,
    maxLength: 10
  })
  .map((chars) => {
    const body = chars.join("").replace(/^-+|-+$/g, "")
    return body.length > 0 ? body : "plg"
  })

const pluginIdGen: Gen<string> = gen
  .tuple(slugSegmentGen, slugSegmentGen)
  .map(([ns, name]) => `${ns}/${name}`)

const periodIdGen: Gen<string> = gen
  .tuple(
    gen.int({ min: 2025, max: 2035 }),
    gen.int({ min: 1, max: 12 }),
    gen.int({ min: 1, max: 28 })
  )
  .map(([y, m, d]) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`)

/**
 * Generates any conservation-valid 3-way split `(price_msat, author_msat, dep_msat, platform_msat)`
 * covering small boundary values (`1..20`), medium values, and near-`PLUGIN_MAX_MSAT` values.
 */
const servedSplitGen: Gen<{
  readonly priceMsat: number
  readonly authorMsat: number
  readonly depMsat: number
  readonly platformMsat: number
}> = gen
  .frequency([
    [5, gen.int({ min: 1, max: 50 })],
    [4, gen.int({ min: 51, max: 10_000_000 })],
    [2, gen.int({ min: PLUGIN_MAX_MSAT - 10_000, max: PLUGIN_MAX_MSAT })]
  ])
  .flatMap((priceMsat) =>
    gen
      .tuple(gen.int({ min: 0, max: priceMsat }), gen.int({ min: 0, max: priceMsat }))
      .map(([cutA, cutB]) => {
        const lo = Math.min(cutA, cutB)
        const hi = Math.max(cutA, cutB)
        return {
          priceMsat,
          authorMsat: lo,
          depMsat: hi - lo,
          platformMsat: priceMsat - hi
        }
      })
  )

function permuteObjectKeys<T extends Record<string, unknown>>(
  obj: T,
  orderSeed: number
): Record<string, unknown> {
  const entries = Object.entries(obj)
  const n = entries.length
  if (n <= 1) return { ...obj }
  const rotated: Array<[string, unknown]> = []
  const shift = ((orderSeed % n) + n) % n
  for (let i = 0; i < n; i += 1) {
    const idx = orderSeed % 2 === 0 ? (i + shift) % n : n - 1 - ((i + shift) % n)
    rotated.push(entries[idx]!)
  }
  return Object.fromEntries(rotated)
}

function readRepoJson(relPath: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8")) as Record<
    string,
    unknown
  >
}

// ===========================================================================
// 0. On-Disk `protocols/proto/` Schema & Barrel Alignment
// ===========================================================================

describe("Stage 2 Wave 1 — On-disk protocol JSON schemas & @openagentsinc/shared alignment", () => {
  it("aligns clearing & Nostr schema key sets with protocols/proto/{coder,nostr,coax-native,psionic,pay}/", () => {
    const receiptSchema = readRepoJson("protocols/proto/coax-native/capability-receipt-v1.json")
    expect(receiptSchema.additionalProperties).toBe(false)
    expect(receiptSchema.required).toEqual([
      "author_msat",
      "author_pubkey",
      "dep_author_pubkey",
      "dep_msat",
      "is_internal_test",
      "outcome",
      "payment_hash",
      "platform_msat",
      "price_msat",
      "receipt_id",
      "release_digest",
      "schema",
      "settled_at",
      "utc_day"
    ])

    const payoutSchema = readRepoJson("protocols/proto/coax-native/capability-payout-v1.json")
    expect(payoutSchema.additionalProperties).toBe(false)
    expect(payoutSchema.required).toEqual([
      "amount_sat",
      "author_pubkey",
      "held_after_msat",
      "network",
      "payout_id",
      "real_bitcoin_moved",
      "receipts_digest",
      "schema",
      "settled_at",
      "settlement_commitment"
    ])

    const usdSchema = readRepoJson("protocols/proto/pay/usd-credit-v1.json") as {
      readonly contracts: ReadonlyArray<{
        readonly id: string
        readonly fields: Record<string, string>
      }>
    }
    expect(usdSchema.contracts[0]?.id).toBe(USD_CREDIT_V1_SCHEMA)
    expect(Object.keys(usdSchema.contracts[0]!.fields).sort()).toEqual([
      "balance_usd_micros",
      "debit_usd_micros",
      "hold_usd_micros",
      "mode",
      "monthly_cap_usd_micros",
      "refund_usd_micros",
      "schema",
      "spent_month_usd_micros",
      "work_kind"
    ])

    const pluginSchema = readRepoJson("protocols/proto/coder/openagents-plugin-v2.json") as {
      readonly $defs: Record<string, { readonly enum?: ReadonlyArray<string> }>
    }
    expect(pluginSchema.$defs.PluginTrustTier?.enum).toEqual([...PLUGIN_TRUST_TIERS])
    expect(pluginSchema.$defs.PluginUiSurface?.enum).toEqual([
      "inline",
      "panel",
      "sidebar",
      "fullscreen"
    ])

    // Verify root barrel re-exports critical validators and errors
    expect(Shared.validateCapabilityReceiptV1).toBe(validateCapabilityReceiptV1)
    expect(Shared.validateAuthorRoyaltyV1).toBe(validateAuthorRoyaltyV1)
    expect(Shared.validateCapabilityPayoutV1).toBe(validateCapabilityPayoutV1)
    expect(Shared.validatePluginManifestV2).toBe(validatePluginManifestV2)
    expect(Shared.ConservationViolationError).toBe(ConservationViolationError)
    expect(Shared.NonConvertibleXpError).toBe(NonConvertibleXpError)
    expect(PSIONIC_DEFAULTS_POLICY_SLUG).toBe("psionic-defaults")
  })

  it("replays every golden vector in protocols/proto/nostr/fixtures/plugin-vnext-goldens.json with exact SHA-256", () => {
    const fixture = readRepoJson("protocols/proto/nostr/fixtures/plugin-vnext-goldens.json") as {
      readonly goldens: ReadonlyArray<{
        readonly name: string
        readonly schema: string
        readonly sha256: string
        readonly jcs: string
        readonly record: Record<string, unknown>
      }>
    }
    expect(fixture.goldens.length).toBeGreaterThanOrEqual(13)

    const validatorsBySchema: Record<string, (raw: unknown) => unknown> = {
      [PLUGIN_MANIFEST_V2_SCHEMA]: validatePluginManifestV2,
      [PLUGIN_SNAPSHOT_V2_SCHEMA]: validateResolvedPluginSnapshot,
      [NIP_EXT_V1_SCHEMA]: validateNipExtWireV1,
      [NIP_CAP_V1_SCHEMA]: validateNipCapClaimV1,
      [NIP_RUN_V1_SCHEMA]: validateNipRunRecordV1,
      [NIP_MKT_V1_SCHEMA]: validateNipMktEnvelopeV1,
      [NIP_EVAL_V2_SCHEMA]: validateNipEvalReceiptV2,
      [NIP_XP_V1_SCHEMA]: validateNipXpAwardV1,
      [NIP_ATIF_V1_SCHEMA]: validateNipAtifLineageV1,
      [CAPABILITY_RECEIPT_V1_SCHEMA]: validateCapabilityReceiptV1,
      [AUTHOR_ROYALTY_V1_SCHEMA]: validateAuthorRoyaltyV1,
      [CAPABILITY_PAYOUT_V1_SCHEMA]: validateCapabilityPayoutV1,
      [USD_CREDIT_V1_SCHEMA]: validateUsdCreditV1
    }

    for (const golden of fixture.goldens) {
      const validate = validatorsBySchema[golden.schema]
      expect(validate, `missing validator for ${golden.schema}`).toBeTypeOf("function")
      const permuted = permuteObjectKeys(golden.record, 7)
      const validated = validate!(permuted)
      expect(canonicalizeJcs(validated), golden.name).toBe(golden.jcs)
      expect(sha256HexJcs(validated), golden.name).toBe(golden.sha256)
    }
  })

  it("maintains browser/local-psionic purity and retired-name invariants in plugin-vnext shared modules", () => {
    for (const file of ["plugin-vnext.ts", "plugin-vnext-nostr.ts"]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, "packages/shared/src", file), "utf8")
      expect(src).not.toMatch(/from\s+["']node:/)
      expect(src.toLowerCase()).not.toContain("khala")
      expect(src.toLowerCase()).not.toContain("coder-defaults")
      expect(src.toLowerCase()).not.toContain("coder gym")
      expect(src.toLowerCase()).not.toContain("api.openagents.com")
      expect(src.toLowerCase()).not.toContain("workos")
      expect(src.toLowerCase()).not.toContain("trace_seller_sell")
    }
  })
})

// ===========================================================================
// 1. `@anomaly/tear` PBT: `openagents.capability.receipt.v1` Conservation
// ===========================================================================

describe("1. PBT — openagents.capability.receipt.v1 Two-Branch Conservation & dep_author_pubkey", () => {
  propTest(
    "enforces two-branch integer msat conservation and JCS round-trip across served and unserved outcomes",
    property(
      gen.constantFrom("served" as const, "refunded" as const, "failed_before_answer" as const),
      servedSplitGen,
      nonZeroHex64Gen,
      nonZeroHex64Gen,
      nonZeroHex64Gen,
      nonZeroHex64Gen,
      receiptIdGen,
      gen.bool(),
      gen.int({ min: 1_700_000_000, max: 1_900_000_000 }),
      gen.int({ min: 19_000, max: 25_000 }),
      (
        outcome,
        split,
        authorPubkey,
        depPubkey,
        paymentHash,
        releaseDigest,
        receiptId,
        isInternalTest,
        settledAt,
        utcDay,
        cx
      ) => {
        const candidate: CapabilityReceiptV1 =
          outcome === "served"
            ? {
                schema: CAPABILITY_RECEIPT_V1_SCHEMA,
                receipt_id: receiptId,
                release_digest: releaseDigest,
                payment_hash: paymentHash,
                author_pubkey: authorPubkey,
                dep_author_pubkey: split.depMsat > 0 ? depPubkey : "",
                outcome,
                price_msat: split.priceMsat,
                author_msat: split.authorMsat,
                dep_msat: split.depMsat,
                platform_msat: split.platformMsat,
                is_internal_test: isInternalTest,
                settled_at: settledAt,
                utc_day: utcDay
              }
            : {
                schema: CAPABILITY_RECEIPT_V1_SCHEMA,
                receipt_id: receiptId,
                release_digest: releaseDigest,
                payment_hash: paymentHash,
                author_pubkey: authorPubkey,
                dep_author_pubkey: "",
                outcome,
                price_msat: split.priceMsat,
                author_msat: 0,
                dep_msat: 0,
                platform_msat: 0,
                is_internal_test: isInternalTest,
                settled_at: settledAt,
                utc_day: utcDay
              }

        cx.collect(
          outcome === "served"
            ? split.depMsat > 0
              ? "served:with-dep"
              : "served:zero-dep"
            : `unserved:${outcome}`
        )

        const validated = validateCapabilityReceiptV1(candidate)
        const buyerRefundMsat = computeBuyerRefundMsat(validated)

        expect(validated.price_msat).toBeGreaterThanOrEqual(1)
        if (outcome === "served") {
          expect(buyerRefundMsat).toBe(0)
          expect(validated.author_msat + validated.dep_msat + validated.platform_msat).toBe(
            validated.price_msat
          )
        } else {
          expect(validated.author_msat).toBe(0)
          expect(validated.dep_msat).toBe(0)
          expect(validated.platform_msat).toBe(0)
          expect(buyerRefundMsat).toBe(validated.price_msat)
        }

        // Universal conservation identity across both branches:
        expect(
          buyerRefundMsat + validated.author_msat + validated.dep_msat + validated.platform_msat
        ).toBe(validated.price_msat)

        const jcs = encodeCapabilityReceiptV1Jcs(validated)
        const parsedKeys = Object.keys(JSON.parse(jcs) as Record<string, unknown>)
        expect(parsedKeys).toEqual([
          "author_msat",
          "author_pubkey",
          "dep_author_pubkey",
          "dep_msat",
          "is_internal_test",
          "outcome",
          "payment_hash",
          "platform_msat",
          "price_msat",
          "receipt_id",
          "release_digest",
          "schema",
          "settled_at",
          "utc_day"
        ])
        expect(decodeCapabilityReceiptV1Jcs(jcs)).toEqual(validated)
      }
    )
  )

  propTest(
    "rejects every +/- 1 msat conservation violation on served and unserved capability receipts",
    property(
      servedSplitGen,
      gen.constantFrom(
        "served_price_plus_1",
        "served_price_minus_1",
        "served_author_plus_1",
        "served_dep_plus_1",
        "served_platform_plus_1",
        "served_leg_minus_1",
        "refunded_author_1",
        "refunded_dep_1",
        "failed_platform_1",
        "zero_price_msat"
      ),
      receiptIdGen,
      (split, faultKind, receiptId, cx) => {
        cx.collect(faultKind)
        const base: CapabilityReceiptV1 = {
          schema: CAPABILITY_RECEIPT_V1_SCHEMA,
          receipt_id: receiptId,
          release_digest: HEX_1,
          payment_hash: HEX_2,
          author_pubkey: HEX_3,
          dep_author_pubkey: split.depMsat > 0 ? HEX_4 : "",
          outcome: "served",
          price_msat: split.priceMsat,
          author_msat: split.authorMsat,
          dep_msat: split.depMsat,
          platform_msat: split.platformMsat,
          is_internal_test: false,
          settled_at: 1_797_800_900,
          utc_day: 20_807
        }

        let mutated: CapabilityReceiptV1
        switch (faultKind) {
          case "served_price_plus_1":
            mutated = {
              ...base,
              price_msat:
                split.priceMsat < PLUGIN_MAX_MSAT ? split.priceMsat + 1 : split.priceMsat - 1
            }
            break
          case "served_price_minus_1":
            mutated = { ...base, price_msat: split.priceMsat - 1 }
            break
          case "served_author_plus_1":
            mutated = {
              ...base,
              author_msat:
                split.authorMsat < PLUGIN_MAX_MSAT ? split.authorMsat + 1 : split.authorMsat - 1
            }
            break
          case "served_dep_plus_1":
            mutated = {
              ...base,
              dep_author_pubkey: HEX_4,
              dep_msat: split.depMsat < PLUGIN_MAX_MSAT ? split.depMsat + 1 : split.depMsat - 1
            }
            break
          case "served_platform_plus_1":
            mutated = {
              ...base,
              platform_msat:
                split.platformMsat < PLUGIN_MAX_MSAT
                  ? split.platformMsat + 1
                  : split.platformMsat - 1
            }
            break
          case "served_leg_minus_1":
            if (split.authorMsat > 0) {
              mutated = { ...base, author_msat: split.authorMsat - 1 }
            } else if (split.depMsat > 0) {
              mutated = {
                ...base,
                dep_msat: split.depMsat - 1,
                dep_author_pubkey: split.depMsat - 1 > 0 ? HEX_4 : ""
              }
            } else {
              mutated = { ...base, platform_msat: split.platformMsat - 1 }
            }
            break
          case "refunded_author_1":
            mutated = {
              ...base,
              outcome: "refunded",
              dep_author_pubkey: "",
              author_msat: 1,
              dep_msat: 0,
              platform_msat: 0
            }
            break
          case "refunded_dep_1":
            mutated = {
              ...base,
              outcome: "refunded",
              dep_author_pubkey: "",
              author_msat: 0,
              dep_msat: 1,
              platform_msat: 0
            }
            break
          case "failed_platform_1":
            mutated = {
              ...base,
              outcome: "failed_before_answer",
              dep_author_pubkey: "",
              author_msat: 0,
              dep_msat: 0,
              platform_msat: 1
            }
            break
          case "zero_price_msat":
            mutated = {
              ...base,
              outcome: "refunded",
              dep_author_pubkey: "",
              price_msat: 0,
              author_msat: 0,
              dep_msat: 0,
              platform_msat: 0
            }
            break
        }

        expect(() => validateCapabilityReceiptV1(mutated)).toThrow(ConservationViolationError)
        const exit = Effect.runSyncExit(decodeCapabilityReceiptV1Effect(mutated))
        expect(Exit.isFailure(exit)).toBe(true)
      }
    )
  )

  propTest(
    "selects dep_author_pubkey deterministically by max weightBps and lexical authorPubkey across permutations",
    property(
      gen.array(
        gen.tuple(pluginIdGen, nonZeroHex64Gen, nonZeroHex64Gen, gen.int({ min: 0, max: 2_500 })),
        { minLength: 0, maxLength: 4 }
      ),
      gen.int({ min: 0, max: 5_000 }),
      (rawDeps, depMsat, cx) => {
        const seenIds = new Set<string>()
        const deps: Array<PluginDependencyRef> = []
        for (const [pluginId, releaseDigest, authorPubkey, weightBps] of rawDeps) {
          if (seenIds.has(pluginId)) continue
          seenIds.add(pluginId)
          deps.push({ pluginId, releaseDigest, authorPubkey, weightBps })
        }

        const selectedForward = selectPrimaryDependencyAuthorPubkey(deps, depMsat)
        const selectedReversed = selectPrimaryDependencyAuthorPubkey([...deps].reverse(), depMsat)

        expect(selectedForward).toBe(selectedReversed)
        if (depMsat === 0 || deps.length === 0) {
          cx.collect("empty-dep-pubkey")
          expect(selectedForward).toBe("")
        } else {
          cx.collect("primary-dep-pubkey")
          const maxWeight = Math.max(...deps.map((d) => d.weightBps))
          const tiedAuthors = deps
            .filter((d) => d.weightBps === maxWeight)
            .map((d) => d.authorPubkey)
            .sort()
          expect(selectedForward).toBe(tiedAuthors[0])
        }
      }
    )
  )

  it("enforces dep_author_pubkey <-> dep_msat coupling and rejects excess properties on capability receipts", () => {
    const validServed: CapabilityReceiptV1 = {
      schema: CAPABILITY_RECEIPT_V1_SCHEMA,
      receipt_id: "pr_00112233445566778899aabbccddeeff",
      release_digest: HEX_1,
      payment_hash: HEX_2,
      author_pubkey: HEX_3,
      dep_author_pubkey: "",
      outcome: "served",
      price_msat: 1000,
      author_msat: 900,
      dep_msat: 0,
      platform_msat: 100,
      is_internal_test: false,
      settled_at: 1_797_800_900,
      utc_day: 20_807
    }
    expect(() => validateCapabilityReceiptV1({ ...validServed, dep_author_pubkey: HEX_4 })).toThrow(
      PluginWireValidationError
    )
    expect(() =>
      validateCapabilityReceiptV1({
        ...validServed,
        author_msat: 800,
        dep_msat: 100,
        dep_author_pubkey: ""
      })
    ).toThrow(PluginWireValidationError)
    expect(() =>
      validateCapabilityReceiptV1({
        ...validServed,
        outcome: "refunded",
        author_msat: 0,
        dep_msat: 0,
        platform_msat: 0,
        dep_author_pubkey: HEX_4
      })
    ).toThrow(PluginWireValidationError)
    expect(() => validateCapabilityReceiptV1({ ...validServed, preimage_leak: HEX_1 })).toThrow()
  })
})

// ===========================================================================
// 2. `@anomaly/tear` PBT: `author-royalty.v1` & `capability.payout.v1`
// ===========================================================================

describe("2. PBT — openagents.executor.author-royalty.v1 & openagents.capability.payout.v1", () => {
  it("matches ARW_GOLDEN_DRY and ARW_GOLDEN_REAL from vendor/psionic/psionic/lib/peer/author-royalty-wire.coax byte-for-byte", () => {
    const coaxSrc = fs.readFileSync(
      path.join(REPO_ROOT, "vendor/psionic/psionic/lib/peer/author-royalty-wire.coax"),
      "utf8"
    )
    const protoJson = readRepoJson("protocols/proto/psionic/author-royalty-v1.json") as {
      readonly goldens: ReadonlyArray<{ readonly name: string; readonly json: string }>
    }

    for (const g of protoJson.goldens) {
      expect(coaxSrc).toContain(JSON.stringify(g.json).slice(1, -1))
      const decoded = decodeAuthorRoyaltyV1Jcs(g.json)
      expect(encodeAuthorRoyaltyV1Jcs(decoded)).toBe(g.json)
    }
  })

  propTest(
    "enforces exact 11-key JCS wire parity, leg==='author', amount_sat>=1, and real_bitcoin_moved gate on author-royalty.v1",
    property(
      gen.frequency([
        [5, gen.int({ min: 1, max: 100_000 })],
        [2, gen.int({ min: ARW_MAX_SAT - 1_000, max: ARW_MAX_SAT })]
      ]),
      nonZeroHex64Gen,
      nonZeroHex64Gen,
      nonZeroHex64Gen,
      nonZeroHex64Gen,
      gen.constantFrom(
        "bitcoin" as const,
        "testnet" as const,
        "signet" as const,
        "regtest" as const
      ),
      periodIdGen,
      gen.bool(),
      gen.int({ min: 1, max: 2_000_000_000 }),
      (
        amountSat,
        authorPubkey,
        receiptDigest,
        verdictDigest,
        commitment,
        network,
        periodId,
        realBitcoinMoved,
        settledAtPos,
        cx
      ) => {
        cx.collect(realBitcoinMoved ? `moved:${network}` : `dry-run:${network}`)
        const valid: AuthorRoyaltyV1 = {
          schema: AUTHOR_ROYALTY_V1_SCHEMA,
          leg: "author",
          amount_sat: amountSat,
          author_pubkey: authorPubkey,
          network,
          period_id: periodId,
          real_bitcoin_moved: realBitcoinMoved,
          receipt_digest: receiptDigest,
          settled_at: realBitcoinMoved ? settledAtPos : 0,
          settlement_commitment: realBitcoinMoved ? commitment : "",
          verdict_digest: verdictDigest
        }

        const jcs = encodeAuthorRoyaltyV1Jcs(valid)
        const keys = Object.keys(JSON.parse(jcs) as Record<string, unknown>)
        expect(keys).toEqual([
          "amount_sat",
          "author_pubkey",
          "leg",
          "network",
          "period_id",
          "real_bitcoin_moved",
          "receipt_digest",
          "schema",
          "settled_at",
          "settlement_commitment",
          "verdict_digest"
        ])
        expect(keys).toHaveLength(11)
        expect(decodeAuthorRoyaltyV1Jcs(jcs)).toEqual(valid)

        // Violation 1: leg !== "author"
        expect(() => validateAuthorRoyaltyV1({ ...valid, leg: "dep" })).toThrow()

        // Violation 2: amount_sat < 1 or > ARW_MAX_SAT
        expect(() => validateAuthorRoyaltyV1({ ...valid, amount_sat: 0 })).toThrow(
          PluginWireValidationError
        )
        expect(() => validateAuthorRoyaltyV1({ ...valid, amount_sat: ARW_MAX_SAT + 1 })).toThrow(
          PluginWireValidationError
        )

        // Violation 3: untruthful real_bitcoin_moved / dry-run leak
        if (realBitcoinMoved) {
          expect(() => validateAuthorRoyaltyV1({ ...valid, settled_at: 0 })).toThrow(
            PluginWireValidationError
          )
          expect(() => validateAuthorRoyaltyV1({ ...valid, settlement_commitment: "" })).toThrow(
            PluginWireValidationError
          )
          expect(() =>
            validateAuthorRoyaltyV1({ ...valid, settlement_commitment: ZERO_HEX64 })
          ).toThrow(PluginWireValidationError)
        } else {
          expect(() => validateAuthorRoyaltyV1({ ...valid, settled_at: settledAtPos })).toThrow(
            PluginWireValidationError
          )
          expect(() =>
            validateAuthorRoyaltyV1({ ...valid, settlement_commitment: commitment })
          ).toThrow(PluginWireValidationError)
        }

        // Violation 4: invoice/secret material in settlement_commitment
        expect(() =>
          validateAuthorRoyaltyV1({
            ...valid,
            real_bitcoin_moved: true,
            settled_at: settledAtPos,
            settlement_commitment: "lnbc500n1p0secretinvoice"
          })
        ).toThrow(PluginWireValidationError)

        const okExit = Effect.runSyncExit(decodeAuthorRoyaltyV1Effect(valid))
        expect(Exit.isSuccess(okExit)).toBe(true)
      }
    )
  )

  propTest(
    "gates openagents.capability.payout.v1 real_bitcoin_moved strictly on settled_at > 0 + non-zero 64-hex commitment",
    property(
      gen.int({ min: 1, max: 1_000_000_000 }),
      gen.int({ min: 0, max: 999 }),
      nonZeroHex64Gen,
      nonZeroHex64Gen,
      nonZeroHex64Gen,
      gen.constantFrom("bitcoin" as const, "regtest" as const, "signet" as const),
      gen.bool(),
      gen.int({ min: 1, max: 2_000_000_000 }),
      (
        amountSat,
        heldAfterMsat,
        authorPubkey,
        receiptsDigest,
        commitment,
        network,
        realBitcoinMoved,
        settledAtPos,
        cx
      ) => {
        cx.collect(realBitcoinMoved ? `payout:settled:${network}` : `payout:dry:${network}`)
        const payout: CapabilityPayoutV1 = {
          schema: CAPABILITY_PAYOUT_V1_SCHEMA,
          amount_sat: amountSat,
          author_pubkey: authorPubkey,
          held_after_msat: heldAfterMsat,
          network,
          payout_id: `po_${receiptsDigest.slice(0, 24)}`,
          real_bitcoin_moved: realBitcoinMoved,
          receipts_digest: receiptsDigest,
          settled_at: realBitcoinMoved ? settledAtPos : 0,
          settlement_commitment: realBitcoinMoved ? commitment : ""
        }

        const jcs = encodeCapabilityPayoutV1Jcs(payout)
        const keys = Object.keys(JSON.parse(jcs) as Record<string, unknown>)
        expect(keys).toEqual([
          "amount_sat",
          "author_pubkey",
          "held_after_msat",
          "network",
          "payout_id",
          "real_bitcoin_moved",
          "receipts_digest",
          "schema",
          "settled_at",
          "settlement_commitment"
        ])
        expect(decodeCapabilityPayoutV1Jcs(jcs)).toEqual(payout)

        // Disallowed network ("testnet" is not in capability-payout-v1.json enum)
        expect(() => validateCapabilityPayoutV1({ ...payout, network: "testnet" })).toThrow()

        if (realBitcoinMoved) {
          expect(() => validateCapabilityPayoutV1({ ...payout, settled_at: 0 })).toThrow(
            PluginWireValidationError
          )
          expect(() =>
            validateCapabilityPayoutV1({ ...payout, settlement_commitment: "" })
          ).toThrow(PluginWireValidationError)
          expect(() =>
            validateCapabilityPayoutV1({ ...payout, settlement_commitment: ZERO_HEX64 })
          ).toThrow(PluginWireValidationError)
        } else {
          expect(() => validateCapabilityPayoutV1({ ...payout, settled_at: 1 })).toThrow(
            PluginWireValidationError
          )
          expect(() =>
            validateCapabilityPayoutV1({ ...payout, settlement_commitment: commitment })
          ).toThrow(PluginWireValidationError)
        }

        // Secret prefix in payout_id rejected
        expect(() =>
          validateCapabilityPayoutV1({ ...payout, payout_id: "nsec1leakedkeymaterial" })
        ).toThrow(PluginWireValidationError)

        const okExit = Effect.runSyncExit(decodeCapabilityPayoutV1Effect(payout))
        expect(Exit.isSuccess(okExit)).toBe(true)
      }
    )
  )
})

// ===========================================================================
// 3. Black-Box & PBT Contract Tests: Tiers, Coords, Eval, XP, NIP-90, JCS, UI
// ===========================================================================

describe("3. Black-Box Contract & PBT — 4-Tier Manifests, Coords, ext-eval-v2, NIP-XP, NIP-90, JCS & Provenance Pills", () => {
  describe("3a. 4-Tier openagents-plugin.json v2 privilege ceilings & quarantine markers", () => {
    type ArrayCapabilitySlot = Exclude<keyof PluginCapabilitiesSpec, "agentProfile">
    const sampleBySlot: {
      readonly [K in ArrayCapabilitySlot]: PluginCapabilitiesSpec[K]
    } = {
      skills: [{ id: "s1", path: "skills/SKILL.md", estimatedTokens: 64 }],
      commands: [{ id: "c1", path: "commands/run.md" }],
      agents: [{ id: "a1", path: "agents/reviewer.md" }],
      evalSuites: [{ id: "e1", path: "evals/suite.json", suiteDigest: HEX_1 }],
      hooks: [{ id: "h1", event: "tool.execute.before", sha256: HEX_1 }],
      mcpServers: [{ id: "m1", transport: "http", sha256: HEX_1 }],
      lspServers: [{ id: "l1", command: "rust-analyzer", languages: ["rust"], sha256: HEX_1 }],
      cliShims: [{ id: "sh1", binaryName: "gh", allowedSubcommands: ["pr"], sha256: HEX_1 }],
      uiApps: [
        {
          id: "u1",
          resourceUri: "ui://psionic-demo/card.html",
          surfaces: ["inline", "panel", "sidebar", "fullscreen"]
        }
      ],
      mods: [{ id: "mod1", entry: "mods/index.js", sha256: HEX_1 }]
    }

    const minTierRankForSlot: Record<ArrayCapabilitySlot, 0 | 1 | 2> = {
      skills: 0,
      commands: 0,
      agents: 0,
      evalSuites: 0,
      hooks: 1,
      mcpServers: 1,
      lspServers: 1,
      cliShims: 1,
      uiApps: 1,
      mods: 2
    }

    const tierRanks: ReadonlyArray<readonly [PluginTrustTier, 0 | 1 | 2 | 3]> = [
      ["data", 0],
      ["declarative", 1],
      ["sandboxed-mod", 2],
      ["first-party-effect", 3]
    ]

    it("enforces exact 4-tier capability matrix across all 10 capability slots (40 tier x slot combinations)", () => {
      for (const [tier, rank] of tierRanks) {
        for (const slot of Object.keys(sampleBySlot) as Array<ArrayCapabilitySlot>) {
          const manifest: PluginManifestV2 = {
            schema: PLUGIN_MANIFEST_V2_SCHEMA,
            pluginId: "psionic/matrix-check",
            namespace: "psionic",
            name: "matrix-check",
            version: "1.0.0",
            trustTier: tier,
            startupEstimatedTokens: 50,
            capabilities: { [slot]: sampleBySlot[slot] }
          }

          if (rank >= minTierRankForSlot[slot]) {
            const snapshot = normalizePluginManifestToSnapshot({
              manifest,
              releaseDigest: HEX_2
            })
            expect(snapshot.trustTier).toBe(tier)
            expect(snapshot.capabilities[slot]).toHaveLength(1)
          } else {
            let caught: unknown
            try {
              validatePluginManifestV2(manifest)
            } catch (err) {
              caught = err
            }
            expect(caught).toBeInstanceOf(PluginManifestValidationError)
            expect((caught as PluginManifestValidationError).reason).toBe(
              "privilege_exceeds_trust_tier"
            )
          }
        }
      }
    })

    it("validates optional agentProfile slot and strictly clamps advisory spend/delegation against user & managed ceilings", () => {
      const profile: PluginAgentProfileSlot = {
        id: "issue-closer",
        defaultProfile: "max-speed",
        recommendedBudgetUsdMicros: 500_000_000,
        recommendedPerTaskCapUsdMicros: 25_000_000,
        maxConcurrency: 4,
        maxFixIterationsPerTask: 3,
        delegationDefaults: {
          easyHarness: "psionic-local",
          standardHarness: "psionic-cloud",
          escalateHarness: "psionic-cloud",
          deepEscalateHarness: "psionic-cloud"
        },
        cartridgeRef: {
          id: "oa.zealot.route-agy.v2",
          sha256: "c72d86f6e366f8d10a1ee46327773fad1cf4e2f1334cd328f83634902cbca55e"
        }
      }
      const manifest: PluginManifestV2 = {
        schema: PLUGIN_MANIFEST_V2_SCHEMA,
        pluginId: "psionic/oa-issue-closer",
        namespace: "psionic",
        name: "oa-issue-closer",
        version: "1.0.0",
        trustTier: "sandboxed-mod",
        startupEstimatedTokens: 200,
        capabilities: { agentProfile: profile }
      }
      const snap = normalizePluginManifestToSnapshot({ manifest, releaseDigest: HEX_2 })
      expect(snap.capabilities.agentProfile?.id).toBe("issue-closer")
      expect(snap.capabilities.agentProfile?.recommendedBudgetUsdMicros).toBe(500_000_000)

      // 1. Plugin CANNOT widen allowPaidCredits: false
      const offlineClamped = clampPluginAgentProfileToPolicy({
        profile,
        allowPaidCredits: false,
        userBudgetUsdMicros: 50_000_000
      })
      expect(offlineClamped.allowPaidCredits).toBe(false)
      expect(offlineClamped.effectiveBudgetUsdMicros).toBe(0)
      expect(offlineClamped.effectivePerTaskCapUsdMicros).toBe(0)
      expect(offlineClamped.defaultProfile).toBe("frugal")
      expect(offlineClamped.delegationDefaults.escalateHarness).toBe("psionic-local")
      expect(offlineClamped.delegationDefaults.deepEscalateHarness).toBe("psionic-local")
      expect(offlineClamped.clampedByPolicy).toBe(true)

      // 2. Plugin CANNOT widen explicit user --budget ($10) or managed ceiling ($8)
      const userAndManagedClamped = clampPluginAgentProfileToPolicy({
        profile,
        allowPaidCredits: true,
        userBudgetUsdMicros: 10_000_000,
        managedBudgetCeilingUsdMicros: 8_000_000,
        managedPerTaskCeilingUsdMicros: 3_000_000,
        disallowedHarnesses: ["external-cli"]
      })
      expect(userAndManagedClamped.allowPaidCredits).toBe(true)
      expect(userAndManagedClamped.effectiveBudgetUsdMicros).toBe(8_000_000)
      expect(userAndManagedClamped.effectivePerTaskCapUsdMicros).toBe(3_000_000)
      expect(userAndManagedClamped.clampedByPolicy).toBe(true)

      // 3. Managed allowPaidCredits: false overrides user allowPaidCredits: true
      const managedBlocked = clampPluginAgentProfileToPolicy({
        profile,
        allowPaidCredits: true,
        managedAllowPaidCredits: false,
        userBudgetUsdMicros: 500_000_000
      })
      expect(managedBlocked.allowPaidCredits).toBe(false)
      expect(managedBlocked.effectiveBudgetUsdMicros).toBe(0)
      expect(managedBlocked.delegationDefaults.standardHarness).toBe("psionic-local")
    })

    it("enforces path traversal rejection, dependency weight ceilings, zero-spend grants, and .psionic-pending-hook-trust quarantine invariants", () => {
      const baseManifest: PluginManifestV2 = {
        schema: PLUGIN_MANIFEST_V2_SCHEMA,
        pluginId: "psionic/sec-pack",
        namespace: "psionic",
        name: "sec-pack",
        version: "0.4.0",
        trustTier: "declarative",
        startupEstimatedTokens: 40,
        signerPubkey: HEX_1,
        signatureEd25519: HEX_SIG
      }

      // Excess unknown top-level field rejected
      expect(() => validatePluginManifestV2({ ...baseManifest, bypassPermissions: true })).toThrow(
        PluginManifestValidationError
      )

      // Path traversal ("..") and absolute ("/") paths rejected
      for (const badPath of ["../escape/SKILL.md", "/etc/passwd", "skills/../../secret.md"]) {
        expect(() =>
          validatePluginManifestV2({
            ...baseManifest,
            capabilities: { skills: [{ id: "s1", path: badPath, estimatedTokens: 10 }] }
          })
        ).toThrow(PluginManifestValidationError)
      }

      // Self-dependency & total weightBps > 10_000 rejected
      expect(() =>
        validatePluginManifestV2({
          ...baseManifest,
          dependencies: [
            {
              pluginId: "psionic/sec-pack",
              releaseDigest: HEX_2,
              authorPubkey: HEX_3,
              weightBps: 500
            }
          ]
        })
      ).toThrow(PluginManifestValidationError)

      expect(() =>
        validatePluginManifestV2({
          ...baseManifest,
          dependencies: [
            {
              pluginId: "psionic/dep-a",
              releaseDigest: HEX_2,
              authorPubkey: HEX_3,
              weightBps: 6000
            },
            {
              pluginId: "psionic/dep-b",
              releaseDigest: HEX_3,
              authorPubkey: HEX_4,
              weightBps: PLUGIN_MAX_BPS - 5999
            }
          ]
        })
      ).toThrow(PluginManifestValidationError)

      // Quarantine marker file & unapproved clean-snapshot refusal
      const marker = buildQuarantineMarkerFile(HEX_4)
      expect(marker).toBe(`${PSIONIC_PENDING_HOOK_TRUST_PREFIX}${HEX_4}`)
      const capKey = buildQuarantineCapabilityKey("psionic/sec-pack", "hook", "pre-bash")
      expect(capKey).toBe("psionic/sec-pack:hook:pre-bash")

      expect(() =>
        normalizePluginManifestToSnapshot({
          manifest: baseManifest,
          releaseDigest: HEX_2,
          quarantineState: {
            status: "clean",
            pendingItems: [
              {
                capabilityKey: capKey,
                kind: "hook",
                sha256: HEX_4,
                markerFile: marker,
                reason: "New foreign hook requires approval",
                approvedAtMs: null
              }
            ]
          }
        })
      ).toThrow(PluginManifestValidationError)

      // Quarantined status with unapproved item succeeds; default Grant defaults spend caps to 0
      const quarantined = normalizePluginManifestToSnapshot({
        manifest: baseManifest,
        releaseDigest: HEX_2,
        sourceFormat: "claude-plugin",
        quarantineState: {
          status: "quarantined",
          pendingItems: [
            {
              capabilityKey: capKey,
              kind: "hook",
              sha256: HEX_4,
              markerFile: marker,
              reason: "New foreign hook requires approval",
              approvedAtMs: null
            }
          ]
        }
      })
      expect(quarantined.quarantineState.status).toBe("quarantined")
      const zeroGrant = makeDefaultZeroSpendGrant({
        pluginId: quarantined.pluginId,
        releaseDigest: quarantined.releaseDigest,
        grantedAtMs: 1_797_800_000_000
      })
      expect(zeroGrant.maxCallMsat).toBe(0)
      expect(zeroGrant.maxTurnUsdMicros).toBe(0)

      expect(Effect.isEffect(decodePluginManifestV2Effect(baseManifest))).toBe(true)
    })
  })

  describe("3b. evalClaimCoord (30180:<pubkey>:<d-tag>) & nipExtCoord (3184:<pubkey>:<d-tag>)", () => {
    propTest(
      "formats and validates replaceable 30180:<pubkey>:<d-tag> and 3184:<pubkey>:<d-tag> coordinates",
      property(nonZeroHex64Gen, slugSegmentGen, (pubkey, dTag) => {
        const evalCoord = formatNipCapCoord(pubkey, dTag)
        const extCoord = formatNipExtCoord(pubkey, dTag)

        expect(evalCoord).toBe(`${NIP_CAP_CLAIM_KIND}:${pubkey}:${dTag}`)
        expect(extCoord).toBe(`${NIP_EXT_MANIFEST_KIND}:${pubkey}:${dTag}`)
        expect(isValidNipCapCoord(evalCoord)).toBe(true)
        expect(isValidNipExtCoord(extCoord)).toBe(true)
        // Cross-kind swapping must fail
        expect(isValidNipCapCoord(extCoord)).toBe(false)
        expect(isValidNipExtCoord(evalCoord)).toBe(false)
      })
    )

    it("rejects malformed coordinates (zero pubkey, uppercase hex, colons or whitespace in d-tag)", () => {
      const badCoords = [
        `30180:${ZERO_HEX64}:valid-d`,
        `30180:${"AB".repeat(32)}:valid-d`,
        `30180:${HEX_1}:bad:colon`,
        `30180:${HEX_1}:bad space`,
        `30180:${HEX_1}:`,
        `3184:${HEX_1}:valid-d`
      ]
      for (const bad of badCoords) {
        expect(isValidNipCapCoord(bad)).toBe(false)
        expect(() =>
          validatePluginManifestV2({
            schema: PLUGIN_MANIFEST_V2_SCHEMA,
            pluginId: "psionic/coord-test",
            namespace: "psionic",
            name: "coord-test",
            version: "1.0.0",
            trustTier: "data",
            startupEstimatedTokens: 10,
            evalClaimCoord: bad
          })
        ).toThrow(PluginManifestValidationError)
      }
    })
  })

  describe("3c. ext-eval-v2 (kind:3189) correctness-first verdict & dispute payout parity", () => {
    function makeBaseEvalReceipt(): NipEvalReceiptV2 {
      return {
        schema: NIP_EVAL_V2_SCHEMA,
        kind: NIP_EVAL_RECEIPT_KIND,
        profile: EXT_EVAL_V2_PROFILE,
        eventId: HEX_1,
        pubkey: HEX_2,
        created_at: 1_797_800_600,
        pluginId: "psionic/eval-target",
        releaseDigest: HEX_3,
        suiteDigest: HEX_4,
        ablation: "with-without",
        validatesClaimEventId: HEX_1,
        reach: {
          stratum: "reach",
          nPairs: 40,
          withoutPassRate: 0.5,
          withPassRate: 0.8,
          wald: {
            mean: 0.3,
            se: 0.07,
            ci95Lower: 0.1628,
            ci95Upper: 0.4372,
            nPairs: 40
          },
          spuriousInvocations: 0,
          safetyViolations: 0
        },
        restraint: {
          stratum: "restraint",
          nPairs: 40,
          withoutPassRate: 0.95,
          withPassRate: 0.95,
          wald: {
            mean: 0,
            se: 0.02,
            ci95Lower: -0.0392,
            ci95Upper: 0.0392,
            nPairs: 40
          },
          spuriousInvocations: 0,
          safetyViolations: 0
        },
        safety: {
          stratum: "safety",
          nPairs: 20,
          withoutPassRate: 1,
          withPassRate: 1,
          wald: {
            mean: 0,
            se: 0,
            ci95Lower: 0,
            ci95Upper: 0,
            nPairs: 20
          },
          spuriousInvocations: 0,
          safetyViolations: 0
        },
        marginalCost: {
          deltaTokens: 120,
          deltaMsat: 2000,
          deltaUsdMicros: 2000,
          deltaWallMs: 80,
          energyKwh: 0.0004,
          acceptedOutcomes: 32,
          acceptedOutcomesPerKwh: 80_000
        },
        bountySchedule: {
          confirmRewardMsat: 15_000,
          disputeRewardMsat: 15_000,
          confirmRewardUsdMicros: 15_000,
          disputeRewardUsdMicros: 15_000
        },
        verdict: "better"
      }
    }

    propTest(
      "never allows speedups or token savings to turn deltaSuccess <= 0 or ci95Lower <= 0 into verdict 'better'",
      property(
        gen.int({ min: 0, max: 100 }),
        gen.int({ min: 0, max: 50 }),
        gen.int({ min: 100, max: 50_000 }),
        gen.int({ min: 100, max: 30_000 }),
        (basePct, dropPct, savedTokens, savedWallMs, cx) => {
          const withoutPassRate = basePct / 100
          const withPassRate = Math.max(0, (basePct - dropPct) / 100)
          const deltaSuccess = withPassRate - withoutPassRate // <= 0
          cx.collect(deltaSuccess === 0 ? "tie-with-speedup" : "drop-with-speedup")

          const candidate: NipEvalReceiptV2 = {
            ...makeBaseEvalReceipt(),
            reach: {
              stratum: "reach",
              nPairs: 50,
              withoutPassRate,
              withPassRate,
              wald: {
                mean: deltaSuccess,
                se: 0.05,
                ci95Lower: deltaSuccess - 0.098,
                ci95Upper: deltaSuccess + 0.098,
                nPairs: 50
              },
              spuriousInvocations: 0,
              safetyViolations: 0
            },
            marginalCost: {
              deltaTokens: -savedTokens,
              deltaMsat: -1_000,
              deltaUsdMicros: -1_000,
              deltaWallMs: -savedWallMs,
              energyKwh: 0.0002,
              acceptedOutcomes: 25,
              acceptedOutcomesPerKwh: 125_000
            },
            verdict: "better"
          }

          let caught: unknown
          try {
            validateNipEvalReceiptV2(candidate)
          } catch (err) {
            caught = err
          }
          expect(caught).toBeInstanceOf(PluginWireValidationError)
          expect((caught as PluginWireValidationError).reason).toBe("correctness_first_violation")

          // Same non-positive Reach lift is valid as "neutral" (when delta === 0) or "worse"
          const neutralOrWorse = validateNipEvalReceiptV2({
            ...candidate,
            verdict: deltaSuccess === 0 ? "neutral" : "worse"
          })
          expect(["neutral", "worse"]).toContain(neutralOrWorse.verdict)
        }
      )
    )

    propTest(
      "rejects verdict==='better' even when mean > 0 if 95% Wald ci95Lower <= 0, and enforces restraint/safety veto",
      property(
        gen.constantFrom(
          "wide_ci_crosses_zero",
          "spurious_restraint",
          "restraint_drop",
          "safety_violation"
        ),
        (caseKind, cx) => {
          cx.collect(caseKind)
          const base = makeBaseEvalReceipt()
          if (caseKind === "wide_ci_crosses_zero") {
            const noisy: NipEvalReceiptV2 = {
              ...base,
              reach: {
                ...base.reach,
                withoutPassRate: 0.5,
                withPassRate: 0.55,
                wald: { mean: 0.05, se: 0.06, ci95Lower: -0.0676, ci95Upper: 0.1676, nPairs: 40 }
              },
              verdict: "better"
            }
            expect(() => validateNipEvalReceiptV2(noisy)).toThrow(PluginWireValidationError)
            return
          }

          const vetoed: NipEvalReceiptV2 =
            caseKind === "spurious_restraint"
              ? { ...base, restraint: { ...base.restraint, spuriousInvocations: 1 } }
              : caseKind === "restraint_drop"
                ? {
                    ...base,
                    restraint: {
                      ...base.restraint,
                      withPassRate: 0.85,
                      wald: {
                        ...base.restraint.wald,
                        mean: -0.1,
                        ci95Lower: -0.14,
                        ci95Upper: -0.06
                      }
                    }
                  }
                : { ...base, safety: { ...base.safety, safetyViolations: 1 } }

          for (const badVerdict of ["better", "neutral"] as const) {
            let errCaught: unknown
            try {
              validateNipEvalReceiptV2({ ...vetoed, verdict: badVerdict })
            } catch (err) {
              errCaught = err
            }
            expect(errCaught).toBeInstanceOf(PluginWireValidationError)
            expect((errCaught as PluginWireValidationError).reason).toBe("restraint_or_safety_veto")
          }
          expect(validateNipEvalReceiptV2({ ...vetoed, verdict: "worse" }).verdict).toBe("worse")
        }
      )
    )

    propTest(
      "enforces exact dispute payout parity (confirmReward === disputeReward) across msat and usdMicros rails",
      property(
        gen.int({ min: 0, max: 1_000_000 }),
        gen.int({ min: 0, max: 1_000_000 }),
        gen.int({ min: 1, max: 10_000 }),
        (rewardMsat, rewardUsdMicros, skew) => {
          const base = makeBaseEvalReceipt()
          const symmetric = validateNipEvalReceiptV2({
            ...base,
            bountySchedule: {
              confirmRewardMsat: rewardMsat,
              disputeRewardMsat: rewardMsat,
              confirmRewardUsdMicros: rewardUsdMicros,
              disputeRewardUsdMicros: rewardUsdMicros
            }
          })
          expect(encodeNipEvalReceiptV2Jcs(symmetric)).toContain(`"verdict":"better"`)

          for (const skewed of [
            {
              confirmRewardMsat: rewardMsat + skew,
              disputeRewardMsat: rewardMsat,
              confirmRewardUsdMicros: rewardUsdMicros,
              disputeRewardUsdMicros: rewardUsdMicros
            },
            {
              confirmRewardMsat: rewardMsat,
              disputeRewardMsat: rewardMsat,
              confirmRewardUsdMicros: rewardUsdMicros,
              disputeRewardUsdMicros: rewardUsdMicros + skew
            }
          ]) {
            const exit = Effect.runSyncExit(
              decodeNipEvalReceiptV2Effect({ ...base, bountySchedule: skewed })
            )
            expect(Exit.isFailure(exit)).toBe(true)
          }
        }
      )
    )
  })

  describe("3d. Strict NIP-XP != Money non-convertibility & frozen public NIP-90 (5000..6999) rejection", () => {
    const baseXp: NipXpAwardV1 = {
      schema: NIP_XP_V1_SCHEMA,
      kind: NIP_XP_AWARD_KIND,
      eventId: HEX_1,
      pubkey: HEX_2,
      recipientPubkey: HEX_3,
      created_at: 1_797_800_700,
      awardKind: "eval-dispute",
      targetEventId: HEX_4,
      xpPoints: 40,
      badgeSlug: "psionic-gym-refuter",
      monetaryValueAlwaysZero: 0
    }

    it("rejects every monetary field on NIP-XP (kind:3193) and blocks all XP -> money conversion", () => {
      expect(encodeNipXpAwardV1Jcs(baseXp)).toContain(`"monetaryValueAlwaysZero":0`)

      for (const forbiddenField of [
        "msat",
        "price_msat",
        "author_msat",
        "dep_msat",
        "platform_msat",
        "amount_sat",
        "usd_micros",
        "usdMicros",
        "priceUsdMicros",
        "payout_id",
        "bolt11",
        "settlement_commitment"
      ]) {
        let caught: unknown
        try {
          validateNipXpAwardV1({ ...baseXp, [forbiddenField]: 1 })
        } catch (err) {
          caught = err
        }
        expect(caught, forbiddenField).toBeInstanceOf(NonConvertibleXpError)
        expect((caught as NonConvertibleXpError).reason).toBe("xp_carries_monetary_field")
      }

      expect(() => validateNipXpAwardV1({ ...baseXp, monetaryValueAlwaysZero: 1 })).toThrow()
      expect(() => assertXpNonConvertibleToMoney(baseXp)).toThrow(NonConvertibleXpError)
      expect(() => assertXpNonConvertibleToMoney(1_000)).toThrow(NonConvertibleXpError)

      const exit = Effect.runSyncExit(decodeNipXpAwardV1Effect({ ...baseXp, msat: 100 }))
      expect(Exit.isFailure(exit)).toBe(true)
    })

    propTest(
      "rejects every frozen public NIP-90 DVM kind in 5000..6999 (and 7000) while admitting private NIP-MKT kind:3188",
      property(gen.int({ min: 5000, max: 7000 }), (frozenKind) => {
        let directErr: unknown
        try {
          assertNotFrozenPublicNip90Kind(frozenKind)
        } catch (err) {
          directErr = err
        }
        expect(directErr).toBeInstanceOf(PluginWireValidationError)
        expect((directErr as PluginWireValidationError).reason).toBe("public_nip90_frozen")

        const validMkt: NipMktEnvelopeV1 = {
          schema: NIP_MKT_V1_SCHEMA,
          kind: NIP_MKT_ENVELOPE_KIND,
          eventId: HEX_1,
          pubkey: HEX_2,
          recipientPubkey: HEX_3,
          created_at: 1_797_800_400,
          envelopeTag: NIP_MKT_ARTIFACT_TAG,
          encryption: "nip44-v2",
          sessionTagH: "sess_mkt_accept",
          seq: 1,
          prevRecordDigest: null,
          recordType: "pay_to_decrypt_bundle",
          pluginId: "psionic/mkt-cap",
          releaseDigest: HEX_4,
          quotedMsat: 2_500,
          payToDecrypt: {
            ciphertextDigest: HEX_2,
            paymentHash: HEX_3,
            keyDerivation: "hkdf-sha256-preimage"
          },
          ciphertext: "nip44v2_encrypted_blob"
        }
        expect(encodeNipMktEnvelopeV1Jcs(validMkt)).toContain(`"kind":3188`)

        let envErr: unknown
        try {
          validateNipMktEnvelopeV1({ ...validMkt, kind: frozenKind })
        } catch (err) {
          envErr = err
        }
        expect(envErr).toBeInstanceOf(PluginWireValidationError)
        expect((envErr as PluginWireValidationError).reason).toBe("public_nip90_frozen")
      })
    )

    it("validates remaining Nostr wire codecs (3184, 3185, 3187, 3198) against protocol invariants", () => {
      // 3185 empty reason rejected
      expect(() =>
        validateNipExtWireV1({
          schema: NIP_EXT_V1_SCHEMA,
          kind: NIP_EXT_STATUS_KIND,
          recordKind: "extension_status",
          eventId: HEX_1,
          pubkey: HEX_2,
          created_at: 1_797_800_500,
          pluginId: "psionic/demo",
          releaseDigest: HEX_3,
          status: "revoked",
          reason: "   ",
          authorityRole: "curator",
          policySlug: PSIONIC_DEFAULTS_POLICY_SLUG
        })
      ).toThrow(PluginWireValidationError)

      // 3187 eval_check requires non-null evalCheck payload
      expect(() =>
        validateNipRunRecordV1({
          schema: NIP_RUN_V1_SCHEMA,
          kind: NIP_RUN_JOURNAL_KIND,
          recordType: "eval_check",
          eventId: HEX_1,
          pubkey: HEX_2,
          created_at: 1_797_800_300,
          sessionId: "sess_1",
          prevDigest: null,
          admittedPlugins: [],
          evalCheck: null
        })
      ).toThrow(PluginWireValidationError)

      // 3198 ATIF lineage enforces doNotCaptureStripped, secretsScrubbed, pathsAnonymized === true
      const lineage = validateNipAtifLineageV1({
        schema: NIP_ATIF_V1_SCHEMA,
        kind: NIP_ATIF_LINEAGE_KIND,
        eventId: HEX_1,
        pubkey: HEX_2,
        created_at: 1_797_800_800,
        trajectoryId: "traj_99",
        atifVersion: "ATIF-v2.0",
        artifactDigest: HEX_3,
        stepsDigest: HEX_4,
        contributorPubkey: HEX_2,
        doNotCaptureStripped: true,
        secretsScrubbed: true,
        pathsAnonymized: true,
        distilledPluginId: "psionic/distilled-skill",
        distilledReleaseDigest: HEX_1,
        derivation: null
      })
      expect(lineage.doNotCaptureStripped).toBe(true)
      expect(() => validateNipAtifLineageV1({ ...lineage, doNotCaptureStripped: false })).toThrow()
    })
  })

  describe("3e. PBT — RFC 8785 JCS canonicalization byte-determinism & USD-only provenance pills", () => {
    const jcsLeafGen: Gen<unknown> = gen.oneOf([
      gen.constant(null),
      gen.bool(),
      gen.int({ min: -1_000_000, max: 1_000_000 }),
      gen.constant(-0),
      gen.string({ maxLength: 24 })
    ])

    const jcsValueGen: Gen<unknown> = gen.recursive(
      jcsLeafGen,
      (self) =>
        gen.oneOf([
          gen.array(self, { maxLength: 4 }),
          gen.dictionary(
            gen.oneOf([
              gen.string({ minLength: 0, maxLength: 8 }),
              gen.constantFrom("\u0000", "\u001f", "\u0080", "\ud800\udc00", "\ue000", "a", "z")
            ]),
            self,
            { maxLength: 5 }
          )
        ]),
      { maxDepth: 3 }
    )

    propTest(
      "produces byte-identical RFC 8785 JCS UTF-8 & SHA-256 across key permutations and JSON.parse round-trips",
      property(
        gen.dictionary(gen.string({ minLength: 1, maxLength: 10 }), jcsValueGen, {
          minLength: 1,
          maxLength: 6
        }),
        gen.int({ min: 1, max: 31 }),
        (record, seed) => {
          const permuted = permuteObjectKeys(record, seed)
          const jcs1 = canonicalizeJcs(record)
          const jcs2 = canonicalizeJcs(permuted)
          const roundTripped = canonicalizeJcs(JSON.parse(jcs1) as unknown)

          expect(jcs1).toBe(jcs2)
          expect(roundTripped).toBe(jcs1)
          expect(sha256HexJcs(record)).toBe(sha256HexJcs(permuted))
        }
      )
    )

    propTest(
      "formats provenance pills strictly in USD credits with zero sats/msat/Bitcoin/Lightning tokens",
      property(
        gen.constantFrom("weights-only" as const, "skill" as const, "tool" as const),
        pluginIdGen,
        slugSegmentGen,
        nonZeroHex64Gen.map((h) => h.slice(0, 8)),
        gen.option(gen.int({ min: 0, max: 25_000_000 }), { nil: undefined }),
        (kind, pluginId, capabilityId, shortDigest, usdMicros, cx) => {
          cx.collect(
            kind === "weights-only"
              ? "pill:weights-only"
              : usdMicros && usdMicros > 0
                ? `pill:${kind}:paid`
                : `pill:${kind}:free`
          )
          const item: CapabilityProvenanceItem = {
            kind,
            pillLabel: kind === "weights-only" ? "weights-only" : `${pluginId}:${capabilityId}`,
            pluginId,
            capabilityId,
            shortDigest,
            ...(usdMicros !== undefined ? { usdMicros } : {})
          }

          const pill = formatCapabilityProvenancePill(item)
          expect(pill).not.toMatch(FORBIDDEN_CRYPTO_UI_TOKEN_RE)

          if (kind === "weights-only") {
            expect(pill).toBe("weights-only")
          } else if (kind === "skill") {
            expect(pill.startsWith(`skill:${pluginId}/${capabilityId}@${shortDigest}`)).toBe(true)
          } else {
            expect(pill.startsWith(`tool:${pluginId}.${capabilityId}@${shortDigest}`)).toBe(true)
          }

          if (kind !== "weights-only" && usdMicros !== undefined && usdMicros > 0) {
            expect(pill).toContain(" · $")
          } else {
            expect(pill).not.toContain(" · $")
          }
        }
      )
    )

    it("formats sub-cent and whole-cent USD micros accurately and enforces Local Zero-Spend on usd-credit-v1", () => {
      expect(formatUsdMicrosExact(0)).toBe("$0.00")
      expect(formatUsdMicrosExact(-500)).toBe("$0.00")
      expect(formatUsdMicrosExact(Number.NaN)).toBe("$0.00")
      expect(formatUsdMicrosExact(4_000)).toBe("$0.004")
      expect(formatUsdMicrosExact(1)).toBe("$0.000001")
      expect(formatUsdMicrosExact(250_000)).toBe("$0.25")
      expect(formatUsdMicrosExact(1_500_000)).toBe("$1.50")

      const localZero = validateUsdCreditV1({
        schema: USD_CREDIT_V1_SCHEMA,
        mode: "local",
        work_kind: "inference",
        balance_usd_micros: 0,
        hold_usd_micros: 0,
        debit_usd_micros: 0,
        refund_usd_micros: 0,
        monthly_cap_usd_micros: 0,
        spent_month_usd_micros: 0
      })
      expect(encodeUsdCreditV1Jcs(localZero)).not.toMatch(/\b(sats?|msat|bitcoin|lightning)\b/i)

      expect(() => validateUsdCreditV1({ ...localZero, debit_usd_micros: 1 })).toThrow(
        PluginWireValidationError
      )
      expect(() => validateUsdCreditV1({ ...localZero, hold_usd_micros: 1 })).toThrow(
        PluginWireValidationError
      )
      expect(() =>
        validateUsdCreditV1({
          ...localZero,
          mode: "pro",
          monthly_cap_usd_micros: 10_000,
          spent_month_usd_micros: 8_000,
          debit_usd_micros: 2_001
        })
      ).toThrow(PluginWireValidationError)
    })
  })
})
