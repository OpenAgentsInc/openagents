import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { DatabaseReader, DatabaseWriter } from "../_generated/services";

export const MANAGED_PROVIDER_ACCOUNT_ID = "managed_openagents_default";
export const LEGACY_MANAGED_PROVIDER_ACCOUNT_ID = "managed_credits";

export const isManagedProviderAccountId = (
  providerAccountId: string | null | undefined,
): boolean => {
  const trimmed = (providerAccountId ?? "").trim();
  return (
    trimmed.length === 0 ||
    trimmed === MANAGED_PROVIDER_ACCOUNT_ID ||
    trimmed === LEGACY_MANAGED_PROVIDER_ACCOUNT_ID
  );
};

interface ModelMicrosRate {
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
  readonly cachedInputPerMillion: number;
}

const DEFAULT_MODEL_RATE: ModelMicrosRate = {
  inputPerMillion: 2_000_000, // $2.00 / 1M input tokens
  outputPerMillion: 8_000_000, // $8.00 / 1M output tokens
  cachedInputPerMillion: 500_000, // $0.50 / 1M cached input tokens
};

const MODEL_RATES: Readonly<Record<string, ModelMicrosRate>> = {
  "google/gemini-4-neon": {
    inputPerMillion: 2_500_000,
    outputPerMillion: 10_000_000,
    cachedInputPerMillion: 625_000,
  },
  "gemini-4-neon": {
    inputPerMillion: 2_500_000,
    outputPerMillion: 10_000_000,
    cachedInputPerMillion: 625_000,
  },
  "google/gemini-4-carbon": {
    inputPerMillion: 3_000_000,
    outputPerMillion: 12_000_000,
    cachedInputPerMillion: 750_000,
  },
  "google/gemini-4-hydrogen": {
    inputPerMillion: 1_000_000,
    outputPerMillion: 4_000_000,
    cachedInputPerMillion: 250_000,
  },
  "google/gemini-4-argon": {
    inputPerMillion: 1_500_000,
    outputPerMillion: 6_000_000,
    cachedInputPerMillion: 375_000,
  },
  "google/gemini-3.8-flash": {
    inputPerMillion: 500_000,
    outputPerMillion: 2_000_000,
    cachedInputPerMillion: 125_000,
  },
};

export interface CloudTurnUsageSample {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number | undefined;
  readonly reasoning?: number | undefined;
}

export const computeInferenceCostMicros = (input: {
  readonly model?: string | undefined;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number | undefined;
}): number => {
  const safeInput = Math.max(
    0,
    Math.trunc(Number.isFinite(input.inputTokens) ? input.inputTokens : 0),
  );
  const safeOutput = Math.max(
    0,
    Math.trunc(Number.isFinite(input.outputTokens) ? input.outputTokens : 0),
  );
  const safeCached = Math.min(
    safeInput,
    Math.max(
      0,
      Math.trunc(
        Number.isFinite(input.cachedInputTokens ?? 0)
          ? (input.cachedInputTokens ?? 0)
          : 0,
      ),
    ),
  );
  const uncachedInput = Math.max(0, safeInput - safeCached);
  if (safeInput === 0 && safeOutput === 0) return 0;

  const normalizedModel = (input.model ?? "").trim().toLowerCase();
  const rate = MODEL_RATES[normalizedModel] ?? DEFAULT_MODEL_RATE;

  const rawMicros =
    (uncachedInput * rate.inputPerMillion +
      safeCached * rate.cachedInputPerMillion +
      safeOutput * rate.outputPerMillion) /
    1_000_000;

  return Math.max(1, Math.ceil(rawMicros));
};

export const computeCloudTurnCostMicros = (input: {
  readonly model?: string | undefined;
  readonly usageEvents?: ReadonlyArray<CloudTurnUsageSample> | undefined;
  readonly completionText?: string | undefined;
  readonly streamedTextChars?: number | undefined;
  readonly userPromptChars?: number | undefined;
  readonly isCancelled?: boolean | undefined;
}): number => {
  let sumInput = 0;
  let sumOutput = 0;
  let sumCacheRead = 0;
  let sumReasoning = 0;

  for (const u of input.usageEvents ?? []) {
    if (Number.isFinite(u.input) && u.input > 0) sumInput += Math.trunc(u.input);
    if (Number.isFinite(u.output) && u.output > 0) sumOutput += Math.trunc(u.output);
    if (typeof u.cacheRead === "number" && Number.isFinite(u.cacheRead) && u.cacheRead > 0) {
      sumCacheRead += Math.trunc(u.cacheRead);
    }
    if (typeof u.reasoning === "number" && Number.isFinite(u.reasoning) && u.reasoning > 0) {
      sumReasoning += Math.trunc(u.reasoning);
    }
  }

  const reportedOutput = sumOutput + sumReasoning;
  const trimmedCompletion = (input.completionText ?? "").trim();
  const completionChars = Math.max(
    trimmedCompletion.length,
    Math.max(0, Math.trunc(input.streamedTextChars ?? 0)),
  );
  const estimatedOutputFromText =
    completionChars > 0 ? Math.max(1, Math.ceil(completionChars / 4)) : 0;

  // On cancelled turns with zero tokens and zero streamed output, charge $0.
  if (input.isCancelled && sumInput === 0 && reportedOutput === 0 && completionChars === 0) {
    return 0;
  }

  const effectiveOutput = Math.max(reportedOutput, estimatedOutputFromText);
  if (sumInput === 0 && effectiveOutput === 0) {
    return 0;
  }

  const promptTokensEst = Math.ceil(
    Math.max(0, Math.trunc(input.userPromptChars ?? 0)) / 4,
  );
  // If worker stats reported only output_tokens (input === 0), estimate prompt context conservatively.
  const effectiveInput =
    sumInput > 0
      ? sumInput
      : Math.max(128, promptTokensEst + effectiveOutput * 2);

  return computeInferenceCostMicros({
    model: input.model,
    inputTokens: effectiveInput,
    outputTokens: effectiveOutput,
    cachedInputTokens: sumInput > 0 ? sumCacheRead : 0,
  });
};

const isNonExpiringGrant = (expiresAtMs: number): boolean =>
  !Number.isFinite(expiresAtMs) || expiresAtMs <= 0;

const isGrantExpired = (expiresAtMs: number, nowMs: number): boolean =>
  !isNonExpiringGrant(expiresAtMs) && nowMs >= expiresAtMs;

export const syncAccountBalanceFromGrantsInTx = (
  accountId: string,
  nowMs: number,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const grants = yield* reader
      .table("creditGrants")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .collect()
      .pipe(Effect.orDie);

    let activePromo = 0;
    let nearestExpiryMs: number | null = null;
    for (const grant of grants) {
      if (isGrantExpired(grant.expiresAtMs, nowMs)) continue;
      const rem = Math.max(0, Math.trunc(grant.remainingMicros));
      if (rem > 0) {
        activePromo += rem;
        if (
          !isNonExpiringGrant(grant.expiresAtMs) &&
          (nearestExpiryMs === null || grant.expiresAtMs < nearestExpiryMs)
        ) {
          nearestExpiryMs = grant.expiresAtMs;
        }
      }
    }
    if (nearestExpiryMs === null) {
      const expiringGrant = grants.find((g) => !isNonExpiringGrant(g.expiresAtMs));
      if (expiringGrant) {
        nearestExpiryMs = expiringGrant.expiresAtMs;
      }
    }

    const existing = yield* reader
      .table("accountBalances")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existing)) {
      yield* writer
        .table("accountBalances")
        .patch(existing.value._id, {
          promoMicros: activePromo,
          promoNearestExpiryMs: nearestExpiryMs,
          updatedMs: Math.max(nowMs, existing.value.updatedMs + 1),
        })
        .pipe(Effect.orDie);
    } else {
      yield* writer
        .table("accountBalances")
        .insert({
          accountId,
          paidMsat: 0,
          promoMicros: activePromo,
          promoNearestExpiryMs: nearestExpiryMs,
          updatedMs: nowMs,
        })
        .pipe(Effect.orDie);
    }

    return { activePromo, nearestExpiryMs };
  });

export const deductAccountCreditsInTx = (
  accountId: string,
  amountMicros: number,
  nowMs: number,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const requested = Math.max(
      0,
      Math.trunc(Number.isFinite(amountMicros) ? amountMicros : 0),
    );

    const grants = yield* reader
      .table("creditGrants")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .collect()
      .pipe(Effect.orDie);

    // Spend soonest-expiring active grants first; non-expiring trial grants spend last.
    const activeGrants = grants
      .filter((g) => !isGrantExpired(g.expiresAtMs, nowMs) && g.remainingMicros > 0)
      .sort((a, b) => {
        const aNonExp = isNonExpiringGrant(a.expiresAtMs);
        const bNonExp = isNonExpiringGrant(b.expiresAtMs);
        if (aNonExp !== bNonExp) return aNonExp ? 1 : -1;
        return a.expiresAtMs - b.expiresAtMs;
      });

    let toDeduct = requested;
    let deducted = 0;

    for (const grant of activeGrants) {
      if (toDeduct <= 0) break;
      const available = Math.max(0, Math.trunc(grant.remainingMicros));
      const take = Math.min(available, toDeduct);
      if (take > 0) {
        yield* writer
          .table("creditGrants")
          .patch(grant._id, {
            remainingMicros: available - take,
            updatedMs: nowMs,
          })
          .pipe(Effect.orDie);
        toDeduct -= take;
        deducted += take;
      }
    }

    if (grants.length > 0) {
      const synced = yield* syncAccountBalanceFromGrantsInTx(accountId, nowMs);
      return {
        ok: true,
        deductedMicros: deducted,
        balanceUsdMicros: synced.activePromo,
        nearestExpiryMs: synced.nearestExpiryMs,
      };
    }

    // Legacy fallback: deduct directly from accountBalances if no grant rows exist.
    const existing = yield* reader
      .table("accountBalances")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(existing)) {
      return {
        ok: true,
        deductedMicros: 0,
        balanceUsdMicros: 0,
        nearestExpiryMs: null,
      };
    }

    const expiry = existing.value.promoNearestExpiryMs;
    const expired = expiry !== null && nowMs >= expiry;
    const currentPromo = expired
      ? 0
      : Math.max(0, Math.trunc(existing.value.promoMicros));
    const take = Math.min(currentPromo, requested);
    const nextPromo = Math.max(0, currentPromo - take);

    yield* writer
      .table("accountBalances")
      .patch(existing.value._id, {
        promoMicros: nextPromo,
        updatedMs: Math.max(nowMs, existing.value.updatedMs + 1),
      })
      .pipe(Effect.orDie);

    return {
      ok: true,
      deductedMicros: take,
      balanceUsdMicros: nextPromo,
      nearestExpiryMs: expiry,
    };
  });

export interface TurnEventBillingLike {
  readonly kind: string;
  readonly text: string;
  readonly failed?: boolean | undefined;
  readonly usage: CloudTurnUsageSample | null;
}

/**
 * Computes and deducts managed USD credits once per completed/cancelled cloud or sandbox turn.
 * Local compute turns are skipped here because Desktop managed Neon inference meters via
 * `POST /api/v1/inference`. BYO provider turns are skipped via `isManagedProviderAccountId`.
 */
export const deductManagedCloudTurnCreditsInTx = (input: {
  readonly accountId: string;
  readonly compute: string;
  readonly providerAccountId?: string | null | undefined;
  readonly model?: string | undefined;
  readonly turnAlreadyTerminal: boolean;
  readonly priorTurnEvents: ReadonlyArray<TurnEventBillingLike>;
  readonly currentEvents: ReadonlyArray<TurnEventBillingLike>;
  readonly userPromptChars?: number | undefined;
  readonly nowMs: number;
}) =>
  Effect.gen(function* () {
    if (input.compute !== "sandbox" && input.compute !== "cloud") {
      return 0;
    }
    if (!isManagedProviderAccountId(input.providerAccountId)) {
      return 0;
    }
    if (input.turnAlreadyTerminal) {
      return 0;
    }

    const terminalCurrent = input.currentEvents.find(
      (ev) =>
        (ev.kind === "completed" && ev.failed !== true) ||
        ev.kind === "cancelled",
    );
    if (!terminalCurrent) {
      return 0;
    }

    const priorHadTerminal = input.priorTurnEvents.some(
      (ev) =>
        (ev.kind === "completed" && ev.failed !== true) ||
        ev.kind === "cancelled",
    );
    if (priorHadTerminal) {
      return 0;
    }

    const allEvents = [...input.priorTurnEvents, ...input.currentEvents];
    const usageEvents: Array<CloudTurnUsageSample> = [];
    let streamedTextChars = 0;
    let completionText = "";
    let userPromptChars = Math.max(0, Math.trunc(input.userPromptChars ?? 0));

    for (const ev of allEvents) {
      if (ev.usage) {
        usageEvents.push(ev.usage);
      }
      if (ev.kind === "user_message" && ev.text.length > 0) {
        userPromptChars = Math.max(userPromptChars, ev.text.length);
      } else if (ev.kind === "text_delta" || ev.kind === "thinking_delta") {
        streamedTextChars += ev.text.length;
      } else if (ev.kind === "completed" && ev.text.length > completionText.length) {
        completionText = ev.text;
      }
    }

    const costMicros = computeCloudTurnCostMicros({
      model: input.model || "google/gemini-4-neon",
      usageEvents,
      completionText,
      streamedTextChars,
      userPromptChars,
      isCancelled: terminalCurrent.kind === "cancelled",
    });

    if (costMicros <= 0) {
      return 0;
    }

    const res = yield* deductAccountCreditsInTx(
      input.accountId,
      costMicros,
      input.nowMs,
    );
    return res.deductedMicros;
  });
