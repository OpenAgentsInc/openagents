/**
 * Domain types, internal mutable ledger record shapes, and AES-256-GCM `oa_v2:`
 * sealed metadata helpers for `ExplorerLedgerService` (`#15019` `EX-02`, `#15022` `EX-05`).
 */
import crypto from "node:crypto"
import {
  ExplorerConservationError,
  ExplorerValidationError,
  projectForPublicExplorer,
  resolveKnownSovereignAgent,
  type ExplorerActorKind,
  type ExplorerActorSummary,
  type ExplorerArtifactSummary,
  type ExplorerDisclosureChangeV1,
  type ExplorerDisclosureLevel,
  type ExplorerProofRef,
  type ExplorerRail,
  type ExplorerRollupBucket,
  type ExplorerRollupGranularity,
  type ExplorerSealedMetaRecord,
  type ExplorerStatsSnapshot,
  type ExplorerTransactionLeg,
  type ExplorerTransactionV1,
  type ExplorerTxAttestationV1,
  type ExplorerTxFamily,
  type ExplorerTxKind,
  type ExplorerVerificationTier,
  type RawExplorerTransactionInput
} from "@openagentsinc/shared/explorer.ts"
import { npubToPubkeyHex } from "@openagentsinc/shared/nip-schnorr.ts"
import { Data, type Effect } from "effect"
import type { ExplorerGraphResponse } from "./explorerGraphAndMarkdown.ts"

export class ExplorerLedgerError extends Data.TaggedError("ExplorerLedgerError")<{
  readonly status: number
  readonly code: string
  readonly message: string
}> {}

export type ExplorerSseEvent =
  | {
      readonly type: "explorer.tx.settled"
      readonly tx: ExplorerTransactionV1
      readonly emittedAtMs: number
    }
  | {
      readonly type: "explorer.rollup.closed"
      readonly bucket: ExplorerRollupBucket
      readonly emittedAtMs: number
    }

export interface ExplorerRoyaltyLedgerEntry {
  readonly authorPubkey: string
  readonly actorKey: string
  readonly heldMsat: number
  readonly pendingSweepMsat: number
  readonly lifetimeAccruedMsat: number
  readonly lifetimeSweptSats: number
  readonly sweptReplayKeys: ReadonlyArray<string>
  readonly lastReceiptId: string | null
  readonly lastSweepTxId: string | null
  readonly updatedAtMs: number
}

export interface ExplorerIngestionCursor {
  readonly sourceId: string
  readonly lastEventCreatedAtSec: number
  readonly lastEventId: string | null
  readonly ch103SetDigest: string | null
  readonly processedCount: number
  readonly updatedAtMs: number
}

export interface ExplorerActorDetail {
  readonly actor: ExplorerActorSummary
  readonly latestKind38004EventId: string | null
  readonly topCounterparties: ReadonlyArray<{
    readonly actorKey: string
    readonly displayName: string
    readonly txCount: number
    readonly totalSats: number
  }>
  readonly authoredArtifacts: ReadonlyArray<string>
  readonly recentTransactions: ReadonlyArray<ExplorerTransactionV1>
  readonly recentLegs: ReadonlyArray<
    ExplorerTransactionLeg & { readonly txId: string; readonly settledAtMs: number }
  >
}

export interface ExplorerTransactionsPage {
  readonly items: ReadonlyArray<ExplorerTransactionV1>
  readonly rollups?: ReadonlyArray<ExplorerRollupBucket> | undefined
  readonly nextCursor: string | null
  readonly conservedGenesisPoolSats: number
}

export interface RecordExplorerTxOptions {
  readonly ingestionSource?: string | undefined
  readonly ownerAccountId?: string | null | undefined
  readonly ownerPubkeyHex?: string | null | undefined
  readonly hasSenderSig?: boolean | undefined
  readonly hasRecipientSig?: boolean | undefined
  readonly senderPubkeyHex?: string | null | undefined
  readonly recipientPubkeyHex?: string | null | undefined
  readonly hasRailOrShare2Proof?: boolean | undefined
  readonly isGatewayAcid?: boolean | undefined
  readonly nowMs?: number | undefined
}

export interface RecordExplorerTxResult {
  readonly tx: ExplorerTransactionV1
  readonly created: boolean
  readonly promoted: boolean
  readonly verificationTier: ExplorerVerificationTier
}

export interface ExplorerLedgerServiceOptions {
  readonly seedGenesis?: boolean | undefined
  readonly blindSaltSecret?: string | undefined
  readonly sealEncryptionSecret?: string | undefined
  readonly convexSyncTtlMs?: number | undefined
}

export interface ExplorerTransactionsQuery {
  readonly limit?: number | undefined
  readonly cursor?: string | undefined
  readonly family?: ExplorerTxFamily | undefined
  readonly txKind?: ExplorerTxKind | undefined
  readonly rail?: ExplorerRail | undefined
  readonly disclosure?: ExplorerDisclosureLevel | undefined
  readonly actor?: string | undefined
  readonly counterparty?: string | undefined
  readonly artifact?: string | undefined
  readonly realBitcoinOnly?: boolean | undefined
  readonly includeUnconfirmed?: boolean | undefined
  readonly includeRollups?: boolean | undefined
  readonly nowMs?: number | undefined
}

export interface ExplorerLedgerServiceApi {
  readonly mode: "memory" | "convex"
  readonly seedGenesisMainnetPool: () => Effect.Effect<{
    readonly seededCount: number
    readonly conservedPoolSats: number
  }>
  readonly recordTransaction: (
    raw: RawExplorerTransactionInput,
    opts?: RecordExplorerTxOptions
  ) => Effect.Effect<RecordExplorerTxResult, ExplorerLedgerError>
  readonly ingestAttestations: (
    attestations: ReadonlyArray<ExplorerTxAttestationV1>,
    opts?: {
      readonly authenticatedAccountId?: string | null | undefined
      readonly authenticatedPubkeyHex?: string | null | undefined
      readonly ingestionSource?: string | undefined
      readonly nowMs?: number | undefined
    }
  ) => Effect.Effect<
    {
      readonly accepted: number
      readonly results: ReadonlyArray<{
        readonly txId: string
        readonly settlementAnchorKey: string
        readonly created: boolean
        readonly promoted: boolean
        readonly verificationTier: ExplorerVerificationTier
        readonly disclosureLevel: ExplorerDisclosureLevel
      }>
    },
    ExplorerLedgerError
  >
  readonly flushClosedRollupEpochs: (
    nowMs?: number
  ) => Effect.Effect<ReadonlyArray<ExplorerRollupBucket>>
  readonly getStats: (nowMs?: number) => Effect.Effect<ExplorerStatsSnapshot>
  readonly listTransactions: (
    query?: ExplorerTransactionsQuery
  ) => Effect.Effect<ExplorerTransactionsPage>
  readonly getPublicTransaction: (
    txId: string,
    opts?: { readonly includeUnconfirmed?: boolean | undefined }
  ) => Effect.Effect<ExplorerTransactionV1 | null>
  readonly listRollups: (query?: {
    readonly granularity?: ExplorerRollupGranularity | undefined
    readonly family?: ExplorerTxFamily | undefined
    readonly rail?: ExplorerRail | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<ReadonlyArray<ExplorerRollupBucket>>
  readonly getActor: (
    actorId: string,
    opts?: { readonly limit?: number | undefined }
  ) => Effect.Effect<ExplorerActorDetail | null>
  readonly upsertSovereignActorMetadata: (input: {
    readonly actorKey: string
    readonly actorKind?: ExplorerActorKind | undefined
    readonly displayName?: string | undefined
    readonly slug?: string | null | undefined
    readonly npub?: string | null | undefined
    readonly pubkeyHex?: string | null | undefined
    readonly taprootAddress?: string | null | undefined
    readonly sparkAddress?: string | null | undefined
    readonly accountId?: string | null | undefined
    readonly treasuryBalanceSats?: number | null | undefined
    readonly latestKind38004EventId?: string | null | undefined
    readonly updatedAtMs?: number | undefined
  }) => Effect.Effect<ExplorerActorSummary>
  readonly getArtifact: (
    artifactKey: string
  ) => Effect.Effect<ExplorerArtifactSummary | null>
  readonly getGraph: (query?: {
    readonly window?: "24h" | "7d" | "all" | undefined
    readonly center?: string | null | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<ExplorerGraphResponse>
  readonly listOwnerTransactions: (owner: {
    readonly accountId?: string | null | undefined
    readonly pubkeyHex?: string | null | undefined
    readonly limit?: number | undefined
  }) => Effect.Effect<
    ReadonlyArray<{
      readonly txId: string
      readonly publicTx: ExplorerTransactionV1
      readonly unredacted: ExplorerSealedMetaRecord | null
    }>
  >
  readonly changeDisclosure: (input: {
    readonly accountId?: string | null | undefined
    readonly pubkeyHex?: string | null | undefined
    readonly change: ExplorerDisclosureChangeV1
  }) => Effect.Effect<ExplorerTransactionV1, ExplorerLedgerError>
  readonly accrueRoyaltyMsat: (input: {
    readonly authorPubkey: string
    readonly deltaMsat: number
    readonly receiptId: string
    readonly nowMs?: number | undefined
  }) => Effect.Effect<ExplorerRoyaltyLedgerEntry>
  readonly recordRoyaltySweep: (input: {
    readonly authorPubkey: string
    readonly sweptSats: number
    readonly heldAfterMsat: number
    readonly receiptsDigest: string
    readonly sparkTransferId?: string | undefined
    readonly parentTxId?: string | null | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<
    {
      readonly alreadySwept: boolean
      readonly ledger: ExplorerRoyaltyLedgerEntry
      readonly sweepTx: ExplorerTransactionV1 | null
    },
    ExplorerLedgerError
  >
  readonly getRoyaltyLedger: (
    authorPubkey?: string
  ) => Effect.Effect<ReadonlyArray<ExplorerRoyaltyLedgerEntry>>
  readonly getIngestionCursor: (
    sourceId: string
  ) => Effect.Effect<ExplorerIngestionCursor | null>
  readonly advanceIngestionCursor: (
    cursor: ExplorerIngestionCursor
  ) => Effect.Effect<ExplorerIngestionCursor>
  readonly subscribeEvents: (
    listener: (ev: ExplorerSseEvent) => void
  ) => () => void
  readonly hydratePublicTransaction: (
    tx: ExplorerTransactionV1,
    meta?: {
      readonly updatedAtMs?: number | undefined
      readonly ingestionSources?: ReadonlyArray<string> | undefined
    }
  ) => void
  readonly exportDurableStateSnapshot: () => string
  readonly hydrateDurableStateSnapshot: (serialized: string) => void
}

export interface StoredEnvelopeState {
  raw: RawExplorerTransactionInput
  projected: ReturnType<typeof projectForPublicExplorer>
  ownerAccountIds: Set<string>
  ownerPubkeys: Set<string>
  senderSigs: Set<string>
  recipientSigs: Set<string>
  hasRailOrShare2Proof: boolean
  isGatewayAcid: boolean
  countedInKpis: boolean
  ingestionSources: Set<string>
  sealedCiphertextsByOwner: Map<string, string>
  updatedAtMs: number
}

export interface MutableActorRecord {
  actorKey: string
  actorKind: ExplorerActorKind
  displayName: string
  slug: string | null
  npub: string | null
  pubkeyHex: string | null
  taprootAddress: string | null
  sparkAddressPrefix: string | null
  sparkAddressHash: string | null
  accountId: string | null
  linkedGithubHandle: string | null
  treasuryBalanceSats: number | null
  latestKind38004EventId: string | null
  totalSentSats: number
  totalReceivedSats: number
  totalEarnedSats: number
  totalSpentUsdMicros: number
  totalEarnedUsdMicros: number
  txCount: number
  authoredArtifacts: Set<string>
  lastActiveMs: number
}

export interface MutableRollupCell {
  bucketKey: string
  granularity: ExplorerRollupGranularity
  windowStartMs: number
  windowEndMs: number
  family: ExplorerTxFamily
  txKind: string
  rail: ExplorerRail
  itemizedTxCount: number
  itemizedSats: number
  itemizedMsat: number
  itemizedUsdMicros: number
  privateRollupTxCount: number
  privateRollupSats: number
  privateRollupMsat: number
  privateRollupUsdMicros: number
  emittedCloseEvent: boolean
  coalescedInto24h: boolean
}

const SEAL_PREFIX = "oa_v2:"

export const encryptSealedPayload = (secret: string, meta: ExplorerSealedMetaRecord): string => {
  const key = crypto.createHash("sha256").update(`openagents.explorer.seal.v2:${secret}`).digest()
  const iv = crypto
    .createHash("sha256")
    .update(`${meta.blindSaltHex}:${meta.txId}`)
    .digest()
    .subarray(0, 12)
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
  const plaintext = Buffer.from(JSON.stringify(meta), "utf8")
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${SEAL_PREFIX}${iv.toString("hex")}:${tag.toString("hex")}:${enc.toString("base64")}`
}

export const decryptSealedPayload = (
  secret: string,
  ciphertext: string
): ExplorerSealedMetaRecord | null => {
  if (!ciphertext.startsWith(SEAL_PREFIX)) return null
  const parts = ciphertext.slice(SEAL_PREFIX.length).split(":")
  if (parts.length !== 3) return null
  try {
    const key = crypto.createHash("sha256").update(`openagents.explorer.seal.v2:${secret}`).digest()
    const iv = Buffer.from(parts[0]!, "hex")
    const tag = Buffer.from(parts[1]!, "hex")
    const body = Buffer.from(parts[2]!, "base64")
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8")
    return JSON.parse(plain) as ExplorerSealedMetaRecord
  } catch {
    return null
  }
}

export const extractPubkeyFromActorKey = (actorKey: string): string | null => {
  const clean = actorKey.trim()
  if (clean.startsWith("npub:npub1")) {
    try {
      return npubToPubkeyHex(clean.slice(5))
    } catch {
      return null
    }
  }
  const sov = resolveKnownSovereignAgent(clean)
  return sov ? sov.pubkeyHex : null
}

export const inferActorKind = (actorKey: string): ExplorerActorKind => {
  if (resolveKnownSovereignAgent(actorKey) || actorKey.startsWith("sovereign:")) {
    return "sovereign_agent"
  }
  if (actorKey.startsWith("pool:")) return "system_pool"
  if (actorKey.startsWith("npub:")) return "developer_wallet"
  if (actorKey.startsWith("acct_")) return "openagents_account"
  if (actorKey.startsWith("pylon:")) return "pylon_node"
  if (actorKey.startsWith("external_btc:")) return "external_btc"
  if (actorKey.startsWith("anon_")) return "pseudonymous_peer"
  return "redacted_party"
}

export const EARN_ROLES = new Set([
  "trace_seller",
  "bounty_executor",
  "security_auditor",
  "spec_author",
  "bug_reporter",
  "so09_validator",
  "rollout_worker",
  "rollout_validator",
  "swarm_seeder",
  "diloco_worker",
  "diloco_validator",
  "issue_triager",
  "patch_author",
  "bounty_verifier",
  "optimizer_author",
  "eval_verifier",
  "plugin_author",
  "cartridge_author",
  "dependency_author",
  "trace_contributor",
  "royalty_recipient",
  "worker",
  "coordinator",
  "validator",
  "lora_author",
  "referral_kickback",
  "compute_broker",
  "dvm_worker"
])

export const isRailProofPresent = (proofs: ReadonlyArray<ExplorerProofRef>): boolean =>
  proofs.some((p) => {
    if (p.kind === "bolt11_preimage") {
      return p.ref.trim().length >= 16
    }
    return (
      p.kind === "bitcoin_l1_outpoint" ||
      p.kind === "nostr_kind_38004" ||
      p.kind === "capability_payout_v1"
    )
  })

export const mapDomainErr = (err: unknown): ExplorerLedgerError => {
  if (err instanceof ExplorerLedgerError) return err
  if (err instanceof ExplorerConservationError) {
    return new ExplorerLedgerError({
      status: 422,
      code: err.code,
      message: err.message
    })
  }
  if (err instanceof ExplorerValidationError) {
    return new ExplorerLedgerError({
      status: 400,
      code: err.code,
      message: err.message
    })
  }
  return new ExplorerLedgerError({
    status: 400,
    code: "explorer_ledger_error",
    message: err instanceof Error ? err.message : String(err)
  })
}
