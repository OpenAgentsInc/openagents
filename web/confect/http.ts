import { HttpRouter as ConfectHttpRouter } from "@confect/server";
import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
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

const isNonNegativeFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const parseQueryNumber = (
  raw: string | null,
): { readonly ok: true; readonly value: number | undefined } | { readonly ok: false } => {
  if (raw === null || raw.trim().length === 0) {
    return { ok: true, value: undefined };
  }
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { ok: false };
  }
  return { ok: true, value: Math.floor(parsed) };
};

const revokeSessionRoute = HttpRouter.add(
  "POST",
  "/internal/revoke-session",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const bodyResult = yield* req.json.pipe(Effect.result);
    if (
      bodyResult._tag === "Failure" ||
      typeof bodyResult.success !== "object" ||
      bodyResult.success === null
    ) {
      return HttpServerResponse.jsonUnsafe(
        { error: "invalid_json" },
        { status: 400 },
      );
    }
    const body = bodyResult.success as Record<string, unknown>;
    const accountId =
      typeof body["accountId"] === "string" ? body["accountId"].trim() : "";
    const sid = typeof body["sid"] === "string" ? body["sid"].trim() : "";
    const reason =
      typeof body["reason"] === "string" && body["reason"].trim().length > 0
        ? body["reason"].trim()
        : undefined;

    if (accountId.length === 0 || sid.length === 0) {
      return HttpServerResponse.jsonUnsafe(
        { error: "accountId and sid are required" },
        { status: 400 },
      );
    }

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

    const bodyResult = yield* req.json.pipe(Effect.result);
    if (
      bodyResult._tag === "Failure" ||
      typeof bodyResult.success !== "object" ||
      bodyResult.success === null
    ) {
      return HttpServerResponse.jsonUnsafe(
        { error: "invalid_json" },
        { status: 400 },
      );
    }
    const body = bodyResult.success as Record<string, unknown>;
    const accountId =
      typeof body["accountId"] === "string" ? body["accountId"].trim() : "";
    const paidMsat = body["paidMsat"];
    const promoMicros = body["promoMicros"];
    const promoNearestExpiryMs = body["promoNearestExpiryMs"];
    const updatedMs = body["updatedMs"];

    if (
      accountId.length === 0 ||
      !isNonNegativeFiniteNumber(paidMsat) ||
      !isNonNegativeFiniteNumber(promoMicros) ||
      (promoNearestExpiryMs !== null &&
        !isNonNegativeFiniteNumber(promoNearestExpiryMs)) ||
      (updatedMs !== undefined && !isNonNegativeFiniteNumber(updatedMs))
    ) {
      return HttpServerResponse.jsonUnsafe(
        {
          error:
            "accountId, non-negative paidMsat, promoMicros, and nullable promoNearestExpiryMs are required",
        },
        { status: 400 },
      );
    }

    const { runMutation } = yield* MutationRunner;
    const balance = yield* runMutation(
      refs.internal.accounts.upsertBalanceInternal,
      {
        accountId,
        paidMsat,
        promoMicros,
        promoNearestExpiryMs,
        ...(updatedMs !== undefined ? { updatedMs } : {}),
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

    const bodyResult = yield* req.json.pipe(Effect.result);
    if (
      bodyResult._tag === "Failure" ||
      typeof bodyResult.success !== "object" ||
      bodyResult.success === null
    ) {
      return HttpServerResponse.jsonUnsafe(
        { error: "invalid_json" },
        { status: 400 },
      );
    }
    const body = bodyResult.success as Record<string, unknown>;
    const accountId =
      typeof body["accountId"] === "string" ? body["accountId"].trim() : "";
    const code = typeof body["code"] === "string" ? body["code"].trim() : "";
    const rawVanity = body["vanityHandle"];
    const pendingCount = body["pendingCount"];
    const activatedCount = body["activatedCount"];
    const earnedMicros = body["earnedMicros"];
    const kickbackMicros = body["kickbackMicros"];
    const updatedMs = body["updatedMs"];

    if (
      rawVanity !== undefined &&
      rawVanity !== null &&
      typeof rawVanity !== "string"
    ) {
      return HttpServerResponse.jsonUnsafe(
        { error: "vanityHandle must be a string when provided" },
        { status: 400 },
      );
    }
    const vanityHandle =
      typeof rawVanity === "string" && rawVanity.trim().length > 0
        ? rawVanity.trim()
        : undefined;

    if (
      accountId.length === 0 ||
      code.length === 0 ||
      !isNonNegativeFiniteNumber(pendingCount) ||
      !isNonNegativeFiniteNumber(activatedCount) ||
      !isNonNegativeFiniteNumber(earnedMicros) ||
      !isNonNegativeFiniteNumber(kickbackMicros) ||
      (updatedMs !== undefined && !isNonNegativeFiniteNumber(updatedMs))
    ) {
      return HttpServerResponse.jsonUnsafe(
        {
          error:
            "accountId, code, and non-negative pendingCount, activatedCount, earnedMicros, kickbackMicros are required",
        },
        { status: 400 },
      );
    }

    const { runMutation } = yield* MutationRunner;
    const referralStats = yield* runMutation(
      refs.internal.accounts.upsertReferralStatsInternal,
      {
        accountId,
        code,
        ...(vanityHandle !== undefined ? { vanityHandle } : {}),
        pendingCount,
        activatedCount,
        earnedMicros,
        kickbackMicros,
        ...(updatedMs !== undefined ? { updatedMs } : {}),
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

const readOptionalPositiveNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;

const authRateLimitMagicStartRoute = HttpRouter.add(
  "POST",
  "/internal/auth-rate-limit/magic-start",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const authErr = verifyInternalSecret(req.headers);
    if (authErr !== null) return authErr;

    const bodyResult = yield* req.json.pipe(Effect.result);
    if (
      bodyResult._tag === "Failure" ||
      typeof bodyResult.success !== "object" ||
      bodyResult.success === null
    ) {
      return HttpServerResponse.jsonUnsafe(
        { error: "invalid_json" },
        { status: 400 },
      );
    }
    const body = bodyResult.success as Record<string, unknown>;
    const emailHash =
      typeof body["emailHash"] === "string" ? body["emailHash"].trim() : "";
    if (emailHash.length === 0) {
      return HttpServerResponse.jsonUnsafe(
        { error: "emailHash is required" },
        { status: 400 },
      );
    }
    const limit = readOptionalPositiveNumber(body["limit"]);
    const windowMs = readOptionalPositiveNumber(body["windowMs"]);
    const nowMs = readOptionalPositiveNumber(body["nowMs"]);

    const { runMutation } = yield* MutationRunner;
    const decision = yield* runMutation(
      refs.internal.authRateLimits.checkAndConsumeMagicStart,
      {
        emailHash,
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

    const bodyResult = yield* req.json.pipe(Effect.result);
    if (
      bodyResult._tag === "Failure" ||
      typeof bodyResult.success !== "object" ||
      bodyResult.success === null
    ) {
      return HttpServerResponse.jsonUnsafe(
        { error: "invalid_json" },
        { status: 400 },
      );
    }
    const body = bodyResult.success as Record<string, unknown>;
    const emailHash =
      typeof body["emailHash"] === "string" ? body["emailHash"].trim() : "";
    if (emailHash.length === 0) {
      return HttpServerResponse.jsonUnsafe(
        { error: "emailHash is required" },
        { status: 400 },
      );
    }
    const shortLimit = readOptionalPositiveNumber(body["shortLimit"]);
    const shortWindowMs = readOptionalPositiveNumber(body["shortWindowMs"]);
    const hourlyLimit = readOptionalPositiveNumber(body["hourlyLimit"]);
    const hourlyWindowMs = readOptionalPositiveNumber(body["hourlyWindowMs"]);
    const nowMs = readOptionalPositiveNumber(body["nowMs"]);

    const { runQuery } = yield* QueryRunner;
    const decision = yield* runQuery(
      refs.internal.authRateLimits.checkMagicVerifyAllowed,
      {
        emailHash,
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

    const bodyResult = yield* req.json.pipe(Effect.result);
    if (
      bodyResult._tag === "Failure" ||
      typeof bodyResult.success !== "object" ||
      bodyResult.success === null
    ) {
      return HttpServerResponse.jsonUnsafe(
        { error: "invalid_json" },
        { status: 400 },
      );
    }
    const body = bodyResult.success as Record<string, unknown>;
    const emailHash =
      typeof body["emailHash"] === "string" ? body["emailHash"].trim() : "";
    if (emailHash.length === 0) {
      return HttpServerResponse.jsonUnsafe(
        { error: "emailHash is required" },
        { status: 400 },
      );
    }
    const shortLimit = readOptionalPositiveNumber(body["shortLimit"]);
    const shortWindowMs = readOptionalPositiveNumber(body["shortWindowMs"]);
    const hourlyLimit = readOptionalPositiveNumber(body["hourlyLimit"]);
    const hourlyWindowMs = readOptionalPositiveNumber(body["hourlyWindowMs"]);
    const nowMs = readOptionalPositiveNumber(body["nowMs"]);

    const { runMutation } = yield* MutationRunner;
    const recorded = yield* runMutation(
      refs.internal.authRateLimits.recordMagicVerifyFailure,
      {
        emailHash,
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

    const bodyResult = yield* req.json.pipe(Effect.result);
    if (
      bodyResult._tag === "Failure" ||
      typeof bodyResult.success !== "object" ||
      bodyResult.success === null
    ) {
      return HttpServerResponse.jsonUnsafe(
        { error: "invalid_json" },
        { status: 400 },
      );
    }
    const body = bodyResult.success as Record<string, unknown>;
    const emailHash =
      typeof body["emailHash"] === "string" ? body["emailHash"].trim() : "";
    if (emailHash.length === 0) {
      return HttpServerResponse.jsonUnsafe(
        { error: "emailHash is required" },
        { status: 400 },
      );
    }

    const { runMutation } = yield* MutationRunner;
    const cleared = yield* runMutation(
      refs.internal.authRateLimits.resetMagicVerify,
      { emailHash },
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
