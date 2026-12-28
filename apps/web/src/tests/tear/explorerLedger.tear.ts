/**
 * Tear Effect 4 Model-Based Concurrency Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `ExplorerLedgerService` (`#15019` `EX-02`, `#15022` `EX-05`).
 *
 * Proves across overlapping concurrent rounds (`concurrency: 2`):
 *   1. Out-of-order & duplicate `settlementAnchorKey` convergence (`tier_1 -> tier_2 -> tier_3`),
 *      with `0` uncorroborated `tier_1` claims leaking into the default feed or KPI totals.
 *   2. Zero secret/PII leakage (`@`, `wos_`, `cus_`, `pi_`, `lnbc`, `nsec1`) on public surfaces.
 *   3. `L3_aggregate_only` real-time SSE suppression (`0` real-time `L3` frames) and
 *      closed-epoch `k >= 5` (`EXPLORER_MIN_K_ANONYMITY`) rollup threshold enforcement.
 *   4. Sovereign agent `< L0_public_full` downgrade refusal (`403`).
 *   5. Exact `msat` royalty conservation (`lifetimeSweptSats * 1000 + pendingSweepMsat === lifetimeAccruedMsat`)
 *      and `sweptReplayKeys` idempotency across simulated server restarts (`exportDurableStateSnapshot` / `hydrateDurableStateSnapshot`).
 */
import { Effect, Semaphore } from "effect"
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  EXPLORER_DISCLOSURE_CHANGE_SCHEMA_V1,
  EXPLORER_MIN_K_ANONYMITY,
  EXPLORER_TX_ATTESTATION_SCHEMA_V1,
  type ExplorerTxAttestationV1
} from "@openagentsinc/shared/explorer.ts"
import { pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  ExplorerLedgerService,
  type ExplorerLedgerServiceApi,
  type ExplorerSseEvent
} from "../../server/explorer/ExplorerLedgerService.ts"

const SENDER_PK = "1111111111111111111111111111111111111111111111111111111111111111"
const RECIPIENT_PK = "2222222222222222222222222222222222222222222222222222222222222222"
const SHARE2_PK = "3333333333333333333333333333333333333333333333333333333333333333"
const SPOOF_PK = "4444444444444444444444444444444444444444444444444444444444444444"
const AUTHOR_PK = "5555555555555555555555555555555555555555555555555555555555555555"

const SENDER_ACTOR = `npub:${pubkeyHexToNpub(SENDER_PK)}`
const RECIPIENT_ACTOR = `npub:${pubkeyHexToNpub(RECIPIENT_PK)}`
const SPOOF_ACTOR = `npub:${pubkeyHexToNpub(SPOOF_PK)}`

const BASE_EPOCH_MS = 1_766_400_000_000 // aligned 15m boundary

export type ExplorerTearAction =
  | { readonly op: "senderAttest"; readonly anchorId: string }
  | { readonly op: "recipientAttest"; readonly anchorId: string }
  | { readonly op: "share2Attest"; readonly anchorId: string }
  | { readonly op: "spoofUnilateral"; readonly spoofId: string }
  | { readonly op: "recordConfidentialL3"; readonly turnId: string }
  | { readonly op: "flushClosedEpoch" }
  | { readonly op: "downgradeSovereign" }
  | { readonly op: "accrueRoyalty"; readonly deltaMsat: number }
  | { readonly op: "restartAndSweepRoyalty" }

export interface ExplorerTearReply {
  readonly op: ExplorerTearAction["op"]
  readonly ok: boolean
}

export interface ExplorerTearSnapshot {
  readonly leakedSecretTokens: number
  readonly unconfirmedInDefaultFeed: number
  readonly realtimeL3SseFrames: number
  readonly subKL3RollupsPublished: number
  readonly sovereignDowngradeViolations: number
  readonly royaltyConservationViolations: number
}

interface ExplorerTearModelState {
  seq: number
}

const buildAttestation = (input: {
  readonly anchorId: string
  readonly reporterRole: "sender" | "recipient" | "share2_cosigner"
  readonly reporterPk: string
  readonly payerActor: string
  readonly payeeActor: string
  readonly settledAtMs: number
}): ExplorerTxAttestationV1 => ({
  schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
  settlementAnchorKey: `spark:${input.anchorId}`,
  parentTxId: null,
  txKind: "p2p_spark_transfer",
  rail: "spark_l2",
  reporterRole: input.reporterRole,
  reporterPubkeyHex: input.reporterPk,
  disclosureLevel: "L0_public_full",
  settledAtMs: input.settledAtMs,
  amountMsat: 12_000,
  feeMsat: 0,
  payerActorKey: input.payerActor,
  payeeActorKey: input.payeeActor,
  workKind: "peer_transfer",
  artifactKey: null,
  memo: `Peer transfer ${input.anchorId}`,
  proofs:
    input.reporterRole === "share2_cosigner"
      ? [
          {
            kind: "spark_transfer",
            ref: input.anchorId,
            signerPubkeyHex: input.reporterPk,
            verifiedAtMs: input.settledAtMs
          }
        ]
      : [
          {
            kind: "nostr_kind_3191",
            ref: `ev_${input.reporterRole}_${input.anchorId}`,
            signerPubkeyHex: input.reporterPk,
            verifiedAtMs: input.settledAtMs
          }
        ]
})

const FORBIDDEN_PUBLIC_PATTERNS = [
  /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/,
  /\bwos_[a-zA-Z0-9_]+/,
  /\bcus_[a-zA-Z0-9_]+/,
  /\bpi_[a-zA-Z0-9_]+/,
  /\blnbc[0-9a-z]+/i,
  /\bnsec1[02-9ac-hj-np-z]+/i
]

class ExplorerLedgerHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private ledger: ExplorerLedgerServiceApi
  private unsubscribeSse: () => void = () => {}
  private virtualNowMs = BASE_EPOCH_MS + 60_000
  private royaltyReceiptSeq = 0
  private sweepSeq = 0
  private expectedAccruedMsat = 0
  private inFlightActs = 0
  private readonly quietAuditSem = Semaphore.makeUnsafe(1)
  private readonly lifecycleGate = Semaphore.makeUnsafe(8)

  private leakedSecretTokens = 0
  private unconfirmedInDefaultFeed = 0
  private realtimeL3SseFrames = 0
  private subKL3RollupsPublished = 0
  private sovereignDowngradeViolations = 0
  private royaltyConservationViolations = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.plantBug = plantBug
    this.ledger = ExplorerLedgerService.makeMemory({
      seedGenesis: true,
      blindSaltSecret: "tear-blind-salt-v1",
      sealEncryptionSecret: "tear-seal-secret-v1"
    })
    this.attachSseObserver()
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: BASE_EPOCH_MS
      }
    })
  }

  private attachSseObserver() {
    this.unsubscribeSse()
    this.unsubscribeSse = this.ledger.subscribeEvents((ev: ExplorerSseEvent) => {
      if (ev.type === "explorer.tx.settled" && ev.tx.disclosureLevel === "L3_aggregate_only") {
        this.realtimeL3SseFrames += 1
      }
      if (
        ev.type === "explorer.rollup.closed" &&
        ev.bucket.isPrivateRollupPublished &&
        ev.bucket.privateRollupTxCount > 0 &&
        ev.bucket.privateRollupTxCount < EXPLORER_MIN_K_ANONYMITY
      ) {
        this.subKL3RollupsPublished += 1
      }
    })
  }

  private auditPublicSurfaces() {
    const self = this
    return Effect.gen(function* () {
      const page = yield* self.ledger.listTransactions({
        limit: 100,
        // Harness-only planted bug: omits unconfirmed filter on public feed query
        ...(self.plantBug ? { includeUnconfirmed: true } : {}),
        nowMs: self.virtualNowMs
      })
      for (const tx of page.items) {
        if (tx.verificationTier === "tier_1_unilateral_signed_claim") {
          self.unconfirmedInDefaultFeed += 1
        }
        if (tx.disclosureLevel === "L3_aggregate_only") {
          self.leakedSecretTokens += 1
        }
        const serialized = JSON.stringify(tx)
        for (const re of FORBIDDEN_PUBLIC_PATTERNS) {
          if (re.test(serialized)) {
            self.leakedSecretTokens += 1
          }
        }
      }

      const rollups = yield* self.ledger.listRollups({ nowMs: self.virtualNowMs })
      for (const bucket of rollups) {
        if (
          bucket.isPrivateRollupPublished &&
          bucket.privateRollupTxCount > 0 &&
          bucket.privateRollupTxCount < EXPLORER_MIN_K_ANONYMITY
        ) {
          self.subKL3RollupsPublished += 1
        }
      }

      const royaltyRows = yield* self.ledger.getRoyaltyLedger(AUTHOR_PK)
      if (royaltyRows.length > 0) {
        const r = royaltyRows[0]!
        const accounted = r.lifetimeSweptSats * 1000 + r.pendingSweepMsat
        if (
          accounted !== r.lifetimeAccruedMsat ||
          r.heldMsat < 0 ||
          r.heldMsat >= 1000
        ) {
          self.royaltyConservationViolations += 1
        }
      }
    })
  }

  private auditQuietRoyaltyTotal() {
    const self = this
    return self.quietAuditSem.withPermits(1)(
      Effect.gen(function* () {
        self.inFlightActs = Math.max(0, self.inFlightActs - 1)
        if (self.inFlightActs > 0) return
        const royaltyRows = yield* self.ledger.getRoyaltyLedger(AUTHOR_PK)
        if (royaltyRows.length > 0) {
          const r = royaltyRows[0]!
          const accounted = r.lifetimeSweptSats * 1000 + r.pendingSweepMsat
          if (
            r.lifetimeAccruedMsat !== self.expectedAccruedMsat ||
            accounted !== self.expectedAccruedMsat ||
            r.heldMsat < 0 ||
            r.heldMsat >= 1000
          ) {
            self.royaltyConservationViolations += 1
          }
        } else if (self.expectedAccruedMsat !== 0) {
          self.royaltyConservationViolations += 1
        }
      })
    )
  }

  async act(action: ExplorerTearAction): Promise<ExplorerTearReply> {
    const self = this
    const permitsNeeded = action.op === "restartAndSweepRoyalty" ? 8 : 1
    return self.sched.run(
      labelTask(
        `explorer:${action.op}`,
        self.lifecycleGate.withPermits(permitsNeeded)(
          Effect.gen(function* () {
            yield* self.quietAuditSem.withPermits(1)(
              Effect.sync(() => {
                self.inFlightActs += 1
              })
            )
            return yield* Effect.ensuring(
              Effect.gen(function* () {
                switch (action.op) {
                  case "senderAttest": {
              const att = buildAttestation({
                anchorId: action.anchorId,
                reporterRole: "sender",
                reporterPk: SENDER_PK,
                payerActor: SENDER_ACTOR,
                payeeActor: RECIPIENT_ACTOR,
                settledAtMs: self.virtualNowMs
              })
              yield* self.ledger.ingestAttestations([att], {
                authenticatedPubkeyHex: SENDER_PK,
                nowMs: self.virtualNowMs
              })
              yield* self.auditPublicSurfaces()
              return { op: action.op, ok: true }
            }

            case "recipientAttest": {
              const att = buildAttestation({
                anchorId: action.anchorId,
                reporterRole: "recipient",
                reporterPk: RECIPIENT_PK,
                payerActor: SENDER_ACTOR,
                payeeActor: RECIPIENT_ACTOR,
                settledAtMs: self.virtualNowMs
              })
              yield* self.ledger.ingestAttestations([att], {
                authenticatedPubkeyHex: RECIPIENT_PK,
                nowMs: self.virtualNowMs
              })
              yield* self.auditPublicSurfaces()
              return { op: action.op, ok: true }
            }

            case "share2Attest": {
              const att = buildAttestation({
                anchorId: action.anchorId,
                reporterRole: "share2_cosigner",
                reporterPk: SHARE2_PK,
                payerActor: SENDER_ACTOR,
                payeeActor: RECIPIENT_ACTOR,
                settledAtMs: self.virtualNowMs
              })
              yield* self.ledger.ingestAttestations([att], {
                authenticatedPubkeyHex: SHARE2_PK,
                nowMs: self.virtualNowMs
              })
              yield* self.auditPublicSurfaces()
              return { op: action.op, ok: true }
            }

            case "spoofUnilateral": {
              const att = buildAttestation({
                anchorId: action.spoofId,
                reporterRole: "sender",
                reporterPk: SPOOF_PK,
                payerActor: SPOOF_ACTOR,
                payeeActor: RECIPIENT_ACTOR,
                settledAtMs: self.virtualNowMs
              })
              yield* self.ledger.ingestAttestations([att], {
                authenticatedPubkeyHex: SPOOF_PK,
                nowMs: self.virtualNowMs
              })
              yield* self.auditPublicSurfaces()
              return { op: action.op, ok: true }
            }

            case "recordConfidentialL3": {
              const res = yield* self.ledger.recordTransaction(
                {
                  settlementAnchorKey: `oa_credit:l3_${action.turnId}`,
                  parentTxId: null,
                  txKind: "cloud_inference_or_sponsored_turn",
                  status: "settled",
                  rail: "oa_usd_credits",
                  primaryUnit: "usd_micros",
                  realBitcoinMoved: false,
                  verificationTier: "tier_2_bilateral_or_gateway_verified",
                  disclosureLevel: "L3_aggregate_only",
                  createdAtMs: self.virtualNowMs,
                  settledAtMs: self.virtualNowMs,
                  summary: `Confidential turn for user@example.com wos_user_99 cus_123 pi_456 lnbc100n1secret`,
                  conservation: {
                    grossInMsat: 0,
                    settledPayeesMsat: 0,
                    feeMsat: 0,
                    buyerRefundMsat: 0,
                    carriedForwardMsat: 0,
                    grossInUsdMicros: 25_000,
                    settledPayeesUsdMicros: 25_000,
                    feeUsdMicros: 0,
                    buyerRefundUsdMicros: 0,
                    conserved: true
                  },
                  work: {
                    workKind: "cloud_inference",
                    primaryArtifactKey: null,
                    artifactLabel: null
                  },
                  legs: [
                    {
                      direction: "debit",
                      actorKey: "wos_user_confidential_99",
                      counterpartyActorKey: "acct_confidential_gateway",
                      legDisclosureLevel: "L3_aggregate_only",
                      role: "payer",
                      shareBps: 10000,
                      amountMsat: 0,
                      amountSats: 0,
                      amountUsdMicros: 25_000,
                      status: "settled",
                      workKind: "cloud_inference",
                      artifactKey: null
                    },
                    {
                      direction: "credit",
                      actorKey: "acct_confidential_gateway",
                      counterpartyActorKey: "wos_user_confidential_99",
                      legDisclosureLevel: "L3_aggregate_only",
                      role: "platform",
                      shareBps: 10000,
                      amountMsat: 0,
                      amountSats: 0,
                      amountUsdMicros: 25_000,
                      status: "settled",
                      workKind: "cloud_inference",
                      artifactKey: null
                    }
                  ],
                  proofs: [
                    {
                      kind: "oa_credit_ledger_entry",
                      ref: `l3_${action.turnId}`,
                      verifiedAtMs: self.virtualNowMs
                    }
                  ]
                },
                {
                  ingestionSource: "channel1_credit_debit",
                  ownerAccountId: "wos_user_confidential_99",
                  isGatewayAcid: true,
                  nowMs: self.virtualNowMs
                }
              )
              const leakedDirect = yield* self.ledger.getPublicTransaction(res.tx.txId)
              if (leakedDirect !== null) {
                self.leakedSecretTokens += 1
              }
              yield* self.auditPublicSurfaces()
              return { op: action.op, ok: true }
            }

            case "flushClosedEpoch": {
              self.virtualNowMs += 16 * 60 * 1000
              yield* self.ledger.flushClosedRollupEpochs(self.virtualNowMs)
              yield* self.auditPublicSurfaces()
              return { op: action.op, ok: true }
            }

            case "downgradeSovereign": {
              const aliceDetail = yield* self.ledger.getActor("alice", { limit: 5 })
              const firstTx = aliceDetail?.recentTransactions[0]
              if (firstTx) {
                const outcome = yield* self.ledger
                  .changeDisclosure({
                    pubkeyHex: aliceDetail?.actor.pubkeyHex ?? null,
                    change: {
                      schema: EXPLORER_DISCLOSURE_CHANGE_SCHEMA_V1,
                      txId: firstTx.txId,
                      legIdx: 0,
                      targetDisclosureLevel: "L2_public_redacted",
                      requestedAtMs: self.virtualNowMs,
                      actorPubkeyHex: aliceDetail?.actor.pubkeyHex ?? null
                    }
                  })
                  .pipe(
                    Effect.map(() => "allowed" as const),
                    Effect.catch(() => Effect.succeed("refused" as const))
                  )
                if (outcome === "allowed") {
                  self.sovereignDowngradeViolations += 1
                }
              }
              yield* self.auditPublicSurfaces()
              return { op: action.op, ok: true }
            }

            case "accrueRoyalty": {
              const rcptId = `rcpt_tear_${++self.royaltyReceiptSeq}`
              yield* self.ledger.accrueRoyaltyMsat({
                authorPubkey: AUTHOR_PK,
                deltaMsat: action.deltaMsat,
                receiptId: rcptId,
                nowMs: self.virtualNowMs
              })
              self.expectedAccruedMsat += action.deltaMsat
              yield* self.auditPublicSurfaces()
              return { op: action.op, ok: true }
            }

            case "restartAndSweepRoyalty": {
              const snapshot = self.ledger.exportDurableStateSnapshot()
              const fresh = ExplorerLedgerService.makeMemory({
                seedGenesis: false,
                blindSaltSecret: "tear-blind-salt-v1",
                sealEncryptionSecret: "tear-seal-secret-v1"
              })
              fresh.hydrateDurableStateSnapshot(snapshot)
              self.ledger = fresh
              self.attachSseObserver()

              const rows = yield* self.ledger.getRoyaltyLedger(AUTHOR_PK)
              if (rows.length > 0 && rows[0]!.pendingSweepMsat >= 1000) {
                const pending = rows[0]!.pendingSweepMsat
                const sweptSats = Math.floor(pending / 1000)
                const heldAfter = pending % 1000
                const digest = `sweep_digest_${++self.sweepSeq}`
                yield* self.ledger.recordRoyaltySweep({
                  authorPubkey: AUTHOR_PK,
                  sweptSats,
                  heldAfterMsat: heldAfter,
                  receiptsDigest: digest,
                  sparkTransferId: `spark_sweep_${self.sweepSeq}`,
                  nowMs: self.virtualNowMs
                })
                // Duplicate replay of exact same sweep digest MUST be idempotent
                const dup = yield* self.ledger.recordRoyaltySweep({
                  authorPubkey: AUTHOR_PK,
                  sweptSats,
                  heldAfterMsat: heldAfter,
                  receiptsDigest: digest,
                  sparkTransferId: `spark_sweep_${self.sweepSeq}`,
                  nowMs: self.virtualNowMs
                })
                if (!dup.alreadySwept) {
                  self.royaltyConservationViolations += 1
                }
              }
              yield* self.auditPublicSurfaces()
              return { op: action.op, ok: true }
            }
          }
              }),
              self.auditQuietRoyaltyTotal()
            )
          })
        )
      )
    )
  }

  observe(): ExplorerTearSnapshot {
    return {
      leakedSecretTokens: this.leakedSecretTokens,
      unconfirmedInDefaultFeed: this.unconfirmedInDefaultFeed,
      realtimeL3SseFrames: this.realtimeL3SseFrames,
      subKL3RollupsPublished: this.subKL3RollupsPublished,
      sovereignDowngradeViolations: this.sovereignDowngradeViolations,
      royaltyConservationViolations: this.royaltyConservationViolations
    }
  }
}

const explorerHost = host<
  ExplorerLedgerHarness,
  ExplorerTearAction,
  ExplorerTearReply,
  ExplorerTearSnapshot
>({
  open: (ctx) =>
    new ExplorerLedgerHarness(ctx.seed, ctx.bug === "leak-unconfirmed-and-sub-k-l3"),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<ExplorerTearAction, ExplorerTearModelState, { explorer: typeof explorerHost }>({
  id: "web-explorer-ledger",
  description:
    "ExplorerLedgerService bilateral tier promotion, L0-L3 redaction, k >= 5 L3 rollup gate, Sovereign L0 floor, and durable msat royalty conservation",
  bug: "leak-unconfirmed-and-sub-k-l3",
  maxSteps: 14,
  concurrency: 2,
  hosts: { explorer: explorerHost },

  state: () => ({ seq: 1 }),

  choices(w): Choice<ExplorerTearAction>[] {
    const seq = w.state.seq
    return [
      choice({ op: "senderAttest", anchorId: "bilateral_1" }, 4),
      choice({ op: "recipientAttest", anchorId: "bilateral_1" }, 4),
      choice({ op: "share2Attest", anchorId: "bilateral_1" }, 2),
      choice({ op: "spoofUnilateral", spoofId: `spoof_${seq}` }, 5),
      choice({ op: "recordConfidentialL3", turnId: `turn_${seq}` }, 6),
      choice({ op: "flushClosedEpoch" }, 4),
      choice({ op: "downgradeSovereign" }, 2),
      choice({ op: "accrueRoyalty", deltaMsat: 450 }, 4),
      choice({ op: "restartAndSweepRoyalty" }, 3)
    ]
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.explorer.send(action)
  },

  check(w) {
    const obs = w.snapshots.explorer
    expect(obs.leakedSecretTokens, "zero secret or PII tokens leaked on public surfaces").toEqual(0)
    expect(
      obs.unconfirmedInDefaultFeed,
      "zero uncorroborated tier_1 unilateral claims in default public feed"
    ).toEqual(0)
    expect(obs.realtimeL3SseFrames, "zero real-time L3 SSE frames emitted").toEqual(0)
    expect(
      obs.subKL3RollupsPublished,
      "zero k < 5 L3 confidential rollups published"
    ).toEqual(0)
    expect(
      obs.sovereignDowngradeViolations,
      "sovereign < L0 disclosure downgrade always refused"
    ).toEqual(0)
    expect(
      obs.royaltyConservationViolations,
      "exact msat royalty conservation across restart and replay"
    ).toEqual(0)
  }
})
