/**
 * Wave 3 (`TC-06`, `#14959`) — Production 3-Trainer Psionic Gym Promotion Pipeline
 * (`NIP-RUN` `3187` + Primary & Chronologically-After Disjoint Held-Out `NIP-EVAL` `3189`
 * -> `assertPsionicDefaultsPromotion` -> Persisted `NIP-CAP` `30180` in `psionic-defaults`).
 *
 * Strictly pure Effect composition (`0` interior `Effect.run*` escapes, `0` unregistered `*.vN` literals).
 */
import fs from "node:fs"
import path from "node:path"
import { getPublicKeyHex } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  DEFAULT_FREE_PLUGIN_PRICING,
  NIP_CAP_CLAIM_KIND,
  NIP_CAP_V1_SCHEMA,
  NIP_EXT_MANIFEST_KIND,
  NIP_EXT_V1_SCHEMA,
  NIP_RUN_JOURNAL_KIND,
  NIP_RUN_V1_SCHEMA,
  PSIONIC_DEFAULTS_POLICY_SLUG,
  encodeNipCapClaimV1Jcs,
  isNonZeroLowerHex64,
  normalizePluginCapabilities,
  validateNipCapClaimV1,
  validateNipExtWireV1,
  validateNipRunRecordV1,
  type NipCapClaimV1,
  type NipEvalBountySchedule,
  type NipEvalReceiptV2,
  type NipExtExtensionManifestV1,
  type NipExtStatusEventV1,
  type NipRunRecordV1,
  type NipXpAwardV1,
  type PluginManifestV2
} from "@openagentsinc/shared/plugin-vnext.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Effect from "effect/Effect"
import { loadPluginManifestFile, resolvePluginManifestPath } from "../manifest.ts"
import {
  recordPromotedDefaultPlugin,
  type PersistedPromotedDefaultRecord
} from "../promotedDefaultsCatalog.ts"
import type { QuarantineOptions } from "../quarantine.ts"
import { assertDisputePayoutParity } from "./extEvalV2.ts"
import {
  PromotionGateRejectedError,
  REQUIRED_INDEPENDENT_TRAINER_CHECKS,
  assertPsionicDefaultsPromotion,
  mintVerifierNipXpAward,
  settleVerifierOutcomeWithParity,
  type PromotionGateResult,
  type VerifierPayoutSettlement
} from "./promotionGate.ts"
import {
  PsionicGymError,
  type EvaluateCandidatePluginOptions,
  type PluginEvalReport,
  type PluginValidateReport
} from "./runnerShared.ts"

export interface PromoteCandidatePluginOptions extends QuarantineOptions {
  readonly primarySuitePath?: string | undefined
  readonly heldoutSuitePath?: string | undefined
  readonly authorPubkey?: string | undefined
  readonly trainerPubkeys?: ReadonlyArray<string> | undefined
  readonly validatorPubkey?: string | undefined
  readonly curatorPubkey?: string | undefined
  readonly bountySchedule?: NipEvalBountySchedule | undefined
  readonly createdAtSec?: number | undefined
  readonly extensionManifest?: NipExtExtensionManifestV1 | undefined
  readonly statusEvents?: ReadonlyArray<NipExtStatusEventV1> | undefined
  readonly extraXpAwards?: ReadonlyArray<unknown> | undefined
  readonly persistToDefaults?: boolean | undefined
  readonly evalOptions?:
    | Omit<
        EvaluateCandidatePluginOptions,
        "suitePath" | "evaluatorPubkey" | "createdAtSec" | "validatesClaimEventId"
      >
    | undefined
}

export interface MultiTrainerPromotionReport {
  readonly ok: true
  readonly policySlug: typeof PSIONIC_DEFAULTS_POLICY_SLUG
  readonly pluginId: string
  readonly version: string
  readonly releaseDigest: string
  readonly extensionManifest: NipExtExtensionManifestV1
  readonly claim: NipCapClaimV1
  readonly claimJcs: string
  readonly primaryEval: PluginEvalReport
  readonly heldoutEval: PluginEvalReport
  readonly trainerEvalReports: ReadonlyArray<PluginEvalReport>
  readonly trainerChecks: ReadonlyArray<NipRunRecordV1>
  readonly verifierSettlements: ReadonlyArray<VerifierPayoutSettlement>
  readonly xpAwards: ReadonlyArray<NipXpAwardV1>
  readonly promotion: PromotionGateResult
  readonly persistedCatalogPath: string | null
  readonly persistedRecord: PersistedPromotedDefaultRecord | null
}

const DEFAULT_PARITY_BOUNTY_SCHEDULE: NipEvalBountySchedule = {
  confirmRewardMsat: 1_000,
  disputeRewardMsat: 1_000,
  confirmRewardUsdMicros: 1_000,
  disputeRewardUsdMicros: 1_000
}

function deriveDeterministicSecpPubkey(domainTag: string): string {
  const privHex = sha256Hex(Buffer.from(domainTag, "utf8"))
  return getPublicKeyHex(privHex)
}

function resolveDistinctActorPubkeys(
  manifest: PluginManifestV2,
  options: PromoteCandidatePluginOptions
): {
  readonly authorPubkey: string
  readonly trainerPubkeys: ReadonlyArray<string>
  readonly validatorPubkey: string
  readonly curatorPubkey: string
} {
  const authorPubkey =
    options.authorPubkey && isNonZeroLowerHex64(options.authorPubkey.trim().toLowerCase())
      ? options.authorPubkey.trim().toLowerCase()
      : manifest.signerPubkey && isNonZeroLowerHex64(manifest.signerPubkey.trim().toLowerCase())
        ? manifest.signerPubkey.trim().toLowerCase()
        : deriveDeterministicSecpPubkey(`openagents.psionic-gym.author.v1:${manifest.pluginId}`)

  const trainerPubkeys: Array<string> = []
  if (options.trainerPubkeys && options.trainerPubkeys.length > 0) {
    for (const raw of options.trainerPubkeys) {
      const clean = raw.trim().toLowerCase()
      if (isNonZeroLowerHex64(clean)) {
        trainerPubkeys.push(clean)
      }
    }
  } else {
    let salt = 0
    while (trainerPubkeys.length < REQUIRED_INDEPENDENT_TRAINER_CHECKS) {
      const cand = deriveDeterministicSecpPubkey(
        `openagents.psionic-gym.trainer.v1:${salt}:${manifest.pluginId}`
      )
      salt += 1
      if (cand !== authorPubkey && !trainerPubkeys.includes(cand)) {
        trainerPubkeys.push(cand)
      }
    }
  }

  let validatorPubkey =
    options.validatorPubkey && isNonZeroLowerHex64(options.validatorPubkey.trim().toLowerCase())
      ? options.validatorPubkey.trim().toLowerCase()
      : deriveDeterministicSecpPubkey(`openagents.psionic-gym.validator2.v1:${manifest.pluginId}`)
  if (!options.validatorPubkey && validatorPubkey === authorPubkey) {
    validatorPubkey = deriveDeterministicSecpPubkey(
      `openagents.psionic-gym.validator2.alt.v1:${manifest.pluginId}`
    )
  }

  const curatorPubkey =
    options.curatorPubkey && isNonZeroLowerHex64(options.curatorPubkey.trim().toLowerCase())
      ? options.curatorPubkey.trim().toLowerCase()
      : deriveDeterministicSecpPubkey("openagents.psionic-gym.curator.v1")

  return {
    authorPubkey,
    trainerPubkeys,
    validatorPubkey,
    curatorPubkey
  }
}

function resolveHeldoutSuitePath(
  resolvedDir: string,
  manifest: PluginManifestV2,
  primarySuitePath: string,
  explicitHeldoutPath?: string | undefined
): string | undefined {
  if (explicitHeldoutPath) {
    return path.resolve(resolvedDir, explicitHeldoutPath)
  }
  const defaultHeldout = path.join(resolvedDir, "eval", "heldout-suite.json")
  if (
    fs.existsSync(defaultHeldout) &&
    path.resolve(defaultHeldout) !== path.resolve(primarySuitePath)
  ) {
    return defaultHeldout
  }
  const suites = normalizePluginCapabilities(manifest.capabilities).evalSuites
  for (const s of suites) {
    const cand = path.resolve(resolvedDir, ...s.path.split("/"))
    if (fs.existsSync(cand) && cand !== path.resolve(primarySuitePath)) {
      return cand
    }
  }
  return undefined
}

export function createMultiTrainerPromotionEffect(deps: {
  readonly validate: (pluginDir: string) => Effect.Effect<PluginValidateReport>
  readonly evaluateWithWithout: (
    pluginDir: string,
    options?: EvaluateCandidatePluginOptions
  ) => Effect.Effect<PluginEvalReport, PsionicGymError>
}) {
  return (
    pluginDir: string,
    options: PromoteCandidatePluginOptions = {}
  ): Effect.Effect<MultiTrainerPromotionReport, PsionicGymError | PromotionGateRejectedError> =>
    Effect.gen(function* () {
      const resolvedDir = path.resolve(pluginDir)
      const validation = yield* deps.validate(resolvedDir)
      const manifestPath = resolvePluginManifestPath(resolvedDir)
      if (!validation.ok || !manifestPath || !validation.releaseDigest) {
        return yield* new PsionicGymError({
          reason: "manifest_invalid",
          message:
            validation.errors.join("; ") ||
            `Candidate plugin '${resolvedDir}' failed Psionic Gym validation.`
        })
      }

      const manifest = loadPluginManifestFile(manifestPath, { allowLegacyV1: false })
      const releaseDigest = validation.releaseDigest
      const caps = normalizePluginCapabilities(manifest.capabilities)
      const primarySuitePath = options.primarySuitePath
        ? path.resolve(resolvedDir, options.primarySuitePath)
        : caps.evalSuites[0]
          ? path.resolve(resolvedDir, ...caps.evalSuites[0].path.split("/"))
          : path.join(resolvedDir, "eval", "suite.json")

      const heldoutSuitePath = resolveHeldoutSuitePath(
        resolvedDir,
        manifest,
        primarySuitePath,
        options.heldoutSuitePath
      )
      if (!heldoutSuitePath || !fs.existsSync(heldoutSuitePath)) {
        return yield* new PromotionGateRejectedError({
          policySlug: PSIONIC_DEFAULTS_POLICY_SLUG,
          pluginId: manifest.pluginId,
          releaseDigest,
          rejectionCodes: ["missing_chronological_disjoint_second_suite"],
          message: `Candidate '${manifest.pluginId}' is missing a disjoint held-out benchmark suite (expected eval/heldout-suite.json or --heldout-suite).`
        })
      }

      const bountySchedule = yield* Effect.try({
        try: () =>
          assertDisputePayoutParity(options.bountySchedule ?? DEFAULT_PARITY_BOUNTY_SCHEDULE),
        catch: (err) =>
          new PromotionGateRejectedError({
            policySlug: PSIONIC_DEFAULTS_POLICY_SLUG,
            pluginId: manifest.pluginId,
            releaseDigest,
            rejectionCodes: ["dispute_payout_parity_violation"],
            message: err instanceof Error ? err.message : String(err)
          })
      })

      const actors = resolveDistinctActorPubkeys(manifest, options)
      const baseCreatedAt = Math.max(
        1_700_000_000,
        Math.trunc(options.createdAtSec ?? Math.floor(Date.now() / 1_000))
      )

      // 1. Primary two-arm (`with` vs `without`) Reach & Restraint evaluation
      const primaryEval = yield* deps.evaluateWithWithout(resolvedDir, {
        ...options.evalOptions,
        ablation: "with-without",
        suitePath: primarySuitePath,
        evaluatorPubkey: actors.authorPubkey,
        createdAtSec: baseCreatedAt,
        bountySchedule
      })

      const dTag = manifest.pluginId.replace("/", "__")
      const manifestDigest = sha256Hex(fs.readFileSync(manifestPath))
      const rawExtManifest =
        options.extensionManifest ??
        validateNipExtWireV1({
          schema: NIP_EXT_V1_SCHEMA,
          kind: NIP_EXT_MANIFEST_KIND,
          recordKind: "extension_manifest",
          eventId: sha256Hex(
            Buffer.from(`nip-ext:${manifest.pluginId}:${releaseDigest}:${baseCreatedAt}`, "utf8")
          ),
          pubkey: actors.authorPubkey,
          created_at: baseCreatedAt - 5,
          dTag,
          pluginId: manifest.pluginId,
          version: manifest.version,
          trustTier: manifest.trustTier,
          releaseDigest,
          manifestDigest,
          blossomUrls: [],
          bep52InfohashV2: null,
          nip35EventId: null,
          signatureEd25519: manifest.signatureEd25519 ?? null
        })
      if (rawExtManifest.recordKind !== "extension_manifest") {
        return yield* new PromotionGateRejectedError({
          policySlug: PSIONIC_DEFAULTS_POLICY_SLUG,
          pluginId: manifest.pluginId,
          releaseDigest,
          rejectionCodes: ["wire_validation_failed"],
          message: "Expected extension_manifest recordKind."
        })
      }

      const claimCreatedAt = baseCreatedAt + 5
      const claim = validateNipCapClaimV1({
        schema: NIP_CAP_V1_SCHEMA,
        kind: NIP_CAP_CLAIM_KIND,
        eventId: sha256Hex(
          Buffer.from(
            `nip-cap:${manifest.pluginId}:${releaseDigest}:${primaryEval.receipt.eventId}:${claimCreatedAt}`,
            "utf8"
          )
        ),
        pubkey: actors.authorPubkey,
        created_at: claimCreatedAt,
        dTag,
        pluginId: manifest.pluginId,
        releaseDigest,
        trustTier: manifest.trustTier,
        nipExtEventId: rawExtManifest.eventId,
        evalReceiptEventId: primaryEval.receipt.eventId,
        suiteDigest: primaryEval.suiteDigest,
        pricing: manifest.pricing ?? DEFAULT_FREE_PLUGIN_PRICING,
        x402Supported: (manifest.pricing?.mode ?? "free") === "per-call",
        nipMktSupported: true
      })
      const claimJcs = encodeNipCapClaimV1Jcs(claim)

      // 2. Execute >= 3 independent deterministic trainer reproductions (`NIP-RUN` `3187`)
      const trainerEvalReports: Array<PluginEvalReport> = []
      const trainerChecks: Array<NipRunRecordV1> = []
      const verifierSettlements: Array<VerifierPayoutSettlement> = []
      const xpAwards: Array<NipXpAwardV1> = []

      for (let idx = 0; idx < actors.trainerPubkeys.length; idx += 1) {
        const trainerPubkey = actors.trainerPubkeys[idx]!
        const trainerEval = yield* deps.evaluateWithWithout(resolvedDir, {
          ...options.evalOptions,
          ablation: "with-without",
          suitePath: primarySuitePath,
          evaluatorPubkey: trainerPubkey,
          createdAtSec: claimCreatedAt + 2 + idx,
          bountySchedule
        })
        trainerEvalReports.push(trainerEval)

        const reproducedReachDelta = Math.max(
          0,
          Math.round(trainerEval.receipt.reach.wald.mean * trainerEval.receipt.reach.nPairs)
        )
        const trainerRunRecord = validateNipRunRecordV1({
          schema: NIP_RUN_V1_SCHEMA,
          kind: NIP_RUN_JOURNAL_KIND,
          recordType: "eval_check",
          eventId: sha256Hex(
            Buffer.from(
              `nip-run:${claim.eventId}:${trainerPubkey}:${trainerEval.receipt.eventId}`,
              "utf8"
            )
          ),
          pubkey: trainerPubkey,
          created_at: claimCreatedAt + 2 + idx,
          sessionId: `gym-trainer-${idx}-${dTag}`,
          prevDigest: null,
          admittedPlugins: [
            {
              pluginId: manifest.pluginId,
              releaseDigest,
              trustTier: manifest.trustTier
            }
          ],
          evalCheck: {
            claimEventId: claim.eventId,
            releaseDigest,
            suiteDigest: trainerEval.suiteDigest,
            verdict: trainerEval.receipt.verdict,
            reproducedReachDelta
          }
        })
        trainerChecks.push(trainerRunRecord)

        const verifierOutcome: "confirm" | "dispute" =
          trainerEval.receipt.verdict === "worse" ? "dispute" : "confirm"
        const settlement = settleVerifierOutcomeWithParity({
          bountySchedule,
          verifierPubkey: trainerPubkey,
          authorPubkey: actors.authorPubkey,
          outcome: verifierOutcome,
          verifiedValid: trainerEval.receipt.verdict !== "neutral"
        })
        verifierSettlements.push(settlement)

        if (trainerPubkey !== actors.authorPubkey) {
          const mintedXp = mintVerifierNipXpAward({
            issuerPubkey: actors.curatorPubkey,
            recipientPubkey: trainerPubkey,
            created_at: claimCreatedAt + 10 + idx,
            awardKind: verifierOutcome === "dispute" ? "eval-dispute" : "eval-check",
            targetEventId: trainerRunRecord.eventId
          })
          xpAwards.push(mintedXp.award)
        }
      }

      // 3. Chronologically-later (`created_at > claim.created_at`) disjoint held-out 2nd-suite validation (`3189`)
      const heldoutCreatedAt = claimCreatedAt + 25
      const heldoutEval = yield* deps.evaluateWithWithout(resolvedDir, {
        ...options.evalOptions,
        ablation: "with-without",
        suitePath: heldoutSuitePath,
        evaluatorPubkey: actors.validatorPubkey,
        createdAtSec: heldoutCreatedAt,
        validatesClaimEventId: claim.eventId,
        bountySchedule
      })

      // 4. Enforce all 4 `psionic-defaults` promotion gates (`assertPsionicDefaultsPromotion`)
      const promotion = yield* Effect.try({
        try: () =>
          assertPsionicDefaultsPromotion({
            extensionManifest: rawExtManifest,
            statusEvents: options.statusEvents,
            claim,
            primaryEvalReceipt: primaryEval.receipt satisfies NipEvalReceiptV2,
            bountySchedule,
            trainerChecks,
            validationEvals: [
              {
                receipt: heldoutEval.receipt,
                nostrTags: [["validates", claim.eventId]]
              }
            ],
            xpAwards: [...xpAwards, ...(options.extraXpAwards ?? [])]
          }),
        catch: (err) =>
          err instanceof PromotionGateRejectedError
            ? err
            : new PromotionGateRejectedError({
                policySlug: PSIONIC_DEFAULTS_POLICY_SLUG,
                pluginId: manifest.pluginId,
                releaseDigest,
                rejectionCodes: ["wire_validation_failed"],
                message: err instanceof Error ? err.message : String(err)
              })
      })

      let persistedCatalogPath: string | null = null
      let persistedRecord: PersistedPromotedDefaultRecord | null = null

      if (options.persistToDefaults !== false) {
        const toolNames = [
          ...new Set([
            ...caps.skills.map((s) => s.id),
            ...caps.commands.map((c) => c.id),
            ...caps.mods.map((m) => m.id)
          ])
        ]
        persistedRecord = {
          policySlug: PSIONIC_DEFAULTS_POLICY_SLUG,
          pluginId: manifest.pluginId,
          version: manifest.version,
          releaseDigest,
          sourceDir: resolvedDir,
          nipCapCoord: `30180:${claim.pubkey}:${claim.dTag}`,
          nipExtCoord: `3184:${rawExtManifest.pubkey}:${rawExtManifest.dTag}`,
          claim,
          claimJcs,
          verifiedTrainerPubkeys: promotion.verifiedTrainerPubkeys,
          validatingSecondSuiteEventIds: promotion.validatingSecondSuiteEventIds,
          toolNames,
          promotedAtSec: heldoutCreatedAt + 1
        }
        persistedCatalogPath = recordPromotedDefaultPlugin(persistedRecord, {
          homeDir: options.homeDir,
          pluginsRootDir: options.pluginsRootDir
        })
      }

      return {
        ok: true as const,
        policySlug: PSIONIC_DEFAULTS_POLICY_SLUG,
        pluginId: manifest.pluginId,
        version: manifest.version,
        releaseDigest,
        extensionManifest: rawExtManifest,
        claim,
        claimJcs,
        primaryEval,
        heldoutEval,
        trainerEvalReports,
        trainerChecks,
        verifierSettlements,
        xpAwards,
        promotion,
        persistedCatalogPath,
        persistedRecord
      }
    })
}
