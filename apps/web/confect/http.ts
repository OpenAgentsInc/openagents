import { HttpRouter as ConfectHttpRouter } from "@confect/server";
import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import refs from "./_generated/refs";
import { MutationRunner, QueryRunner } from "./_generated/services";

const constantTimeEqual = (a: string, b: string): boolean => {
  if (a.length === 0 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
};

const readPresentedSecret = (
  headers: Record<string, string | undefined>,
): string => {
  const direct = (headers["x-oa-convex-secret"] ?? "").trim();
  if (direct.length > 0) return direct;
  const auth = (headers["authorization"] ?? "").trim();
  if (/^bearer\s+/i.test(auth)) {
    return auth.replace(/^bearer\s+/i, "").trim();
  }
  return "";
};

const verifyInternalSecret = (
  headers: Record<string, string | undefined>,
): HttpServerResponse.HttpServerResponse | null => {
  const expectedSecret = (
    process.env["OA_CONVEX_INTERNAL_SECRET"] ?? ""
  ).trim();
  if (expectedSecret.length === 0) {
    return HttpServerResponse.jsonUnsafe(
      { error: "internal_secret_unconfigured" },
      { status: 503 },
    );
  }
  const presented = readPresentedSecret(headers);
  if (!constantTimeEqual(presented, expectedSecret)) {
    return HttpServerResponse.jsonUnsafe(
      { error: "unauthorized" },
      { status: 401 },
    );
  }
  return null;
};

const NonEmptyTrimmedString = Schema.String.check(
  Schema.makeFilter((s: string) => s.trim().length > 0, {
    description: "Non-empty trimmed string",
  }),
);

const NonNegativeFiniteNumber = Schema.Number.check(
  Schema.makeFilter((n: number) => Number.isFinite(n) && n >= 0, {
    description: "Non-negative finite number",
  }),
);

const OptionalNonNegativeFloorOption = Schema.optional(
  Schema.NullOr(NonNegativeFiniteNumber),
);

const floorOptionalNumber = (
  value: number | null | undefined,
): number | undefined =>
  typeof value === "number" ? Math.floor(value) : undefined;

const NonNegativeNumberFromString = Schema.NumberFromString.check(
  Schema.makeFilter((n: number) => Number.isFinite(n) && n >= 0, {
    description: "Non-negative query number",
  }),
);

const parseQueryNumber = (
  raw: string | null,
):
  | { readonly ok: true; readonly value: number | undefined }
  | { readonly ok: false } => {
  if (raw === null || raw.trim().length === 0) {
    return { ok: true, value: undefined };
  }
  const decoded = Schema.decodeUnknownOption(NonNegativeNumberFromString)(
    raw.trim(),
  );
  if (Option.isNone(decoded)) {
    return { ok: false };
  }
  return { ok: true, value: Math.floor(decoded.value) };
};

const JsonObjectEnvelopeSchema = Schema.Record(Schema.String, Schema.Unknown);

const decodeJsonRequestBody = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  req: HttpServerRequest.HttpServerRequest,
  bodySchema: S,
  validationError: string,
): Effect.Effect<
  | { readonly ok: true; readonly value: S["Type"] }
  | { readonly ok: false; readonly response: HttpServerResponse.HttpServerResponse }
> =>
  Effect.gen(function* () {
    const bodyResult = yield* req.json.pipe(Effect.result);
    if (bodyResult._tag === "Failure") {
      return {
        ok: false as const,
        response: HttpServerResponse.jsonUnsafe(
          { error: "invalid_json" },
          { status: 400 },
        ),
      };
    }
    const objOpt = Schema.decodeUnknownOption(JsonObjectEnvelopeSchema)(
      bodyResult.success,
    );
    if (Option.isNone(objOpt)) {
      return {
        ok: false as const,
        response: HttpServerResponse.jsonUnsafe(
          { error: "invalid_json" },
          { status: 400 },
        ),
      };
    }
    const decoded = Schema.decodeUnknownOption(bodySchema)(objOpt.value);
    if (Option.isNone(decoded)) {
      return {
        ok: false as const,
        response: HttpServerResponse.jsonUnsafe(
          { error: validationError },
          { status: 400 },
        ),
      };
    }
    return { ok: true as const, value: decoded.value };
  });

const RevokeSessionBodySchema = Schema.Struct({
  accountId: NonEmptyTrimmedString,
  sid: NonEmptyTrimmedString,
  reason: Schema.optional(Schema.NullOr(Schema.String)),
});

const AccountBalanceBodySchema = Schema.Struct({
  accountId: NonEmptyTrimmedString,
  paidMsat: NonNegativeFiniteNumber,
  promoMicros: NonNegativeFiniteNumber,
  promoNearestExpiryMs: Schema.NullOr(NonNegativeFiniteNumber),
  updatedMs: Schema.optional(NonNegativeFiniteNumber),
});

const ReferralStatsBodySchema = Schema.Struct({
  accountId: NonEmptyTrimmedString,
  code: NonEmptyTrimmedString,
  vanityHandle: Schema.optional(Schema.NullOr(Schema.String)),
  pendingCount: NonNegativeFiniteNumber,
  activatedCount: NonNegativeFiniteNumber,
  earnedMicros: NonNegativeFiniteNumber,
  kickbackMicros: NonNegativeFiniteNumber,
  updatedMs: Schema.optional(NonNegativeFiniteNumber),
});

const AuthRateLimitMagicStartBodySchema = Schema.Struct({
  emailHash: NonEmptyTrimmedString,
  limit: OptionalNonNegativeFloorOption,
  windowMs: OptionalNonNegativeFloorOption,
  nowMs: OptionalNonNegativeFloorOption,
});

const AuthRateLimitMagicVerifyBodySchema = Schema.Struct({
  emailHash: NonEmptyTrimmedString,
  shortLimit: OptionalNonNegativeFloorOption,
  shortWindowMs: OptionalNonNegativeFloorOption,
  hourlyLimit: OptionalNonNegativeFloorOption,
  hourlyWindowMs: OptionalNonNegativeFloorOption,
  nowMs: OptionalNonNegativeFloorOption,
});

const AuthRateLimitMagicResetBodySchema = Schema.Struct({
  emailHash: NonEmptyTrimmedString,
});

const revokeSessionRoute = HttpRouter.add(
  "POST",
  "/internal/revoke-session",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const parsed = yield* decodeJsonRequestBody(
      req,
      RevokeSessionBodySchema,
      "accountId and sid are required",
    );
    if (!parsed.ok) return parsed.response;

    const accountId = parsed.value.accountId.trim();
    const sid = parsed.value.sid.trim();
    const reason =
      typeof parsed.value.reason === "string" &&
      parsed.value.reason.trim().length > 0
        ? parsed.value.reason.trim()
        : undefined;

    const { runMutation } = yield* MutationRunner;
    const result = yield* runMutation(
      refs.internal.accounts.revokeSessionInternal,
      {
        accountId,
        sid,
        ...(reason !== undefined ? { reason } : {}),
      },
    ).pipe(Effect.orDie);

    return HttpServerResponse.jsonUnsafe({
      ok: true,
      sid: result.sid,
      revokedAtMs: result.revokedAtMs,
    });
  }),
);

const projectAccountBalanceRoute = HttpRouter.add(
  "POST",
  "/internal/projections/account-balance",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const parsed = yield* decodeJsonRequestBody(
      req,
      AccountBalanceBodySchema,
      "accountId, non-negative paidMsat, promoMicros, and nullable promoNearestExpiryMs are required",
    );
    if (!parsed.ok) return parsed.response;

    const { runMutation } = yield* MutationRunner;
    const balance = yield* runMutation(
      refs.internal.accounts.upsertBalanceInternal,
      {
        accountId: parsed.value.accountId.trim(),
        paidMsat: parsed.value.paidMsat,
        promoMicros: parsed.value.promoMicros,
        promoNearestExpiryMs: parsed.value.promoNearestExpiryMs,
        ...(parsed.value.updatedMs !== undefined
          ? { updatedMs: parsed.value.updatedMs }
          : {}),
      },
    ).pipe(Effect.orDie);

    return HttpServerResponse.jsonUnsafe({
      ok: true,
      balance,
    });
  }),
);

const projectReferralStatsRoute = HttpRouter.add(
  "POST",
  "/internal/projections/referral-stats",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const parsed = yield* decodeJsonRequestBody(
      req,
      ReferralStatsBodySchema,
      "accountId, code, and non-negative pendingCount, activatedCount, earnedMicros, kickbackMicros are required",
    );
    if (!parsed.ok) return parsed.response;

    const vanityHandle =
      typeof parsed.value.vanityHandle === "string" &&
      parsed.value.vanityHandle.trim().length > 0
        ? parsed.value.vanityHandle.trim()
        : undefined;

    const { runMutation } = yield* MutationRunner;
    const referralStats = yield* runMutation(
      refs.internal.accounts.upsertReferralStatsInternal,
      {
        accountId: parsed.value.accountId.trim(),
        code: parsed.value.code.trim(),
        ...(vanityHandle !== undefined ? { vanityHandle } : {}),
        pendingCount: parsed.value.pendingCount,
        activatedCount: parsed.value.activatedCount,
        earnedMicros: parsed.value.earnedMicros,
        kickbackMicros: parsed.value.kickbackMicros,
        ...(parsed.value.updatedMs !== undefined
          ? { updatedMs: parsed.value.updatedMs }
          : {}),
      },
    ).pipe(Effect.orDie);

    return HttpServerResponse.jsonUnsafe({
      ok: true,
      referralStats,
    });
  }),
);

const exportTurnsRoute = HttpRouter.add(
  "GET",
  "/internal/analytics/export-turns",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const params = new URL(req.url, "https://convex-http.openagents.com")
      .searchParams;
    const sinceParsed = parseQueryNumber(params.get("sinceMs"));
    const limitParsed = parseQueryNumber(params.get("limit"));
    if (!sinceParsed.ok || !limitParsed.ok) {
      return HttpServerResponse.jsonUnsafe(
        { error: "sinceMs and limit must be non-negative numbers" },
        { status: 400 },
      );
    }

    const { runQuery } = yield* QueryRunner;
    const result = yield* runQuery(
      refs.internal.analytics.exportCompletedTurnsInternal,
      {
        sinceMs: sinceParsed.value ?? 0,
        ...(limitParsed.value !== undefined ? { limit: limitParsed.value } : {}),
      },
    ).pipe(Effect.orDie);

    return HttpServerResponse.jsonUnsafe({
      ok: true,
      ...result,
    });
  }),
);

const exportDesktopAuditRoute = HttpRouter.add(
  "GET",
  "/internal/analytics/export-desktop-audit",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const params = new URL(req.url, "https://convex-http.openagents.com")
      .searchParams;
    const sinceParsed = parseQueryNumber(params.get("sinceMs"));
    const limitParsed = parseQueryNumber(params.get("limit"));
    if (!sinceParsed.ok || !limitParsed.ok) {
      return HttpServerResponse.jsonUnsafe(
        { error: "sinceMs and limit must be non-negative numbers" },
        { status: 400 },
      );
    }

    const { runQuery } = yield* QueryRunner;
    const result = yield* runQuery(
      refs.internal.analytics.exportDesktopAuditInternal,
      {
        sinceMs: sinceParsed.value ?? 0,
        ...(limitParsed.value !== undefined ? { limit: limitParsed.value } : {}),
      },
    ).pipe(Effect.orDie);

    return HttpServerResponse.jsonUnsafe({
      ok: true,
      ...result,
    });
  }),
);

const analyticsStatsRoute = HttpRouter.add(
  "GET",
  "/internal/analytics/stats",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const { runQuery } = yield* QueryRunner;
    const counts = yield* runQuery(
      refs.internal.analytics.tableCountsInternal,
    ).pipe(Effect.orDie);

    return HttpServerResponse.jsonUnsafe({
      ok: true,
      restore_errors: 0,
      counts,
    });
  }),
);

const authRateLimitMagicStartRoute = HttpRouter.add(
  "POST",
  "/internal/auth-rate-limit/magic-start",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const parsed = yield* decodeJsonRequestBody(
      req,
      AuthRateLimitMagicStartBodySchema,
      "emailHash is required",
    );
    if (!parsed.ok) return parsed.response;

    const limit = floorOptionalNumber(parsed.value.limit);
    const windowMs = floorOptionalNumber(parsed.value.windowMs);
    const nowMs = floorOptionalNumber(parsed.value.nowMs);

    const { runMutation } = yield* MutationRunner;
    const decision = yield* runMutation(
      refs.internal.authRateLimits.checkAndConsumeMagicStart,
      {
        emailHash: parsed.value.emailHash.trim(),
        ...(limit !== undefined ? { limit } : {}),
        ...(windowMs !== undefined ? { windowMs } : {}),
        ...(nowMs !== undefined ? { nowMs } : {}),
      },
    ).pipe(Effect.orDie);

    return HttpServerResponse.jsonUnsafe(decision);
  }),
);

const authRateLimitMagicVerifyCheckRoute = HttpRouter.add(
  "POST",
  "/internal/auth-rate-limit/magic-verify/check",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const parsed = yield* decodeJsonRequestBody(
      req,
      AuthRateLimitMagicVerifyBodySchema,
      "emailHash is required",
    );
    if (!parsed.ok) return parsed.response;

    const shortLimit = floorOptionalNumber(parsed.value.shortLimit);
    const shortWindowMs = floorOptionalNumber(parsed.value.shortWindowMs);
    const hourlyLimit = floorOptionalNumber(parsed.value.hourlyLimit);
    const hourlyWindowMs = floorOptionalNumber(parsed.value.hourlyWindowMs);
    const nowMs = floorOptionalNumber(parsed.value.nowMs);

    const { runQuery } = yield* QueryRunner;
    const decision = yield* runQuery(
      refs.internal.authRateLimits.checkMagicVerifyAllowed,
      {
        emailHash: parsed.value.emailHash.trim(),
        ...(shortLimit !== undefined ? { shortLimit } : {}),
        ...(shortWindowMs !== undefined ? { shortWindowMs } : {}),
        ...(hourlyLimit !== undefined ? { hourlyLimit } : {}),
        ...(hourlyWindowMs !== undefined ? { hourlyWindowMs } : {}),
        ...(nowMs !== undefined ? { nowMs } : {}),
      },
    ).pipe(Effect.orDie);

    return HttpServerResponse.jsonUnsafe(decision);
  }),
);

const authRateLimitMagicVerifyFailRoute = HttpRouter.add(
  "POST",
  "/internal/auth-rate-limit/magic-verify/fail",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const parsed = yield* decodeJsonRequestBody(
      req,
      AuthRateLimitMagicVerifyBodySchema,
      "emailHash is required",
    );
    if (!parsed.ok) return parsed.response;

    const shortLimit = floorOptionalNumber(parsed.value.shortLimit);
    const shortWindowMs = floorOptionalNumber(parsed.value.shortWindowMs);
    const hourlyLimit = floorOptionalNumber(parsed.value.hourlyLimit);
    const hourlyWindowMs = floorOptionalNumber(parsed.value.hourlyWindowMs);
    const nowMs = floorOptionalNumber(parsed.value.nowMs);

    const { runMutation } = yield* MutationRunner;
    const recorded = yield* runMutation(
      refs.internal.authRateLimits.recordMagicVerifyFailure,
      {
        emailHash: parsed.value.emailHash.trim(),
        ...(shortLimit !== undefined ? { shortLimit } : {}),
        ...(shortWindowMs !== undefined ? { shortWindowMs } : {}),
        ...(hourlyLimit !== undefined ? { hourlyLimit } : {}),
        ...(hourlyWindowMs !== undefined ? { hourlyWindowMs } : {}),
        ...(nowMs !== undefined ? { nowMs } : {}),
      },
    ).pipe(Effect.orDie);

    return HttpServerResponse.jsonUnsafe(recorded);
  }),
);

const authRateLimitMagicVerifyResetRoute = HttpRouter.add(
  "POST",
  "/internal/auth-rate-limit/magic-verify/reset",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const parsed = yield* decodeJsonRequestBody(
      req,
      AuthRateLimitMagicResetBodySchema,
      "emailHash is required",
    );
    if (!parsed.ok) return parsed.response;

    const { runMutation } = yield* MutationRunner;
    const cleared = yield* runMutation(
      refs.internal.authRateLimits.resetMagicVerify,
      { emailHash: parsed.value.emailHash.trim() },
    ).pipe(Effect.orDie);

    return HttpServerResponse.jsonUnsafe(cleared);
  }),
);

export default ConfectHttpRouter.make(
  Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/health",
      HttpServerResponse.jsonUnsafe({
        ok: true,
        service: "openagents-convex",
      }),
    ),
    revokeSessionRoute,
    projectAccountBalanceRoute,
    projectReferralStatsRoute,
    exportTurnsRoute,
    exportDesktopAuditRoute,
    analyticsStatsRoute,
    authRateLimitMagicStartRoute,
    authRateLimitMagicVerifyCheckRoute,
    authRateLimitMagicVerifyFailRoute,
    authRateLimitMagicVerifyResetRoute,
    HttpRouter.middleware(flow(HttpMiddleware.cors(), HttpMiddleware.logger), {
      global: true,
    }),
  ),
);
