import { FunctionImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "../_generated/schema";
import { DatabaseReader, DatabaseWriter } from "../_generated/services";
import meshSpec from "../mesh.spec";

const createRolloutBudgetGrantInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "createRolloutBudgetGrantInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const id = yield* writer
        .table("tassadarRolloutGrants")
        .insert({
          grantId: args.grantId,
          buyerAccountId: args.buyerAccountId,
          leaseId: args.leaseId,
          parentModelMerkleRoot: args.parentModelMerkleRoot,
          maxTotalDebitMicros: args.maxTotalDebitMicros,
          remainingMicros: args.remainingMicros,
          maxPerBundleMicros: args.maxPerBundleMicros,
          issuedAtMs: args.issuedAtMs,
          expiresAtMs: args.expiresAtMs,
          updatedAtMs: args.issuedAtMs,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("tassadarRolloutGrants")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const consumeRolloutBudgetGrantInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "consumeRolloutBudgetGrantInternal",
  ({
    buyerAccountId,
    buyerGrantId,
    leaseId,
    parentModelMerkleRoot,
    debitMicros,
    nowMs,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const matchesGrant = (g: {
        readonly buyerAccountId: string;
        readonly expiresAtMs: number;
        readonly leaseId: string | null;
        readonly parentModelMerkleRoot: string | null;
        readonly maxPerBundleMicros: number;
        readonly remainingMicros: number;
      }) =>
        g.buyerAccountId === buyerAccountId &&
        g.expiresAtMs >= nowMs &&
        (g.leaseId === null || g.leaseId === leaseId) &&
        (g.parentModelMerkleRoot === null ||
          g.parentModelMerkleRoot === parentModelMerkleRoot) &&
        debitMicros <= g.maxPerBundleMicros &&
        g.remainingMicros >= debitMicros;

      if (buyerGrantId && buyerGrantId.trim().length > 0) {
        const direct = yield* reader
          .table("tassadarRolloutGrants")
          .index("by_grantId", (q) => q.eq("grantId", buyerGrantId.trim()))
          .first()
          .pipe(Effect.orDie);
        if (Option.isNone(direct) || !matchesGrant(direct.value)) {
          return {
            ok: false,
            grantId: null,
            code: "unauthorized_buyer_debit",
          };
        }
        yield* writer
          .table("tassadarRolloutGrants")
          .patch(direct.value._id, {
            remainingMicros: direct.value.remainingMicros - debitMicros,
            updatedAtMs: nowMs,
          })
          .pipe(Effect.orDie);
        return { ok: true, grantId: direct.value.grantId };
      }

      const activeGrants = yield* reader
        .table("tassadarRolloutGrants")
        .index("by_buyerAccountId", (q) =>
          q.eq("buyerAccountId", buyerAccountId).gte("expiresAtMs", nowMs),
        )
        .collect()
        .pipe(Effect.orDie);

      const found = activeGrants.find(matchesGrant);
      if (!found) {
        return {
          ok: false,
          grantId: null,
          code: "unauthorized_buyer_debit",
        };
      }

      yield* writer
        .table("tassadarRolloutGrants")
        .patch(found._id, {
          remainingMicros: found.remainingMicros - debitMicros,
          updatedAtMs: nowMs,
        })
        .pipe(Effect.orDie);
      return { ok: true, grantId: found.grantId };
    }),
);

const createRolloutLeaseInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "createRolloutLeaseInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existingPair = yield* reader
        .table("tassadarRolloutLeases")
        .index("by_diversityKey", (q) => q.eq("diversityKey", args.diversityKey))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existingPair)) {
        return {
          ok: false,
          code: "duplicate_window_pair",
          lease: null,
        };
      }

      const id = yield* writer
        .table("tassadarRolloutLeases")
        .insert({
          leaseId: args.leaseId,
          diversityKey: args.diversityKey,
          workerAccountId: args.workerAccountId,
          workerDeviceId: args.workerDeviceId,
          workerPubkey: args.workerPubkey,
          parentModelMerkleRoot: args.parentModelMerkleRoot,
          groupSize: args.groupSize,
          oracleKind: args.oracleKind,
          programHash: args.programHash,
          promptHash: args.promptHash,
          promptId: args.promptId,
          sandboxPolicy: { ...args.sandboxPolicy },
          issuedAtMs: args.issuedAtMs,
          expiresAtMs: args.expiresAtMs,
          consumed: false,
          updatedAtMs: args.issuedAtMs,
        })
        .pipe(Effect.orDie);

      const inserted = yield* reader
        .table("tassadarRolloutLeases")
        .get(id)
        .pipe(Effect.orDie);

      return { ok: true, lease: inserted };
    }),
);

const getRolloutLeaseInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "getRolloutLeaseInternal",
  ({ leaseId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("tassadarRolloutLeases")
        .index("by_leaseId", (q) => q.eq("leaseId", leaseId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const finalizeRolloutSubmissionInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "finalizeRolloutSubmissionInternal",
  ({ leaseId, nowMs, manifest }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const leaseOpt = yield* reader
        .table("tassadarRolloutLeases")
        .index("by_leaseId", (q) => q.eq("leaseId", leaseId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(leaseOpt)) {
        return { ok: false, code: "lease_not_found", manifest: null };
      }
      if (leaseOpt.value.consumed) {
        return { ok: false, code: "already_consumed", manifest: null };
      }

      yield* writer
        .table("tassadarRolloutLeases")
        .patch(leaseOpt.value._id, {
          consumed: true,
          updatedAtMs: nowMs,
        })
        .pipe(Effect.orDie);

      if (manifest === null) {
        return { ok: true, manifest: null };
      }

      const existingManifest = yield* reader
        .table("tassadarShardManifests")
        .index("by_shardId", (q) => q.eq("shardId", manifest.shardId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existingManifest)) {
        return { ok: true, manifest: existingManifest.value };
      }

      const id = yield* writer
        .table("tassadarShardManifests")
        .insert({
          ...manifest,
          decontamSuitesChecked: [...manifest.decontamSuitesChecked],
        })
        .pipe(Effect.orDie);

      const saved = yield* reader
        .table("tassadarShardManifests")
        .get(id)
        .pipe(Effect.orDie);
      return { ok: true, manifest: saved };
    }),
);

const listRolloutShardManifestsInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "listRolloutShardManifestsInternal",
  ({ shardId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      if (shardId && shardId.trim().length > 0) {
        const one = yield* reader
          .table("tassadarShardManifests")
          .index("by_shardId", (q) => q.eq("shardId", shardId.trim()))
          .first()
          .pipe(Effect.orDie);
        return Option.isSome(one) ? [one.value] : [];
      }
      return yield* reader
        .table("tassadarShardManifests")
        .index("by_createdAtMs", (q) => q, "desc")
        .take(256)
        .pipe(Effect.orDie);
    }),
);

const getFleetTcoWakeupStateInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "getFleetTcoWakeupStateInternal",
  ({ stateKey }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("fleetTcoWakeupState")
        .index("by_stateKey", (q) => q.eq("stateKey", stateKey))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const saveFleetTcoWakeupStateInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "saveFleetTcoWakeupStateInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("fleetTcoWakeupState")
        .index("by_stateKey", (q) => q.eq("stateKey", args.stateKey))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("fleetTcoWakeupState")
          .patch(existing.value._id, {
            armed: args.armed,
            armedAtMs: args.armedAtMs,
            lastAction: args.lastAction,
            currentTpuOverflowPct: args.currentTpuOverflowPct,
            beaconEmitCount: args.beaconEmitCount,
            flexStartTriggerCount: args.flexStartTriggerCount,
            latestBeaconJson: args.latestBeaconJson,
            latestBeaconEventJson: args.latestBeaconEventJson,
            lastEvaluationJson: args.lastEvaluationJson,
            updatedAtMs: args.updatedAtMs,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("fleetTcoWakeupState")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("fleetTcoWakeupState")
        .insert({ ...args })
        .pipe(Effect.orDie);
      return yield* reader
        .table("fleetTcoWakeupState")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const upsertFleetBackendHealthBatchInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "upsertFleetBackendHealthBatchInternal",
  ({ items }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      let updatedCount = 0;

      for (const item of items) {
        const existing = yield* reader
          .table("fleetBackendHealth")
          .index("by_backendId", (q) => q.eq("backendId", item.backendId))
          .first()
          .pipe(Effect.orDie);

        const docBody = {
          backendId: item.backendId,
          healthy: item.healthy,
          ...(item.activeSlots !== undefined ? { activeSlots: item.activeSlots } : {}),
          ...(item.maxSlots !== undefined ? { maxSlots: item.maxSlots } : {}),
          ...(item.queueDepth !== undefined ? { queueDepth: item.queueDepth } : {}),
          ...(item.p95TtftMs !== undefined ? { p95TtftMs: item.p95TtftMs } : {}),
          ...(item.wakingFromBackfill !== undefined
            ? { wakingFromBackfill: item.wakingFromBackfill }
            : {}),
          ...(item.asiaServeReady !== undefined
            ? { asiaServeReady: item.asiaServeReady }
            : {}),
          ...(item.warmLoras !== undefined ? { warmLoras: [...item.warmLoras] } : {}),
          ...(item.modelFamily !== undefined ? { modelFamily: item.modelFamily } : {}),
          ...(item.supportsCompletions !== undefined
            ? { supportsCompletions: item.supportsCompletions }
            : {}),
          ...(item.supportsVision !== undefined
            ? { supportsVision: item.supportsVision }
            : {}),
          ...(item.supportsDynamicLora !== undefined
            ? { supportsDynamicLora: item.supportsDynamicLora }
            : {}),
          checkedAtMs: item.checkedAtMs,
        };

        if (Option.isSome(existing)) {
          yield* writer
            .table("fleetBackendHealth")
            .replace(existing.value._id, docBody)
            .pipe(Effect.orDie);
        } else {
          yield* writer
            .table("fleetBackendHealth")
            .insert(docBody)
            .pipe(Effect.orDie);
        }
        updatedCount += 1;
      }

      return { updatedCount };
    }),
);

const listFleetBackendHealthInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "listFleetBackendHealthInternal",
  ({ sinceMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      if (sinceMs !== undefined) {
        return yield* reader
          .table("fleetBackendHealth")
          .index("by_checkedAtMs", (q) => q.gte("checkedAtMs", sinceMs), "desc")
          .take(128)
          .pipe(Effect.orDie);
      }
      return yield* reader
        .table("fleetBackendHealth")
        .index("by_checkedAtMs", (q) => q, "desc")
        .take(128)
        .pipe(Effect.orDie);
    }),
);

export const meshRolloutsAndFleetLayer = Layer.mergeAll(
  createRolloutBudgetGrantInternal,
  consumeRolloutBudgetGrantInternal,
  createRolloutLeaseInternal,
  getRolloutLeaseInternal,
  finalizeRolloutSubmissionInternal,
  listRolloutShardManifestsInternal,
  getFleetTcoWakeupStateInternal,
  saveFleetTcoWakeupStateInternal,
  upsertFleetBackendHealthBatchInternal,
  listFleetBackendHealthInternal,
);
