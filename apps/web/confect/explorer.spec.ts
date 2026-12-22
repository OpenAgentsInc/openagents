import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ExplorerActorKindSchema,
  ExplorerDisclosureLevelSchema,
  ExplorerLegDirectionSchema,
  ExplorerLegRoleSchema,
  ExplorerLegStatusSchema,
  ExplorerPrimaryUnitSchema,
  ExplorerRailSchema,
  ExplorerRollupGranularitySchema,
  ExplorerTxFamilySchema,
  ExplorerTxKindSchema,
  ExplorerTxStatusSchema,
  ExplorerVerificationTierSchema,
} from "./shared/explorerSchemas";

export const ExplorerTxRowSchema = Schema.Struct({
  txId: Schema.String,
  settlementAnchorKey: Schema.String,
  parentTxId: Schema.NullOr(Schema.String),
  family: ExplorerTxFamilySchema,
  txKind: ExplorerTxKindSchema,
  status: ExplorerTxStatusSchema,
  rail: ExplorerRailSchema,
  primaryUnit: ExplorerPrimaryUnitSchema,
  realBitcoinMoved: Schema.Boolean,
  verificationTier: ExplorerVerificationTierSchema,
  disclosureLevel: ExplorerDisclosureLevelSchema,
  isPublicRowVisible: Schema.Boolean,
  primaryPayerActorKey: Schema.String,
  primaryPayeeActorKey: Schema.String,
  legCount: Schema.Number,
  primaryArtifactKey: Schema.NullOr(Schema.String),
  artifactLabel: Schema.NullOr(Schema.String),
  workKind: Schema.String,
  summary: Schema.String,
  amountBand: Schema.NullOr(Schema.String),
  grossSats: Schema.NullOr(Schema.Number),
  grossMsat: Schema.NullOr(Schema.Number),
  feeSats: Schema.NullOr(Schema.Number),
  grossUsdMicros: Schema.NullOr(Schema.Number),
  conservationVerified: Schema.Boolean,
  conservationJson: Schema.NullOr(Schema.String),
  workMetricsJson: Schema.NullOr(Schema.String),
  proofsJson: Schema.String,
  ingestionSources: Schema.Array(Schema.String),
  createdAtMs: Schema.Number,
  settledAtMs: Schema.Number,
  updatedAtMs: Schema.Number,
});
export type ExplorerTxRow = typeof ExplorerTxRowSchema.Type;

export const ExplorerLegRowSchema = Schema.Struct({
  legId: Schema.String,
  txId: Schema.String,
  legIdx: Schema.Number,
  family: ExplorerTxFamilySchema,
  txKind: ExplorerTxKindSchema,
  rail: ExplorerRailSchema,
  realBitcoinMoved: Schema.Boolean,
  legDisclosureLevel: ExplorerDisclosureLevelSchema,
  isPublicRowVisible: Schema.Boolean,
  direction: ExplorerLegDirectionSchema,
  actorKey: Schema.String,
  counterpartyActorKey: Schema.NullOr(Schema.String),
  pairKey: Schema.NullOr(Schema.String),
  role: ExplorerLegRoleSchema,
  shareBps: Schema.Number,
  amountBand: Schema.NullOr(Schema.String),
  amountSats: Schema.NullOr(Schema.Number),
  amountMsat: Schema.NullOr(Schema.Number),
  amountUsdMicros: Schema.NullOr(Schema.Number),
  status: ExplorerLegStatusSchema,
  workKind: Schema.String,
  artifactKey: Schema.NullOr(Schema.String),
  memo: Schema.NullOr(Schema.String),
  settledAtMs: Schema.Number,
});
export type ExplorerLegRow = typeof ExplorerLegRowSchema.Type;

export const ExplorerSealedMetaRowSchema = Schema.Struct({
  metaId: Schema.String,
  txId: Schema.String,
  settlementAnchorKey: Schema.String,
  ownerActorKey: Schema.String,
  ownerAccountId: Schema.NullOr(Schema.String),
  ownerPubkeyHex: Schema.NullOr(Schema.String),
  blindSaltHex: Schema.String,
  sealedPayloadCiphertext: Schema.String,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number,
});
export type ExplorerSealedMetaRow = typeof ExplorerSealedMetaRowSchema.Type;

export const ExplorerActorRowSchema = Schema.Struct({
  actorKey: Schema.String,
  actorKind: ExplorerActorKindSchema,
  displayName: Schema.String,
  slug: Schema.NullOr(Schema.String),
  npub: Schema.NullOr(Schema.String),
  pubkeyHex: Schema.NullOr(Schema.String),
  taprootAddress: Schema.NullOr(Schema.String),
  sparkAddressHash: Schema.NullOr(Schema.String),
  sparkAddressPrefix: Schema.NullOr(Schema.String),
  accountId: Schema.NullOr(Schema.String),
  linkedGithubHandle: Schema.NullOr(Schema.String),
  treasuryBalanceSats: Schema.NullOr(Schema.Number),
  latestKind38004EventId: Schema.NullOr(Schema.String),
  totalSentSats: Schema.Number,
  totalReceivedSats: Schema.Number,
  totalEarnedSats: Schema.Number,
  totalSpentUsdMicros: Schema.Number,
  totalEarnedUsdMicros: Schema.Number,
  txCount: Schema.Number,
  authoredArtifactsJson: Schema.NullOr(Schema.String),
  lastActiveMs: Schema.Number,
  updatedAtMs: Schema.Number,
});
export type ExplorerActorRow = typeof ExplorerActorRowSchema.Type;

export const ExplorerRollupRowSchema = Schema.Struct({
  bucketKey: Schema.String,
  granularity: ExplorerRollupGranularitySchema,
  windowStartMs: Schema.Number,
  windowEndMs: Schema.Number,
  family: ExplorerTxFamilySchema,
  txKind: Schema.String,
  rail: ExplorerRailSchema,
  itemizedTxCount: Schema.Number,
  itemizedSats: Schema.Number,
  itemizedMsat: Schema.Number,
  itemizedUsdMicros: Schema.Number,
  privateRollupTxCount: Schema.Number,
  privateRollupSats: Schema.Number,
  privateRollupMsat: Schema.Number,
  privateRollupUsdMicros: Schema.Number,
  isPublished: Schema.Boolean,
  coalescedIntoBucketKey: Schema.NullOr(Schema.String),
  updatedAtMs: Schema.Number,
});
export type ExplorerRollupRow = typeof ExplorerRollupRowSchema.Type;

export const ExplorerRoyaltyRowSchema = Schema.Struct({
  authorPubkey: Schema.String,
  actorKey: Schema.String,
  heldMsat: Schema.Number,
  pendingSweepMsat: Schema.Number,
  lifetimeAccruedMsat: Schema.Number,
  lifetimeSweptSats: Schema.Number,
  sweptReplayKeysJson: Schema.String,
  lastReceiptId: Schema.NullOr(Schema.String),
  lastSweepTxId: Schema.NullOr(Schema.String),
  updatedAtMs: Schema.Number,
});
export type ExplorerRoyaltyRow = typeof ExplorerRoyaltyRowSchema.Type;

export const ExplorerCursorRowSchema = Schema.Struct({
  sourceId: Schema.String,
  lastEventCreatedAtSec: Schema.Number,
  lastEventId: Schema.NullOr(Schema.String),
  ch103SetDigest: Schema.NullOr(Schema.String),
  processedCount: Schema.Number,
  updatedAtMs: Schema.Number,
});
export type ExplorerCursorRow = typeof ExplorerCursorRowSchema.Type;

export const ExplorerTxWithLegsResult = Schema.Struct({
  tx: ExplorerTxRowSchema,
  legs: Schema.Array(ExplorerLegRowSchema),
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertEnvelopeInternal",
      args: () => ({
        txRow: ExplorerTxRowSchema,
        legRows: Schema.Array(ExplorerLegRowSchema),
        sealedMetaRows: Schema.Array(ExplorerSealedMetaRowSchema),
        actorRows: Schema.Array(ExplorerActorRowSchema),
        rollupDeltas: Schema.Array(ExplorerRollupRowSchema),
      }),
      returns: () =>
        Schema.Struct({
          txId: Schema.String,
          created: Schema.Boolean,
          verificationTier: ExplorerVerificationTierSchema,
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getByAnchorInternal",
      args: () => ({ settlementAnchorKey: Schema.String }),
      returns: () => Schema.NullOr(ExplorerTxWithLegsResult),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getPublicTransactionInternal",
      args: () => ({
        txId: Schema.String,
        includeUnconfirmed: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.NullOr(ExplorerTxWithLegsResult),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listPublicTransactionsInternal",
      args: () => ({
        limit: Schema.optional(Schema.Number),
        beforeSettledAtMs: Schema.optional(Schema.Number),
        family: Schema.optional(ExplorerTxFamilySchema),
        txKind: Schema.optional(ExplorerTxKindSchema),
        rail: Schema.optional(ExplorerRailSchema),
        actorKey: Schema.optional(Schema.String),
        pairKey: Schema.optional(Schema.String),
        artifactKey: Schema.optional(Schema.String),
        includeUnconfirmed: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.Array(ExplorerTxWithLegsResult),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listRollupsInternal",
      args: () => ({
        granularity: ExplorerRollupGranularitySchema,
        family: Schema.optional(ExplorerTxFamilySchema),
        rail: Schema.optional(ExplorerRailSchema),
        sinceMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(ExplorerRollupRowSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "resolveActorInternal",
      args: () => ({
        query: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () =>
        Schema.NullOr(
          Schema.Struct({
            actor: ExplorerActorRowSchema,
            legs: Schema.Array(ExplorerLegRowSchema),
          }),
        ),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listActorsInternal",
      args: () => ({
        actorKind: Schema.optional(ExplorerActorKindSchema),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(ExplorerActorRowSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertActorInternal",
      args: () => ({ actor: ExplorerActorRowSchema }),
      returns: () => ExplorerActorRowSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getArtifactLegsInternal",
      args: () => ({
        artifactKey: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(ExplorerLegRowSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listOwnerSealedMetaInternal",
      args: () => ({
        ownerAccountId: Schema.optional(Schema.String),
        ownerPubkeyHex: Schema.optional(Schema.String),
        ownerActorKey: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(ExplorerSealedMetaRowSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getSealedMetaByTxIdInternal",
      args: () => ({ txId: Schema.String }),
      returns: () => Schema.Array(ExplorerSealedMetaRowSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listRoyaltyLedgersInternal",
      args: () => ({
        authorPubkey: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(ExplorerRoyaltyRowSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertRoyaltyLedgerInternal",
      args: () => ({
        row: ExplorerRoyaltyRowSchema,
      }),
      returns: () => ExplorerRoyaltyRowSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getIngestionCursorInternal",
      args: () => ({ sourceId: Schema.String }),
      returns: () => Schema.NullOr(ExplorerCursorRowSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "advanceIngestionCursorInternal",
      args: () => ({ cursor: ExplorerCursorRowSchema }),
      returns: () => ExplorerCursorRowSchema,
    }),
  );
