import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import authRateLimitsSpec from "./authRateLimits.spec";

const DEFAULT_MAGIC_START_LIMIT = 5;
const DEFAULT_MAGIC_START_WINDOW_MS = 600_000; // 10 minutes

const DEFAULT_MAGIC_VERIFY_SHORT_LIMIT = 5;
const DEFAULT_MAGIC_VERIFY_SHORT_WINDOW_MS = 600_000; // 10 minutes

const DEFAULT_MAGIC_VERIFY_HOURLY_LIMIT = 15;
const DEFAULT_MAGIC_VERIFY_HOURLY_WINDOW_MS = 3_600_000; // 1 hour

const POLICY_MAGIC_START = "auth-magic-start-email";
const POLICY_MAGIC_VERIFY_SHORT = "auth-magic-verify-email";
const POLICY_MAGIC_VERIFY_HOURLY = "auth-magic-verify-email-1h";

const normalizePositiveInt = (
  value: number | undefined,
  fallback: number,
  min = 1,
): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.floor(value));
};

const normalizeNowMs = (nowMs: number | undefined): number => {
  if (typeof nowMs === "number" && Number.isFinite(nowMs) && nowMs > 0) {
    return Math.floor(nowMs);
  }
  return Date.now();
};

const normalizeHash = (raw: string): string => raw.trim().toLowerCase();

const computeWindowState = (
  existing:
    | {
        readonly count: number;
        readonly windowStartMs: number;
        readonly windowMs: number;
      }
    | undefined,
  now: number,
  windowMs: number,
): { readonly active: boolean; readonly count: number; readonly windowStartMs: number; readonly resetAtMs: number } => {
  if (!existing) {
    return { active: false, count: 0, windowStartMs: now, resetAtMs: now + windowMs };
  }
  const effectiveWindowMs = existing.windowMs > 0 ? existing.windowMs : windowMs;
  const resetAtMs = existing.windowStartMs + effectiveWindowMs;
  if (resetAtMs <= now) {
    return { active: false, count: 0, windowStartMs: now, resetAtMs: now + windowMs };
  }
  return {
    active: true,
    count: Math.max(0, existing.count),
    windowStartMs: existing.windowStartMs,
    resetAtMs,
  };
};

const checkAndConsumeMagicStart = FunctionImpl.make(
  schema,
  authRateLimitsSpec,
  "checkAndConsumeMagicStart",
  ({ emailHash, limit, nowMs, windowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = normalizeNowMs(nowMs);
      const effLimit = normalizePositiveInt(limit, DEFAULT_MAGIC_START_LIMIT, 0);
      const effWindowMs = normalizePositiveInt(windowMs, DEFAULT_MAGIC_START_WINDOW_MS, 1_000);
      const windowSeconds = Math.max(1, Math.ceil(effWindowMs / 1000));
      const hash = normalizeHash(emailHash);

      if (hash.length === 0) {
        return {
          allowed: false,
          policyName: POLICY_MAGIC_START,
          count: effLimit,
          limit: effLimit,
          remaining: 0,
          windowSeconds,
          resetSeconds: windowSeconds,
          resetAtMs: now + effWindowMs,
        };
      }

      const bucketKey = `magic-start:${hash}`;
      const existing = yield* reader
        .table("authRateLimits")
        .index("by_bucketKey", (q) => q.eq("bucketKey", bucketKey))
        .first()
        .pipe(Effect.orDie);

      const state = computeWindowState(
        Option.isSome(existing) ? existing.value : undefined,
        now,
        effWindowMs,
      );

      if (state.active && state.count >= effLimit) {
        const resetSeconds = Math.max(1, Math.ceil((state.resetAtMs - now) / 1000));
        return {
          allowed: false,
          policyName: POLICY_MAGIC_START,
          count: state.count,
          limit: effLimit,
          remaining: 0,
          windowSeconds,
          resetSeconds,
          resetAtMs: state.resetAtMs,
        };
      }

      if (effLimit === 0) {
        return {
          allowed: false,
          policyName: POLICY_MAGIC_START,
          count: 0,
          limit: 0,
          remaining: 0,
          windowSeconds,
          resetSeconds: windowSeconds,
          resetAtMs: now + effWindowMs,
        };
      }

      const nextCount = state.active ? state.count + 1 : 1;
      const nextWindowStartMs = state.active ? state.windowStartMs : now;
      const nextResetAtMs = nextWindowStartMs + effWindowMs;

      if (Option.isSome(existing)) {
        yield* writer
          .table("authRateLimits")
          .replace(existing.value._id, {
            bucketKey,
            count: nextCount,
            windowStartMs: nextWindowStartMs,
            windowMs: effWindowMs,
            updatedAtMs: now,
          })
          .pipe(Effect.orDie);
      } else {
        yield* writer
          .table("authRateLimits")
          .insert({
            bucketKey,
            count: nextCount,
            windowStartMs: nextWindowStartMs,
            windowMs: effWindowMs,
            updatedAtMs: now,
          })
          .pipe(Effect.orDie);
      }

      return {
        allowed: true,
        policyName: POLICY_MAGIC_START,
        count: nextCount,
        limit: effLimit,
        remaining: Math.max(0, effLimit - nextCount),
        windowSeconds,
        resetSeconds: Math.max(1, Math.ceil((nextResetAtMs - now) / 1000)),
        resetAtMs: nextResetAtMs,
      };
    }),
);

const checkMagicVerifyAllowed = FunctionImpl.make(
  schema,
  authRateLimitsSpec,
  "checkMagicVerifyAllowed",
  ({ emailHash, hourlyLimit, hourlyWindowMs, nowMs, shortLimit, shortWindowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const now = normalizeNowMs(nowMs);
      const effShortLimit = normalizePositiveInt(shortLimit, DEFAULT_MAGIC_VERIFY_SHORT_LIMIT, 1);
      const effShortWindowMs = normalizePositiveInt(
        shortWindowMs,
        DEFAULT_MAGIC_VERIFY_SHORT_WINDOW_MS,
        1_000,
      );
      const effHourlyLimit = normalizePositiveInt(
        hourlyLimit,
        DEFAULT_MAGIC_VERIFY_HOURLY_LIMIT,
        1,
      );
      const effHourlyWindowMs = normalizePositiveInt(
        hourlyWindowMs,
        DEFAULT_MAGIC_VERIFY_HOURLY_WINDOW_MS,
        1_000,
      );
      const hash = normalizeHash(emailHash);
      const shortWindowSeconds = Math.max(1, Math.ceil(effShortWindowMs / 1000));
      const hourlyWindowSeconds = Math.max(1, Math.ceil(effHourlyWindowMs / 1000));

      if (hash.length === 0) {
        return {
          allowed: false,
          policyName: POLICY_MAGIC_VERIFY_HOURLY,
          count: effHourlyLimit,
          limit: effHourlyLimit,
          remaining: 0,
          windowSeconds: hourlyWindowSeconds,
          resetSeconds: hourlyWindowSeconds,
          resetAtMs: now + effHourlyWindowMs,
        };
      }

      const [shortExisting, hourlyExisting] = yield* Effect.all([
        reader
          .table("authRateLimits")
          .index("by_bucketKey", (q) => q.eq("bucketKey", `magic-verify-10m:${hash}`))
          .first()
          .pipe(Effect.orDie),
        reader
          .table("authRateLimits")
          .index("by_bucketKey", (q) => q.eq("bucketKey", `magic-verify-fail:${hash}`))
          .first()
          .pipe(Effect.orDie),
      ]);

      const shortState = computeWindowState(
        Option.isSome(shortExisting) ? shortExisting.value : undefined,
        now,
        effShortWindowMs,
      );
      const hourlyState = computeWindowState(
        Option.isSome(hourlyExisting) ? hourlyExisting.value : undefined,
        now,
        effHourlyWindowMs,
      );

      // Check durable 1-hour failed-verify lockout first (longer lockout takes precedence)
      if (hourlyState.active && hourlyState.count >= effHourlyLimit) {
        return {
          allowed: false,
          policyName: POLICY_MAGIC_VERIFY_HOURLY,
          count: hourlyState.count,
          limit: effHourlyLimit,
          remaining: 0,
          windowSeconds: hourlyWindowSeconds,
          resetSeconds: Math.max(1, Math.ceil((hourlyState.resetAtMs - now) / 1000)),
          resetAtMs: hourlyState.resetAtMs,
        };
      }

      if (shortState.active && shortState.count >= effShortLimit) {
        return {
          allowed: false,
          policyName: POLICY_MAGIC_VERIFY_SHORT,
          count: shortState.count,
          limit: effShortLimit,
          remaining: 0,
          windowSeconds: shortWindowSeconds,
          resetSeconds: Math.max(1, Math.ceil((shortState.resetAtMs - now) / 1000)),
          resetAtMs: shortState.resetAtMs,
        };
      }

      const remainingShort = Math.max(0, effShortLimit - shortState.count);
      const remainingHourly = Math.max(0, effHourlyLimit - hourlyState.count);
      if (remainingHourly < remainingShort) {
        return {
          allowed: true,
          policyName: POLICY_MAGIC_VERIFY_HOURLY,
          count: hourlyState.count,
          limit: effHourlyLimit,
          remaining: remainingHourly,
          windowSeconds: hourlyWindowSeconds,
          resetSeconds: Math.max(1, Math.ceil((hourlyState.resetAtMs - now) / 1000)),
          resetAtMs: hourlyState.resetAtMs,
        };
      }

      return {
        allowed: true,
        policyName: POLICY_MAGIC_VERIFY_SHORT,
        count: shortState.count,
        limit: effShortLimit,
        remaining: remainingShort,
        windowSeconds: shortWindowSeconds,
        resetSeconds: Math.max(1, Math.ceil((shortState.resetAtMs - now) / 1000)),
        resetAtMs: shortState.resetAtMs,
      };
    }),
);

const recordMagicVerifyFailure = FunctionImpl.make(
  schema,
  authRateLimitsSpec,
  "recordMagicVerifyFailure",
  ({ emailHash, hourlyLimit, hourlyWindowMs, nowMs, shortLimit, shortWindowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = normalizeNowMs(nowMs);
      const effShortLimit = normalizePositiveInt(shortLimit, DEFAULT_MAGIC_VERIFY_SHORT_LIMIT, 1);
      const effShortWindowMs = normalizePositiveInt(
        shortWindowMs,
        DEFAULT_MAGIC_VERIFY_SHORT_WINDOW_MS,
        1_000,
      );
      const effHourlyLimit = normalizePositiveInt(
        hourlyLimit,
        DEFAULT_MAGIC_VERIFY_HOURLY_LIMIT,
        1,
      );
      const effHourlyWindowMs = normalizePositiveInt(
        hourlyWindowMs,
        DEFAULT_MAGIC_VERIFY_HOURLY_WINDOW_MS,
        1_000,
      );
      const hash = normalizeHash(emailHash);

      if (hash.length === 0) {
        return {
          shortCount: 0,
          shortLimit: effShortLimit,
          shortRemaining: effShortLimit,
          shortResetAtMs: now + effShortWindowMs,
          hourlyCount: 0,
          hourlyLimit: effHourlyLimit,
          hourlyRemaining: effHourlyLimit,
          hourlyResetAtMs: now + effHourlyWindowMs,
        };
      }

      const incrementBucket = (bucketKey: string, windowMs: number) =>
        Effect.gen(function* () {
          const existing = yield* reader
            .table("authRateLimits")
            .index("by_bucketKey", (q) => q.eq("bucketKey", bucketKey))
            .first()
            .pipe(Effect.orDie);

          const state = computeWindowState(
            Option.isSome(existing) ? existing.value : undefined,
            now,
            windowMs,
          );
          const nextCount = state.active ? state.count + 1 : 1;
          const nextWindowStartMs = state.active ? state.windowStartMs : now;
          const nextResetAtMs = nextWindowStartMs + windowMs;

          if (Option.isSome(existing)) {
            yield* writer
              .table("authRateLimits")
              .replace(existing.value._id, {
                bucketKey,
                count: nextCount,
                windowStartMs: nextWindowStartMs,
                windowMs,
                updatedAtMs: now,
              })
              .pipe(Effect.orDie);
          } else {
            yield* writer
              .table("authRateLimits")
              .insert({
                bucketKey,
                count: nextCount,
                windowStartMs: nextWindowStartMs,
                windowMs,
                updatedAtMs: now,
              })
              .pipe(Effect.orDie);
          }

          return { count: nextCount, resetAtMs: nextResetAtMs };
        });

      const shortRes = yield* incrementBucket(`magic-verify-10m:${hash}`, effShortWindowMs);
      const hourlyRes = yield* incrementBucket(`magic-verify-fail:${hash}`, effHourlyWindowMs);

      return {
        shortCount: shortRes.count,
        shortLimit: effShortLimit,
        shortRemaining: Math.max(0, effShortLimit - shortRes.count),
        shortResetAtMs: shortRes.resetAtMs,
        hourlyCount: hourlyRes.count,
        hourlyLimit: effHourlyLimit,
        hourlyRemaining: Math.max(0, effHourlyLimit - hourlyRes.count),
        hourlyResetAtMs: hourlyRes.resetAtMs,
      };
    }),
);

const resetMagicVerify = FunctionImpl.make(
  schema,
  authRateLimitsSpec,
  "resetMagicVerify",
  ({ emailHash }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const hash = normalizeHash(emailHash);
      if (hash.length === 0) return { cleared: 0 };

      let cleared = 0;
      for (const bucketKey of [`magic-verify-10m:${hash}`, `magic-verify-fail:${hash}`]) {
        const existing = yield* reader
          .table("authRateLimits")
          .index("by_bucketKey", (q) => q.eq("bucketKey", bucketKey))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(existing)) {
          yield* writer.table("authRateLimits").delete(existing.value._id);
          cleared += 1;
        }
      }
      return { cleared };
    }),
);

export default GroupImpl.make(schema, authRateLimitsSpec).pipe(
  Layer.provide(checkAndConsumeMagicStart),
  Layer.provide(checkMagicVerifyAllowed),
  Layer.provide(recordMagicVerifyFailure),
  Layer.provide(resetMagicVerify),
  GroupImpl.finalize,
);
