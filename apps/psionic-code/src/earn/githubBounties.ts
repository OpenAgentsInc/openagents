/**
 * Phase E3b — Lane 3: GitHub Issue Bounties (`githubIssues.optInWhenLive`, `#14985`).
 *
 * Implements (`SPEC.md` §4.F.3):
 *   1. `earn_list_bounties`: `NIP-MKT` (`kind:30192`) Spark-escrowed GitHub bounty feed reader
 *      with stack/expiry filtering and hard public `NIP-90` (`5000..7000`) freeze refusal.
 *   2. Reproducible Issue Triage Verifier: `secret-scrub.coax` Wasm + `scanAtifForSecrets`
 *      fail-closed (`422`), stack-hash deduplication, and clean-worktree reproduction gate
 *      (`25..500` sats eligible, `0` sats on duplicates or unreproduced prose).
 *   3. `kind:3191` Escrowed Spark L2 Settlement Plumbing: releases escrowed sats strictly
 *      after verified PR merge + held-out acceptance test pass (`CPL-EARN-03` approval-gated,
 *      idempotent per `bountyId`, truthful `real_bitcoin_moved`).
 */
import os from "node:os"
import { scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import type { EarnApprovalTokenVault } from "@openagentsinc/shared/earn-concierge.ts"
import {
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import {
  assertNotFrozenPublicNip90Kind,
  isNonZeroLowerHex64,
  sha256HexJcs
} from "@openagentsinc/shared/plugin-vnext.ts"
import { scanSecretBytesWithCoaxWasm } from "@openagentsinc/shared/security/coaxSecretScrub.ts"
import { checkCh247Blindness } from "../systemone/stackQuarantineGate.ts"
import { computeCanonicalFaultSignature } from "./bugSlice.ts"
import {
  getSharedEarnApprovalVault,
  notifyEarnStateChanged,
  readEarnModeStateSync,
  recordEarnReceiptSync
} from "./earnState.ts"

export const NIP_MKT_BOUNTY_LISTING_KIND = 30192 as const
export const NIP_MKT_ESCROW_RELEASE_KIND = 3191 as const

const GIT_COMMIT_SHA40_RE = /^[0-9a-f]{40}$/i

export interface NipMktBountyEventLike {
  readonly id?: string | undefined
  readonly pubkey: string
  readonly created_at: number
  readonly kind: number
  readonly tags: ReadonlyArray<ReadonlyArray<string>>
  readonly content: string
  readonly sig?: string | undefined
}

export interface ListedGitHubBounty {
  readonly bountyId: string
  readonly repo: string
  readonly issueNumber: number
  readonly title: string
  readonly escrowSats: number
  readonly acceptanceCommand: string
  readonly stackTags: ReadonlyArray<string>
  readonly expiresAtUnixSec: number
  readonly issuerPubkey: string
}

export interface ListGitHubBountiesOptions {
  readonly events: ReadonlyArray<NipMktBountyEventLike>
  readonly stackFilter?: ReadonlyArray<string> | undefined
  readonly repoFilter?: string | undefined
  readonly nowUnixSec?: number | undefined
  readonly requireValidSchnorrSig?: boolean | undefined
}

function getTagValue(tags: ReadonlyArray<ReadonlyArray<string>>, key: string): string | undefined {
  for (const t of tags) {
    if (t[0] === key && typeof t[1] === "string" && t[1].trim().length > 0) {
      return t[1].trim()
    }
  }
  return undefined
}

function getTagValues(
  tags: ReadonlyArray<ReadonlyArray<string>>,
  key: string
): ReadonlyArray<string> {
  const out: Array<string> = []
  for (const t of tags) {
    if (t[0] === key && typeof t[1] === "string" && t[1].trim().length > 0) {
      out.push(t[1].trim())
    }
  }
  return out
}

export function listNipMktGitHubBounties(
  options: ListGitHubBountiesOptions
): ReadonlyArray<ListedGitHubBounty> {
  const nowUnixSec = options.nowUnixSec ?? Math.floor(Date.now() / 1_000)
  const wantedStacks =
    options.stackFilter && options.stackFilter.length > 0
      ? new Set(options.stackFilter.map((s) => s.trim().toLowerCase()))
      : null
  const wantedRepo = options.repoFilter?.trim().toLowerCase() ?? null

  const out: Array<ListedGitHubBounty> = []
  const seenIds = new Set<string>()

  for (const ev of options.events) {
    // Hard NIP-90 public job freeze guard
    assertNotFrozenPublicNip90Kind(ev.kind)
    if (ev.kind !== NIP_MKT_BOUNTY_LISTING_KIND) continue

    if (options.requireValidSchnorrSig || (ev.id && ev.sig)) {
      if (!ev.id || !ev.sig || !verifyNostrEvent(ev as SignedNostrEvent)) {
        continue
      }
    }

    const bountyId = getTagValue(ev.tags, "d")
    const repo = getTagValue(ev.tags, "repo")
    const issueRaw = getTagValue(ev.tags, "issue")
    const escrowRaw = getTagValue(ev.tags, "escrow_sats") ?? getTagValue(ev.tags, "amount_sats")
    const acceptanceCommand = getTagValue(ev.tags, "acceptance_cmd") ?? ""
    const expiresRaw = getTagValue(ev.tags, "expiration") ?? getTagValue(ev.tags, "expires_at")
    const title = getTagValue(ev.tags, "title") ?? ev.content.trim().slice(0, 160)
    const stackTags = getTagValues(ev.tags, "stack")

    if (!bountyId || !repo || !issueRaw || !escrowRaw || !acceptanceCommand) continue
    if (seenIds.has(bountyId)) continue

    const issueNumber = Number.parseInt(issueRaw, 10)
    const escrowSats = Number.parseInt(escrowRaw, 10)
    const expiresAtUnixSec = expiresRaw
      ? Number.parseInt(expiresRaw, 10)
      : ev.created_at + 14 * 86_400

    if (
      !Number.isSafeInteger(issueNumber) ||
      issueNumber <= 0 ||
      !Number.isSafeInteger(escrowSats) ||
      escrowSats <= 0 ||
      !Number.isSafeInteger(expiresAtUnixSec) ||
      expiresAtUnixSec <= nowUnixSec
    ) {
      continue
    }

    if (wantedRepo && repo.toLowerCase() !== wantedRepo) continue
    if (wantedStacks) {
      const lowerStacks = stackTags.map((s) => s.toLowerCase())
      if (!lowerStacks.some((s) => wantedStacks.has(s))) continue
    }

    seenIds.add(bountyId)
    out.push({
      bountyId,
      repo,
      issueNumber,
      title,
      escrowSats,
      acceptanceCommand,
      stackTags,
      expiresAtUnixSec,
      issuerPubkey: ev.pubkey.toLowerCase()
    })
  }

  return out.sort((a, b) => b.escrowSats - a.escrowSats)
}

export interface IssueTriageBundleInput {
  readonly triageId: string
  readonly repoUrl: string
  readonly baseCommitSha: string
  readonly failingTestDiff: string
  readonly reproCommand: string
  readonly errorCode: string
  readonly stackLines: ReadonlyArray<string>
  readonly assertionTranscript: string
  readonly rewardSats?: number | undefined
}

export interface CleanWorktreeReproOutcome {
  readonly cleanWorktreeVerified: boolean
  readonly failedDeterministicallyOnBase: boolean
  readonly detail: string
}

export interface SubmitIssueTriageOptions {
  readonly bundle: IssueTriageBundleInput
  readonly homeDir?: string | undefined
  readonly approvalVault?: EarnApprovalTokenVault | undefined
  readonly userApprovalToken?: string | undefined
  readonly nowMs?: number | undefined
  readonly cleanWorktreeReproducer: (
    bundle: IssueTriageBundleInput
  ) => CleanWorktreeReproOutcome | Promise<CleanWorktreeReproOutcome>
  readonly sparkSettlementDriver?:
    | ((req: {
        readonly triageId: string
        readonly stackHashSha256: string
        readonly amountSats: number
      }) =>
        | { readonly realBitcoinMoved: boolean; readonly settledAt: number; readonly settlementCommitment: string }
        | Promise<{ readonly realBitcoinMoved: boolean; readonly settledAt: number; readonly settlementCommitment: string }>)
    | undefined
}

export interface IssueTriageSubmissionResult {
  readonly ok: boolean
  readonly httpStatus: 200 | 400 | 403 | 409 | 422
  readonly code:
    | "triage_verified"
    | "earn_mode_disabled"
    | "lane_not_opted_in"
    | "approval_rejected"
    | "invalid_base_commit"
    | "ch247_blindness_blocked"
    | "secret_tripwire_blocked"
    | "duplicate_stack_hash"
    | "clean_worktree_repro_failed"
    | "untruthful_settlement_commitment"
  readonly stackHashSha256: string
  readonly eligiblePayoutSats: number
  readonly settledSats: number
  readonly real_bitcoin_moved: boolean
  readonly settled_at: number
  readonly settlement_commitment: string
  readonly detail: string
}

export interface SettleBountyMergeOptions {
  readonly bounty: ListedGitHubBounty
  readonly solverPubkeyHex: string
  readonly prNumber: number
  readonly mergeCommitSha: string
  readonly prMerged: boolean
  readonly heldOutAcceptancePassed: boolean
  readonly homeDir?: string | undefined
  readonly approvalVault?: EarnApprovalTokenVault | undefined
  readonly userApprovalToken?: string | undefined
  readonly nowMs?: number | undefined
  readonly escrowArbiterPrivateKeyHex?: string | undefined
  readonly sparkSettlementDriver?:
    | ((req: {
        readonly bountyId: string
        readonly mergeCommitSha: string
        readonly amountSats: number
        readonly kind3191EventId: string
      }) =>
        | { readonly realBitcoinMoved: boolean; readonly settledAt: number; readonly settlementCommitment: string }
        | Promise<{ readonly realBitcoinMoved: boolean; readonly settledAt: number; readonly settlementCommitment: string }>)
    | undefined
}

export interface SettleBountyMergeResult {
  readonly ok: boolean
  readonly code:
    | "escrow_released"
    | "earn_mode_disabled"
    | "lane_not_opted_in"
    | "approval_rejected"
    | "ch247_blindness_blocked"
    | "pr_not_merged"
    | "held_out_verification_failed"
    | "bounty_already_settled"
    | "untruthful_settlement_commitment"
  readonly bountyId: string
  readonly kind3191ReleaseEvent: SignedNostrEvent | null
  readonly eligiblePayoutSats: number
  readonly settledSats: number
  readonly real_bitcoin_moved: boolean
  readonly settled_at: number
  readonly settlement_commitment: string
  readonly detail: string
}

export class GitHubBountyMarketplaceCoordinator {
  private readonly seenTriageStackHashes = new Set<string>()
  private readonly settledBountyIds = new Set<string>()

  async submitIssueTriage(
    options: SubmitIssueTriageOptions
  ): Promise<IssueTriageSubmissionResult> {
    const homeDir = options.homeDir ?? os.homedir()
    const nowMs = options.nowMs ?? Date.now()
    const state = readEarnModeStateSync(homeDir)
    const rewardSats = Math.max(25, Math.min(500, Math.trunc(options.bundle.rewardSats ?? 100)))

    const faultSig = computeCanonicalFaultSignature({
      errorCode: options.bundle.errorCode,
      stackLines: options.bundle.stackLines,
      subsystem: options.bundle.repoUrl
    })
    const stackHash = faultSig.signatureSha256

    const fail = (
      httpStatus: IssueTriageSubmissionResult["httpStatus"],
      code: Exclude<IssueTriageSubmissionResult["code"], "triage_verified">,
      detail: string
    ): IssueTriageSubmissionResult => ({
      ok: false,
      httpStatus,
      code,
      stackHashSha256: stackHash,
      eligiblePayoutSats: 0,
      settledSats: 0,
      real_bitcoin_moved: false,
      settled_at: 0,
      settlement_commitment: "",
      detail
    })

    if (!state.enabled) return fail(403, "earn_mode_disabled", "Earn Mode is paused in earn.json.")
    if (!state.lanes.githubIssues.optInWhenLive) {
      return fail(403, "lane_not_opted_in", "GitHub Issues lane optInWhenLive is false in earn.json.")
    }
    if (!GIT_COMMIT_SHA40_RE.test(options.bundle.baseCommitSha.trim())) {
      return fail(400, "invalid_base_commit", "baseCommitSha must be an exact 40-hex git commit SHA.")
    }

    // Mandatory Ch. 247 blindness + Coax Wasm `secret-scrub.coax` + ATIF secret tripwires (`422` fail-closed!)
    const serialized = JSON.stringify(options.bundle)
    if (!checkCh247Blindness(serialized).clean) {
      return fail(
        422,
        "ch247_blindness_blocked",
        "Fail-closed (422): triage bundle references forbidden Ch. 247 confirm/vault evaluation split."
      )
    }
    const wasmScan = scanSecretBytesWithCoaxWasm(new TextEncoder().encode(serialized))
    const tsScan = scanAtifForSecrets(serialized)
    if (!wasmScan.clean || !tsScan.ok) {
      return fail(
        422,
        "secret_tripwire_blocked",
        `Fail-closed (422): triage bundle contains unredacted secret (${!wasmScan.clean ? wasmScan.firstKind : "atif_secret"}).`
      )
    }

    const vault = options.approvalVault ?? getSharedEarnApprovalVault()
    const approval = vault.consumeActionApprovalToken(
      options.userApprovalToken,
      {
        lane: "github_issues",
        actionId: options.bundle.triageId,
        targetDigest: stackHash,
        expectedPayoutSats: rewardSats
      },
      nowMs
    )
    if (!approval.ok) {
      return fail(403, "approval_rejected", approval.message)
    }

    if (this.seenTriageStackHashes.has(stackHash)) {
      return fail(409, "duplicate_stack_hash", "Duplicate issue stack hash; 0 sats paid.")
    }

    const repro = await options.cleanWorktreeReproducer(options.bundle)
    if (!repro.cleanWorktreeVerified || !repro.failedDeterministicallyOnBase) {
      return fail(
        422,
        "clean_worktree_repro_failed",
        `Clean-worktree reproduction failed (${repro.detail}); 0 sats paid.`
      )
    }

    this.seenTriageStackHashes.add(stackHash)

    let realBitcoinMoved = false
    let settledAt = 0
    let commitment = ""
    let settledSats = 0

    if (options.sparkSettlementDriver) {
      const drv = await options.sparkSettlementDriver({
        triageId: options.bundle.triageId,
        stackHashSha256: stackHash,
        amountSats: rewardSats
      })
      if (drv.realBitcoinMoved) {
        if (
          !Number.isInteger(drv.settledAt) ||
          drv.settledAt <= 0 ||
          !isNonZeroLowerHex64(drv.settlementCommitment)
        ) {
          this.seenTriageStackHashes.delete(stackHash)
          return fail(
            422,
            "untruthful_settlement_commitment",
            "Refused lying real_bitcoin_moved=true without verified 64-hex Spark commitment."
          )
        }
        realBitcoinMoved = true
        settledAt = drv.settledAt
        commitment = drv.settlementCommitment.toLowerCase()
        settledSats = rewardSats

        recordEarnReceiptSync(
          {
            purchaseId: `triage_${options.bundle.triageId}`,
            quoteId: stackHash.slice(0, 32),
            lane: "github_issues",
            kind: "sale",
            visibility: "public",
            acceptedCount: 1,
            settledSats,
            agreementEventId: commitment,
            sparkTransferId: commitment,
            buyerLabel: `GitHub Triage (${options.bundle.repoUrl})`,
            settledAtMs: settledAt * 1_000
          },
          homeDir
        )
        notifyEarnStateChanged()
      }
    }

    return {
      ok: true,
      httpStatus: 200,
      code: "triage_verified",
      stackHashSha256: stackHash,
      eligiblePayoutSats: rewardSats,
      settledSats,
      real_bitcoin_moved: realBitcoinMoved,
      settled_at: settledAt,
      settlement_commitment: commitment,
      detail: realBitcoinMoved
        ? `Clean-worktree triage verified & settled +${settledSats} sats.`
        : `Clean-worktree triage verified (+${rewardSats} sats eligible; awaiting mainnet Spark L2 settlement).`
    }
  }

  async settleVerifiedBountyMerge(
    options: SettleBountyMergeOptions
  ): Promise<SettleBountyMergeResult> {
    const homeDir = options.homeDir ?? os.homedir()
    const nowMs = options.nowMs ?? Date.now()
    const state = readEarnModeStateSync(homeDir)
    const bountyId = options.bounty.bountyId

    const fail = (
      code: Exclude<SettleBountyMergeResult["code"], "escrow_released">,
      detail: string
    ): SettleBountyMergeResult => ({
      ok: false,
      code,
      bountyId,
      kind3191ReleaseEvent: null,
      eligiblePayoutSats: 0,
      settledSats: 0,
      real_bitcoin_moved: false,
      settled_at: 0,
      settlement_commitment: "",
      detail
    })

    if (!state.enabled) return fail("earn_mode_disabled", "Earn Mode is paused in earn.json.")
    if (!state.lanes.githubIssues.optInWhenLive) {
      return fail("lane_not_opted_in", "GitHub Issues lane optInWhenLive is false in earn.json.")
    }
    if (!checkCh247Blindness(JSON.stringify({ bounty: options.bounty, mergeCommitSha: options.mergeCommitSha })).clean) {
      return fail(
        "ch247_blindness_blocked",
        "Fail-closed (422): bounty settlement metadata references forbidden Ch. 247 confirm/vault split."
      )
    }

    const mergeDigest = sha256HexJcs({
      bountyId,
      repo: options.bounty.repo,
      issueNumber: options.bounty.issueNumber,
      mergeCommitSha: options.mergeCommitSha.trim().toLowerCase()
    })

    const vault = options.approvalVault ?? getSharedEarnApprovalVault()
    const approval = vault.consumeActionApprovalToken(
      options.userApprovalToken,
      {
        lane: "github_issues",
        actionId: bountyId,
        targetDigest: mergeDigest,
        expectedPayoutSats: options.bounty.escrowSats
      },
      nowMs
    )
    if (!approval.ok) {
      return fail("approval_rejected", approval.message)
    }

    if (this.settledBountyIds.has(bountyId)) {
      return fail("bounty_already_settled", `Bounty '${bountyId}' escrow was already released.`)
    }
    if (!options.prMerged || !GIT_COMMIT_SHA40_RE.test(options.mergeCommitSha.trim())) {
      return fail("pr_not_merged", "Escrow release requires a verified merged PR commit SHA.")
    }
    if (!options.heldOutAcceptancePassed) {
      return fail(
        "held_out_verification_failed",
        "Held-out acceptance suite failed on merged PR; escrow retained."
      )
    }

    let kind3191Event: SignedNostrEvent | null = null
    if (options.escrowArbiterPrivateKeyHex) {
      kind3191Event = signNostrEvent(
        {
          created_at: Math.floor(nowMs / 1_000),
          kind: NIP_MKT_ESCROW_RELEASE_KIND,
          tags: [
            ["d", bountyId],
            ["repo", options.bounty.repo],
            ["issue", String(options.bounty.issueNumber)],
            ["pr", String(options.prNumber)],
            ["merge_commit", options.mergeCommitSha.trim().toLowerCase()],
            ["p", options.solverPubkeyHex.trim().toLowerCase()],
            ["amount_sats", String(options.bounty.escrowSats)],
            ["rail", "spark_l2"]
          ],
          content: JSON.stringify({
            schema: "openagents.nip-mkt.escrow-release",
            bountyId,
            escrowSats: options.bounty.escrowSats,
            prMerged: true,
            heldOutAcceptancePassed: true
          })
        },
        options.escrowArbiterPrivateKeyHex
      )
    }

    let realBitcoinMoved = false
    let settledAt = 0
    let commitment = ""
    let settledSats = 0

    if (options.sparkSettlementDriver) {
      const drv = await options.sparkSettlementDriver({
        bountyId,
        mergeCommitSha: options.mergeCommitSha.trim().toLowerCase(),
        amountSats: options.bounty.escrowSats,
        kind3191EventId: kind3191Event?.id ?? mergeDigest
      })
      if (drv.realBitcoinMoved) {
        if (
          !Number.isInteger(drv.settledAt) ||
          drv.settledAt <= 0 ||
          !isNonZeroLowerHex64(drv.settlementCommitment)
        ) {
          return fail(
            "untruthful_settlement_commitment",
            "Refused lying real_bitcoin_moved=true without verified 64-hex Spark commitment."
          )
        }
        realBitcoinMoved = true
        settledAt = drv.settledAt
        commitment = drv.settlementCommitment.toLowerCase()
        settledSats = options.bounty.escrowSats

        recordEarnReceiptSync(
          {
            purchaseId: `bounty_${bountyId}`,
            quoteId: (kind3191Event?.id ?? mergeDigest).slice(0, 32),
            lane: "github_issues",
            kind: "sale",
            visibility: "public",
            acceptedCount: 1,
            settledSats,
            agreementEventId: kind3191Event?.id ?? commitment,
            sparkTransferId: commitment,
            buyerLabel: `NIP-MKT Bounty (${options.bounty.repo}#${options.bounty.issueNumber})`,
            settledAtMs: settledAt * 1_000
          },
          homeDir
        )
        notifyEarnStateChanged()
      }
    }

    this.settledBountyIds.add(bountyId)

    return {
      ok: true,
      code: "escrow_released",
      bountyId,
      kind3191ReleaseEvent: kind3191Event,
      eligiblePayoutSats: options.bounty.escrowSats,
      settledSats,
      real_bitcoin_moved: realBitcoinMoved,
      settled_at: settledAt,
      settlement_commitment: commitment,
      detail: realBitcoinMoved
        ? `Released +${settledSats} sats via kind:3191 Spark L2 escrow.`
        : `Verified merged PR #${options.prNumber} (+${options.bounty.escrowSats} sats eligible via kind:3191; awaiting mainnet Spark L2 settlement).`
    }
  }
}

const defaultGitHubMarketplace = new GitHubBountyMarketplaceCoordinator()

export function getSharedGitHubBountyMarketplace(): GitHubBountyMarketplaceCoordinator {
  return defaultGitHubMarketplace
}
