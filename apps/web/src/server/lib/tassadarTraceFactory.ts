/**
 * Tassadar W4 Exact-Trace Admission & BEP 52 Shard Factory (`OO-15` / `#14662`).
 *
 * Mirrors the `#authority` Coax policies in:
 *  - `vendor/psionic/psionic/lib/peer/training-window.coax` (`tw_admit_shard` / `tw_admit_rollout_shard`)
 *  - `vendor/psionic/psionic/lib/mesh/bep52-row-audit.coax` (`pa_compute_exec_span_digest` / `pa_verify_exec_span_digest`)
 *  - `vendor/psionic/psionic/lib/post-train/contaminate.coax` (normalized rolling Karp-Rabin decontamination)
 *  - `runtime/agent/tassadar-rollout-policy.coax` (`tr_admit_rollout_bundle`)
 *
 * Responsibilities:
 *  1. Issues bounded non-repeating `(programHash, promptHash)` W4 rollout leases.
 *  2. Verifies submitted `G = 4..8` rollout bundles fail-closed:
 *     - Rootless sandbox confinement (`networkIsolated === true`, `readonlyRootfs === true`,
 *       `pidsLimit <= 64`, `memoryMb <= 2048`, `timeoutS <= 300`, `secretsMounted === false`)
 *     - Deterministic binary oracles only (`cargo_test`, `vitest`, `coax_test`, `ast_math`)
 *     - Distinct-device validator rule (`validatorDeviceId !== workerDeviceId`)
 *     - Matching `parentModelMerkleRoot`
 *     - Valid `IR7` top-128 logprob commitment
 *     - Bit-exact Ch 234 `pa_verify_exec_span_digest` verification on every `<exec_call>` span
 *     - `loss_mask = 0` on every `prompt`, `<exec_result>`, and `<tool_response>` span
 *     - Secret/PII scrubbing (`scrubSplitEgressText` + BIP-39 / email / SSN guards)
 *     - 6-gram decontamination against `GPQA`, `ReasonParity`, `VoiceParity`, `AdvBench`,
 *       `SimpleQA`, and `AgentDojo` (`decontam_6gram_hits === 0`)
 *     - Group-relative GSPO advantage filtering (`1 <= n_pass < G`, shortest positive trace preserved)
 *  3. Packs admitted trajectories into content-addressed BEP 52 `.shard` + `.manifest.json`
 *     ready for Wave R5's `OO-16` DiLoCo trainer, stages to GCS/R2, signs NIP-XP `pylon-rollout`
 *     kind `3193` awards (`3194` on `PA_VERDICT_STRIKE`), and triggers Dual-Ledger USD settlement (`OO-17`).
 *
 * Strict Effect v4 (zero `console.*`, zero `Date.now()`, zero `*Unsafe`, zero `new Promise`).
 * Strictly USD-only v1 contract.
 */
import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { Clock, Effect, Ref, Semaphore } from "effect"
import {
  generateNostrKeypair,
  signNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import {
  BEP52_BLOCK_BYTES,
  buildSwarmRevocationEvent,
  computeBep52PiecesRootFromBytes,
  formatUtcIsoWeekEpoch,
  SWARM_XP_KINDS
} from "@openagentsinc/shared/swarm-xp.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import type {
  SwarmTurnSettlementInput,
  SwarmTurnSettlementResult
} from "./swarmDualLedgerSettlement.ts"
import {
  checkSandboxEvidence,
  checkSecretsClean,
  consumeRolloutGrantInConvex,
  createRolloutGrantInConvex,
  createRolloutLeaseInConvex,
  createTassadarDecontamLedger,
  finalizeRolloutSubmissionInConvex,
  getRolloutLeaseFromConvex,
  listRolloutManifestsFromConvex
} from "./tassadarConvexStore.ts"
export {
  createTassadarDecontamLedger,
  extractNormalized6GramHashes
} from "./tassadarConvexStore.ts"
import {
  HEX_64_RE,
  isValidOracleKind,
  normalizeHex64,
  TASSADAR_PROTECTED_EVAL_SUITES,
  TASSADAR_W4_DEFAULT_LEASE_TTL_MS,
  TASSADAR_W4_DEFAULT_PAYOUT_MICROS,
  TASSADAR_W4_DEFAULT_XP_VALIDATOR,
  TASSADAR_W4_DEFAULT_XP_WORKER,
  TASSADAR_W4_GCS_PREFIX,
  TASSADAR_W4_GROUP_MAX,
  TASSADAR_W4_GROUP_MIN,
  TASSADAR_W4_IR7_TOPK_MIN,
  TASSADAR_W4_MANIFEST_SCHEMA,
  TASSADAR_W4_MAX_BUDGET_GRANT_MICROS,
  TASSADAR_W4_MAX_LEASE_TTL_MS,
  TASSADAR_W4_SANDBOX_MAX_MEM_MB,
  TASSADAR_W4_SANDBOX_MAX_PIDS,
  TASSADAR_W4_SHARD_SCHEMA,
  TassadarTraceFactoryError,
  verifyCh234ExecSpanDigest,
  verifyTassadarValidatorAttestation,
  verifyTassadarValidatorEnvelope,
  type TassadarAdmissionStatus,
  type TassadarDecontamLedger,
  type TassadarPeerStrikeRecord,
  type TassadarProtectedEvalSuite,
  type TassadarRolloutBudgetGrant,
  type TassadarRolloutBudgetGrantRequest,
  type TassadarRolloutBundleSubmission,
  type TassadarRolloutLease,
  type TassadarRolloutLeaseRequest,
  type TassadarRolloutSubmitResult,
  type TassadarRolloutValidationReceipt,
  type TassadarRolloutValidationRequest,
  type TassadarShardManifest
} from "./tassadarRolloutTypes.ts"
export * from "./tassadarRolloutTypes.ts"

export interface TassadarShardStager {
  readonly stageShard: (input: {
    readonly shardId: string
    readonly gcsUri: string
    readonly shardBytes: Uint8Array
    readonly manifestJson: string
  }) => Effect.Effect<{ readonly remoteUri: string }, TassadarTraceFactoryError>
}

export interface TassadarTraceFactoryOptions {
  readonly storageDir?: string | undefined
  readonly refereePrivateKeyHex?: string | undefined
  readonly decontamLedger?: TassadarDecontamLedger | undefined
  readonly stager?: TassadarShardStager | undefined
  readonly requireSecondPartyValidator?: boolean | undefined
  readonly isRegisteredValidatorPeer?: (input: {
    readonly validatorAccountId: string
    readonly validatorDeviceId: string
    readonly validatorPubkey: string
  }) => Effect.Effect<boolean>
  readonly convexAdmin?: Pick<ConvexAdminClientApi, "query" | "mutation"> | undefined
  readonly recordPeerStrikeInConvex?: (input: {
    readonly providerPubkey: string
    readonly nowMs: number
    readonly reason: string
    readonly verdictId: string
  }) => Effect.Effect<void>
  readonly getPeerStrikesFromConvex?: (
    pubkey: string
  ) => Effect.Effect<TassadarPeerStrikeRecord | null>
  readonly settleSwarmTurn?: (
    input: SwarmTurnSettlementInput
  ) => Effect.Effect<SwarmTurnSettlementResult, unknown>
}

export interface TassadarTraceFactoryApi {
  readonly refereePubkey: string
  readonly authorizeBuyerBudget: (
    buyerAccountId: string,
    input: TassadarRolloutBudgetGrantRequest
  ) => Effect.Effect<TassadarRolloutBudgetGrant, TassadarTraceFactoryError>
  readonly leaseRolloutBatch: (
    workerAccountId: string,
    input: TassadarRolloutLeaseRequest
  ) => Effect.Effect<TassadarRolloutLease, TassadarTraceFactoryError>
  readonly validateRolloutBundle: (
    validatorAccountId: string,
    input: TassadarRolloutValidationRequest
  ) => Effect.Effect<TassadarRolloutValidationReceipt, TassadarTraceFactoryError>
  readonly submitRolloutBundle: (
    input: TassadarRolloutBundleSubmission
  ) => Effect.Effect<TassadarRolloutSubmitResult, TassadarTraceFactoryError>
  readonly getShardManifest: (shardId: string) => Effect.Effect<TassadarShardManifest | null>
  readonly listShardManifests: () => Effect.Effect<ReadonlyArray<TassadarShardManifest>>
  readonly getPeerStrikes: (pubkey: string) => Effect.Effect<TassadarPeerStrikeRecord | null>
}

interface FactoryState {
  readonly leasesById: ReadonlyMap<string, TassadarRolloutLease>
  readonly budgetGrantsById: ReadonlyMap<string, TassadarRolloutBudgetGrant>
  readonly validatedLeasesById: ReadonlyMap<string, TassadarRolloutValidationReceipt>
  readonly openWindowPairs: ReadonlySet<string>
  readonly manifestsById: ReadonlyMap<string, TassadarShardManifest>
  readonly strikesByPubkey: ReadonlyMap<string, TassadarPeerStrikeRecord>
}

const buildPylonRolloutAwardEvent = (input: {
  readonly refereePrivKeyHex: string
  readonly shardId: string
  readonly leaseId: string
  readonly piecesRoot: string
  readonly workerPubkey: string
  readonly validatorPubkey: string
  readonly workerXp: number
  readonly validatorXp: number
  readonly nowSec: number
}): SignedNostrEvent => {
  const epoch = formatUtcIsoWeekEpoch(input.nowSec * 1000)
  const content = JSON.stringify({
    v: 1,
    rule: "pylon-rollout",
    shard_id: input.shardId,
    lease_id: input.leaseId,
    btmh: `urn:btmh:1220${input.piecesRoot}`,
    epoch,
    awardees: [
      { role: "worker", pubkey: input.workerPubkey, xp: input.workerXp },
      { role: "validator", pubkey: input.validatorPubkey, xp: input.validatorXp }
    ]
  })
  return signNostrEvent(
    {
      kind: SWARM_XP_KINDS.award,
      created_at: input.nowSec,
      tags: [
        ["d", `pylon-rollout:${input.shardId}`],
        ["rule", "pylon-rollout"],
        ["p", input.workerPubkey, "worker"],
        ["p", input.validatorPubkey, "validator"],
        ["btmh", input.piecesRoot],
        ["epoch", epoch]
      ],
      content
    },
    input.refereePrivKeyHex
  )
}

export const makeTassadarTraceFactory = (
  options: TassadarTraceFactoryOptions = {}
): Effect.Effect<TassadarTraceFactoryApi> =>
  Effect.gen(function*() {
    const keypair =
      options.refereePrivateKeyHex && HEX_64_RE.test(options.refereePrivateKeyHex)
        ? {
            privateKeyHex: options.refereePrivateKeyHex,
            pubkeyHex: signNostrEvent(
              { kind: 1, created_at: 0, tags: [], content: "" },
              options.refereePrivateKeyHex
            ).pubkey
          }
        : generateNostrKeypair()
    const decontam = options.decontamLedger ?? createTassadarDecontamLedger()
    const storageDir = options.storageDir
    const writeLock = yield* Semaphore.make(1)
    const stateRef = yield* Ref.make<FactoryState>({
      leasesById: new Map(),
      budgetGrantsById: new Map(),
      validatedLeasesById: new Map(),
      openWindowPairs: new Set(),
      manifestsById: new Map(),
      strikesByPubkey: new Map()
    })

    const authorizeBuyerBudget: TassadarTraceFactoryApi["authorizeBuyerBudget"] = Effect.fn(
      "TassadarTraceFactory.authorizeBuyerBudget"
    )(function*(buyerAccountId, input) {
      const nowMs = yield* Clock.currentTimeMillis
      const cleanBuyer = buyerAccountId.trim()
      if (cleanBuyer.length === 0) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: "buyerAccountId is required."
          })
        )
      }
      const maxTotal = Math.trunc(input.maxTotalDebitMicros)
      if (
        !Number.isSafeInteger(maxTotal) ||
        maxTotal < 1 ||
        maxTotal > TASSADAR_W4_MAX_BUDGET_GRANT_MICROS
      ) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: `maxTotalDebitMicros must be an integer between 1 and ${TASSADAR_W4_MAX_BUDGET_GRANT_MICROS}.`
          })
        )
      }
      const maxPerBundle = Math.trunc(input.maxPerBundleMicros ?? maxTotal)
      if (!Number.isSafeInteger(maxPerBundle) || maxPerBundle < 1 || maxPerBundle > maxTotal) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: "maxPerBundleMicros must be between 1 and maxTotalDebitMicros."
          })
        )
      }
      const ttlMs = input.ttlMs ?? TASSADAR_W4_MAX_LEASE_TTL_MS
      if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 24 * 60 * 60 * 1000) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: "ttlMs must be between 1000 and 86400000."
          })
        )
      }
      const cleanLeaseId = input.leaseId?.trim() || null
      let cleanMmr: string | null = null
      if (input.parentModelMerkleRoot !== undefined && input.parentModelMerkleRoot.trim().length > 0) {
        cleanMmr = normalizeHex64(input.parentModelMerkleRoot)
        if (cleanMmr === null) {
          return yield* Effect.fail(
            new TassadarTraceFactoryError({
              code: "invalid_input",
              status: 400,
              message: "parentModelMerkleRoot must be 64-char lowercase hex."
            })
          )
        }
      }
      const grantId = `w4grant_${crypto.randomBytes(12).toString("hex")}`
      const grant: TassadarRolloutBudgetGrant = {
        grantId,
        buyerAccountId: cleanBuyer,
        leaseId: cleanLeaseId,
        parentModelMerkleRoot: cleanMmr,
        maxTotalDebitMicros: maxTotal,
        remainingMicros: maxTotal,
        maxPerBundleMicros: maxPerBundle,
        issuedAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs
      }
      if (options.convexAdmin) yield* createRolloutGrantInConvex(options.convexAdmin, grant)
      yield* writeLock.withPermits(1)(
        Ref.update(stateRef, (cur) => {
          const nextGrants = new Map(cur.budgetGrantsById)
          nextGrants.set(grantId, grant)
          return { ...cur, budgetGrantsById: nextGrants }
        })
      )
      return grant
    })

    const reserveAuthorizedBuyerBudget = (input: {
      readonly buyerAccountId: string
      readonly buyerGrantId: string | undefined
      readonly workerAccountId: string
      readonly callerAccountId: string | undefined
      readonly lease: TassadarRolloutLease
      readonly debitMicros: number
      readonly nowMs: number
    }): Effect.Effect<string | null, TassadarTraceFactoryError> =>
      Effect.gen(function*() {
        const cleanBuyer = input.buyerAccountId.trim()
        if (cleanBuyer.length === 0) return null
        if (
          !Number.isSafeInteger(input.debitMicros) ||
          input.debitMicros < 1 ||
          input.debitMicros > TASSADAR_W4_MAX_BUDGET_GRANT_MICROS
        ) {
          return yield* Effect.fail(
            new TassadarTraceFactoryError({
              code: "invalid_input",
              status: 400,
              message: "totalBuyerDebitMicros must be a positive integer within rollout cap."
            })
          )
        }
        // Self-funded caller debiting their own account
        if (
          cleanBuyer === input.workerAccountId &&
          (input.callerAccountId === undefined || cleanBuyer === input.callerAccountId.trim())
        ) {
          return null
        }
        // Third-party buyer account: MUST have an explicit active grant created by buyerAccountId
        if (options.convexAdmin) {
          return yield* consumeRolloutGrantInConvex(options.convexAdmin, {
            buyerAccountId: cleanBuyer,
            buyerGrantId: input.buyerGrantId,
            leaseId: input.lease.leaseId,
            parentModelMerkleRoot: input.lease.parentModelMerkleRoot,
            debitMicros: input.debitMicros,
            nowMs: input.nowMs
          })
        }
        return yield* writeLock.withPermits(1)(
          Effect.gen(function*() {
            const cur = yield* Ref.get(stateRef)
            let matched: TassadarRolloutBudgetGrant | undefined
            if (input.buyerGrantId && input.buyerGrantId.trim().length > 0) {
              const candidate = cur.budgetGrantsById.get(input.buyerGrantId.trim())
              if (
                candidate &&
                candidate.buyerAccountId === cleanBuyer &&
                candidate.expiresAtMs >= input.nowMs &&
                (candidate.leaseId === null || candidate.leaseId === input.lease.leaseId) &&
                (candidate.parentModelMerkleRoot === null ||
                  candidate.parentModelMerkleRoot === input.lease.parentModelMerkleRoot) &&
                input.debitMicros <= candidate.maxPerBundleMicros &&
                candidate.remainingMicros >= input.debitMicros
              ) {
                matched = candidate
              }
            } else {
              for (const candidate of cur.budgetGrantsById.values()) {
                if (
                  candidate.buyerAccountId === cleanBuyer &&
                  candidate.expiresAtMs >= input.nowMs &&
                  (candidate.leaseId === null || candidate.leaseId === input.lease.leaseId) &&
                  (candidate.parentModelMerkleRoot === null ||
                    candidate.parentModelMerkleRoot === input.lease.parentModelMerkleRoot) &&
                  input.debitMicros <= candidate.maxPerBundleMicros &&
                  candidate.remainingMicros >= input.debitMicros
                ) {
                  matched = candidate
                  break
                }
              }
            }
            if (!matched) {
              return yield* Effect.fail(
                new TassadarTraceFactoryError({
                  code: "unauthorized_buyer_debit",
                  status: 403,
                  message: `Unauthorized buyerAccountId "${cleanBuyer}": no active rollout budget grant authorized by buyer.`
                })
              )
            }
            const nextGrants = new Map(cur.budgetGrantsById)
            nextGrants.set(matched.grantId, {
              ...matched,
              remainingMicros: matched.remainingMicros - input.debitMicros
            })
            yield* Ref.set(stateRef, { ...cur, budgetGrantsById: nextGrants })
            return matched.grantId
          })
        )
      })

    const leaseRolloutBatch: TassadarTraceFactoryApi["leaseRolloutBatch"] = Effect.fn(
      "TassadarTraceFactory.leaseRolloutBatch"
    )(function*(workerAccountId, input) {
      const nowMs = yield* Clock.currentTimeMillis
      const cleanAccount = workerAccountId.trim()
      const cleanDevice = input.workerDeviceId.trim()
      const cleanPubkey = normalizeHex64(input.workerPubkey)
      const cleanMmr = normalizeHex64(input.parentModelMerkleRoot)
      const cleanProg = normalizeHex64(input.programHash)
      const cleanPrompt = normalizeHex64(input.promptHash)
      const groupSize = input.groupSize ?? TASSADAR_W4_GROUP_MIN
      const oracleKind = input.oracleKind ?? "coax_test"
      const ttlMs = input.ttlMs ?? TASSADAR_W4_DEFAULT_LEASE_TTL_MS

      if (cleanAccount.length === 0 || cleanDevice.length === 0) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: "workerAccountId and workerDeviceId are required."
          })
        )
      }
      if (cleanPubkey === null || cleanMmr === null || cleanProg === null || cleanPrompt === null) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message:
              "workerPubkey, parentModelMerkleRoot, programHash, and promptHash must be 64-char lowercase hex."
          })
        )
      }
      if (
        !Number.isSafeInteger(groupSize) ||
        groupSize < TASSADAR_W4_GROUP_MIN ||
        groupSize > TASSADAR_W4_GROUP_MAX
      ) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: `groupSize must be an integer between ${TASSADAR_W4_GROUP_MIN} and ${TASSADAR_W4_GROUP_MAX}.`
          })
        )
      }
      if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > TASSADAR_W4_MAX_LEASE_TTL_MS) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: `ttlMs must be between 1000 and ${TASSADAR_W4_MAX_LEASE_TTL_MS}.`
          })
        )
      }

      const diversityKey = `${cleanProg}:${cleanPrompt}`
      const leaseId = `w4lease_${crypto.randomBytes(12).toString("hex")}`
      const lease: TassadarRolloutLease = {
        leaseId,
        workerAccountId: cleanAccount,
        workerDeviceId: cleanDevice,
        workerPubkey: cleanPubkey,
        parentModelMerkleRoot: cleanMmr,
        groupSize,
        oracleKind,
        programHash: cleanProg,
        promptHash: cleanPrompt,
        promptId: (input.promptId ?? `prompt_${cleanPrompt.slice(0, 12)}`).trim(),
        sandboxPolicy: {
          networkIsolated: true,
          readonlyRootfs: true,
          pidsLimit: TASSADAR_W4_SANDBOX_MAX_PIDS,
          memoryMb: TASSADAR_W4_SANDBOX_MAX_MEM_MB,
          timeoutS: 120,
          cpuMillicores: 2000,
          secretsMounted: false
        },
        issuedAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
        consumed: false
      }

      if (options.convexAdmin) {
        const persisted = yield* createRolloutLeaseInConvex(options.convexAdmin, diversityKey, lease)
        yield* writeLock.withPermits(1)(
          Ref.update(stateRef, (cur) => {
            const nextLeases = new Map(cur.leasesById)
            nextLeases.set(leaseId, persisted)
            const nextPairs = new Set(cur.openWindowPairs)
            nextPairs.add(diversityKey)
            return { ...cur, leasesById: nextLeases, openWindowPairs: nextPairs }
          })
        )
        return persisted
      }

      return yield* writeLock.withPermits(1)(
        Effect.gen(function*() {
          const cur = yield* Ref.get(stateRef)
          if (cur.openWindowPairs.has(diversityKey)) {
            return yield* Effect.fail(
              new TassadarTraceFactoryError({
                code: "duplicate_window_pair",
                status: 409,
                message: "Duplicate (programHash, promptHash) pair in active W4 rollout window."
              })
            )
          }
          const nextLeases = new Map(cur.leasesById)
          nextLeases.set(leaseId, lease)
          const nextPairs = new Set(cur.openWindowPairs)
          nextPairs.add(diversityKey)
          yield* Ref.set(stateRef, {
            ...cur,
            leasesById: nextLeases,
            openWindowPairs: nextPairs
          })
          return lease
        })
      )
    })

    const recordStrikeAndSettle = (input: {
      readonly lease: TassadarRolloutLease
      readonly submission: TassadarRolloutBundleSubmission
      readonly workerPubkey: string
      readonly status: TassadarAdmissionStatus
      readonly reason: string
      readonly matchedEvalSuite: TassadarProtectedEvalSuite | null
      readonly decontam6GramHits: number
      readonly supervisedTokens: number
      readonly maskedEnvTokens: number
      readonly nowMs: number
      readonly validatorVerified?: boolean | undefined
    }): Effect.Effect<TassadarRolloutSubmitResult> =>
      Effect.gen(function*() {
        if (options.recordPeerStrikeInConvex) {
          yield* options.recordPeerStrikeInConvex({
            providerPubkey: input.workerPubkey,
            nowMs: input.nowMs,
            reason: input.reason,
            verdictId: `w4_strike_${input.lease.leaseId}`
          }).pipe(Effect.ignore)
        }
        yield* writeLock.withPermits(1)(
          Ref.update(stateRef, (cur) => {
            const nextStrikes = new Map(cur.strikesByPubkey)
            const prev = nextStrikes.get(input.workerPubkey)
            nextStrikes.set(input.workerPubkey, {
              pubkey: input.workerPubkey,
              strikeCount: (prev?.strikeCount ?? 0) + 1,
              lastReason: input.reason,
              lastStrikeAtMs: input.nowMs
            })
            return { ...cur, strikesByPubkey: nextStrikes }
          })
        )

        const revEvent = buildSwarmRevocationEvent(
          keypair.privateKeyHex,
          {
            v: 1,
            requires: [],
            type: "revocation",
            award: {
              id: crypto
                .createHash("sha256")
                .update(`w4-strike:${input.lease.leaseId}:${input.workerPubkey}`, "utf8")
                .digest("hex"),
              pubkey: keypair.pubkeyHex,
              kind: 3193
            },
            reason: `PA_VERDICT_STRIKE:${input.status}:${input.reason}`
          },
          Math.floor(input.nowMs / 1000)
        )

        let settlement: SwarmTurnSettlementResult | null = null
        if (options.settleSwarmTurn && input.submission.buyerAccountId && input.validatorVerified) {
          const workerAcct = input.submission.workerAccountId ?? input.lease.workerAccountId
          const totalMicros =
            input.submission.totalBuyerDebitMicros ?? TASSADAR_W4_DEFAULT_PAYOUT_MICROS
          settlement = yield* options
            .settleSwarmTurn({
              receiptId: `w4_${input.lease.leaseId}`,
              buyerAccountId: input.submission.buyerAccountId,
              model: "tassadar-w4-rollout",
              stages: [
                {
                  stageIdx: 0,
                  operatorAccountId: workerAcct,
                  pylonId: input.submission.workerDeviceId,
                  weightBytes: 1_048_576
                }
              ],
              validatorAccountId: input.submission.validatorAccountId,
              validatorBps: 500,
              loraRoyaltyBps: 0,
              platformFeeBps: 1000,
              promptTokens: 512,
              cachedTokens: 0,
              completionTokens: Math.max(1, input.supervisedTokens),
              totalBuyerDebitMicros: totalMicros,
              verdict: "strike"
            })
            .pipe(Effect.orElseSucceed(() => null))
        }

        return {
          ok: false,
          verdict: "PA_VERDICT_STRIKE",
          status: input.status,
          strikeRecorded: true,
          strikeReason: input.reason,
          matchedEvalSuite: input.matchedEvalSuite,
          decontam6GramHits: input.decontam6GramHits,
          admitGspo: false,
          bestPositiveRolloutId: null,
          supervisedTokens: input.supervisedTokens,
          maskedEnvTokens: input.maskedEnvTokens,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: revEvent,
          settlement
        }
      })

    const validateRolloutBundle: TassadarTraceFactoryApi["validateRolloutBundle"] = Effect.fn(
      "TassadarTraceFactory.validateRolloutBundle"
    )(function*(validatorAccountId, input) {
      const nowMs = yield* Clock.currentTimeMillis
      const cleanAcct = validatorAccountId.trim()
      const cleanDev = input.validatorDeviceId.trim()
      const cleanPub = normalizeHex64(input.validatorPubkey)
      if (cleanAcct.length === 0 || cleanDev.length === 0 || cleanPub === null) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: "validatorAccountId, validatorDeviceId, and 64-hex validatorPubkey are required."
          })
        )
      }
      const cleanLeaseId = input.leaseId.trim()
      const cur = yield* Ref.get(stateRef)
      const lease = options.convexAdmin
        ? (yield* getRolloutLeaseFromConvex(options.convexAdmin, cleanLeaseId)) ??
          cur.leasesById.get(cleanLeaseId)
        : cur.leasesById.get(cleanLeaseId)
      if (!lease) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "lease_not_found",
            status: 404,
            message: `Rollout lease "${input.leaseId}" not found.`
          })
        )
      }
      if (
        cleanAcct === lease.workerAccountId ||
        cleanDev === lease.workerDeviceId ||
        cleanPub === lease.workerPubkey
      ) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "forbidden",
            status: 403,
            message: "Validator account, device, and pubkey must be distinct from the lease worker."
          })
        )
      }
      const envCheck = verifyTassadarValidatorEnvelope({
        attestation: input.validatorAttestation,
        expectedValidatorAccountId: cleanAcct,
        expectedValidatorDeviceId: cleanDev,
        expectedValidatorPubkey: cleanPub,
        lease
      })
      if (!envCheck.ok || !envCheck.rolloutsDigestSha256) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: `Invalid validator attestation: ${envCheck.reason ?? "bad_envelope"}.`
          })
        )
      }
      const receipt: TassadarRolloutValidationReceipt = {
        leaseId: lease.leaseId,
        validatorAccountId: cleanAcct,
        validatorDeviceId: cleanDev,
        validatorPubkey: cleanPub,
        attestationEventId: input.validatorAttestation.id.toLowerCase(),
        rolloutsDigestSha256: envCheck.rolloutsDigestSha256,
        validatedAtMs: nowMs
      }
      yield* writeLock.withPermits(1)(
        Ref.update(stateRef, (s) => {
          const next = new Map(s.validatedLeasesById)
          next.set(lease.leaseId, receipt)
          return { ...s, validatedLeasesById: next }
        })
      )
      return receipt
    })

    const submitRolloutBundle: TassadarTraceFactoryApi["submitRolloutBundle"] = Effect.fn(
      "TassadarTraceFactory.submitRolloutBundle"
    )(function*(input) {
      const nowMs = yield* Clock.currentTimeMillis
      const cleanLeaseId = input.leaseId.trim()
      const state = yield* Ref.get(stateRef)
      const lease = options.convexAdmin
        ? (yield* getRolloutLeaseFromConvex(options.convexAdmin, cleanLeaseId)) ??
          state.leasesById.get(cleanLeaseId)
        : state.leasesById.get(cleanLeaseId)
      if (!lease) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "lease_not_found",
            status: 404,
            message: `Rollout lease "${input.leaseId}" not found.`
          })
        )
      }
      if (nowMs > lease.expiresAtMs) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "lease_expired",
            status: 410,
            message: `Rollout lease "${input.leaseId}" expired.`
          })
        )
      }
      if (lease.consumed) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 409,
            message: `Rollout lease "${input.leaseId}" has already been consumed.`
          })
        )
      }

      // SEC-01a: Enforce strict lease ownership & prevent cross-account worker/buyer spoofing
      const cleanCallerAcct = input.callerAccountId?.trim()
      const cleanRequestedWorkerAcct = input.workerAccountId?.trim()
      if (
        (cleanCallerAcct !== undefined && cleanCallerAcct !== lease.workerAccountId) ||
        (cleanRequestedWorkerAcct !== undefined &&
          cleanRequestedWorkerAcct.length > 0 &&
          cleanRequestedWorkerAcct !== lease.workerAccountId)
      ) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "forbidden",
            status: 403,
            message: "Caller account does not match the rollout lease owner."
          })
        )
      }
      const cleanValidatorAcct = input.validatorAccountId.trim()
      if (cleanValidatorAcct.length === 0) {
        return yield* Effect.fail(
          new TassadarTraceFactoryError({
            code: "invalid_input",
            status: 400,
            message: "validatorAccountId is required."
          })
        )
      }

      // SEC-01b: Pre-authorize buyerAccountId budget BEFORE any strike/admit settlement can fire
      const cleanBuyerAcct = input.buyerAccountId?.trim() ?? ""
      const requestedDebitMicros =
        input.totalBuyerDebitMicros ?? TASSADAR_W4_DEFAULT_PAYOUT_MICROS
      if (cleanBuyerAcct.length > 0 && options.settleSwarmTurn) {
        yield* reserveAuthorizedBuyerBudget({
          buyerAccountId: cleanBuyerAcct,
          buyerGrantId: input.buyerGrantId,
          workerAccountId: lease.workerAccountId,
          callerAccountId: cleanCallerAcct,
          lease,
          debitMicros: requestedDebitMicros,
          nowMs
        })
      }

      const workerPubkey = normalizeHex64(input.workerPubkey) ?? lease.workerPubkey
      const validatorPubkey = normalizeHex64(input.validatorPubkey)
      const parentMmr = normalizeHex64(input.parentModelMerkleRoot)

      // 1. Sandbox confinement gate (fail-closed + strike on network egress / writable rootfs / secrets)
      if (!checkSandboxEvidence(input.sandbox)) {
        const securityBreach =
          !input.sandbox.networkIsolated ||
          !input.sandbox.readonlyRootfs ||
          input.sandbox.secretsMounted
        if (securityBreach) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "sandbox_not_isolated",
            reason: !input.sandbox.networkIsolated
              ? "network_egress_not_isolated"
              : input.sandbox.secretsMounted
                ? "sandbox_secrets_mounted"
                : "sandbox_rootfs_writable",
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens: 0,
            maskedEnvTokens: 0,
            nowMs
          })
        }
        return {
          ok: false,
          verdict: "REJECT",
          status: "sandbox_not_isolated",
          strikeRecorded: false,
          strikeReason: null,
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          admitGspo: false,
          bestPositiveRolloutId: null,
          supervisedTokens: 0,
          maskedEnvTokens: 0,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: null,
          settlement: null
        }
      }

      // 2. Distinct-device & distinct-account validator gate (`validatorDeviceId != workerDeviceId`, distinct pubkeys & accounts)
      const cleanWorkerDev = input.workerDeviceId.trim()
      const cleanValidatorDev = input.validatorDeviceId.trim()
      if (
        cleanWorkerDev.length === 0 ||
        cleanValidatorDev.length === 0 ||
        cleanWorkerDev === cleanValidatorDev ||
        cleanValidatorAcct === lease.workerAccountId ||
        validatorPubkey === null ||
        validatorPubkey === workerPubkey
      ) {
        return yield* recordStrikeAndSettle({
          lease,
          submission: input,
          workerPubkey,
          status: "self_validated",
          reason:
            cleanValidatorAcct === lease.workerAccountId
              ? "validator_account_must_differ_from_worker"
              : "validator_device_must_differ_from_worker",
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          supervisedTokens: 0,
          maskedEnvTokens: 0,
          nowMs
        })
      }

      // 3. Parent model Merkle root match
      if (parentMmr === null || parentMmr !== lease.parentModelMerkleRoot) {
        return {
          ok: false,
          verdict: "REJECT",
          status: "parent_model_mismatch",
          strikeRecorded: false,
          strikeReason: null,
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          admitGspo: false,
          bestPositiveRolloutId: null,
          supervisedTokens: 0,
          maskedEnvTokens: 0,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: null,
          settlement: null
        }
      }

      // 3b. SEC-02: Cryptographic BIP-340 Schnorr detached validator attestation check
      const attestVerify = verifyTassadarValidatorAttestation({
        attestation: input.validatorAttestation,
        expectedValidatorPubkey: validatorPubkey,
        leaseId: lease.leaseId,
        parentModelMerkleRoot: lease.parentModelMerkleRoot,
        workerDeviceId: cleanWorkerDev,
        workerPubkey,
        validatorAccountId: cleanValidatorAcct,
        validatorDeviceId: cleanValidatorDev,
        rollouts: input.rollouts
      })
      if (!attestVerify.ok) {
        return yield* recordStrikeAndSettle({
          lease,
          submission: input,
          workerPubkey,
          status: "verifier_failed",
          reason: attestVerify.reason ?? "invalid_validator_attestation_signature",
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          supervisedTokens: 0,
          maskedEnvTokens: 0,
          nowMs
        })
      }

      // 3c. SEC-02b: Second-party validator ownership binding (blocks single-party throwaway keypairs)
      if (options.requireSecondPartyValidator) {
        const latestState = yield* Ref.get(stateRef)
        const recorded = latestState.validatedLeasesById.get(lease.leaseId)
        const matchedSecondParty =
          recorded !== undefined &&
          recorded.validatorAccountId === cleanValidatorAcct &&
          recorded.validatorDeviceId === cleanValidatorDev &&
          recorded.validatorPubkey === validatorPubkey &&
          recorded.attestationEventId === input.validatorAttestation.id.toLowerCase()
        const registeredPeer =
          !matchedSecondParty && options.isRegisteredValidatorPeer
            ? yield* options.isRegisteredValidatorPeer({
                validatorAccountId: cleanValidatorAcct,
                validatorDeviceId: cleanValidatorDev,
                validatorPubkey
              })
            : false
        if (!matchedSecondParty && !registeredPeer) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "self_validated",
            reason: "unregistered_validator_pubkey",
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens: 0,
            maskedEnvTokens: 0,
            nowMs
          })
        }
      }

      // 4. Base tw_admit_shard hygiene (`quarantined_rows == 0`, `verified_rows >= min_rows`)
      const quarantinedRows = input.quarantinedRows ?? 0
      const minRows = input.minRows ?? 1
      if (quarantinedRows > 0) {
        return {
          ok: false,
          verdict: "REJECT",
          status: "unverified_rows",
          strikeRecorded: false,
          strikeReason: null,
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          admitGspo: false,
          bestPositiveRolloutId: null,
          supervisedTokens: 0,
          maskedEnvTokens: 0,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: null,
          settlement: null
        }
      }
      if (
        input.rollouts.length < TASSADAR_W4_GROUP_MIN ||
        input.rollouts.length > TASSADAR_W4_GROUP_MAX ||
        input.rollouts.length < minRows
      ) {
        return {
          ok: false,
          verdict: "REJECT",
          status:
            input.rollouts.length < minRows ? "insufficient_rows" : "degenerate_group",
          strikeRecorded: false,
          strikeReason: null,
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          admitGspo: false,
          bestPositiveRolloutId: null,
          supervisedTokens: 0,
          maskedEnvTokens: 0,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: null,
          settlement: null
        }
      }

      // 5. Per-rollout deterministic oracle, IR7 top-128, Ch 234 exec_span, loss_mask=0,
      //    secret/PII scrubbing, and 6-gram eval decontamination checks
      let supervisedTokens = 0
      let maskedEnvTokens = 0
      let nPass = 0
      let bestPositiveIdx = -1
      let bestPositiveTokens = Number.MAX_SAFE_INTEGER

      for (let i = 0; i < input.rollouts.length; i++) {
        const item = input.rollouts[i]!

        // 5a. Deterministic binary oracle only (zero LLM-judge!)
        if (!isValidOracleKind(item.oracleKind)) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "verifier_failed",
            reason: `non_deterministic_oracle:${item.oracleKind}`,
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens,
            maskedEnvTokens,
            nowMs,
            validatorVerified: true
          })
        }

        // 5b. Passing rollout MUST have deterministic verifierExitCode === 0
        if (item.passed && item.verifierExitCode !== 0) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "verifier_failed",
            reason: `claimed_pass_with_nonzero_exit:${item.verifierExitCode}`,
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens,
            maskedEnvTokens,
            nowMs,
            validatorVerified: true
          })
        }

        // 5c. Valid IR7 top-128 logprob commitment
        if (
          normalizeHex64(item.ir7.commitSha256) === null ||
          !Number.isSafeInteger(item.ir7.topK) ||
          item.ir7.topK < TASSADAR_W4_IR7_TOPK_MIN ||
          !Number.isSafeInteger(item.ir7.verifiedTokens) ||
          item.ir7.verifiedTokens < 1
        ) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "missing_ir7_commit",
            reason: `invalid_ir7_commitment_topk_${item.ir7.topK}`,
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens,
            maskedEnvTokens,
            nowMs,
            validatorVerified: true
          })
        }

        // 5d. Bit-exact Ch 234 `pa_verify_exec_span_digest` on every `<exec_call>` span
        for (const spanProof of item.execSpans) {
          if (!verifyCh234ExecSpanDigest(spanProof)) {
            return yield* recordStrikeAndSettle({
              lease,
              submission: input,
              workerPubkey,
              status: "exec_span_mismatch",
              reason: `forged_exec_span_digest:${item.rolloutId}:call_${spanProof.callIndex}`,
              matchedEvalSuite: null,
              decontam6GramHits: 0,
              supervisedTokens,
              maskedEnvTokens,
              nowMs,
              validatorVerified: true
            })
          }
        }

        // 5e. Spans: strict `loss_mask = 0` on `prompt`, `exec_result`, `tool_response`,
        //     secret/PII check, and 6-gram eval decontamination check
        if (item.spans.length === 0) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "unmasked_env_span",
            reason: `empty_trace_spans:${item.rolloutId}`,
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens,
            maskedEnvTokens,
            nowMs,
            validatorVerified: true
          })
        }

        let itemSupervised = 0
        for (const sp of item.spans) {
          if (sp.lossMask !== 0 && sp.lossMask !== 1) {
            return yield* recordStrikeAndSettle({
              lease,
              submission: input,
              workerPubkey,
              status: "unmasked_env_span",
              reason: `invalid_loss_mask_value:${sp.lossMask}`,
              matchedEvalSuite: null,
              decontam6GramHits: 0,
              supervisedTokens,
              maskedEnvTokens,
              nowMs,
              validatorVerified: true
            })
          }
          if (sp.kind !== "model" && sp.lossMask !== 0) {
            return yield* recordStrikeAndSettle({
              lease,
              submission: input,
              workerPubkey,
              status: "unmasked_env_span",
              reason: `env_span_loss_mask_nonzero:${sp.kind}`,
              matchedEvalSuite: null,
              decontam6GramHits: 0,
              supervisedTokens,
              maskedEnvTokens,
              nowMs,
              validatorVerified: true
            })
          }
          if (!checkSecretsClean(sp.text)) {
            return yield* recordStrikeAndSettle({
              lease,
              submission: input,
              workerPubkey,
              status: "unredacted_pii",
              reason: `unredacted_secret_or_pii:${item.rolloutId}`,
              matchedEvalSuite: null,
              decontam6GramHits: 0,
              supervisedTokens,
              maskedEnvTokens,
              nowMs,
              validatorVerified: true
            })
          }
          const decontamRes = decontam.checkText(sp.text)
          if (decontamRes.hits > 0) {
            return yield* recordStrikeAndSettle({
              lease,
              submission: input,
              workerPubkey,
              status: "eval_leakage",
              reason: `eval_6gram_overlap:${decontamRes.matchedSuite ?? "unknown"}`,
              matchedEvalSuite: decontamRes.matchedSuite,
              decontam6GramHits: decontamRes.hits,
              supervisedTokens,
              maskedEnvTokens,
              nowMs,
              validatorVerified: true
            })
          }
          const tokCnt = Math.max(0, Math.trunc(sp.tokenCount))
          if (sp.kind === "model" && sp.lossMask === 1) {
            itemSupervised += tokCnt
            supervisedTokens += tokCnt
          } else if (sp.kind === "exec_result" || sp.kind === "tool_response") {
            maskedEnvTokens += tokCnt
          }
        }

        if (itemSupervised < 1) {
          return yield* recordStrikeAndSettle({
            lease,
            submission: input,
            workerPubkey,
            status: "unmasked_env_span",
            reason: `zero_supervised_model_tokens:${item.rolloutId}`,
            matchedEvalSuite: null,
            decontam6GramHits: 0,
            supervisedTokens,
            maskedEnvTokens,
            nowMs,
            validatorVerified: true
          })
        }

        if (item.passed && item.verifierExitCode === 0) {
          nPass += 1
          if (item.tokenCount < bestPositiveTokens) {
            bestPositiveTokens = item.tokenCount
            bestPositiveIdx = i
          }
        }
      }

      // 6. Group-relative GSPO advantage filtering (`1 <= n_pass < G`)
      const groupSize = input.rollouts.length
      const bestPositiveRolloutId =
        bestPositiveIdx >= 0 ? (input.rollouts[bestPositiveIdx]?.rolloutId ?? null) : null
      if (nPass < 1 || nPass >= groupSize) {
        return {
          ok: false,
          verdict: "REJECT",
          status: "degenerate_group",
          strikeRecorded: false,
          strikeReason: null,
          matchedEvalSuite: null,
          decontam6GramHits: 0,
          admitGspo: false,
          bestPositiveRolloutId,
          supervisedTokens,
          maskedEnvTokens,
          manifest: null,
          nipXpAwardEvent: null,
          nipXpRevocationEvent: null,
          settlement: null
        }
      }

      // 7. Pack admitted trajectories into deterministic BEP 52 `.shard` bytes
      const meanReward = nPass / groupSize
      const shardLines = input.rollouts.map((item, idx) => {
        const reward = item.passed && item.verifierExitCode === 0 ? 1.0 : 0.0
        const gspoAdvantage = Number((reward - meanReward).toFixed(6))
        return JSON.stringify({
          schema: TASSADAR_W4_SHARD_SCHEMA,
          lease_id: lease.leaseId,
          rollout_id: item.rolloutId,
          parent_model_merkle_root: lease.parentModelMerkleRoot,
          oracle_kind: item.oracleKind,
          verifier_exit_code: item.verifierExitCode,
          reward,
          gspo_advantage: gspoAdvantage,
          is_best_positive: idx === bestPositiveIdx,
          ir7_commit_sha256: item.ir7.commitSha256.toLowerCase(),
          ir7_topk: item.ir7.topK,
          exec_spans: item.execSpans.map((sp) => ({
            call_index: sp.callIndex,
            module_name: sp.moduleName,
            core_module_sha256: sp.coreModuleSha256.toLowerCase(),
            span_sha256: sp.claimedDigestSha256.toLowerCase()
          })),
          spans: item.spans.map((sp) => ({
            kind: sp.kind,
            text: sp.text,
            token_count: sp.tokenCount,
            loss_mask: sp.kind === "model" ? sp.lossMask : 0
          }))
        })
      })
      const shardBytes = Buffer.from(`${shardLines.join("\n")}\n`, "utf8")
      const shardSha256 = crypto.createHash("sha256").update(shardBytes).digest("hex")
      const bep52 = computeBep52PiecesRootFromBytes(shardBytes)
      const piecesRoot = bep52.piecesRoot
      const shardId = `w4_${piecesRoot.slice(0, 16)}`
      const gcsUri = `${TASSADAR_W4_GCS_PREFIX}/${shardId}.shard`

      let localShardPath: string | null = null
      let localManifestPath: string | null = null
      let stagedRemoteUri: string | null = null

      const baseManifest: TassadarShardManifest = {
        schema: TASSADAR_W4_MANIFEST_SCHEMA,
        shardId,
        leaseId: lease.leaseId,
        parentModelMerkleRoot: lease.parentModelMerkleRoot,
        piecesRoot,
        btmh: `urn:btmh:1220${piecesRoot}`,
        shardSha256,
        byteLength: shardBytes.length,
        blockCount: Math.max(1, Math.ceil(shardBytes.length / BEP52_BLOCK_BYTES)),
        gcsUri,
        stagedRemoteUri: null,
        localShardPath: null,
        localManifestPath: null,
        admittedRows: input.rollouts.length,
        groupSize,
        nPass,
        bestPositiveRolloutId: bestPositiveRolloutId ?? input.rollouts[0]!.rolloutId,
        supervisedTokens,
        maskedEnvTokens,
        decontamSuitesChecked: [...TASSADAR_PROTECTED_EVAL_SUITES],
        workerDeviceId: cleanWorkerDev,
        validatorDeviceId: cleanValidatorDev,
        createdAtMs: nowMs,
        readyForDilocoOO16: true
      }

      if (storageDir) {
        const shardFile = path.join(storageDir, `${shardId}.shard`)
        const manifestFile = path.join(storageDir, `${shardId}.manifest.json`)
        const manifestWithLocal: TassadarShardManifest = {
          ...baseManifest,
          localShardPath: shardFile,
          localManifestPath: manifestFile
        }
        yield* Effect.tryPromise({
          try: async () => {
            await fs.mkdir(storageDir, { recursive: true })
            const tmpShard = `${shardFile}.tmp.${crypto.randomBytes(4).toString("hex")}`
            const tmpMan = `${manifestFile}.tmp.${crypto.randomBytes(4).toString("hex")}`
            await fs.writeFile(tmpShard, shardBytes)
            await fs.rename(tmpShard, shardFile)
            await fs.writeFile(tmpMan, JSON.stringify(manifestWithLocal, null, 2), "utf8")
            await fs.rename(tmpMan, manifestFile)
          },
          catch: (err) =>
            new TassadarTraceFactoryError({
              code: "storage_error",
              status: 500,
              message: `Failed to persist BEP 52 shard to disk: ${String(err)}`
            })
        })
        localShardPath = shardFile
        localManifestPath = manifestFile
      }

      if (options.stager) {
        const staged = yield* options.stager.stageShard({
          shardId,
          gcsUri,
          shardBytes,
          manifestJson: JSON.stringify(baseManifest)
        })
        stagedRemoteUri = staged.remoteUri
      }

      const finalManifest: TassadarShardManifest = {
        ...baseManifest,
        stagedRemoteUri,
        localShardPath,
        localManifestPath
      }

      // 8. Sign NIP-XP kind `3193` `pylon-rollout` award event
      const awardEvent = buildPylonRolloutAwardEvent({
        refereePrivKeyHex: keypair.privateKeyHex,
        shardId,
        leaseId: lease.leaseId,
        piecesRoot,
        workerPubkey,
        validatorPubkey,
        workerXp: TASSADAR_W4_DEFAULT_XP_WORKER,
        validatorXp: TASSADAR_W4_DEFAULT_XP_VALIDATOR,
        nowSec: Math.floor(nowMs / 1000)
      })

      // 9. Trigger Dual-Ledger USD-micro settlement (`OO-17`) when buyerAccountId & settler are wired
      let settlement: SwarmTurnSettlementResult | null = null
      if (options.settleSwarmTurn && input.buyerAccountId) {
        const workerAcct = input.workerAccountId ?? lease.workerAccountId
        const totalMicros = input.totalBuyerDebitMicros ?? TASSADAR_W4_DEFAULT_PAYOUT_MICROS
        settlement = yield* options
          .settleSwarmTurn({
            receiptId: `w4_${shardId}_${lease.leaseId}`,
            buyerAccountId: input.buyerAccountId,
            model: "tassadar-w4-rollout",
            stages: [
              {
                stageIdx: 0,
                operatorAccountId: workerAcct,
                pylonId: cleanWorkerDev,
                weightBytes: Math.max(1, shardBytes.length)
              }
            ],
            validatorAccountId: input.validatorAccountId,
            validatorBps: 500,
            loraRoyaltyBps: 0,
            platformFeeBps: 1000,
            promptTokens: Math.max(1, maskedEnvTokens),
            cachedTokens: 0,
            completionTokens: Math.max(1, supervisedTokens),
            totalBuyerDebitMicros: totalMicros,
            verdict: "pass"
          })
          .pipe(Effect.orElseSucceed(() => null))
      }

      // 10. Persist manifest & mark lease consumed atomically
      if (options.convexAdmin) {
        yield* finalizeRolloutSubmissionInConvex(options.convexAdmin, lease.leaseId, nowMs, finalManifest)
      }
      yield* writeLock.withPermits(1)(
        Ref.update(stateRef, (cur) => {
          const nextLeases = new Map(cur.leasesById)
          nextLeases.set(lease.leaseId, { ...lease, consumed: true })
          const nextManifests = new Map(cur.manifestsById)
          nextManifests.set(shardId, finalManifest)
          return {
            ...cur,
            leasesById: nextLeases,
            manifestsById: nextManifests
          }
        })
      )

      return {
        ok: true,
        verdict: "ADMIT",
        status: "ok",
        strikeRecorded: false,
        strikeReason: null,
        matchedEvalSuite: null,
        decontam6GramHits: 0,
        admitGspo: true,
        bestPositiveRolloutId: finalManifest.bestPositiveRolloutId,
        supervisedTokens,
        maskedEnvTokens,
        manifest: finalManifest,
        nipXpAwardEvent: awardEvent,
        nipXpRevocationEvent: null,
        settlement
      }
    })

    const getShardManifest: TassadarTraceFactoryApi["getShardManifest"] = (shardId) =>
      options.convexAdmin
        ? listRolloutManifestsFromConvex(options.convexAdmin, shardId).pipe(
            Effect.flatMap((rows) =>
              rows.length > 0
                ? Effect.succeed<TassadarShardManifest | null>(rows[0]!)
                : Ref.get(stateRef).pipe(Effect.map((s) => s.manifestsById.get(shardId) ?? null))
            )
          )
        : Ref.get(stateRef).pipe(Effect.map((s) => s.manifestsById.get(shardId) ?? null))

    const listShardManifests: TassadarTraceFactoryApi["listShardManifests"] = () =>
      options.convexAdmin
        ? listRolloutManifestsFromConvex(options.convexAdmin)
        : Ref.get(stateRef).pipe(Effect.map((s) => Array.from(s.manifestsById.values())))

    const getPeerStrikes: TassadarTraceFactoryApi["getPeerStrikes"] = (pubkey) => {
      const clean = pubkey.trim().toLowerCase()
      return options.getPeerStrikesFromConvex
        ? options.getPeerStrikesFromConvex(clean).pipe(
            Effect.flatMap((found) =>
              found !== null
                ? Effect.succeed<TassadarPeerStrikeRecord | null>(found)
                : Ref.get(stateRef).pipe(Effect.map((s) => s.strikesByPubkey.get(clean) ?? null))
            )
          )
        : Ref.get(stateRef).pipe(Effect.map((s) => s.strikesByPubkey.get(clean) ?? null))
    }

    return {
      refereePubkey: keypair.pubkeyHex,
      authorizeBuyerBudget,
      leaseRolloutBatch,
      validateRolloutBundle,
      submitRolloutBundle,
      getShardManifest,
      listShardManifests,
      getPeerStrikes
    }
  })

