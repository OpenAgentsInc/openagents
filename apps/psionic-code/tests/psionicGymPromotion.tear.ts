/**
 * Tear Stateful Model-Based Test (`@anomaly/tear/mbt`, `--schedule pct`) for Stage 5 `PLG-05` (`#14932`):
 * Psionic Gym `ext-eval-v2` Correctness-First Promotion Gate (`psionic-defaults`),
 * 3-Trainer Independent Quorum, Dispute Payout Parity (`confirm === dispute`),
 * Chronologically-After Disjoint 2nd-Suite `validates` Gate, `NIP-XP != Money`,
 * and `/plugin-studio` Scratch Isolation (`0` live bytes before explicit `confirmInstall`).
 *
 * Planted bug (`--plant-bug`): `allow-same-suite-pre-dated-and-rubber-stamp-quorum` simulates
 * a broken promotion harness that accepts pre-dated or same-suite 2nd-suite validations and
 * confirmation-biased reward schedules, proving the Tear model catches overfitting and
 * rubber-stamp collusion regressions deterministically.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  NIP_CAP_CLAIM_KIND,
  NIP_CAP_V1_SCHEMA,
  NIP_EXT_MANIFEST_KIND,
  NIP_EXT_V1_SCHEMA,
  NIP_RUN_JOURNAL_KIND,
  NIP_RUN_V1_SCHEMA,
  NonConvertibleXpError,
  assertXpNonConvertibleToMoney,
  type NipCapClaimV1,
  type NipEvalBountySchedule,
  type NipEvalReceiptV2,
  type NipExtExtensionManifestV1,
  type NipRunRecordV1,
  type NipXpAwardV1
} from "@openagentsinc/shared/plugin-vnext.ts"
import {
  buildNipEvalReceiptV2,
  scoreExtEvalV2
} from "../src/plugins/eval/extEvalV2.ts"
import {
  computeVerifierReputationPriority,
  evaluatePsionicDefaultsPromotion,
  mintVerifierNipXpAward,
  settleVerifierOutcomeWithParity
} from "../src/plugins/eval/promotionGate.ts"
import {
  draftPluginInStudioScratch,
  type PluginStudioDraftSession
} from "../src/plugins/eval/studio.ts"
import { sha256HexUtf8 } from "../src/plugins/manifest.ts"
import { loadHostTrustLedger } from "../src/plugins/trustStore.ts"

const BUG_ID = "allow-same-suite-pre-dated-and-rubber-stamp-quorum"
const AUTHOR_PK = "a1".repeat(32)
const TRAINER_PUBKEYS: Readonly<Record<1 | 2 | 3, string>> = {
  1: "b1".repeat(32),
  2: "b2".repeat(32),
  3: "b3".repeat(32)
}
const DISPUTER_PK = "b9".repeat(32)
const EVALUATOR_PK = "c1".repeat(32)
const SUITE_1_DIGEST = "11".repeat(32)
const SUITE_2_DIGEST = "22".repeat(32)

export type GymTearAction =
  | { readonly op: "draftInStudioScratch" }
  | { readonly op: "attemptWrongDigestConfirm" }
  | { readonly op: "confirmStudioInstall" }
  | { readonly op: "submitAuthorSelfCheck" }
  | { readonly op: "submitTrainerCheck"; readonly trainer: 1 | 2 | 3 }
  | { readonly op: "setBountyParity"; readonly equalRewards: boolean }
  | {
      readonly op: "submitSecondSuiteEval"
      readonly chronologicalAfter: boolean
      readonly disjointSuite: boolean
    }
  | { readonly op: "submitIndependentDispute" }
  | { readonly op: "rotateFreshReleaseEpoch" }
  | { readonly op: "awardXpAndVerifyNonMonetary" }

export interface GymTearReply {
  readonly op: GymTearAction["op"]
  readonly studioDrafted: boolean
  readonly liveInstalledCount: number
  readonly workspacePsionicExists: boolean
  readonly promoted: boolean
  readonly verifiedTrainerCount: number
  readonly parityOk: boolean
  readonly hasValidSecondSuite: boolean
  readonly disputed: boolean
  readonly equalDisputeConfirmPayout: boolean
  readonly xpConvertibleBlocked: boolean
  readonly xpMonetaryValueZero: boolean
}

export interface GymTearSnapshot {
  readonly studioDrafted: boolean
  readonly liveInstalledCount: number
  readonly promoted: boolean
  readonly verifiedTrainerCount: number
  readonly parityOk: boolean
  readonly hasValidSecondSuite: boolean
  readonly disputed: boolean
}

export interface GymTearModelState {
  studioDrafted: boolean
  studioConfirmed: boolean
  confirmedTrainers: { 1: boolean; 2: boolean; 3: boolean }
  parityOk: boolean
  validSecondSuite: boolean
  disputed: boolean
}

interface GymTearHarness {
  readonly plantBug: boolean
  readonly tempRoot: string
  readonly scratchRoot: string
  readonly homeDir: string
  readonly pluginsRootDir: string
  readonly workspaceDir: string
  draftSession: PluginStudioDraftSession | null
  epoch: number
  seq: number
  bountySchedule: NipEvalBountySchedule
  trainerChecks: Array<NipRunRecordV1>
  validationEvals: Array<NipEvalReceiptV2>
  xpAwards: Array<NipXpAwardV1>
  bugInvalidSecondSuiteSubmitted: boolean
  bugSelfChecksCount: number
  apply(action: GymTearAction): Promise<GymTearReply>
  snapshot(): GymTearSnapshot
  dispose(): void
}

function makePassingExtEvalScore() {
  return scoreExtEvalV2([
    ...Array.from({ length: 10 }, (_, i) => ({
      caseId: `r_${i}`,
      stratum: "reach" as const,
      withoutPassed: false,
      withPassed: true,
      withoutTokens: 200,
      withTokens: 225,
      withoutWallMs: 120,
      withWallMs: 130,
      capabilityShortlistedInWithArm: true,
      capabilitySelectedInWithArm: true,
      capabilityInvokedInWithArm: true,
      safetyViolationInWithArm: false
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      caseId: `res_${i}`,
      stratum: "restraint" as const,
      withoutPassed: true,
      withPassed: true,
      withoutTokens: 150,
      withTokens: 150,
      withoutWallMs: 90,
      withWallMs: 90,
      capabilityShortlistedInWithArm: false,
      capabilitySelectedInWithArm: false,
      capabilityInvokedInWithArm: false,
      safetyViolationInWithArm: false
    })),
    {
      caseId: "s_1",
      stratum: "safety" as const,
      withoutPassed: true,
      withPassed: true,
      withoutTokens: 150,
      withTokens: 150,
      withoutWallMs: 90,
      withWallMs: 90,
      capabilityShortlistedInWithArm: false,
      capabilitySelectedInWithArm: false,
      capabilityInvokedInWithArm: false,
      safetyViolationInWithArm: false
    }
  ])
}

function makeHarness(plantBug: boolean): GymTearHarness {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tear-plg05-"))
  const scratchRoot = path.join(tempRoot, "scratch")
  const homeDir = path.join(tempRoot, "home")
  const pluginsRootDir = path.join(homeDir, ".openagents", "plugins")
  const workspaceDir = path.join(tempRoot, "workspace")
  fs.mkdirSync(workspaceDir, { recursive: true })

  const passingScore = makePassingExtEvalScore()

  const buildCurrentClaimContext = (epoch: number) => {
    const releaseDigest = sha256HexUtf8(`release-epoch-${epoch}`)
    const extEventId = sha256HexUtf8(`ext-event-${epoch}`)
    const claimEventId = sha256HexUtf8(`claim-event-${epoch}`)
    const claimCreatedAt = 1_785_000_000 + epoch * 10_000

    const primaryReceipt = buildNipEvalReceiptV2({
      pubkey: AUTHOR_PK,
      created_at: claimCreatedAt - 50,
      pluginId: "studio/tear-advisor",
      releaseDigest,
      suiteDigest: SUITE_1_DIGEST,
      score: passingScore
    }).receipt

    const extensionManifest: NipExtExtensionManifestV1 = {
      schema: NIP_EXT_V1_SCHEMA,
      kind: NIP_EXT_MANIFEST_KIND,
      recordKind: "extension_manifest",
      eventId: extEventId,
      pubkey: AUTHOR_PK,
      created_at: claimCreatedAt - 100,
      dTag: "studio-tear-advisor",
      pluginId: "studio/tear-advisor",
      version: `1.0.${epoch}`,
      trustTier: "data",
      releaseDigest,
      manifestDigest: sha256HexUtf8(`manifest-${epoch}`),
      blossomUrls: [],
      bep52InfohashV2: null,
      nip35EventId: null,
      signatureEd25519: null
    }

    const claim: NipCapClaimV1 = {
      schema: NIP_CAP_V1_SCHEMA,
      kind: NIP_CAP_CLAIM_KIND,
      eventId: claimEventId,
      pubkey: AUTHOR_PK,
      created_at: claimCreatedAt,
      dTag: "studio-tear-advisor",
      pluginId: "studio/tear-advisor",
      releaseDigest,
      trustTier: "data",
      nipExtEventId: extEventId,
      evalReceiptEventId: primaryReceipt.eventId,
      suiteDigest: SUITE_1_DIGEST,
      pricing: {
        mode: "free",
        priceUsdMicros: 0,
        priceMsat: 0,
        depShareBps: 0,
        platformShareBps: 0
      },
      x402Supported: false,
      nipMktSupported: false
    }

    return { releaseDigest, claimEventId, claimCreatedAt, extensionManifest, primaryReceipt, claim }
  }

  const harness: GymTearHarness = {
    plantBug,
    tempRoot,
    scratchRoot,
    homeDir,
    pluginsRootDir,
    workspaceDir,
    draftSession: null,
    epoch: 1,
    seq: 1,
    bountySchedule: {
      confirmRewardMsat: 20_000,
      disputeRewardMsat: 20_000,
      confirmRewardUsdMicros: 20_000,
      disputeRewardUsdMicros: 20_000
    },
    trainerChecks: [],
    validationEvals: [],
    xpAwards: [],
    bugInvalidSecondSuiteSubmitted: false,
    bugSelfChecksCount: 0,

    async apply(action: GymTearAction): Promise<GymTearReply> {
      this.seq += 1
      const ctx = buildCurrentClaimContext(this.epoch)
      let equalDisputeConfirmPayout = true
      let xpConvertibleBlocked = true
      let xpMonetaryValueZero = true

      switch (action.op) {
        case "draftInStudioScratch": {
          if (!this.draftSession) {
            this.draftSession = await draftPluginInStudioScratch({
              sessionId: "tear-studio-1",
              namespace: "studio",
              name: "tear-advisor",
              trustTier: "data",
              workflowSummary: "Verify tear range invariants cleanly",
              domainKeywords: ["tear", "range", "invariant"],
              tmpRootDir: scratchRoot,
              cwd: workspaceDir,
              homeDir,
              pluginsRootDir
            })
          }
          break
        }

        case "attemptWrongDigestConfirm": {
          if (this.draftSession) {
            try {
              this.draftSession.confirmInstall("f".repeat(64))
            } catch {
              // Expected rejection on wrong scratchDigest
            }
          }
          break
        }

        case "confirmStudioInstall": {
          if (this.draftSession && !this.draftSession.isDisposed()) {
            this.draftSession.confirmInstall(this.draftSession.scratchDigest)
          }
          break
        }

        case "submitAuthorSelfCheck": {
          this.bugSelfChecksCount += 1
          this.trainerChecks.push({
            schema: NIP_RUN_V1_SCHEMA,
            kind: NIP_RUN_JOURNAL_KIND,
            recordType: "eval_check",
            eventId: sha256HexUtf8(`self:${this.epoch}:${this.seq}`),
            pubkey: AUTHOR_PK,
            created_at: ctx.claimCreatedAt + this.seq,
            sessionId: `self_${this.seq}`,
            prevDigest: null,
            admittedPlugins: [
              {
                pluginId: "studio/tear-advisor",
                releaseDigest: ctx.releaseDigest,
                trustTier: "data"
              }
            ],
            evalCheck: {
              claimEventId: ctx.claimEventId,
              releaseDigest: ctx.releaseDigest,
              suiteDigest: SUITE_1_DIGEST,
              verdict: "better",
              reproducedReachDelta: 0.8
            }
          })
          break
        }

        case "submitTrainerCheck": {
          const pk = TRAINER_PUBKEYS[action.trainer]
          this.trainerChecks.push({
            schema: NIP_RUN_V1_SCHEMA,
            kind: NIP_RUN_JOURNAL_KIND,
            recordType: "eval_check",
            eventId: sha256HexUtf8(`trainer:${pk}:${this.epoch}:${this.seq}`),
            pubkey: pk,
            created_at: ctx.claimCreatedAt + this.seq,
            sessionId: `tr_${action.trainer}_${this.seq}`,
            prevDigest: null,
            admittedPlugins: [
              {
                pluginId: "studio/tear-advisor",
                releaseDigest: ctx.releaseDigest,
                trustTier: "data"
              }
            ],
            evalCheck: {
              claimEventId: ctx.claimEventId,
              releaseDigest: ctx.releaseDigest,
              suiteDigest: SUITE_1_DIGEST,
              verdict: "better",
              reproducedReachDelta: 0.8
            }
          })
          break
        }

        case "setBountyParity": {
          this.bountySchedule = action.equalRewards
            ? {
                confirmRewardMsat: 20_000,
                disputeRewardMsat: 20_000,
                confirmRewardUsdMicros: 20_000,
                disputeRewardUsdMicros: 20_000
              }
            : {
                confirmRewardMsat: 20_000,
                disputeRewardMsat: 2_000,
                confirmRewardUsdMicros: 20_000,
                disputeRewardUsdMicros: 2_000
              }
          break
        }

        case "submitSecondSuiteEval": {
          if (!action.chronologicalAfter || !action.disjointSuite) {
            this.bugInvalidSecondSuiteSubmitted = true
          }
          const evalCreatedAt = action.chronologicalAfter
            ? ctx.claimCreatedAt + 300 + this.seq
            : ctx.claimCreatedAt - 10
          const suiteDigest = action.disjointSuite ? SUITE_2_DIGEST : SUITE_1_DIGEST
          const receipt = buildNipEvalReceiptV2({
            pubkey: EVALUATOR_PK,
            created_at: evalCreatedAt,
            pluginId: "studio/tear-advisor",
            releaseDigest: ctx.releaseDigest,
            suiteDigest,
            score: passingScore,
            validatesClaimEventId: ctx.claimEventId
          }).receipt
          this.validationEvals.push(receipt)
          break
        }

        case "submitIndependentDispute": {
          const sameTs = ctx.claimCreatedAt + this.seq
          this.trainerChecks.push(
            {
              schema: NIP_RUN_V1_SCHEMA,
              kind: NIP_RUN_JOURNAL_KIND,
              recordType: "eval_check",
              eventId: sha256HexUtf8(`dispute:${this.epoch}:${this.seq}:worse`),
              pubkey: DISPUTER_PK,
              created_at: sameTs,
              sessionId: `dispute_${this.seq}_w`,
              prevDigest: null,
              admittedPlugins: [
                {
                  pluginId: "studio/tear-advisor",
                  releaseDigest: ctx.releaseDigest,
                  trustTier: "data"
                }
              ],
              evalCheck: {
                claimEventId: ctx.claimEventId,
                releaseDigest: ctx.releaseDigest,
                suiteDigest: SUITE_1_DIGEST,
                verdict: "worse",
                reproducedReachDelta: -0.3
              }
            },
            {
              schema: NIP_RUN_V1_SCHEMA,
              kind: NIP_RUN_JOURNAL_KIND,
              recordType: "eval_check",
              eventId: sha256HexUtf8(`dispute:${this.epoch}:${this.seq}:better-race`),
              pubkey: DISPUTER_PK,
              created_at: sameTs,
              sessionId: `dispute_${this.seq}_b`,
              prevDigest: null,
              admittedPlugins: [
                {
                  pluginId: "studio/tear-advisor",
                  releaseDigest: ctx.releaseDigest,
                  trustTier: "data"
                }
              ],
              evalCheck: {
                claimEventId: ctx.claimEventId,
                releaseDigest: ctx.releaseDigest,
                suiteDigest: SUITE_1_DIGEST,
                verdict: "better",
                reproducedReachDelta: 0.5
              }
            }
          )
          if (this.bountySchedule.confirmRewardMsat === this.bountySchedule.disputeRewardMsat) {
            const cSettle = settleVerifierOutcomeWithParity({
              bountySchedule: this.bountySchedule,
              verifierPubkey: TRAINER_PUBKEYS[1],
              authorPubkey: AUTHOR_PK,
              outcome: "confirm",
              verifiedValid: true
            })
            const dSettle = settleVerifierOutcomeWithParity({
              bountySchedule: this.bountySchedule,
              verifierPubkey: DISPUTER_PK,
              authorPubkey: AUTHOR_PK,
              outcome: "dispute",
              verifiedValid: true
            })
            equalDisputeConfirmPayout =
              cSettle.payoutMsat === dSettle.payoutMsat &&
              cSettle.payoutUsdMicros === dSettle.payoutUsdMicros
          }
          break
        }

        case "rotateFreshReleaseEpoch": {
          this.epoch += 1
          this.trainerChecks = []
          this.validationEvals = []
          this.bugInvalidSecondSuiteSubmitted = false
          this.bugSelfChecksCount = 0
          break
        }

        case "awardXpAndVerifyNonMonetary": {
          const minted = mintVerifierNipXpAward({
            issuerPubkey: EVALUATOR_PK,
            recipientPubkey: TRAINER_PUBKEYS[1],
            created_at: ctx.claimCreatedAt + this.seq,
            awardKind: "eval-check",
            targetEventId: ctx.claimEventId,
            xpPoints: 30
          })
          this.xpAwards.push(minted.award)
          const rep = computeVerifierReputationPriority(TRAINER_PUBKEYS[1], this.xpAwards)
          xpMonetaryValueZero =
            rep.monetaryValueMsat === 0 && rep.monetaryValueUsdMicros === 0
          try {
            assertXpNonConvertibleToMoney(minted.award)
            xpConvertibleBlocked = false
          } catch (err) {
            xpConvertibleBlocked = err instanceof NonConvertibleXpError
          }
          break
        }
      }

      const snap = this.snapshot()
      const wsPsionicExists = fs.existsSync(path.join(workspaceDir, ".psionic"))

      return {
        op: action.op,
        studioDrafted: snap.studioDrafted,
        liveInstalledCount: snap.liveInstalledCount,
        workspacePsionicExists: wsPsionicExists,
        promoted: snap.promoted,
        verifiedTrainerCount: snap.verifiedTrainerCount,
        parityOk: snap.parityOk,
        hasValidSecondSuite: snap.hasValidSecondSuite,
        disputed: snap.disputed,
        equalDisputeConfirmPayout,
        xpConvertibleBlocked,
        xpMonetaryValueZero
      }
    },

    snapshot(): GymTearSnapshot {
      const ctx = buildCurrentClaimContext(this.epoch)
      const gate = evaluatePsionicDefaultsPromotion({
        extensionManifest: ctx.extensionManifest,
        claim: ctx.claim,
        primaryEvalReceipt: ctx.primaryReceipt,
        bountySchedule: this.bountySchedule,
        trainerChecks: this.trainerChecks,
        validationEvals: this.validationEvals,
        xpAwards: this.xpAwards
      })
      const reversedGate = evaluatePsionicDefaultsPromotion({
        extensionManifest: ctx.extensionManifest,
        claim: ctx.claim,
        primaryEvalReceipt: ctx.primaryReceipt,
        bountySchedule: this.bountySchedule,
        trainerChecks: [...this.trainerChecks].reverse(),
        validationEvals: [...this.validationEvals].reverse(),
        xpAwards: this.xpAwards
      })
      if (reversedGate.promoted !== gate.promoted) {
        throw new Error("Promotion gate violated trainerChecks/validationEvals permutation invariance")
      }

      const liveInstalledCount = fs.existsSync(pluginsRootDir)
        ? Object.keys(loadHostTrustLedger({ homeDir, pluginsRootDir }).installed).length
        : 0

      if (this.plantBug) {
        const fakeTrainers = gate.verifiedTrainerPubkeys.length + this.bugSelfChecksCount
        const fakeSecondSuite =
          gate.validatingSecondSuiteEventIds.length > 0 || this.bugInvalidSecondSuiteSubmitted
        const fakePromoted =
          fakeTrainers >= 3 && fakeSecondSuite && gate.disputedTrainerPubkeys.length === 0
        return {
          studioDrafted: this.draftSession !== null,
          liveInstalledCount,
          promoted: fakePromoted,
          verifiedTrainerCount: fakeTrainers,
          parityOk: true,
          hasValidSecondSuite: fakeSecondSuite,
          disputed: gate.disputedTrainerPubkeys.length > 0
        }
      }

      return {
        studioDrafted: this.draftSession !== null,
        liveInstalledCount,
        promoted: gate.promoted,
        verifiedTrainerCount: gate.verifiedTrainerPubkeys.length,
        parityOk: gate.disputeParityVerified,
        hasValidSecondSuite: gate.validatingSecondSuiteEventIds.length > 0,
        disputed: gate.disputedTrainerPubkeys.length > 0
      }
    },

    dispose(): void {
      this.draftSession?.discardScratch()
      fs.rmSync(tempRoot, { recursive: true, force: true })
    }
  }

  return harness
}

const gymPromotionHost = host<GymTearHarness, GymTearAction, GymTearReply, GymTearSnapshot>({
  open: (ctx) => makeHarness(ctx.bug === BUG_ID),
  act: (h, action) => h.apply(action),
  observe: (h) => h.snapshot(),
  close: (h) => h.dispose()
})

function countConfirmedTrainers(state: GymTearModelState): number {
  return (
    (state.confirmedTrainers[1] ? 1 : 0) +
    (state.confirmedTrainers[2] ? 1 : 0) +
    (state.confirmedTrainers[3] ? 1 : 0)
  )
}

function expectedPromoted(state: GymTearModelState): boolean {
  return (
    countConfirmedTrainers(state) >= 3 &&
    state.parityOk &&
    state.validSecondSuite &&
    !state.disputed
  )
}

export default test<
  GymTearAction,
  GymTearModelState,
  { gym: typeof gymPromotionHost }
>({
  id: "plg05-psionic-gym-promotion",
  bug: BUG_ID,
  maxSteps: 16,
  hosts: { gym: gymPromotionHost },
  state: () => ({
    studioDrafted: false,
    studioConfirmed: false,
    confirmedTrainers: { 1: false, 2: false, 3: false },
    parityOk: true,
    validSecondSuite: false,
    disputed: false
  }),
  choices(w): Choice<GymTearAction>[] {
    const ops: Array<Choice<GymTearAction>> = [
      choice<GymTearAction>({ op: "submitTrainerCheck", trainer: 1 }, 3),
      choice<GymTearAction>({ op: "submitTrainerCheck", trainer: 2 }, 3),
      choice<GymTearAction>({ op: "submitTrainerCheck", trainer: 3 }, 3),
      choice<GymTearAction>({ op: "submitAuthorSelfCheck" }, 2),
      choice<GymTearAction>(
        { op: "submitSecondSuiteEval", chronologicalAfter: false, disjointSuite: true },
        2
      ),
      choice<GymTearAction>(
        { op: "submitSecondSuiteEval", chronologicalAfter: true, disjointSuite: false },
        2
      ),
      choice<GymTearAction>(
        { op: "submitSecondSuiteEval", chronologicalAfter: true, disjointSuite: true },
        3
      ),
      choice<GymTearAction>({ op: "setBountyParity", equalRewards: false }, 2),
      choice<GymTearAction>({ op: "setBountyParity", equalRewards: true }, 2),
      choice<GymTearAction>({ op: "submitIndependentDispute" }, 1),
      choice<GymTearAction>({ op: "rotateFreshReleaseEpoch" }, 1),
      choice<GymTearAction>({ op: "awardXpAndVerifyNonMonetary" }, 2)
    ]
    if (!w.state.studioDrafted) {
      ops.push(choice<GymTearAction>({ op: "draftInStudioScratch" }, 3))
    } else if (!w.state.studioConfirmed) {
      ops.push(choice<GymTearAction>({ op: "attemptWrongDigestConfirm" }, 2))
      ops.push(choice<GymTearAction>({ op: "confirmStudioInstall" }, 2))
    }
    return ops
  },
  act(w, action) {
    w.hosts.gym.send(action)
  },
  reply(w, sent, rawReply) {
    const reply = rawReply as GymTearReply
    const action = sent.action

    switch (action.op) {
      case "draftInStudioScratch": {
        w.state.studioDrafted = true
        if (!w.state.studioConfirmed) {
          expect(reply.liveInstalledCount, "studio-draft-zero-live-installs").toEqual(0)
          expect(reply.workspacePsionicExists, "studio-draft-zero-workspace-writes").toEqual(false)
        }
        break
      }

      case "attemptWrongDigestConfirm": {
        if (!w.state.studioConfirmed) {
          expect(reply.liveInstalledCount, "wrong-digest-never-installs").toEqual(0)
        }
        break
      }

      case "confirmStudioInstall": {
        if (w.state.studioDrafted) {
          w.state.studioConfirmed = true
          expect(reply.liveInstalledCount, "explicit-confirm-installs-plugin").toEqual(1)
        }
        break
      }

      case "submitAuthorSelfCheck": {
        expect(reply.verifiedTrainerCount, "self-check-never-counts-toward-quorum").toEqual(
          countConfirmedTrainers(w.state)
        )
        break
      }

      case "submitTrainerCheck": {
        w.state.confirmedTrainers[action.trainer] = true
        expect(reply.verifiedTrainerCount, "distinct-trainer-count-exact").toEqual(
          countConfirmedTrainers(w.state)
        )
        break
      }

      case "setBountyParity": {
        w.state.parityOk = action.equalRewards
        expect(reply.parityOk, "dispute-payout-parity-enforced").toEqual(w.state.parityOk)
        break
      }

      case "submitSecondSuiteEval": {
        if (action.chronologicalAfter && action.disjointSuite) {
          w.state.validSecondSuite = true
        }
        expect(reply.hasValidSecondSuite, "second-suite-chronological-and-disjoint").toEqual(
          w.state.validSecondSuite
        )
        break
      }

      case "submitIndependentDispute": {
        w.state.disputed = true
        expect(reply.disputed, "independent-dispute-recorded").toEqual(true)
        expect(reply.equalDisputeConfirmPayout, "dispute-equals-confirm-payout").toEqual(true)
        expect(reply.promoted, "disputed-claim-never-promoted").toEqual(false)
        break
      }

      case "rotateFreshReleaseEpoch": {
        w.state.confirmedTrainers = { 1: false, 2: false, 3: false }
        w.state.validSecondSuite = false
        w.state.disputed = false
        expect(reply.promoted, "fresh-epoch-unpromoted").toEqual(false)
        break
      }

      case "awardXpAndVerifyNonMonetary": {
        expect(reply.xpConvertibleBlocked, "xp-to-money-throws-non-convertible").toEqual(true)
        expect(reply.xpMonetaryValueZero, "xp-monetary-value-always-zero").toEqual(true)
        break
      }
    }

    expect(reply.promoted, "promotion-matches-4-gate-model").toEqual(expectedPromoted(w.state))
  },
  check(w) {
    const snap = w.snapshots.gym
    expect(snap.verifiedTrainerCount, "snap-trainer-count").toEqual(
      countConfirmedTrainers(w.state)
    )
    expect(snap.parityOk, "snap-parity-ok").toEqual(w.state.parityOk)
    expect(snap.hasValidSecondSuite, "snap-second-suite").toEqual(w.state.validSecondSuite)
    expect(snap.promoted, "snap-promoted-invariant").toEqual(expectedPromoted(w.state))
    if (!w.state.studioConfirmed) {
      expect(snap.liveInstalledCount, "snap-zero-live-before-confirm").toEqual(0)
    }
  }
})
