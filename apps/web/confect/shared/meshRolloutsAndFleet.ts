import { FunctionImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "../_generated/schema";
import { DatabaseReader, DatabaseWriter } from "../_generated/services";
import meshSpec from "../mesh.spec";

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
  getFleetTcoWakeupStateInternal,
  saveFleetTcoWakeupStateInternal,
  upsertFleetBackendHealthBatchInternal,
  listFleetBackendHealthInternal,
);
