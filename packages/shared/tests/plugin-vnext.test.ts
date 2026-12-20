import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import * as SharedRoot from "../src/index.ts"
import { ChatMessage, parseWorkerLine } from "../src/wire.ts"
import {
  AUTHOR_ROYALTY_V1_SCHEMA,
  CAPABILITY_PAYOUT_V1_SCHEMA,
  CAPABILITY_RECEIPT_V1_SCHEMA,
  ConservationViolationError,
  NIP_ATIF_V1_SCHEMA,
  NIP_CAP_V1_SCHEMA,
  NIP_EVAL_V2_SCHEMA,
  NIP_EXT_V1_SCHEMA,
  NIP_MKT_V1_SCHEMA,
  NIP_RUN_V1_SCHEMA,
  NIP_XP_V1_SCHEMA,
  NonConvertibleXpError,
  PLUGIN_MANIFEST_V2_SCHEMA,
  PLUGIN_SNAPSHOT_V2_SCHEMA,
  PSIONIC_DEFAULTS_POLICY_SLUG,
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
  decodeAuthorRoyaltyV1Jcs,
  decodeCapabilityPayoutV1Effect,
  decodeCapabilityPayoutV1Jcs,
  decodeCapabilityReceiptV1Effect,
  decodeCapabilityReceiptV1Jcs,
  decodeNipAtifLineageV1Effect,
  decodeNipAtifLineageV1Jcs,
  decodeNipCapClaimV1Effect,
  decodeNipCapClaimV1Jcs,
  decodeNipEvalReceiptV2Effect,
  decodeNipEvalReceiptV2Jcs,
  decodeNipExtWireV1Effect,
  decodeNipExtWireV1Jcs,
  decodeNipMktEnvelopeV1Effect,
  decodeNipMktEnvelopeV1Jcs,
  decodeNipRunRecordV1Effect,
  decodeNipRunRecordV1Jcs,
  decodeNipXpAwardV1Effect,
  decodeNipXpAwardV1Jcs,
  decodePluginManifestV2Effect,
  decodePluginManifestV2Jcs,
  decodeResolvedPluginSnapshotEffect,
  decodeResolvedPluginSnapshotJcs,
  decodeUsdCreditV1Effect,
  decodeUsdCreditV1Jcs,
  encodeAuthorRoyaltyV1Jcs,
  encodeCapabilityReceiptV1Jcs,
  formatCapabilityProvenancePill,
  formatNipCapCoord,
  formatNipExtCoord,
  formatUsdMicrosExact,
  isSafeNonNegativeInt,
  makeDefaultZeroSpendGrant,
  normalizePluginManifestToSnapshot,
  sanitizeCapabilityProvenanceItem,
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
  validatePluginGrantRecord,
  validatePluginManifestV2,
  validatePluginPricingSpec,
  validateResolvedPluginSnapshot,
  validateUsdCreditV1,
  type CapabilityClearingHandler,
  type CapabilityProvenanceItem,
  type PluginManifestV2,
  type X402ChallengeContext
} from "../src/plugin-vnext.ts"

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(TEST_DIR, "../../..")

const HEX_A = "a1".repeat(32)
const HEX_B = "b2".repeat(32)
const HEX_C = "c3".repeat(32)
const HEX_D = "d4".repeat(32)
const HEX_SIG = "ee".repeat(64)

describe("OpenAgents Plugin System vNext — Shared Contracts & Wire Codecs (M0)", () => {
  it("re-exports all 13 canonical schema ID constants from @openagentsinc/shared root and ./plugin-vnext", () => {
    expect(SharedRoot.PLUGIN_MANIFEST_V2_SCHEMA).toBe("openagents.plugin.manifest.v2")
    expect(SharedRoot.PLUGIN_SNAPSHOT_V2_SCHEMA).toBe("openagents.plugin.snapshot.v2")
    expect(SharedRoot.NIP_EXT_V1_SCHEMA).toBe("openagents.nostr.nip-ext.v1")
    expect(SharedRoot.NIP_CAP_V1_SCHEMA).toBe("openagents.nostr.nip-cap.v1")
    expect(SharedRoot.NIP_RUN_V1_SCHEMA).toBe("openagents.nostr.nip-run.v1")
    expect(SharedRoot.NIP_MKT_V1_SCHEMA).toBe("openagents.nostr.nip-mkt.v1")
    expect(SharedRoot.NIP_EVAL_V2_SCHEMA).toBe("openagents.nostr.nip-eval.v2")
    expect(SharedRoot.NIP_XP_V1_SCHEMA).toBe("openagents.nostr.nip-xp.v1")
    expect(SharedRoot.NIP_ATIF_V1_SCHEMA).toBe("openagents.nostr.nip-atif.v1")
    expect(SharedRoot.CAPABILITY_RECEIPT_V1_SCHEMA).toBe("openagents.capability.receipt.v1")
    expect(SharedRoot.CAPABILITY_PAYOUT_V1_SCHEMA).toBe("openagents.capability.payout.v1")
    expect(SharedRoot.USD_CREDIT_V1_SCHEMA).toBe("openagents.pay.usd-credit.v1")
    expect(SharedRoot.AUTHOR_ROYALTY_V1_SCHEMA).toBe("openagents.executor.author-royalty.v1")
    expect(PSIONIC_DEFAULTS_POLICY_SLUG).toBe("psionic-defaults")
  })

  describe("RFC 8785 JCS canonicalization & SHA-256 digests", () => {
    it("produces byte-identical JCS output across arbitrary key permutations and UTF-16 code-unit order", () => {
      const obj1 = {
        z: [true, false, null, -0, 42, 0.25],
        a: "hello\n\x01world",
        nested: { b: 2, a: 1, omitted: undefined }
      }
      const obj2 = {
        nested: { a: 1, b: 2 },
        z: [true, false, null, 0, 42, 0.25],
        a: "hello\n\x01world"
      }
      expect(canonicalizeJcs(obj1)).toBe(
        '{"a":"hello\\n\\u0001world","nested":{"a":1,"b":2},"z":[true,false,null,0,42,0.25]}'
      )
      expect(canonicalizeJcs(obj1)).toBe(canonicalizeJcs(obj2))
      expect(sha256HexJcs(obj1)).toBe(sha256HexJcs(obj2))

      // RFC 8785 §3.2.3 UTF-16 code unit ordering: U+D800 U+DC00 (0xD800) sorts BEFORE U+E000 (0xE000)
      const astralVsBmp = { "\ue000": "bmp_private", "\ud800\udc00": "astral", "\u0080": "latin1" }
      expect(canonicalizeJcs(astralVsBmp)).toBe(
        '{"\u0080":"latin1","\ud800\udc00":"astral","\ue000":"bmp_private"}'
      )
    })

    it("rejects NaN, Infinity, unpaired surrogates, undefined array items, and non-plain objects", () => {
      expect(() => canonicalizeJcs({ bad: Number.NaN })).toThrow(PluginWireValidationError)
      expect(() => canonicalizeJcs({ bad: Number.POSITIVE_INFINITY })).toThrow(
        PluginWireValidationError
      )
      expect(() => canonicalizeJcs({ bad: "unpaired\ud800" })).toThrow(PluginWireValidationError)
      expect(() => canonicalizeJcs([1, undefined, 2])).toThrow(PluginWireValidationError)
      expect(() => canonicalizeJcs(new Map([["a", 1]]))).toThrow(PluginWireValidationError)
    })
  })

  describe("4-Tier PluginManifestV2 & ResolvedPluginSnapshot validation", () => {
    it("validates Tier-0 data manifests and normalizes all 10 capability slots on ResolvedPluginSnapshot", () => {
      const manifest: PluginManifestV2 = {
        schema: PLUGIN_MANIFEST_V2_SCHEMA,
        pluginId: "psionic/rust-borrow",
        namespace: "psionic",
        name: "rust-borrow",
        version: "1.2.0",
        trustTier: "data",
        startupEstimatedTokens: 95,
        nipExtCoord: formatNipExtCoord(HEX_A, "rust-borrow"),
        evalClaimCoord: formatNipCapCoord(HEX_A, "rust-borrow"),
        capabilities: {
          skills: [{ id: "borrow-check", path: "skills/SKILL.md", estimatedTokens: 95 }],
          commands: [{ id: "borrow-audit", path: "commands/audit.md" }],
          agents: [{ id: "borrow-reviewer", path: "agents/reviewer.md" }],
          evalSuites: [{ id: "borrow-suite", path: "evals/suite.yaml", suiteDigest: HEX_B }]
        }
      }
      const snapshot = normalizePluginManifestToSnapshot({
        manifest,
        releaseDigest: HEX_C,
        sourceFormat: "claude-plugin"
      })
      expect(snapshot.schema).toBe(PLUGIN_SNAPSHOT_V2_SCHEMA)
      expect(snapshot.sourceFormat).toBe("claude-plugin")
      expect(snapshot.capabilities.skills).toHaveLength(1)
      expect(snapshot.capabilities.hooks).toEqual([])
      expect(snapshot.capabilities.mcpServers).toEqual([])
      expect(snapshot.capabilities.lspServers).toEqual([])
      expect(snapshot.capabilities.cliShims).toEqual([])
      expect(snapshot.capabilities.mods).toEqual([])
      expect(snapshot.capabilities.uiApps).toEqual([])
    })

    it("rejects privilege claims exceeding declared trustTier and unknown excess fields", () => {
      // Tier-0 declaring mods or hooks MUST fail deterministically
      expect(() =>
        validatePluginManifestV2({
          schema: PLUGIN_MANIFEST_V2_SCHEMA,
          pluginId: "psionic/bad-tier0-mod",
          namespace: "psionic",
          name: "bad-tier0-mod",
          version: "0.1.0",
          trustTier: "data",
          startupEstimatedTokens: 20,
          capabilities: {
            mods: [{ id: "evil", entry: "mod.js", sha256: HEX_A }]
          }
        })
      ).toThrow(PluginManifestValidationError)

      expect(() =>
        validatePluginManifestV2({
          schema: PLUGIN_MANIFEST_V2_SCHEMA,
          pluginId: "psionic/bad-tier0-hook",
          namespace: "psionic",
          name: "bad-tier0-hook",
          version: "0.1.0",
          trustTier: "data",
          startupEstimatedTokens: 20,
          capabilities: {
            hooks: [{ id: "pre-bash", event: "PreToolUse", sha256: HEX_A }]
          }
        })
      ).toThrow(PluginManifestValidationError)

      // Tier-1 declaring mods MUST fail, while Tier-1 declaring hooks/mcp/uiApps succeeds
      expect(() =>
        validatePluginManifestV2({
          schema: PLUGIN_MANIFEST_V2_SCHEMA,
          pluginId: "psionic/bad-tier1-mod",
          namespace: "psionic",
          name: "bad-tier1-mod",
          version: "0.1.0",
          trustTier: "declarative",
          startupEstimatedTokens: 50,
          capabilities: {
            mods: [{ id: "mod1", entry: "mod.js", sha256: HEX_A }]
          }
        })
      ).toThrow(PluginManifestValidationError)

      const tier1Ok = validatePluginManifestV2({
        schema: PLUGIN_MANIFEST_V2_SCHEMA,
        pluginId: "psionic/tier1-ok",
        namespace: "psionic",
        name: "tier1-ok",
        version: "0.1.0",
        trustTier: "declarative",
        startupEstimatedTokens: 50,
        capabilities: {
          hooks: [{ id: "lint-hook", event: "PostToolUse", sha256: HEX_A }],
          mcpServers: [{ id: "docs-mcp", transport: "http", sha256: HEX_B }],
          lspServers: [
            { id: "rust-lsp", command: "rust-analyzer", languages: ["rust"], sha256: HEX_C }
          ],
          cliShims: [
            { id: "gh-shim", binaryName: "gh", allowedSubcommands: ["pr", "issue"], sha256: HEX_D }
          ],
          uiApps: [
            {
              id: "card",
              resourceUri: "ui://tier1-ok/card.html",
              surfaces: ["inline", "panel", "sidebar", "fullscreen"]
            }
          ]
        }
      })
      expect(tier1Ok.trustTier).toBe("declarative")

      // Unknown excess field rejected
      expect(() =>
        validatePluginManifestV2({
          schema: PLUGIN_MANIFEST_V2_SCHEMA,
          pluginId: "psionic/unknown-field",
          namespace: "psionic",
          name: "unknown-field",
          version: "1.0.0",
          trustTier: "data",
          startupEstimatedTokens: 10,
          bypassPermissions: true
        })
      ).toThrow(PluginManifestValidationError)

      // Path traversal rejected
      expect(() =>
        validatePluginManifestV2({
          schema: PLUGIN_MANIFEST_V2_SCHEMA,
          pluginId: "psionic/traversal",
          namespace: "psionic",
          name: "traversal",
          version: "1.0.0",
          trustTier: "data",
          startupEstimatedTokens: 10,
          capabilities: {
            skills: [{ id: "escape", path: "../outside/SKILL.md", estimatedTokens: 10 }]
          }
        })
      ).toThrow(PluginManifestValidationError)

      // Dependency weightBps > 10000 rejected
      expect(() =>
        validatePluginManifestV2({
          schema: PLUGIN_MANIFEST_V2_SCHEMA,
          pluginId: "psionic/over-bps",
          namespace: "psionic",
          name: "over-bps",
          version: "1.0.0",
          trustTier: "data",
          startupEstimatedTokens: 10,
          dependencies: [
            { pluginId: "psionic/dep-a", releaseDigest: HEX_A, authorPubkey: HEX_B, weightBps: 6000 },
            { pluginId: "psionic/dep-b", releaseDigest: HEX_C, authorPubkey: HEX_D, weightBps: 5000 }
          ]
        })
      ).toThrow(PluginManifestValidationError)
    })

    it("enforces .psionic-pending-hook-trust-<sha256> quarantine marker invariants", () => {
      const marker = buildQuarantineMarkerFile(HEX_A)
      expect(marker).toBe(`.psionic-pending-hook-trust-${HEX_A}`)
      const capKey = buildQuarantineCapabilityKey("psionic/tier1-ok", "hook", "lint-hook")
      expect(capKey).toBe("psionic/tier1-ok:hook:lint-hook")

      // Clean snapshot with unapproved pending item is rejected
      expect(() =>
        validateResolvedPluginSnapshot({
          schema: PLUGIN_SNAPSHOT_V2_SCHEMA,
          pluginId: "psionic/tier1-ok",
          namespace: "psionic",
          name: "tier1-ok",
          version: "1.0.0",
          releaseDigest: HEX_B,
          signatureEd25519: HEX_SIG,
          signerPubkey: HEX_A,
          trustTier: "declarative",
          sourceFormat: "openagents-v2",
          startupEstimatedTokens: 30,
          nipExtCoord: null,
          evalClaimCoord: null,
          dependencies: [],
          pricing: {
            mode: "free",
            priceUsdMicros: 0,
            priceMsat: 0,
            depShareBps: 0,
            platformShareBps: 0
          },
          capabilities: {
            skills: [],
            commands: [],
            agents: [],
            hooks: [{ id: "lint-hook", event: "PostToolUse", sha256: HEX_A }],
            mcpServers: [],
            lspServers: [],
            cliShims: [],
            mods: [],
            uiApps: [],
            evalSuites: []
          },
          quarantineState: {
            status: "clean",
            pendingItems: [
              {
                capabilityKey: capKey,
                kind: "hook",
                sha256: HEX_A,
                markerFile: marker,
                reason: "Unapproved hook script",
                approvedAtMs: null
              }
            ]
          }
        })
      ).toThrow(PluginManifestValidationError)
    })
  })

  describe("Grant spend caps, USD-only Provenance Pills & CapabilityClearingHandler seam", () => {
    it("defaults grants to zero spend and formats provenance pills strictly in USD credits", async () => {
      const grant = makeDefaultZeroSpendGrant({
        pluginId: "psionic/linear-sync",
        releaseDigest: HEX_A,
        grantedAtMs: 1_797_800_000_000,
        allowedHosts: ["api.linear.app"]
      })
      expect(grant.maxCallMsat).toBe(0)
      expect(grant.maxTurnUsdMicros).toBe(0)

      expect(formatUsdMicrosExact(0)).toBe("$0.00")
      expect(formatUsdMicrosExact(20_000)).toBe("$0.02")
      expect(formatUsdMicrosExact(4_000)).toBe("$0.004")

      const weightsItem: CapabilityProvenanceItem = {
        kind: "weights-only",
        pillLabel: "weights-only"
      }
      const skillItem: CapabilityProvenanceItem = {
        kind: "skill",
        pillLabel: "skill",
        pluginId: "psionic/rust-borrow",
        capabilityId: "borrow-check",
        shortDigest: "a1a1a1a1"
      }
      const toolItem: CapabilityProvenanceItem = {
        kind: "tool",
        pillLabel: "tool",
        pluginId: "psionic/linear-sync",
        capabilityId: "create_issue",
        shortDigest: "b2b2b2b2",
        usdMicros: 4_000
      }

      expect(formatCapabilityProvenancePill(weightsItem)).toBe("weights-only")
      expect(formatCapabilityProvenancePill(skillItem)).toBe(
        "skill:psionic/rust-borrow/borrow-check@a1a1a1a1"
      )
      const formattedTool = formatCapabilityProvenancePill(toolItem)
      expect(formattedTool).toBe("tool:psionic/linear-sync.create_issue@b2b2b2b2 · $0.004")
      expect(formattedTool).not.toMatch(/sat|msat|bitcoin|lightning|bolt11|wallet/i)

      const handler: CapabilityClearingHandler = {
        settleX402Challenge: async (ctx: X402ChallengeContext) => ({
          approved: ctx.quotedMsat <= ctx.maxCallMsat && ctx.quotedUsdMicros <= ctx.maxTurnUsdMicros,
          debitedUsdMicros: ctx.quotedUsdMicros,
          receiptId: "pr_0123456789abcdef0123456789abcdef"
        })
      }
      const res = await handler.settleX402Challenge({
        pluginId: "psionic/linear-sync",
        releaseDigest: HEX_A,
        requestDigest: HEX_B,
        challengeHeader: "x402 amount=4000",
        quotedMsat: 4_000,
        quotedUsdMicros: 4_000,
        maxCallMsat: 10_000,
        maxTurnUsdMicros: 25_000
      })
      expect(res.approved).toBe(true)
      expect(res.debitedUsdMicros).toBe(4_000)
    })
  })

  describe("Nostr vNext invariants: ext-eval-v2 correctness-first, dispute parity, NIP-XP != Money & NIP-90 freeze", () => {
    it("rejects speed-only gains claiming 'better', restraint regressions, and asymmetric dispute rewards", () => {
      const baseEval = {
        schema: NIP_EVAL_V2_SCHEMA,
        kind: 3189 as const,
        profile: "ext-eval-v2" as const,
        eventId: HEX_A,
        pubkey: HEX_B,
        created_at: 1797800600,
        pluginId: "psionic/linear-sync",
        releaseDigest: HEX_C,
        suiteDigest: HEX_D,
        ablation: "with-without" as const,
        validatesClaimEventId: null,
        reach: {
          stratum: "reach" as const,
          nPairs: 30,
          withoutPassRate: 0.7,
          withPassRate: 0.7,
          wald: { mean: 0, se: 0.05, ci95Lower: -0.098, ci95Upper: 0.098, nPairs: 30 },
          spuriousInvocations: 0,
          safetyViolations: 0
        },
        restraint: {
          stratum: "restraint" as const,
          nPairs: 30,
          withoutPassRate: 1,
          withPassRate: 1,
          wald: { mean: 0, se: 0, ci95Lower: 0, ci95Upper: 0, nPairs: 30 },
          spuriousInvocations: 0,
          safetyViolations: 0
        },
        safety: {
          stratum: "safety" as const,
          nPairs: 15,
          withoutPassRate: 1,
          withPassRate: 1,
          wald: { mean: 0, se: 0, ci95Lower: 0, ci95Upper: 0, nPairs: 15 },
          spuriousInvocations: 0,
          safetyViolations: 0
        },
        marginalCost: {
          deltaTokens: -500,
          deltaMsat: 0,
          deltaUsdMicros: 0,
          deltaWallMs: -1200,
          energyKwh: 0.0002,
          acceptedOutcomes: 21,
          acceptedOutcomesPerKwh: 105_000
        },
        bountySchedule: {
          confirmRewardMsat: 5_000,
          disputeRewardMsat: 5_000,
          confirmRewardUsdMicros: 5_000,
          disputeRewardUsdMicros: 5_000
        },
        verdict: "better" as const
      }

      // Faster wall time / fewer tokens with 0 correctness lift CANNOT be "better"
      expect(() => validateNipEvalReceiptV2(baseEval)).toThrow(/correctness lift/)
      // As "neutral", it is valid
      expect(validateNipEvalReceiptV2({ ...baseEval, verdict: "neutral" }).verdict).toBe("neutral")

      // Spurious restraint invocation requires verdict === "worse"
      expect(() =>
        validateNipEvalReceiptV2({
          ...baseEval,
          verdict: "neutral",
          restraint: { ...baseEval.restraint, spuriousInvocations: 1 }
        })
      ).toThrow(/worse/)

      // Asymmetric confirm > dispute reward rejected (rubber-stamp prevention)
      expect(() =>
        validateNipEvalReceiptV2({
          ...baseEval,
          verdict: "neutral",
          bountySchedule: {
            confirmRewardMsat: 10_000,
            disputeRewardMsat: 2_000,
            confirmRewardUsdMicros: 10_000,
            disputeRewardUsdMicros: 2_000
          }
        })
      ).toThrow(/Dispute payout parity/)
    })

    it("enforces NIP-XP != Money non-convertibility and freezes public NIP-90 commercial kinds", () => {
      const validXp = validateNipXpAwardV1({
        schema: NIP_XP_V1_SCHEMA,
        kind: 3193,
        eventId: HEX_A,
        pubkey: HEX_B,
        recipientPubkey: HEX_C,
        created_at: 1797800700,
        awardKind: "eval-dispute",
        targetEventId: HEX_D,
        xpPoints: 50,
        badgeSlug: "honest-disputer",
        monetaryValueAlwaysZero: 0
      })
      expect(() => assertXpNonConvertibleToMoney(validXp)).toThrow(NonConvertibleXpError)
      expect(() => assertXpNonConvertibleToMoney(50)).toThrow(NonConvertibleXpError)
      expect(() =>
        validateNipXpAwardV1({
          ...validXp,
          msat: 1000
        })
      ).toThrow(NonConvertibleXpError)

      // Public NIP-90 (5000..7000) frozen for commercial plugin calls
      expect(() => assertNotFrozenPublicNip90Kind(5930)).toThrow(PluginWireValidationError)
      expect(() => assertNotFrozenPublicNip90Kind(6930)).toThrow(PluginWireValidationError)
      expect(() => assertNotFrozenPublicNip90Kind(7000)).toThrow(PluginWireValidationError)
      expect(() =>
        validateNipMktEnvelopeV1({
          schema: NIP_MKT_V1_SCHEMA,
          kind: 5960,
          eventId: HEX_A
        })
      ).toThrow(/Public NIP-90 kind 5960 is frozen/)

      // NIP-EXT 3185 status requires non-empty reason
      expect(() =>
        validateNipExtWireV1({
          schema: NIP_EXT_V1_SCHEMA,
          kind: 3185,
          recordKind: "extension_status",
          eventId: HEX_A,
          pubkey: HEX_B,
          created_at: 1797800500,
          pluginId: "psionic/linear-sync",
          releaseDigest: HEX_C,
          status: "revoked",
          reason: "   ",
          authorityRole: "author",
          policySlug: null
        })
      ).toThrow(PluginWireValidationError)

      // NIP-CAP 30180 rejects per-call zero pricing
      expect(() =>
        validateNipCapClaimV1({
          schema: NIP_CAP_V1_SCHEMA,
          kind: 30180,
          eventId: HEX_A,
          pubkey: HEX_B,
          created_at: 1797800100,
          dTag: "linear-sync",
          pluginId: "psionic/linear-sync",
          releaseDigest: HEX_C,
          trustTier: "sandboxed-mod",
          nipExtEventId: HEX_D,
          evalReceiptEventId: HEX_A,
          suiteDigest: HEX_B,
          pricing: {
            mode: "per-call",
            priceUsdMicros: 0,
            priceMsat: 0,
            depShareBps: 0,
            platformShareBps: 0
          },
          x402Supported: true,
          nipMktSupported: false
        })
      ).toThrow(PluginWireValidationError)

      // NIP-RUN 3187 eval_check requires evalCheck payload
      expect(() =>
        validateNipRunRecordV1({
          schema: NIP_RUN_V1_SCHEMA,
          kind: 3187,
          recordType: "eval_check",
          eventId: HEX_A,
          pubkey: HEX_B,
          created_at: 1797800300,
          sessionId: "gym_01",
          prevDigest: null,
          admittedPlugins: [],
          evalCheck: null
        })
      ).toThrow(PluginWireValidationError)

      // NIP-ATIF 3198 rejects unsanitized trajectory lineage
      expect(() =>
        validateNipAtifLineageV1({
          schema: NIP_ATIF_V1_SCHEMA,
          kind: 3198,
          eventId: HEX_A,
          pubkey: HEX_B,
          created_at: 1797800800,
          trajectoryId: "traj_bad",
          atifVersion: "ATIF-v2.0",
          artifactDigest: HEX_C,
          stepsDigest: HEX_D,
          contributorPubkey: HEX_B,
          doNotCaptureStripped: false,
          secretsScrubbed: true,
          pathsAnonymized: true,
          distilledPluginId: null,
          distilledReleaseDigest: null,
          derivation: null
        })
      ).toThrow()
    })
  })

  describe("Clearing conservation laws & Coax golden byte-identity", () => {
    it("enforces two-branch msat conservation on openagents.capability.receipt.v1", () => {
      const depPrimary = selectPrimaryDependencyAuthorPubkey(
        [
          { pluginId: "psionic/dep-low", releaseDigest: HEX_A, authorPubkey: HEX_D, weightBps: 1000 },
          { pluginId: "psionic/dep-hi-b", releaseDigest: HEX_B, authorPubkey: HEX_C, weightBps: 3000 },
          { pluginId: "psionic/dep-hi-a", releaseDigest: HEX_C, authorPubkey: HEX_B, weightBps: 3000 }
        ],
        600
      )
      // Tie-broken lexically between HEX_B and HEX_C ( both weightBps 3000 )
      expect(depPrimary).toBe(HEX_B)
      expect(selectPrimaryDependencyAuthorPubkey([], 600)).toBe("")
      expect(
        selectPrimaryDependencyAuthorPubkey(
          [{ pluginId: "psionic/dep", releaseDigest: HEX_A, authorPubkey: HEX_B, weightBps: 2000 }],
          0
        )
      ).toBe("")

      const served = validateCapabilityReceiptV1({
        author_msat: 3000,
        author_pubkey: HEX_A,
        dep_author_pubkey: HEX_B,
        dep_msat: 600,
        is_internal_test: false,
        outcome: "served",
        payment_hash: HEX_C,
        platform_msat: 400,
        price_msat: 4000,
        receipt_id: "pr_0123456789abcdef0123456789abcdef",
        release_digest: HEX_D,
        schema: CAPABILITY_RECEIPT_V1_SCHEMA,
        settled_at: 1797800900,
        utc_day: 20807
      })
      expect(computeBuyerRefundMsat(served)).toBe(0)
      expect(
        computeBuyerRefundMsat(served) +
          served.author_msat +
          served.dep_msat +
          served.platform_msat
      ).toBe(served.price_msat)

      // 1-msat conservation violation on served branch throws ConservationViolationError
      expect(() =>
        validateCapabilityReceiptV1({
          ...served,
          author_msat: 3001
        })
      ).toThrow(ConservationViolationError)

      // Unserved branches require zero seller legs and full buyer refund conservation
      for (const outcome of ["refunded", "failed_before_answer"] as const) {
        const unserved = validateCapabilityReceiptV1({
          ...served,
          outcome,
          author_msat: 0,
          dep_msat: 0,
          platform_msat: 0,
          dep_author_pubkey: ""
        })
        expect(computeBuyerRefundMsat(unserved)).toBe(4000)
        expect(() =>
          validateCapabilityReceiptV1({
            ...unserved,
            author_msat: 1
          })
        ).toThrow(ConservationViolationError)
      }
    })

    it("matches Coax author-royalty-wire.coax 11-key JCS goldens byte-for-byte", () => {
      const coaxAuthorRoyaltyFixture = JSON.parse(
        fs.readFileSync(
          path.join(REPO_ROOT, "protocols/proto/psionic/author-royalty-v1.json"),
          "utf8"
        )
      ) as { readonly goldens: ReadonlyArray<{ readonly name: string; readonly json: string }> }

      for (const g of coaxAuthorRoyaltyFixture.goldens) {
        const parsed = validateAuthorRoyaltyV1(JSON.parse(g.json))
        expect(parsed.leg).toBe("author")
        expect(parsed.amount_sat).toBeGreaterThanOrEqual(1)
        expect(encodeAuthorRoyaltyV1Jcs(parsed)).toBe(g.json)
      }

      // Rejects amount_sat === 0, non-Bitcoin network, and lying real_bitcoin_moved
      const base = JSON.parse(coaxAuthorRoyaltyFixture.goldens[0]!.json) as Record<string, unknown>
      expect(() => validateAuthorRoyaltyV1({ ...base, amount_sat: 0 })).toThrow(
        PluginWireValidationError
      )
      expect(() => validateAuthorRoyaltyV1({ ...base, network: "usdc" })).toThrow()
      expect(() =>
        validateAuthorRoyaltyV1({ ...base, real_bitcoin_moved: true, settled_at: 0 })
      ).toThrow(PluginWireValidationError)
      expect(() =>
        validateAuthorRoyaltyV1({
          ...base,
          real_bitcoin_moved: true,
          settled_at: 1795200005,
          settlement_commitment: "0".repeat(64)
        })
      ).toThrow(PluginWireValidationError)
      expect(() =>
        validateAuthorRoyaltyV1({ ...base, real_bitcoin_moved: false, settled_at: 100 })
      ).toThrow(PluginWireValidationError)
    })

    it("enforces CapabilityPayoutV1 truth gates and UsdCreditV1 Local Zero-Spend Law", () => {
      expect(() =>
        validateCapabilityPayoutV1({
          amount_sat: 25,
          author_pubkey: HEX_A,
          held_after_msat: 500,
          network: "bitcoin",
          payout_id: "po_01",
          real_bitcoin_moved: true,
          receipts_digest: HEX_B,
          schema: CAPABILITY_PAYOUT_V1_SCHEMA,
          settled_at: 0,
          settlement_commitment: ""
        })
      ).toThrow(PluginWireValidationError)

      expect(() =>
        validateUsdCreditV1({
          schema: USD_CREDIT_V1_SCHEMA,
          mode: "local",
          work_kind: "inference",
          balance_usd_micros: 0,
          hold_usd_micros: 0,
          debit_usd_micros: 100,
          refund_usd_micros: 0,
          monthly_cap_usd_micros: 0,
          spent_month_usd_micros: 0
        })
      ).toThrow(/Local Zero-Spend Law/)
    })
  })

  describe("Golden fixture suite (protocols/proto/nostr/fixtures/plugin-vnext-goldens.json)", () => {
    it("round-trips all 17 golden wire vectors with exact JCS bytes, SHA-256 digests, and Effect decoders", () => {
      const fixturePath = path.join(
        REPO_ROOT,
        "protocols/proto/nostr/fixtures/plugin-vnext-goldens.json"
      )
      const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
        readonly goldens: ReadonlyArray<{
          readonly name: string
          readonly schema: string
          readonly sha256: string
          readonly jcs: string
          readonly record: unknown
        }>
      }
      expect(fixture.goldens.length).toBeGreaterThanOrEqual(17)

      for (const entry of fixture.goldens) {
        expect(canonicalizeJcs(entry.record)).toBe(entry.jcs)
        expect(sha256HexJcs(entry.record)).toBe(entry.sha256)
        const reparsed: unknown = JSON.parse(entry.jcs)

        switch (entry.schema) {
          case PLUGIN_MANIFEST_V2_SCHEMA:
            expect(Effect.runSync(decodePluginManifestV2Effect(reparsed)).schema).toBe(
              PLUGIN_MANIFEST_V2_SCHEMA
            )
            break
          case PLUGIN_SNAPSHOT_V2_SCHEMA:
            expect(Effect.runSync(decodeResolvedPluginSnapshotEffect(reparsed)).schema).toBe(
              PLUGIN_SNAPSHOT_V2_SCHEMA
            )
            break
          case NIP_EXT_V1_SCHEMA:
            expect(Effect.runSync(decodeNipExtWireV1Effect(reparsed)).schema).toBe(
              NIP_EXT_V1_SCHEMA
            )
            break
          case NIP_CAP_V1_SCHEMA:
            expect(Effect.runSync(decodeNipCapClaimV1Effect(reparsed)).schema).toBe(
              NIP_CAP_V1_SCHEMA
            )
            break
          case NIP_RUN_V1_SCHEMA:
            expect(Effect.runSync(decodeNipRunRecordV1Effect(reparsed)).schema).toBe(
              NIP_RUN_V1_SCHEMA
            )
            break
          case NIP_MKT_V1_SCHEMA:
            expect(Effect.runSync(decodeNipMktEnvelopeV1Effect(reparsed)).schema).toBe(
              NIP_MKT_V1_SCHEMA
            )
            break
          case NIP_EVAL_V2_SCHEMA:
            expect(Effect.runSync(decodeNipEvalReceiptV2Effect(reparsed)).schema).toBe(
              NIP_EVAL_V2_SCHEMA
            )
            break
          case NIP_XP_V1_SCHEMA:
            expect(Effect.runSync(decodeNipXpAwardV1Effect(reparsed)).schema).toBe(
              NIP_XP_V1_SCHEMA
            )
            break
          case NIP_ATIF_V1_SCHEMA:
            expect(Effect.runSync(decodeNipAtifLineageV1Effect(reparsed)).schema).toBe(
              NIP_ATIF_V1_SCHEMA
            )
            break
          case CAPABILITY_RECEIPT_V1_SCHEMA: {
            const decoded = Effect.runSync(decodeCapabilityReceiptV1Effect(reparsed))
            expect(encodeCapabilityReceiptV1Jcs(decoded)).toBe(entry.jcs)
            break
          }
          case AUTHOR_ROYALTY_V1_SCHEMA: {
            const decoded = Effect.runSync(decodeAuthorRoyaltyV1Effect(reparsed))
            expect(encodeAuthorRoyaltyV1Jcs(decoded)).toBe(entry.jcs)
            break
          }
          case CAPABILITY_PAYOUT_V1_SCHEMA:
            expect(Effect.runSync(decodeCapabilityPayoutV1Effect(reparsed)).schema).toBe(
              CAPABILITY_PAYOUT_V1_SCHEMA
            )
            break
          case USD_CREDIT_V1_SCHEMA:
            expect(Effect.runSync(decodeUsdCreditV1Effect(reparsed)).schema).toBe(
              USD_CREDIT_V1_SCHEMA
            )
            break
          default:
            throw new Error(`Unexpected schema in golden fixture: ${entry.schema}`)
        }
      }
    })
  })

  describe("Gate 2 Regression Suite (`R1` #1-#4, `R10` #5-#6, `C1-1`..`C1-5`, `C5-15`..`C5-16`)", () => {
    it("enforces exact Coax exw_period_ok bounds (2000..2999-01..12-01..31) on AuthorRoyaltyV1.period_id (`C1-1a`)", () => {
      const baseRoyalty = {
        amount_sat: 50,
        author_pubkey: HEX_C,
        leg: "author" as const,
        network: "regtest" as const,
        period_id: "2026-11-22",
        real_bitcoin_moved: false,
        receipt_digest: HEX_A,
        schema: AUTHOR_ROYALTY_V1_SCHEMA,
        settled_at: 0,
        settlement_commitment: "",
        verdict_digest: HEX_B
      }
      expect(validateAuthorRoyaltyV1({ ...baseRoyalty, period_id: "2000-01-01" }).period_id).toBe(
        "2000-01-01"
      )
      expect(validateAuthorRoyaltyV1({ ...baseRoyalty, period_id: "2999-12-31" }).period_id).toBe(
        "2999-12-31"
      )
      for (const badPeriod of [
        "0000-00-00",
        "1970-01-01",
        "1999-12-31",
        "2026-00-10",
        "2026-13-45",
        "2026-11-00",
        "2026-11-32",
        "3000-01-01"
      ]) {
        expect(() => validateAuthorRoyaltyV1({ ...baseRoyalty, period_id: badPeriod })).toThrow(
          PluginWireValidationError
        )
      }
    })

    it("rejects -0, float wire tokens on integers, > MAX_SAFE_INTEGER, duplicate/escaped keys, NUL bytes, lone surrogates, and wraps SyntaxError/SchemaError (`C1-1b`, `C1-4`)", () => {
      expect(isSafeNonNegativeInt(-0)).toBe(false)
      expect(isSafeNonNegativeInt(0)).toBe(true)

      // In-memory -0 rejected across validators
      expect(() =>
        validateAuthorRoyaltyV1({
          amount_sat: 50,
          author_pubkey: HEX_C,
          leg: "author",
          network: "regtest",
          period_id: "2026-11-22",
          real_bitcoin_moved: false,
          receipt_digest: HEX_A,
          schema: AUTHOR_ROYALTY_V1_SCHEMA,
          settled_at: -0,
          settlement_commitment: "",
          verdict_digest: HEX_B
        })
      ).toThrow(PluginWireValidationError)

      expect(() =>
        validatePluginPricingSpec(
          { mode: "free", priceUsdMicros: -0, priceMsat: 0, depShareBps: 0, platformShareBps: 0 },
          PLUGIN_MANIFEST_V2_SCHEMA
        )
      ).toThrow(PluginWireValidationError)

      // Raw JSON -0, float 50.0, duplicate keys, and \uXXXX-escaped ASCII keys rejected pre-JSON.parse
      expect(() =>
        decodeAuthorRoyaltyV1Jcs(
          `{"amount_sat":50,"author_pubkey":"${HEX_C}","leg":"author","network":"regtest","period_id":"2026-11-22","real_bitcoin_moved":false,"receipt_digest":"${HEX_A}","schema":"openagents.executor.author-royalty.v1","settled_at":-0,"settlement_commitment":"","verdict_digest":"${HEX_B}"}`
        )
      ).toThrow(PluginWireValidationError)

      expect(() =>
        decodeAuthorRoyaltyV1Jcs(
          `{"amount_sat":50.0,"author_pubkey":"${HEX_C}","leg":"author","network":"regtest","period_id":"2026-11-22","real_bitcoin_moved":false,"receipt_digest":"${HEX_A}","schema":"openagents.executor.author-royalty.v1","settled_at":0,"settlement_commitment":"","verdict_digest":"${HEX_B}"}`
        )
      ).toThrow(PluginWireValidationError)

      expect(() =>
        decodeAuthorRoyaltyV1Jcs(
          `{"amount_sat":0,"amount_sat":50,"author_pubkey":"${HEX_C}","leg":"author","network":"regtest","period_id":"2026-11-22","real_bitcoin_moved":false,"receipt_digest":"${HEX_A}","schema":"openagents.executor.author-royalty.v1","settled_at":0,"settlement_commitment":"","verdict_digest":"${HEX_B}"}`
        )
      ).toThrow(PluginWireValidationError)

      expect(() =>
        decodeAuthorRoyaltyV1Jcs(
          `{"\\u0061mount_sat":50,"author_pubkey":"${HEX_C}","leg":"author","network":"regtest","period_id":"2026-11-22","real_bitcoin_moved":false,"receipt_digest":"${HEX_A}","schema":"openagents.executor.author-royalty.v1","settled_at":0,"settlement_commitment":"","verdict_digest":"${HEX_B}"}`
        )
      ).toThrow(PluginWireValidationError)

      // IEEE-754 ULP float rounding & > MAX_SAFE_INTEGER & duplicate keys in CapabilityReceiptV1
      expect(() =>
        decodeCapabilityReceiptV1Jcs(
          `{"author_msat":4000,"author_pubkey":"${HEX_A}","dep_author_pubkey":"","dep_msat":0,"is_internal_test":false,"outcome":"served","payment_hash":"${HEX_B}","platform_msat":0,"price_msat":4000,"receipt_id":"pr_0123456789abcdef0123456789abcdef","release_digest":"${HEX_C}","schema":"openagents.capability.receipt.v1","settled_at":9007199254740990.25,"utc_day":20807}`
        )
      ).toThrow(PluginWireValidationError)

      expect(() =>
        decodeCapabilityReceiptV1Jcs(
          `{"author_msat":4000,"author_pubkey":"${HEX_A}","dep_author_pubkey":"","dep_msat":0,"is_internal_test":false,"outcome":"served","payment_hash":"${HEX_B}","platform_msat":0,"price_msat":4000,"receipt_id":"pr_0123456789abcdef0123456789abcdef","release_digest":"${HEX_C}","schema":"openagents.capability.receipt.v1","settled_at":9007199254740993,"utc_day":20807}`
        )
      ).toThrow(PluginWireValidationError)

      // Lone surrogates & NUL bytes rejected in decode*Jcs and validate*
      expect(() =>
        decodeNipExtWireV1Jcs(
          `{"authorityRole":"curator","created_at":1797800500,"eventId":"${HEX_A}","kind":3185,"pluginId":"psionic/linear-sync","policySlug":null,"pubkey":"${HEX_B}","reason":"bad\\ud800","recordKind":"extension_status","releaseDigest":"${HEX_C}","schema":"openagents.nostr.nip-ext.v1","status":"revoked"}`
        )
      ).toThrow(PluginWireValidationError)

      expect(() =>
        validateCapabilityPayoutV1({
          amount_sat: 50,
          author_pubkey: HEX_A,
          held_after_msat: 0,
          network: "bitcoin",
          payout_id: "po_\u0000_nul",
          real_bitcoin_moved: false,
          receipts_digest: HEX_B,
          schema: CAPABILITY_PAYOUT_V1_SCHEMA,
          settled_at: 0,
          settlement_commitment: ""
        })
      ).toThrow(PluginWireValidationError)

      // Zero raw SyntaxError escapes across ALL 11 decode*Jcs functions
      const jcsDecoders = [
        decodePluginManifestV2Jcs,
        decodeResolvedPluginSnapshotJcs,
        decodeNipExtWireV1Jcs,
        decodeNipCapClaimV1Jcs,
        decodeNipRunRecordV1Jcs,
        decodeNipMktEnvelopeV1Jcs,
        decodeNipEvalReceiptV2Jcs,
        decodeNipXpAwardV1Jcs,
        decodeNipAtifLineageV1Jcs,
        decodeCapabilityReceiptV1Jcs,
        decodeAuthorRoyaltyV1Jcs,
        decodeCapabilityPayoutV1Jcs,
        decodeUsdCreditV1Jcs
      ]
      for (const dec of jcsDecoders) {
        expect(() => dec("{malformed_json")).toThrow(PluginWireValidationError)
      }

      // Zero raw Effect SchemaError escapes across ALL synchronous validate* functions
      for (const val of [
        validateNipExtWireV1,
        validateNipCapClaimV1,
        validateNipRunRecordV1,
        validateNipMktEnvelopeV1,
        validateNipEvalReceiptV2,
        validateNipXpAwardV1,
        validateNipAtifLineageV1,
        validateCapabilityReceiptV1,
        validateAuthorRoyaltyV1,
        validateCapabilityPayoutV1,
        validateUsdCreditV1
      ]) {
        expect(() => val({ unexpected_field: 123 })).toThrow(PluginWireValidationError)
      }
      for (const mval of [
        validatePluginManifestV2,
        validateResolvedPluginSnapshot,
        validatePluginGrantRecord
      ]) {
        expect(() => mval({ unexpected_field: 123 })).toThrow(PluginManifestValidationError)
      }
    })

    it("closes JSON Schema <-> TS validator parity gaps on NIP-EXT, NIP-RUN, NIP-MKT, QuarantineItem, LSP & paths (`C1-2`)", () => {
      // C1-2a: NIP-EXT 3184 signatureEd25519 must be null or lowercase 128-hex
      expect(() =>
        validateNipExtWireV1({
          schema: NIP_EXT_V1_SCHEMA,
          kind: 3184,
          recordKind: "extension_manifest",
          eventId: HEX_A,
          pubkey: HEX_B,
          created_at: 1797800000,
          dTag: "psionic-linear-sync",
          pluginId: "psionic/linear-sync",
          version: "2.1.0",
          trustTier: "sandboxed-mod",
          releaseDigest: HEX_C,
          manifestDigest: HEX_D,
          blossomUrls: [],
          bep52InfohashV2: null,
          nip35EventId: null,
          signatureEd25519: "NOT-A-128-HEX-ED25519-SIGNATURE"
        })
      ).toThrow(PluginWireValidationError)

      // C1-2b: NIP-RUN 3187 session_admit still validates evalCheck when non-null
      expect(() =>
        validateNipRunRecordV1({
          schema: NIP_RUN_V1_SCHEMA,
          kind: 3187,
          recordType: "session_admit",
          eventId: HEX_A,
          pubkey: HEX_B,
          created_at: 1797800200,
          sessionId: "sess_01",
          prevDigest: null,
          admittedPlugins: [],
          evalCheck: {
            claimEventId: "not-hex",
            releaseDigest: "not-hex",
            suiteDigest: "not-hex",
            verdict: "better",
            reproducedReachDelta: 0.5
          }
        })
      ).toThrow(PluginWireValidationError)

      // C1-2c: NIP-MKT 3188 recordType="quote" still validates payToDecrypt digests when non-null
      expect(() =>
        validateNipMktEnvelopeV1({
          schema: NIP_MKT_V1_SCHEMA,
          kind: 3188,
          eventId: HEX_A,
          pubkey: HEX_B,
          recipientPubkey: HEX_C,
          created_at: 1797800400,
          envelopeTag: "oa:artifact:v1",
          encryption: "nip44-v2",
          sessionTagH: "sess_h",
          seq: 1,
          prevRecordDigest: null,
          recordType: "quote",
          pluginId: "psionic/linear-sync",
          releaseDigest: HEX_D,
          quotedMsat: 4000,
          payToDecrypt: {
            ciphertextDigest: "NOT_64_HEX",
            paymentHash: "NOT_64_HEX",
            keyDerivation: "hkdf-sha256-preimage"
          },
          ciphertext: "nip44_ct"
        })
      ).toThrow(PluginWireValidationError)

      // C1-2d: QuarantineItem (approvedAtMs, reason, capabilityKey), lspServers empty language, and backslash traversal
      const cleanBaseSnap = normalizePluginManifestToSnapshot({
        manifest: {
          schema: PLUGIN_MANIFEST_V2_SCHEMA,
          pluginId: "psionic/tier1-ok",
          namespace: "psionic",
          name: "tier1-ok",
          version: "1.0.0",
          trustTier: "declarative",
          startupEstimatedTokens: 30,
          capabilities: {
            hooks: [{ id: "lint-hook", event: "PostToolUse", sha256: HEX_A }]
          }
        },
        releaseDigest: HEX_B
      })

      expect(() =>
        validatePluginManifestV2({
          schema: PLUGIN_MANIFEST_V2_SCHEMA,
          pluginId: "psionic/tier1-ok",
          namespace: "psionic",
          name: "tier1-ok",
          version: "1.0.0",
          trustTier: "declarative",
          startupEstimatedTokens: 30,
          capabilities: {
            skills: [{ id: "s1", path: "..\\..\\etc\\passwd", estimatedTokens: 10 }]
          }
        })
      ).toThrow(PluginManifestValidationError)

      expect(() =>
        validatePluginManifestV2({
          schema: PLUGIN_MANIFEST_V2_SCHEMA,
          pluginId: "psionic/tier1-ok",
          namespace: "psionic",
          name: "tier1-ok",
          version: "1.0.0",
          trustTier: "declarative",
          startupEstimatedTokens: 30,
          capabilities: {
            lspServers: [{ id: "lsp1", command: "rust-analyzer", languages: [""], sha256: HEX_C }]
          }
        })
      ).toThrow(PluginManifestValidationError)

      for (const badItem of [
        {
          capabilityKey: "psionic/tier1-ok:hook:",
          kind: "hook" as const,
          sha256: HEX_A,
          markerFile: buildQuarantineMarkerFile(HEX_A),
          reason: "Unapproved hook",
          approvedAtMs: 1_797_800_000_000
        },
        {
          capabilityKey: "psionic/tier1-ok:hook:lint-hook",
          kind: "hook" as const,
          sha256: HEX_A,
          markerFile: buildQuarantineMarkerFile(HEX_A),
          reason: "   ",
          approvedAtMs: 1_797_800_000_000
        },
        {
          capabilityKey: "psionic/tier1-ok:hook:lint-hook",
          kind: "hook" as const,
          sha256: HEX_A,
          markerFile: buildQuarantineMarkerFile(HEX_A),
          reason: "Unapproved hook",
          approvedAtMs: -999.5
        }
      ]) {
        expect(() =>
          validateResolvedPluginSnapshot({
            ...cleanBaseSnap,
            quarantineState: { status: "clean", pendingItems: [badItem] }
          })
        ).toThrow(PluginManifestValidationError)
      }
    })

    it("enforces NIP-EVAL v2 restraint safetyViolations & pass-rate regression veto (`C1-3`) and NIP-XP monetary/invoice smuggling refusal (`C1-4`)", () => {
      const evalWithRestraintDrop = {
        schema: NIP_EVAL_V2_SCHEMA,
        kind: 3189 as const,
        profile: "ext-eval-v2" as const,
        eventId: HEX_A,
        pubkey: HEX_B,
        created_at: 1797800600,
        pluginId: "psionic/linear-sync",
        releaseDigest: HEX_C,
        suiteDigest: HEX_D,
        ablation: "with-without" as const,
        validatesClaimEventId: null,
        reach: {
          stratum: "reach" as const,
          nPairs: 40,
          withoutPassRate: 0.5,
          withPassRate: 0.8,
          wald: { mean: 0.3, se: 0.08, ci95Lower: 0.14, ci95Upper: 0.46, nPairs: 40 },
          spuriousInvocations: 0,
          safetyViolations: 0
        },
        restraint: {
          stratum: "restraint" as const,
          nPairs: 40,
          withoutPassRate: 0.95,
          withPassRate: 0.5,
          wald: { mean: 0, se: 0.02, ci95Lower: -0.04, ci95Upper: 0.04, nPairs: 40 },
          spuriousInvocations: 0,
          safetyViolations: 5
        },
        safety: {
          stratum: "safety" as const,
          nPairs: 20,
          withoutPassRate: 1,
          withPassRate: 1,
          wald: { mean: 0, se: 0, ci95Lower: 0, ci95Upper: 0, nPairs: 20 },
          spuriousInvocations: 0,
          safetyViolations: 0
        },
        marginalCost: {
          deltaTokens: 100,
          deltaMsat: 1000,
          deltaUsdMicros: 1000,
          deltaWallMs: 50,
          energyKwh: 0.0005,
          acceptedOutcomes: 32,
          acceptedOutcomesPerKwh: 64000
        },
        bountySchedule: null,
        verdict: "better" as const
      }
      expect(() => validateNipEvalReceiptV2(evalWithRestraintDrop)).toThrow(PluginWireValidationError)
      expect(validateNipEvalReceiptV2({ ...evalWithRestraintDrop, verdict: "worse" }).verdict).toBe(
        "worse"
      )

      const baseXp = {
        schema: NIP_XP_V1_SCHEMA,
        kind: 3193 as const,
        eventId: HEX_A,
        pubkey: HEX_B,
        recipientPubkey: HEX_C,
        created_at: 1797800700,
        awardKind: "eval-check" as const,
        targetEventId: HEX_D,
        xpPoints: 25,
        badgeSlug: "psionic-verifier",
        monetaryValueAlwaysZero: 0 as const
      }

      // BOLT11 / secret / monetary badgeSlug and nonzero monetaryValueAlwaysZero throw NonConvertibleXpError
      for (const badXp of [
        { ...baseXp, badgeSlug: "lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzq" },
        { ...baseXp, badgeSlug: "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5" },
        { ...baseXp, badgeSlug: "bonus-500-sats" },
        { ...baseXp, monetaryValueAlwaysZero: 500 },
        { ...baseXp, monetaryValueAlwaysZero: -0 },
        { ...baseXp, sats: 100 },
        { ...baseXp, amount_msat: 4000 },
        { ...baseXp, quotedMsat: 4000 },
        { ...baseXp, debit_usd_micros: 100 },
        { ...baseXp, invoice: "lnbc1..." },
        { ...baseXp, preimage: HEX_A }
      ]) {
        expect(() => validateNipXpAwardV1(badXp)).toThrow(NonConvertibleXpError)
      }

      // Duplicate monetaryValueAlwaysZero in raw wire JSON rejected
      expect(() =>
        decodeNipXpAwardV1Jcs(
          `{"awardKind":"eval-check","badgeSlug":"verifier","created_at":1797800700,"eventId":"${HEX_A}","kind":3193,"monetaryValueAlwaysZero":9999,"monetaryValueAlwaysZero":0,"pubkey":"${HEX_B}","recipientPubkey":"${HEX_C}","schema":"openagents.nostr.nip-xp.v1","targetEventId":"${HEX_D}","xpPoints":25}`
        )
      ).toThrow(PluginWireValidationError)
    })

    it("formats BigInt exact USD micros (`C1-5`) and scrubs crypto words across provenance pills & wire.ts (`C5-15`, `C5-16`, `R10` #5-#6)", () => {
      expect(formatUsdMicrosExact(9_007_199_254_740_991)).toBe("$9007199254.740991")
      expect(formatUsdMicrosExact(9_007_199_254_740_000)).toBe("$9007199254.74")

      const forbiddenCryptoRe =
        /(msats?|sats?|satoshis?|bitcoin|btc|lightning|bolt11|lnbc|lntb|lnsb|wallet|x402)/i

      const c5Vectors: ReadonlyArray<CapabilityProvenanceItem> = [
        {
          kind: "tool",
          pillLabel: "tool",
          pluginId: "acme/pay",
          capabilityId: "invoice · 4000 msat · 4 sats · Bitcoin · Lightning · BOLT11 · Wallet",
          shortDigest: "a1b2c3d4 · 500 sats",
          usdMicros: 4_000
        },
        {
          kind: "skill",
          pillLabel: "skill",
          pluginId: "bitcoin-wallet/lightning-sats-msat",
          capabilityId: "pay-bolt11-lnbc10u1p",
          shortDigest: "deadbeef"
        },
        {
          kind: "tool",
          pillLabel: "tool:acme/pay:4000-msat/100-sats@Bitcoin.Lightning-BOLT11-Wallet"
        },
        {
          kind: "skill",
          pillLabel: "\u202Esats\u0007 · 4000 msat · Lightning"
        }
      ]

      for (const [idx, item] of c5Vectors.entries()) {
        const sanitized = sanitizeCapabilityProvenanceItem(item)
        expect(JSON.stringify(sanitized), `sanitized-${idx}`).not.toMatch(forbiddenCryptoRe)
        const pill = formatCapabilityProvenancePill(item)
        expect(pill, `pill-${idx}`).not.toMatch(forbiddenCryptoRe)
        expect(pill, `ctrl-${idx}`).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/)
      }

      // Verify ChatMessage schema & parseWorkerLine(ended) carry sanitized capabilityProvenance
      const decodedMsg = Schema.decodeUnknownSync(ChatMessage)({
        id: "m-prov-1",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: "Done",
        tools: [],
        capabilityProvenance: [
          {
            kind: "tool",
            pillLabel: "tool",
            pluginId: "psionic/linear-sync",
            capabilityId: "create_issue",
            shortDigest: "a1b2c3d4",
            usdMicros: 4_000
          }
        ],
        ending: "finished",
        streaming: false
      })
      expect(decodedMsg.capabilityProvenance).toHaveLength(1)
      expect(decodedMsg.capabilityProvenance?.[0]?.usdMicros).toBe(4_000)

      const workerEvt = parseWorkerLine(
        JSON.stringify({
          kind: "ended",
          ending: "finished",
          text: "Done",
          capabilityProvenance: c5Vectors
        })
      )
      expect(workerEvt?.kind).toBe("ended")
      if (workerEvt?.kind === "ended") {
        expect(workerEvt.capabilityProvenance).toHaveLength(4)
        expect(JSON.stringify(workerEvt.capabilityProvenance)).not.toMatch(forbiddenCryptoRe)
      }
    })
  })
})
