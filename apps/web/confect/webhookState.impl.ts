import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import {
  DEFAULT_MAX_FIX_ITERATIONS_PER_PR,
  WEBHOOK_DELIVERY_TTL_MS,
} from "./shared/schemas";
import webhookStateSpec from "./webhookState.spec";

const MIN_DELIVERY_TTL_MS = 1_000;
const MAX_DELIVERY_TTL_MS = 90 * 24 * 60 * 60 * 1000;

const clampDeliveryTtlMs = (ttlMs: number | undefined): number => {
  if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    return WEBHOOK_DELIVERY_TTL_MS;
  }
  return Math.min(
    MAX_DELIVERY_TTL_MS,
    Math.max(MIN_DELIVERY_TTL_MS, Math.floor(ttlMs)),
  );
};

const normalizeRepoSlug = (repoSlug: string): string =>
  repoSlug.trim().toLowerCase();

const normalizePrNumber = (prNumber: number): number =>
  Number.isFinite(prNumber) ? Math.floor(prNumber) : 0;

const normalizeMaxIterations = (maxIterations: number | undefined): number =>
  typeof maxIterations === "number" &&
  Number.isFinite(maxIterations) &&
  maxIterations >= 0
    ? Math.floor(maxIterations)
    : DEFAULT_MAX_FIX_ITERATIONS_PER_PR;

const claimDeliveryInternal = FunctionImpl.make(
  schema,
  webhookStateSpec,
  "claimDeliveryInternal",
  ({ deliveryId, eventName, ttlMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();
      const key = deliveryId.trim();

      if (key.length === 0) {
        return {
          claimed: false,
          duplicate: false,
          deliveryId: "",
          receivedMs: now,
          expiresAtMs: now,
        };
      }

      const effectiveTtlMs = clampDeliveryTtlMs(ttlMs);
      const cleanEventName =
        eventName !== undefined && eventName.trim().length > 0
          ? eventName.trim()
          : undefined;

      const existing = yield* reader
        .table("webhookDeliveries")
        .index("by_deliveryId", (q) => q.eq("deliveryId", key))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        if (existing.value.expiresAtMs > now) {
          return {
            claimed: false,
            duplicate: true,
            deliveryId: key,
            receivedMs: existing.value.receivedMs,
            expiresAtMs: existing.value.expiresAtMs,
          };
        }
        const expiresAtMs = now + effectiveTtlMs;
        yield* writer
          .table("webhookDeliveries")
          .replace(existing.value._id, {
            deliveryId: key,
            ...(cleanEventName !== undefined
              ? { eventName: cleanEventName }
              : {}),
            receivedMs: now,
            expiresAtMs,
          })
          .pipe(Effect.orDie);
        return {
          claimed: true,
          duplicate: false,
          deliveryId: key,
          receivedMs: now,
          expiresAtMs,
        };
      }

      const expiresAtMs = now + effectiveTtlMs;
      yield* writer
        .table("webhookDeliveries")
        .insert({
          deliveryId: key,
          ...(cleanEventName !== undefined
            ? { eventName: cleanEventName }
            : {}),
          receivedMs: now,
          expiresAtMs,
        })
        .pipe(Effect.orDie);

      return {
        claimed: true,
        duplicate: false,
        deliveryId: key,
        receivedMs: now,
        expiresAtMs,
      };
    }),
);

const hasDeliveryInternal = FunctionImpl.make(
  schema,
  webhookStateSpec,
  "hasDeliveryInternal",
  ({ deliveryId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const key = deliveryId.trim();
      if (key.length === 0) return false;
      const existing = yield* reader
        .table("webhookDeliveries")
        .index("by_deliveryId", (q) => q.eq("deliveryId", key))
        .first()
        .pipe(Effect.orDie);
      return Option.isSome(existing) && existing.value.expiresAtMs > Date.now();
    }),
);

const tryIncrementPrFixIterationInternal = FunctionImpl.make(
  schema,
  webhookStateSpec,
  "tryIncrementPrFixIterationInternal",
  ({ maxIterations, prNumber, projectId, reason, repoSlug }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();
      const normRepo = normalizeRepoSlug(repoSlug);
      const normPr = normalizePrNumber(prNumber);
      const limit = normalizeMaxIterations(maxIterations);
      const cleanProjectId =
        projectId !== undefined && projectId.trim().length > 0
          ? projectId.trim()
          : undefined;
      const cleanReason =
        reason !== undefined && reason.trim().length > 0
          ? reason.trim()
          : undefined;

      const existing = yield* reader
        .table("prFixIterations")
        .index("by_repo_pr", (q) =>
          q.eq("repoSlug", normRepo).eq("prNumber", normPr),
        )
        .first()
        .pipe(Effect.orDie);

      const currentIterations = Option.isSome(existing)
        ? existing.value.iterations
        : 0;

      if (currentIterations >= limit) {
        if (Option.isSome(existing)) {
          yield* writer
            .table("prFixIterations")
            .patch(existing.value._id, {
              updatedMs: now,
              ...(cleanReason !== undefined ? { lastReason: cleanReason } : {}),
            })
            .pipe(Effect.orDie);
        }
        return {
          allowed: false,
          currentIterations,
          nextIteration: currentIterations,
          limit,
        };
      }

      const nextIteration = currentIterations + 1;
      if (Option.isSome(existing)) {
        yield* writer
          .table("prFixIterations")
          .patch(existing.value._id, {
            iterations: nextIteration,
            ...(cleanProjectId !== undefined
              ? { projectId: cleanProjectId }
              : {}),
            ...(cleanReason !== undefined ? { lastReason: cleanReason } : {}),
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      } else {
        yield* writer
          .table("prFixIterations")
          .insert({
            repoSlug: normRepo,
            prNumber: normPr,
            iterations: nextIteration,
            ...(cleanProjectId !== undefined
              ? { projectId: cleanProjectId }
              : {}),
            ...(cleanReason !== undefined ? { lastReason: cleanReason } : {}),
            createdMs: now,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      return {
        allowed: true,
        currentIterations,
        nextIteration,
        limit,
      };
    }),
);

const getPrFixIterationInternal = FunctionImpl.make(
  schema,
  webhookStateSpec,
  "getPrFixIterationInternal",
  ({ prNumber, repoSlug }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const normRepo = normalizeRepoSlug(repoSlug);
      const normPr = normalizePrNumber(prNumber);
      const existing = yield* reader
        .table("prFixIterations")
        .index("by_repo_pr", (q) =>
          q.eq("repoSlug", normRepo).eq("prNumber", normPr),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) {
        return { iterations: 0, updatedMs: null };
      }
      return {
        iterations: existing.value.iterations,
        updatedMs: existing.value.updatedMs,
      };
    }),
);

const resetPrFixIterationInternal = FunctionImpl.make(
  schema,
  webhookStateSpec,
  "resetPrFixIterationInternal",
  ({ prNumber, repoSlug }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const normRepo = normalizeRepoSlug(repoSlug);
      const normPr = normalizePrNumber(prNumber);
      const existing = yield* reader
        .table("prFixIterations")
        .index("by_repo_pr", (q) =>
          q.eq("repoSlug", normRepo).eq("prNumber", normPr),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) {
        return { reset: false };
      }

      yield* writer.table("prFixIterations").delete(existing.value._id);
      return { reset: true };
    }),
);

export default GroupImpl.make(schema, webhookStateSpec).pipe(
  Layer.provide(claimDeliveryInternal),
  Layer.provide(hasDeliveryInternal),
  Layer.provide(tryIncrementPrFixIterationInternal),
  Layer.provide(getPrFixIterationInternal),
  Layer.provide(resetPrFixIterationInternal),
  GroupImpl.finalize,
);
