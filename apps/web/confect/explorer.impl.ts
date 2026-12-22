import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import explorerSpec, {
  type ExplorerActorRow,
  type ExplorerCursorRow,
  type ExplorerLegRow,
  type ExplorerRollupRow,
  type ExplorerRoyaltyRow,
  type ExplorerSealedMetaRow,
  type ExplorerTxRow,
} from "./explorer.spec";

const stripTxDoc = (doc: ExplorerTxRow): ExplorerTxRow => ({
  txId: doc.txId,
  settlementAnchorKey: doc.settlementAnchorKey,
  parentTxId: doc.parentTxId,
  family: doc.family,
  txKind: doc.txKind,
  status: doc.status,
  rail: doc.rail,
  primaryUnit: doc.primaryUnit,
  realBitcoinMoved: doc.realBitcoinMoved,
  verificationTier: doc.verificationTier,
  disclosureLevel: doc.disclosureLevel,
  isPublicRowVisible: doc.isPublicRowVisible,
  primaryPayerActorKey: doc.primaryPayerActorKey,
  primaryPayeeActorKey: doc.primaryPayeeActorKey,
  legCount: doc.legCount,
  primaryArtifactKey: doc.primaryArtifactKey,
  artifactLabel: doc.artifactLabel,
  workKind: doc.workKind,
  summary: doc.summary,
  amountBand: doc.amountBand,
  grossSats: doc.grossSats,
  grossMsat: doc.grossMsat,
  feeSats: doc.feeSats,
  grossUsdMicros: doc.grossUsdMicros,
  conservationVerified: doc.conservationVerified,
  conservationJson: doc.conservationJson,
  workMetricsJson: doc.workMetricsJson,
  proofsJson: doc.proofsJson,
  ingestionSources: [...doc.ingestionSources],
  createdAtMs: doc.createdAtMs,
  settledAtMs: doc.settledAtMs,
  updatedAtMs: doc.updatedAtMs,
});

const stripLegDoc = (doc: ExplorerLegRow): ExplorerLegRow => ({
  legId: doc.legId,
  txId: doc.txId,
  legIdx: doc.legIdx,
  family: doc.family,
  txKind: doc.txKind,
  rail: doc.rail,
  realBitcoinMoved: doc.realBitcoinMoved,
  legDisclosureLevel: doc.legDisclosureLevel,
  isPublicRowVisible: doc.isPublicRowVisible,
  direction: doc.direction,
  actorKey: doc.actorKey,
  counterpartyActorKey: doc.counterpartyActorKey,
  pairKey: doc.pairKey,
  role: doc.role,
  shareBps: doc.shareBps,
  amountBand: doc.amountBand,
  amountSats: doc.amountSats,
  amountMsat: doc.amountMsat,
  amountUsdMicros: doc.amountUsdMicros,
  status: doc.status,
  workKind: doc.workKind,
  artifactKey: doc.artifactKey,
  memo: doc.memo,
  settledAtMs: doc.settledAtMs,
});

const stripActorDoc = (doc: ExplorerActorRow): ExplorerActorRow => ({
  actorKey: doc.actorKey,
  actorKind: doc.actorKind,
  displayName: doc.displayName,
  slug: doc.slug,
  npub: doc.npub,
  pubkeyHex: doc.pubkeyHex,
  taprootAddress: doc.taprootAddress,
  sparkAddressHash: doc.sparkAddressHash,
  sparkAddressPrefix: doc.sparkAddressPrefix,
  accountId: doc.accountId,
  linkedGithubHandle: doc.linkedGithubHandle,
  treasuryBalanceSats: doc.treasuryBalanceSats,
  latestKind38004EventId: doc.latestKind38004EventId,
  totalSentSats: doc.totalSentSats,
  totalReceivedSats: doc.totalReceivedSats,
  totalEarnedSats: doc.totalEarnedSats,
  totalSpentUsdMicros: doc.totalSpentUsdMicros,
  totalEarnedUsdMicros: doc.totalEarnedUsdMicros,
  txCount: doc.txCount,
  authoredArtifactsJson: doc.authoredArtifactsJson,
  lastActiveMs: doc.lastActiveMs,
  updatedAtMs: doc.updatedAtMs,
});

const stripRollupDoc = (doc: ExplorerRollupRow): ExplorerRollupRow => ({
  bucketKey: doc.bucketKey,
  granularity: doc.granularity,
  windowStartMs: doc.windowStartMs,
  windowEndMs: doc.windowEndMs,
  family: doc.family,
  txKind: doc.txKind,
  rail: doc.rail,
  itemizedTxCount: doc.itemizedTxCount,
  itemizedSats: doc.itemizedSats,
  itemizedMsat: doc.itemizedMsat,
  itemizedUsdMicros: doc.itemizedUsdMicros,
  privateRollupTxCount: doc.privateRollupTxCount,
  privateRollupSats: doc.privateRollupSats,
  privateRollupMsat: doc.privateRollupMsat,
  privateRollupUsdMicros: doc.privateRollupUsdMicros,
  isPublished: doc.isPublished,
  coalescedIntoBucketKey: doc.coalescedIntoBucketKey,
  updatedAtMs: doc.updatedAtMs,
});

const stripSealedDoc = (doc: ExplorerSealedMetaRow): ExplorerSealedMetaRow => ({
  metaId: doc.metaId,
  txId: doc.txId,
  settlementAnchorKey: doc.settlementAnchorKey,
  ownerActorKey: doc.ownerActorKey,
  ownerAccountId: doc.ownerAccountId,
  ownerPubkeyHex: doc.ownerPubkeyHex,
  blindSaltHex: doc.blindSaltHex,
  sealedPayloadCiphertext: doc.sealedPayloadCiphertext,
  createdAtMs: doc.createdAtMs,
  updatedAtMs: doc.updatedAtMs,
});

const stripRoyaltyDoc = (doc: ExplorerRoyaltyRow): ExplorerRoyaltyRow => ({
  authorPubkey: doc.authorPubkey,
  actorKey: doc.actorKey,
  heldMsat: doc.heldMsat,
  pendingSweepMsat: doc.pendingSweepMsat,
  lifetimeAccruedMsat: doc.lifetimeAccruedMsat,
  lifetimeSweptSats: doc.lifetimeSweptSats,
  sweptReplayKeysJson: doc.sweptReplayKeysJson,
  lastReceiptId: doc.lastReceiptId,
  lastSweepTxId: doc.lastSweepTxId,
  updatedAtMs: doc.updatedAtMs,
});

const stripCursorDoc = (doc: ExplorerCursorRow): ExplorerCursorRow => ({
  sourceId: doc.sourceId,
  lastEventCreatedAtSec: doc.lastEventCreatedAtSec,
  lastEventId: doc.lastEventId,
  ch103SetDigest: doc.ch103SetDigest,
  processedCount: doc.processedCount,
  updatedAtMs: doc.updatedAtMs,
});

const loadLegsForTx = (txId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const legs = yield* reader
      .table("explorerTransactionLegs")
      .index("by_txId_legIdx", (q) => q.eq("txId", txId))
      .collect()
      .pipe(Effect.orDie);
    return legs.map(stripLegDoc).sort((a, b) => a.legIdx - b.legIdx);
  });

const upsertEnvelopeInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "upsertEnvelopeInternal",
  ({ actorRows, legRows, rollupDeltas, sealedMetaRows, txRow }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existingOpt = yield* reader
        .table("explorerTransactions")
        .index("by_settlementAnchorKey", (q) =>
          q.eq("settlementAnchorKey", txRow.settlementAnchorKey),
        )
        .first()
        .pipe(Effect.orDie);

      let created = false;
      if (Option.isSome(existingOpt)) {
        yield* writer
          .table("explorerTransactions")
          .patch(existingOpt.value._id, {
            ...txRow,
            ingestionSources: Array.from(
              new Set([...existingOpt.value.ingestionSources, ...txRow.ingestionSources]),
            ),
          })
          .pipe(Effect.orDie);
      } else {
        created = true;
        yield* writer
          .table("explorerTransactions")
          .insert({
            ...txRow,
            ingestionSources: [...txRow.ingestionSources],
          })
          .pipe(Effect.orDie);
      }

      const oldLegs = yield* reader
        .table("explorerTransactionLegs")
        .index("by_txId_legIdx", (q) => q.eq("txId", txRow.txId))
        .collect()
        .pipe(Effect.orDie);
      for (const old of oldLegs) {
        yield* writer.table("explorerTransactionLegs").delete(old._id).pipe(Effect.orDie);
      }
      for (const leg of legRows) {
        yield* writer.table("explorerTransactionLegs").insert(leg).pipe(Effect.orDie);
      }

      for (const meta of sealedMetaRows) {
        const metaOpt = yield* reader
          .table("explorerTransactionSealedMeta")
          .index("by_metaId", (q) => q.eq("metaId", meta.metaId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(metaOpt)) {
          yield* writer
            .table("explorerTransactionSealedMeta")
            .patch(metaOpt.value._id, meta)
            .pipe(Effect.orDie);
        } else {
          yield* writer
            .table("explorerTransactionSealedMeta")
            .insert(meta)
            .pipe(Effect.orDie);
        }
      }

      for (const actor of actorRows) {
        const actorOpt = yield* reader
          .table("explorerActors")
          .index("by_actorKey", (q) => q.eq("actorKey", actor.actorKey))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(actorOpt)) {
          const prev = actorOpt.value;
          yield* writer
            .table("explorerActors")
            .patch(prev._id, {
              actorKind: actor.actorKind,
              displayName: actor.displayName || prev.displayName,
              slug: actor.slug ?? prev.slug,
              npub: actor.npub ?? prev.npub,
              pubkeyHex: actor.pubkeyHex ?? prev.pubkeyHex,
              taprootAddress: actor.taprootAddress ?? prev.taprootAddress,
              sparkAddressHash: actor.sparkAddressHash ?? prev.sparkAddressHash,
              sparkAddressPrefix: actor.sparkAddressPrefix ?? prev.sparkAddressPrefix,
              accountId: actor.accountId ?? prev.accountId,
              linkedGithubHandle: actor.linkedGithubHandle ?? prev.linkedGithubHandle,
              treasuryBalanceSats: actor.treasuryBalanceSats ?? prev.treasuryBalanceSats,
              latestKind38004EventId:
                actor.latestKind38004EventId ?? prev.latestKind38004EventId,
              totalSentSats: prev.totalSentSats + actor.totalSentSats,
              totalReceivedSats: prev.totalReceivedSats + actor.totalReceivedSats,
              totalEarnedSats: prev.totalEarnedSats + actor.totalEarnedSats,
              totalSpentUsdMicros: prev.totalSpentUsdMicros + actor.totalSpentUsdMicros,
              totalEarnedUsdMicros: prev.totalEarnedUsdMicros + actor.totalEarnedUsdMicros,
              txCount: prev.txCount + actor.txCount,
              authoredArtifactsJson:
                actor.authoredArtifactsJson ?? prev.authoredArtifactsJson,
              lastActiveMs: Math.max(prev.lastActiveMs, actor.lastActiveMs),
              updatedAtMs: Math.max(prev.updatedAtMs, actor.updatedAtMs),
            })
            .pipe(Effect.orDie);
        } else {
          yield* writer.table("explorerActors").insert(actor).pipe(Effect.orDie);
        }
      }

      for (const delta of rollupDeltas) {
        const bucketOpt = yield* reader
          .table("explorerAggregateRollups")
          .index("by_bucketKey", (q) => q.eq("bucketKey", delta.bucketKey))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(bucketOpt)) {
          const prev = bucketOpt.value;
          const nextPrivCount = prev.privateRollupTxCount + delta.privateRollupTxCount;
          yield* writer
            .table("explorerAggregateRollups")
            .patch(prev._id, {
              itemizedTxCount: prev.itemizedTxCount + delta.itemizedTxCount,
              itemizedSats: prev.itemizedSats + delta.itemizedSats,
              itemizedMsat: prev.itemizedMsat + delta.itemizedMsat,
              itemizedUsdMicros: prev.itemizedUsdMicros + delta.itemizedUsdMicros,
              privateRollupTxCount: nextPrivCount,
              privateRollupSats: prev.privateRollupSats + delta.privateRollupSats,
              privateRollupMsat: prev.privateRollupMsat + delta.privateRollupMsat,
              privateRollupUsdMicros:
                prev.privateRollupUsdMicros + delta.privateRollupUsdMicros,
              isPublished: prev.isPublished || delta.isPublished,
              updatedAtMs: Math.max(prev.updatedAtMs, delta.updatedAtMs),
            })
            .pipe(Effect.orDie);
        } else {
          yield* writer.table("explorerAggregateRollups").insert(delta).pipe(Effect.orDie);
        }
      }

      return {
        txId: txRow.txId,
        created,
        verificationTier: txRow.verificationTier,
      };
    }),
);

const getByAnchorInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "getByAnchorInternal",
  ({ settlementAnchorKey }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const opt = yield* reader
        .table("explorerTransactions")
        .index("by_settlementAnchorKey", (q) =>
          q.eq("settlementAnchorKey", settlementAnchorKey),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(opt)) return null;
      const legs = yield* loadLegsForTx(opt.value.txId);
      return { tx: stripTxDoc(opt.value), legs };
    }),
);

const getPublicTransactionInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "getPublicTransactionInternal",
  ({ includeUnconfirmed, txId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const opt = yield* reader
        .table("explorerTransactions")
        .index("by_txId", (q) => q.eq("txId", txId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(opt)) return null;
      const tx = opt.value;
      if (tx.disclosureLevel === "L3_aggregate_only") return null;
      if (!tx.isPublicRowVisible && includeUnconfirmed !== true) return null;
      const legs = yield* loadLegsForTx(tx.txId);
      return { tx: stripTxDoc(tx), legs };
    }),
);

const listPublicTransactionsInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "listPublicTransactionsInternal",
  ({
    actorKey,
    artifactKey,
    beforeSettledAtMs,
    family,
    includeUnconfirmed,
    limit,
    pairKey,
    rail,
    txKind,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxLimit = Math.min(100, Math.max(1, Math.trunc(limit ?? 50)));

      let txIdsFromLegs: Set<string> | null = null;
      if (pairKey) {
        const pairLegs = yield* reader
          .table("explorerTransactionLegs")
          .index(
            "by_pair_settledAt",
            (q) => q.eq("pairKey", pairKey).eq("isPublicRowVisible", true),
            "desc",
          )
          .take(maxLimit * 3)
          .pipe(Effect.orDie);
        txIdsFromLegs = new Set(pairLegs.map((l) => l.txId));
      } else if (actorKey) {
        const actorLegs = yield* reader
          .table("explorerTransactionLegs")
          .index(
            "by_actor_settledAt",
            (q) => q.eq("actorKey", actorKey).eq("isPublicRowVisible", true),
            "desc",
          )
          .take(maxLimit * 3)
          .pipe(Effect.orDie);
        txIdsFromLegs = new Set(actorLegs.map((l) => l.txId));
      } else if (artifactKey) {
        const artLegs = yield* reader
          .table("explorerTransactionLegs")
          .index(
            "by_artifact_settledAt",
            (q) => q.eq("artifactKey", artifactKey).eq("isPublicRowVisible", true),
            "desc",
          )
          .take(maxLimit * 3)
          .pipe(Effect.orDie);
        txIdsFromLegs = new Set(artLegs.map((l) => l.txId));
      }

      const rawTxs = txIdsFromLegs
        ? yield* Effect.all(
            Array.from(txIdsFromLegs).map((id) =>
              reader
                .table("explorerTransactions")
                .index("by_txId", (q) => q.eq("txId", id))
                .first()
                .pipe(Effect.orDie),
            ),
          ).pipe(
            Effect.map((opts) =>
              opts.filter(Option.isSome).map((o) => o.value),
            ),
          )
        : family
          ? yield* reader
              .table("explorerTransactions")
              .index(
                "by_family_settledAt",
                (q) => q.eq("isPublicRowVisible", true).eq("family", family),
                "desc",
              )
              .take(maxLimit * 2)
              .pipe(Effect.orDie)
          : txKind
            ? yield* reader
                .table("explorerTransactions")
                .index(
                  "by_txKind_settledAt",
                  (q) => q.eq("isPublicRowVisible", true).eq("txKind", txKind),
                  "desc",
                )
                .take(maxLimit * 2)
                .pipe(Effect.orDie)
            : rail
              ? yield* reader
                  .table("explorerTransactions")
                  .index(
                    "by_rail_settledAt",
                    (q) => q.eq("isPublicRowVisible", true).eq("rail", rail),
                    "desc",
                  )
                  .take(maxLimit * 2)
                  .pipe(Effect.orDie)
              : yield* reader
                  .table("explorerTransactions")
                  .index(
                    "by_public_settledAt",
                    (q) => q.eq("isPublicRowVisible", true),
                    "desc",
                  )
                  .take(maxLimit * 2)
                  .pipe(Effect.orDie);

      let rows = [...rawTxs];
      if (includeUnconfirmed === true && !txIdsFromLegs) {
        const unconf = yield* reader
          .table("explorerTransactions")
          .index("by_public_settledAt", (q) => q.eq("isPublicRowVisible", false), "desc")
          .take(maxLimit)
          .pipe(Effect.orDie);
        for (const r of unconf) {
          if (r.disclosureLevel !== "L3_aggregate_only") {
            rows.push(r);
          }
        }
      }

      rows = rows
        .filter((r) => {
          if (r.disclosureLevel === "L3_aggregate_only") return false;
          if (!r.isPublicRowVisible && includeUnconfirmed !== true) return false;
          if (beforeSettledAtMs !== undefined && r.settledAtMs >= beforeSettledAtMs) return false;
          if (family !== undefined && r.family !== family) return false;
          if (txKind !== undefined && r.txKind !== txKind) return false;
          if (rail !== undefined && r.rail !== rail) return false;
          return true;
        })
        .sort((a, b) => b.settledAtMs - a.settledAtMs)
        .slice(0, maxLimit);

      return yield* Effect.all(
        rows.map((r) =>
          loadLegsForTx(r.txId).pipe(
            Effect.map((legs) => ({ tx: stripTxDoc(r), legs })),
          ),
        ),
      );
    }),
);

const listRollupsInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "listRollupsInternal",
  ({ family, granularity, rail, sinceMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = family
        ? yield* reader
            .table("explorerAggregateRollups")
            .index(
              "by_family_granularity_windowStart",
              (q) => q.eq("family", family).eq("granularity", granularity),
              "desc",
            )
            .take(500)
            .pipe(Effect.orDie)
        : rail
          ? yield* reader
              .table("explorerAggregateRollups")
              .index(
                "by_rail_granularity_windowStart",
                (q) => q.eq("rail", rail).eq("granularity", granularity),
                "desc",
              )
              .take(500)
              .pipe(Effect.orDie)
          : yield* reader
              .table("explorerAggregateRollups")
              .index(
                "by_granularity_windowStart",
                (q) => q.eq("granularity", granularity),
                "desc",
              )
              .take(500)
              .pipe(Effect.orDie);
      return rows
        .filter((r) => sinceMs === undefined || r.windowStartMs >= sinceMs)
        .map(stripRollupDoc);
    }),
);

const resolveActorInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "resolveActorInternal",
  ({ limit, query }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const clean = query.trim();
      const lower = clean.toLowerCase();
      if (clean.length === 0) return null;

      let foundOpt = yield* reader
        .table("explorerActors")
        .index("by_actorKey", (q) => q.eq("actorKey", clean))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(foundOpt)) {
        foundOpt = yield* reader
          .table("explorerActors")
          .index("by_slug", (q) => q.eq("slug", lower))
          .first()
          .pipe(Effect.orDie);
      }
      if (Option.isNone(foundOpt) && lower.startsWith("npub1")) {
        foundOpt = yield* reader
          .table("explorerActors")
          .index("by_npub", (q) => q.eq("npub", lower))
          .first()
          .pipe(Effect.orDie);
      }
      if (Option.isNone(foundOpt) && /^[0-9a-f]{64}$/.test(lower)) {
        foundOpt = yield* reader
          .table("explorerActors")
          .index("by_pubkeyHex", (q) => q.eq("pubkeyHex", lower))
          .first()
          .pipe(Effect.orDie);
      }
      if (Option.isNone(foundOpt) && lower.startsWith("bc1")) {
        foundOpt = yield* reader
          .table("explorerActors")
          .index("by_taprootAddress", (q) => q.eq("taprootAddress", lower))
          .first()
          .pipe(Effect.orDie);
      }
      if (Option.isNone(foundOpt)) {
        foundOpt = yield* reader
          .table("explorerActors")
          .index("by_accountId", (q) => q.eq("accountId", clean))
          .first()
          .pipe(Effect.orDie);
      }
      if (Option.isNone(foundOpt)) return null;

      const actor = stripActorDoc(foundOpt.value);
      const maxLegs = Math.min(100, Math.max(1, Math.trunc(limit ?? 50)));
      const legs = yield* reader
        .table("explorerTransactionLegs")
        .index(
          "by_actor_settledAt",
          (q) => q.eq("actorKey", actor.actorKey).eq("isPublicRowVisible", true),
          "desc",
        )
        .take(maxLegs)
        .pipe(Effect.orDie);
      return {
        actor,
        legs: legs.map(stripLegDoc),
      };
    }),
);

const listActorsInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "listActorsInternal",
  ({ actorKind, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxRows = Math.min(200, Math.max(1, Math.trunc(limit ?? 100)));
      if (actorKind) {
        const rows = yield* reader
          .table("explorerActors")
          .index(
            "by_actorKind_lastActiveMs",
            (q) => q.eq("actorKind", actorKind),
            "desc",
          )
          .take(maxRows)
          .pipe(Effect.orDie);
        return rows.map(stripActorDoc);
      }
      const rows = yield* reader
        .table("explorerActors")
        .index("by_creation_time", "desc")
        .take(maxRows)
        .pipe(Effect.orDie);
      return rows.map(stripActorDoc);
    }),
);

const upsertActorInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "upsertActorInternal",
  ({ actor }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existingOpt = yield* reader
        .table("explorerActors")
        .index("by_actorKey", (q) => q.eq("actorKey", actor.actorKey))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existingOpt)) {
        yield* writer
          .table("explorerActors")
          .patch(existingOpt.value._id, actor)
          .pipe(Effect.orDie);
        return actor;
      }
      yield* writer.table("explorerActors").insert(actor).pipe(Effect.orDie);
      return actor;
    }),
);

const getArtifactLegsInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "getArtifactLegsInternal",
  ({ artifactKey, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxRows = Math.min(200, Math.max(1, Math.trunc(limit ?? 100)));
      const legs = yield* reader
        .table("explorerTransactionLegs")
        .index(
          "by_artifact_settledAt",
          (q) => q.eq("artifactKey", artifactKey).eq("isPublicRowVisible", true),
          "desc",
        )
        .take(maxRows)
        .pipe(Effect.orDie);
      return legs.map(stripLegDoc);
    }),
);

const listOwnerSealedMetaInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "listOwnerSealedMetaInternal",
  ({ limit, ownerAccountId, ownerActorKey, ownerPubkeyHex }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxRows = Math.min(100, Math.max(1, Math.trunc(limit ?? 50)));
      const byId = new Map<string, ExplorerSealedMetaRow>();

      if (ownerAccountId && ownerAccountId.trim().length > 0) {
        const rows = yield* reader
          .table("explorerTransactionSealedMeta")
          .index(
            "by_ownerAccountId_createdAt",
            (q) => q.eq("ownerAccountId", ownerAccountId.trim()),
            "desc",
          )
          .take(maxRows)
          .pipe(Effect.orDie);
        for (const r of rows) byId.set(r.txId, stripSealedDoc(r));
      }
      if (ownerPubkeyHex && ownerPubkeyHex.trim().length > 0) {
        const rows = yield* reader
          .table("explorerTransactionSealedMeta")
          .index(
            "by_ownerPubkeyHex_createdAt",
            (q) => q.eq("ownerPubkeyHex", ownerPubkeyHex.trim().toLowerCase()),
            "desc",
          )
          .take(maxRows)
          .pipe(Effect.orDie);
        for (const r of rows) byId.set(r.txId, stripSealedDoc(r));
      }
      if (ownerActorKey && ownerActorKey.trim().length > 0) {
        const rows = yield* reader
          .table("explorerTransactionSealedMeta")
          .index(
            "by_ownerActorKey_createdAt",
            (q) => q.eq("ownerActorKey", ownerActorKey.trim()),
            "desc",
          )
          .take(maxRows)
          .pipe(Effect.orDie);
        for (const r of rows) byId.set(r.txId, stripSealedDoc(r));
      }
      return Array.from(byId.values())
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .slice(0, maxRows);
    }),
);

const getSealedMetaByTxIdInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "getSealedMetaByTxIdInternal",
  ({ txId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("explorerTransactionSealedMeta")
        .index("by_txId", (q) => q.eq("txId", txId))
        .collect()
        .pipe(Effect.orDie);
      return rows.map(stripSealedDoc);
    }),
);

const listRoyaltyLedgersInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "listRoyaltyLedgersInternal",
  ({ authorPubkey }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      if (authorPubkey && authorPubkey.trim().length > 0) {
        const opt = yield* reader
          .table("explorerRoyaltyLedger")
          .index("by_authorPubkey", (q) =>
            q.eq("authorPubkey", authorPubkey.trim().toLowerCase()),
          )
          .first()
          .pipe(Effect.orDie);
        return Option.isSome(opt) ? [stripRoyaltyDoc(opt.value)] : [];
      }
      const rows = yield* reader
        .table("explorerRoyaltyLedger")
        .index("by_creation_time", "desc")
        .take(500)
        .pipe(Effect.orDie);
      return rows.map(stripRoyaltyDoc);
    }),
);

const upsertRoyaltyLedgerInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "upsertRoyaltyLedgerInternal",
  ({ row }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existingOpt = yield* reader
        .table("explorerRoyaltyLedger")
        .index("by_authorPubkey", (q) => q.eq("authorPubkey", row.authorPubkey))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existingOpt)) {
        yield* writer
          .table("explorerRoyaltyLedger")
          .patch(existingOpt.value._id, row)
          .pipe(Effect.orDie);
        return row;
      }
      yield* writer.table("explorerRoyaltyLedger").insert(row).pipe(Effect.orDie);
      return row;
    }),
);

const getIngestionCursorInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "getIngestionCursorInternal",
  ({ sourceId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const opt = yield* reader
        .table("explorerIngestionCursors")
        .index("by_sourceId", (q) => q.eq("sourceId", sourceId))
        .first()
        .pipe(Effect.orDie);
      return Option.isSome(opt) ? stripCursorDoc(opt.value) : null;
    }),
);

const advanceIngestionCursorInternal = FunctionImpl.make(
  schema,
  explorerSpec,
  "advanceIngestionCursorInternal",
  ({ cursor }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existingOpt = yield* reader
        .table("explorerIngestionCursors")
        .index("by_sourceId", (q) => q.eq("sourceId", cursor.sourceId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existingOpt)) {
        const prev = existingOpt.value;
        const merged: ExplorerCursorRow = {
          sourceId: cursor.sourceId,
          lastEventCreatedAtSec: Math.max(
            prev.lastEventCreatedAtSec,
            cursor.lastEventCreatedAtSec,
          ),
          lastEventId:
            cursor.lastEventCreatedAtSec >= prev.lastEventCreatedAtSec
              ? (cursor.lastEventId ?? prev.lastEventId)
              : prev.lastEventId,
          ch103SetDigest: cursor.ch103SetDigest ?? prev.ch103SetDigest,
          processedCount: Math.max(prev.processedCount, cursor.processedCount),
          updatedAtMs: Math.max(prev.updatedAtMs, cursor.updatedAtMs),
        };
        yield* writer
          .table("explorerIngestionCursors")
          .patch(prev._id, merged)
          .pipe(Effect.orDie);
        return merged;
      }
      yield* writer.table("explorerIngestionCursors").insert(cursor).pipe(Effect.orDie);
      return cursor;
    }),
);

export default GroupImpl.make(schema, explorerSpec)
  .pipe(
    Layer.provide(upsertEnvelopeInternal),
    Layer.provide(getByAnchorInternal),
    Layer.provide(getPublicTransactionInternal),
    Layer.provide(listPublicTransactionsInternal),
    Layer.provide(listRollupsInternal),
    Layer.provide(resolveActorInternal),
    Layer.provide(listActorsInternal),
    Layer.provide(upsertActorInternal),
  )
  .pipe(
    Layer.provide(getArtifactLegsInternal),
    Layer.provide(listOwnerSealedMetaInternal),
    Layer.provide(getSealedMetaByTxIdInternal),
    Layer.provide(listRoyaltyLedgersInternal),
    Layer.provide(upsertRoyaltyLedgerInternal),
    Layer.provide(getIngestionCursorInternal),
    Layer.provide(advanceIngestionCursorInternal),
    GroupImpl.finalize,
  );
