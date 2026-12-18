import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { DatabaseReader, DatabaseWriter } from "../_generated/services";

export const MANAGED_PROVIDER_ACCOUNT_ID = "managed_openagents_default";
export const LEGACY_MANAGED_PROVIDER_ACCOUNT_ID = "managed_credits";
export const TEAM_CREDIT_ACCOUNT_PREFIX = "team:";
export const AGENT_GITHUB_GRANT_TYPE = "agent_github_onboarding_5" as const;

export const teamCreditAccountId = (teamId: string): string =>
  `${TEAM_CREDIT_ACCOUNT_PREFIX}${teamId.trim()}`;

export const isTeamCreditAccountId = (accountId: string | null | undefined): boolean => {
  const clean = (accountId ?? "").trim();
  return (
    clean.startsWith(TEAM_CREDIT_ACCOUNT_PREFIX) &&
    clean.length > TEAM_CREDIT_ACCOUNT_PREFIX.length
  );
};

export const parseTeamCreditAccountId = (
  accountId: string | null | undefined,
): string | null => {
  const clean = (accountId ?? "").trim();
  if (!isTeamCreditAccountId(clean)) return null;
  const teamId = clean.slice(TEAM_CREDIT_ACCOUNT_PREFIX.length).trim();
  return teamId.length > 0 ? teamId : null;
};

export const resolveBillingAccountId = (
  accountId: string,
  teamId?: string | null | undefined,
): string => {
  const cleanTeam = (teamId ?? "").trim();
  return cleanTeam.length > 0 ? teamCreditAccountId(cleanTeam) : accountId.trim();
};

export const resolveConversationBillingTeamIdInTx = (conv: {
  readonly teamId?: string | undefined;
  readonly projectId?: string | undefined;
}): Effect.Effect<string | undefined, never, DatabaseReader> =>
  Effect.sync(() => {
    const directTeam = (conv.teamId ?? "").trim();
    return directTeam.length > 0 ? directTeam : undefined;
  });

/**
 * Standard reference BTC/USD rate ($100,000/BTC) used to project USD-micro
 * billing amounts onto the integer `costMsat` field of `openagents.chat.event.v2`
 * (at $100,000/BTC, 1 USD micro === 1 msat).
 */
export const DEFAULT_USD_PER_BTC_FOR_EVENT_COST = 100_000;

export const usdMicrosToCostMsat = (
  usdMicros: number,
  usdPerBtc: number = DEFAULT_USD_PER_BTC_FOR_EVENT_COST,
): number => {
  const safeMicros = Math.max(
    0,
    Math.trunc(Number.isFinite(usdMicros) ? usdMicros : 0),
  );
  if (safeMicros === 0) return 0;
  const safeRate =
    Number.isFinite(usdPerBtc) && usdPerBtc > 0
      ? usdPerBtc
      : DEFAULT_USD_PER_BTC_FOR_EVENT_COST;
  return Math.max(1, Math.round((safeMicros * 100_000) / safeRate));
};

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
  // Gemini 4 Neon: 10% below OpenRouter's lowest tier ($1.50/$7.50/$0.075 Flex; 55% below $3/$15 Standard)
  "google/gemini-4-neon": {
    inputPerMillion: 1_350_000,
    outputPerMillion: 6_750_000,
    cachedInputPerMillion: 67_500,
  },
  "gemini-4-neon": {
    inputPerMillion: 1_350_000,
    outputPerMillion: 6_750_000,
    cachedInputPerMillion: 67_500,
  },
  "google/gemini-4-carbon": {
    inputPerMillion: 3_000_000,
    outputPerMillion: 12_000_000,
    cachedInputPerMillion: 750_000,
  },
  "google/gemini-4-helium": {
    inputPerMillion: 500_000,
    outputPerMillion: 2_000_000,
    cachedInputPerMillion: 125_000,
  },
  "gemini-4-helium": {
    inputPerMillion: 500_000,
    outputPerMillion: 2_000_000,
    cachedInputPerMillion: 125_000,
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
  // Confidential PQ4A (TEE): slightly above non-TEE pq4a, still below Chutes ($0.029/$0.175) & all major OpenRouter providers
  "openagents/pq4a-confidential": {
    inputPerMillion: 27_000,
    outputPerMillion: 162_000,
    cachedInputPerMillion: 1_350,
  },
  "pq4a-confidential": {
    inputPerMillion: 27_000,
    outputPerMillion: 162_000,
    cachedInputPerMillion: 1_350,
  },
  "confidential/pq4a": {
    inputPerMillion: 27_000,
    outputPerMillion: 162_000,
    cachedInputPerMillion: 1_350,
  },
  "confidential/psionic-qwen4": {
    inputPerMillion: 27_000,
    outputPerMillion: 162_000,
    cachedInputPerMillion: 1_350,
  },
  // PQ4A (non-TEE): 10% below OpenRouter's lowest provider (Darkbloom $0.024/$0.144/$0.0012)
  "openagents/pq4a": {
    inputPerMillion: 21_600,
    outputPerMillion: 129_600,
    cachedInputPerMillion: 1_080,
  },
  pq4a: {
    inputPerMillion: 21_600,
    outputPerMillion: 129_600,
    cachedInputPerMillion: 1_080,
  },
  "psionic-qwen4": {
    inputPerMillion: 21_600,
    outputPerMillion: 129_600,
    cachedInputPerMillion: 1_080,
  },
  // Inkling 2 Mini: free for launch
  "inkling-2-mini-64k": {
    inputPerMillion: 0,
    outputPerMillion: 0,
    cachedInputPerMillion: 0,
  },
  "inkling-2-mini-1m": {
    inputPerMillion: 0,
    outputPerMillion: 0,
    cachedInputPerMillion: 0,
  },
  "inkling-2-mini-base": {
    inputPerMillion: 0,
    outputPerMillion: 0,
    cachedInputPerMillion: 0,
  },
  "inkling-2-mini": {
    inputPerMillion: 0,
    outputPerMillion: 0,
    cachedInputPerMillion: 0,
  },
  "openagents/psionic-deepseek-v41-1214-confidential": {
    inputPerMillion: 95_000,
    outputPerMillion: 380_000,
    cachedInputPerMillion: 1_900,
  },
  "psionic-deepseek-v41-1214-confidential": {
    inputPerMillion: 95_000,
    outputPerMillion: 380_000,
    cachedInputPerMillion: 1_900,
  },
  "confidential/psionic-deepseek-v41-1214": {
    inputPerMillion: 95_000,
    outputPerMillion: 380_000,
    cachedInputPerMillion: 1_900,
  },
  "openagents/psionic-deepseek-v41-1214-maya-confidential": {
    inputPerMillion: 92_000,
    outputPerMillion: 368_000,
    cachedInputPerMillion: 1_840,
  },
  "psionic-deepseek-v41-1214-maya-confidential": {
    inputPerMillion: 92_000,
    outputPerMillion: 368_000,
    cachedInputPerMillion: 1_840,
  },
  "confidential/psionic-deepseek-v41-1214-maya": {
    inputPerMillion: 92_000,
    outputPerMillion: 368_000,
    cachedInputPerMillion: 1_840,
  },
  "openagents/psionic-deepseek-v41-1214": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800,
  },
  "psionic-deepseek-v41-1214": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800,
  },
  "openagents/psionic-deepseek-v41": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800,
  },
  "psionic-deepseek-v41": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800,
  },
  "deepseek-v4.1-flash-1214": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800,
  },
  "openagents/psionic-deepseek-v41-1214-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800,
  },
  "psionic-deepseek-v41-1214-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800,
  },
  "openagents/psionic-deepseek-v41-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800,
  },
  "psionic-deepseek-v41-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800,
  },
  "deepseek-v4.1-flash-1214-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800,
  },
  "benthecarman/deepseek-v4.1-flash-1214-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800,
  },
};

export interface CloudTurnUsageSample {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number | undefined;
  readonly reasoning?: number | undefined;
}

export interface CloudTurnCostBreakdown {
  readonly costMicros: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly reasoningTokens: number;
  readonly hadUsageEvents: boolean;
}

/**
 * Computes inference cost in integer USD micros from provider token usage.
 * Uses integer floor so `charge <= price * provider tokens` holds strictly
 * for every single step and across any multi-step sum.
 */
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
  if (normalizedModel.includes("inkling")) return 0;
  const rate =
    MODEL_RATES[normalizedModel] ??
    (normalizedModel.startsWith("openagents/")
      ? MODEL_RATES[normalizedModel.slice("openagents/".length)]
      : MODEL_RATES[`openagents/${normalizedModel}`]) ??
    DEFAULT_MODEL_RATE;

  const rawMicros =
    (uncachedInput * rate.inputPerMillion +
      safeCached * rate.cachedInputPerMillion +
      safeOutput * rate.outputPerMillion) /
    1_000_000;

  return Math.max(0, Math.floor(rawMicros));
};

export const computeCloudTurnCostBreakdown = (input: {
  readonly model?: string | undefined;
  readonly usageEvents?: ReadonlyArray<CloudTurnUsageSample> | undefined;
  readonly completionText?: string | undefined;
  readonly streamedTextChars?: number | undefined;
  readonly userPromptChars?: number | undefined;
  readonly isCancelled?: boolean | undefined;
}): CloudTurnCostBreakdown => {
  let sumInput = 0;
  let sumOutput = 0;
  let sumCacheRead = 0;
  let sumReasoning = 0;
  let stepCostSum = 0;
  let hadUsageEvents = false;

  for (const u of input.usageEvents ?? []) {
    const inp = Number.isFinite(u.input) && u.input > 0 ? Math.trunc(u.input) : 0;
    const out = Number.isFinite(u.output) && u.output > 0 ? Math.trunc(u.output) : 0;
    const cached =
      typeof u.cacheRead === "number" && Number.isFinite(u.cacheRead) && u.cacheRead > 0
        ? Math.min(inp, Math.trunc(u.cacheRead))
        : 0;
    const reasoning =
      typeof u.reasoning === "number" && Number.isFinite(u.reasoning) && u.reasoning > 0
        ? Math.trunc(u.reasoning)
        : 0;
    if (inp > 0 || out > 0 || reasoning > 0) {
      hadUsageEvents = true;
      sumInput += inp;
      sumOutput += out;
      sumCacheRead += cached;
      sumReasoning += reasoning;
      stepCostSum += computeInferenceCostMicros({
        model: input.model,
        inputTokens: inp,
        outputTokens: out + reasoning,
        cachedInputTokens: cached,
      });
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

  // When real provider usage events with input tokens were recorded, use their
  // exact per-step sum so `Σ usage_i.cost == Δcredit <= price * provider tokens`.
  if (hadUsageEvents && sumInput > 0) {
    return {
      costMicros: stepCostSum,
      inputTokens: sumInput,
      outputTokens: sumOutput,
      cachedTokens: sumCacheRead,
      reasoningTokens: sumReasoning,
      hadUsageEvents: true,
    };
  }

  // On cancelled turns with zero tokens and zero streamed output, charge $0.
  if (input.isCancelled && sumInput === 0 && reportedOutput === 0 && completionChars === 0) {
    return {
      costMicros: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0,
      hadUsageEvents,
    };
  }

  const effectiveOutput = hadUsageEvents
    ? reportedOutput
    : Math.max(reportedOutput, estimatedOutputFromText);
  if (sumInput === 0 && effectiveOutput === 0) {
    return {
      costMicros: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0,
      hadUsageEvents,
    };
  }

  const promptTokensEst = Math.ceil(
    Math.max(0, Math.trunc(input.userPromptChars ?? 0)) / 4,
  );
  // If worker stats reported only output_tokens (input === 0) or stream was cancelled
  // before a final usage frame arrived, estimate prompt context conservatively.
  const effectiveInput =
    sumInput > 0
      ? sumInput
      : Math.max(128, promptTokensEst + effectiveOutput * 2);

  const costMicros = computeInferenceCostMicros({
    model: input.model,
    inputTokens: effectiveInput,
    outputTokens: effectiveOutput,
    cachedInputTokens: sumInput > 0 ? sumCacheRead : 0,
  });

  return {
    costMicros,
    inputTokens: effectiveInput,
    outputTokens: hadUsageEvents ? sumOutput : effectiveOutput,
    cachedTokens: sumInput > 0 ? sumCacheRead : 0,
    reasoningTokens: sumReasoning,
    hadUsageEvents,
  };
};

export const computeCloudTurnCostMicros = (input: {
  readonly model?: string | undefined;
  readonly usageEvents?: ReadonlyArray<CloudTurnUsageSample> | undefined;
  readonly completionText?: string | undefined;
  readonly streamedTextChars?: number | undefined;
  readonly userPromptChars?: number | undefined;
  readonly isCancelled?: boolean | undefined;
}): number => computeCloudTurnCostBreakdown(input).costMicros;

export interface CreditLedgerRecordInput {
  readonly entryId?: string | undefined;
  readonly accountId: string;
  readonly teamId?: string | undefined;
  readonly actorAccountId?: string | undefined;
  readonly kind: "grant" | "debit";
  readonly amountMicros: number;
  readonly balanceAfterMicros: number;
  readonly reason: string;
  readonly model?: string | undefined;
  readonly conversationId?: string | undefined;
  readonly turnId?: string | undefined;
  readonly grantId?: string | undefined;
  readonly stopReason?: string | undefined;
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly cachedTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
  readonly createdAtMs: number;
}

export const recordCreditLedgerEntryInTx = (input: CreditLedgerRecordInput) =>
  Effect.gen(function* () {
    const writer = yield* DatabaseWriter;
    const magnitude = Math.max(
      0,
      Math.trunc(Number.isFinite(input.amountMicros) ? input.amountMicros : 0),
    );
    if (magnitude <= 0) return null;
    const deltaMicros = input.kind === "grant" ? magnitude : -magnitude;
    const balanceAfterMicros = Math.max(
      0,
      Math.trunc(
        Number.isFinite(input.balanceAfterMicros) ? input.balanceAfterMicros : 0,
      ),
    );
    const refPart =
      (input.turnId && input.turnId.trim()) ||
      (input.grantId && input.grantId.trim()) ||
      input.reason.trim() ||
      "entry";
    const entryId =
      input.entryId && input.entryId.trim().length > 0
        ? input.entryId.trim()
        : `${input.kind}:${input.accountId}:${refPart}:${input.createdAtMs}:${magnitude}`;

    const cleanInt = (v: number | undefined): number | undefined =>
      typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : undefined;
    const inp = cleanInt(input.inputTokens);
    const out = cleanInt(input.outputTokens);
    const cached = cleanInt(input.cachedTokens);
    const reasoning = cleanInt(input.reasoningTokens);

    const cleanTeamId =
      (input.teamId && input.teamId.trim().length > 0 ? input.teamId.trim() : undefined) ??
      parseTeamCreditAccountId(input.accountId) ??
      undefined;
    const cleanActorId =
      input.actorAccountId && input.actorAccountId.trim().length > 0
        ? input.actorAccountId.trim()
        : undefined;

    return yield* writer
      .table("creditLedger")
      .insert({
        entryId,
        accountId: input.accountId,
        ...(cleanTeamId !== undefined ? { teamId: cleanTeamId } : {}),
        ...(cleanActorId !== undefined ? { actorAccountId: cleanActorId } : {}),
        kind: input.kind,
        deltaMicros,
        amountMicros: magnitude,
        balanceAfterMicros,
        reason: input.reason,
        ...(input.model && input.model.trim().length > 0 ? { model: input.model.trim() } : {}),
        ...(input.conversationId && input.conversationId.trim().length > 0
          ? { conversationId: input.conversationId.trim() }
          : {}),
        ...(input.turnId && input.turnId.trim().length > 0 ? { turnId: input.turnId.trim() } : {}),
        ...(input.grantId && input.grantId.trim().length > 0
          ? { grantId: input.grantId.trim() }
          : {}),
        ...(input.stopReason && input.stopReason.trim().length > 0
          ? { stopReason: input.stopReason.trim() }
          : {}),
        ...(inp !== undefined ? { inputTokens: inp } : {}),
        ...(out !== undefined ? { outputTokens: out } : {}),
        ...(cached !== undefined ? { cachedTokens: cached } : {}),
        ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
        createdAtMs: input.createdAtMs,
      })
      .pipe(Effect.orDie);
  });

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
      // Strictly exclude model-scoped grants (e.g. Helium Credits) from general USD balance.
      if (isModelScopedGrant(grant)) continue;
      if (nowMs >= grant.expiresAtMs) continue;
      const rem = Math.max(0, Math.trunc(grant.remainingMicros));
      if (rem > 0) {
        activePromo += rem;
        if (nearestExpiryMs === null || grant.expiresAtMs < nearestExpiryMs) {
          nearestExpiryMs = grant.expiresAtMs;
        }
      }
    }
    if (nearestExpiryMs === null) {
      const firstGeneral = grants.find((g) => !isModelScopedGrant(g));
      if (firstGeneral !== undefined) {
        nearestExpiryMs = firstGeneral.expiresAtMs;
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

export const STARTER_GRANT_TYPE = "github_starter_100";
export const LEGACY_STARTER_GRANT_TYPE = "github_starter_50";
export const HELIUM_CREDITS_DOLLARS = 50;
export const HELIUM_CREDITS_MICROS = HELIUM_CREDITS_DOLLARS * 1_000_000;
export const HELIUM_CREDITS_EXPIRY_DAYS = 3;
export const HELIUM_CREDITS_EXPIRY_MS = HELIUM_CREDITS_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
export const HELIUM_CREDITS_GITHUB_MIN_AGE_DAYS = 30;
export const HELIUM_CREDITS_GITHUB_MIN_AGE_MS =
  HELIUM_CREDITS_GITHUB_MIN_AGE_DAYS * 24 * 60 * 60 * 1000;
export const HELIUM_CREDITS_GRANT_TYPE = "helium_credits_50";
export const HELIUM_CREDITS_ADMIN_GRANT_TYPE = "helium_credits_admin";
export const HELIUM_CREDITS_CANONICAL_MODEL = "google/gemini-4-helium";
export const HELIUM_CREDITS_ALLOWED_MODELS: ReadonlyArray<string> = [
  HELIUM_CREDITS_CANONICAL_MODEL,
];

export const isStarterGrantType = (grantType: string): boolean =>
  grantType === STARTER_GRANT_TYPE || grantType === LEGACY_STARTER_GRANT_TYPE;

export const isHeliumGrantType = (grantType: string | null | undefined): boolean =>
  grantType === HELIUM_CREDITS_GRANT_TYPE || grantType === HELIUM_CREDITS_ADMIN_GRANT_TYPE;

export const normalizeCanonicalCreditModel = (model: string | null | undefined): string => {
  const lower = (model ?? "").trim().toLowerCase();
  if (lower.length === 0) return "";
  const stripped = lower.startsWith("openagents/google/")
    ? lower.slice("openagents/".length)
    : lower;
  if (
    stripped === "helium" ||
    stripped === "gemini-4-helium" ||
    stripped === "gemini-helium" ||
    stripped === "openagents/helium" ||
    stripped === "google/gemini-4-helium"
  ) {
    return HELIUM_CREDITS_CANONICAL_MODEL;
  }
  if (stripped === "neon" || stripped === "gemini-4-neon" || stripped === "openagents/neon") {
    return "google/gemini-4-neon";
  }
  if (stripped === "carbon" || stripped === "gemini-4-carbon" || stripped === "openagents/carbon") {
    return "google/gemini-4-carbon";
  }
  if (
    stripped === "hydrogen" ||
    stripped === "gemini-4-hydrogen" ||
    stripped === "openagents/hydrogen"
  ) {
    return "google/gemini-4-hydrogen";
  }
  return stripped;
};

export const resolveGrantAllowedModels = (grant: {
  readonly grantType?: string | null | undefined;
  readonly allowedModels?: ReadonlyArray<string> | undefined;
}): ReadonlyArray<string> => {
  const explicit = (grant.allowedModels ?? [])
    .map((m) => normalizeCanonicalCreditModel(m))
    .filter((m) => m.length > 0);
  if (explicit.length > 0) return explicit;
  if (isHeliumGrantType(grant.grantType)) {
    return HELIUM_CREDITS_ALLOWED_MODELS;
  }
  return [];
};

export const isModelScopedGrant = (grant: {
  readonly grantType?: string | null | undefined;
  readonly allowedModels?: ReadonlyArray<string> | undefined;
}): boolean => resolveGrantAllowedModels(grant).length > 0;

export const isGrantEligibleForModel = (
  grant: {
    readonly grantType?: string | null | undefined;
    readonly allowedModels?: ReadonlyArray<string> | undefined;
  },
  model: string | null | undefined,
): boolean => {
  const allowed = resolveGrantAllowedModels(grant);
  if (allowed.length === 0) return true;
  const canonical = normalizeCanonicalCreditModel(model);
  if (canonical.length === 0) return false;
  return allowed.includes(canonical);
};

export const readActiveAccountBalanceInTx = (
  accountId: string,
  nowMs: number,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const grants = yield* reader
      .table("creditGrants")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .collect()
      .pipe(Effect.orDie);

    if (grants.length > 0) {
      let activePromo = 0;
      let nearestExpiryMs: number | null = null;
      for (const grant of grants) {
        if (isModelScopedGrant(grant)) continue;
        if (nowMs >= grant.expiresAtMs) continue;
        const rem = Math.max(0, Math.trunc(grant.remainingMicros));
        if (rem > 0) {
          activePromo += rem;
          if (nearestExpiryMs === null || grant.expiresAtMs < nearestExpiryMs) {
            nearestExpiryMs = grant.expiresAtMs;
          }
        }
      }
      if (nearestExpiryMs === null) {
        const firstGeneral = grants.find((g) => !isModelScopedGrant(g));
        if (firstGeneral !== undefined) {
          nearestExpiryMs = firstGeneral.expiresAtMs;
        }
      }
      return { balanceUsdMicros: activePromo, nearestExpiryMs };
    }

    const existing = yield* reader
      .table("accountBalances")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(existing)) {
      return { balanceUsdMicros: 0, nearestExpiryMs: null };
    }

    const expiry = existing.value.promoNearestExpiryMs;
    const expired = expiry !== null && nowMs >= expiry;
    return {
      balanceUsdMicros: expired ? 0 : Math.max(0, Math.trunc(existing.value.promoMicros)),
      nearestExpiryMs: expiry,
    };
  });

export const executeCreditGrantInTx = (input: {
  readonly accountId: string;
  readonly grantId: string;
  readonly amountMicros: number;
  readonly expiresAtMs: number;
  readonly teamId?: string | undefined;
  readonly actorAccountId?: string | undefined;
  readonly grantType?: string | undefined;
  readonly allowedModels?: ReadonlyArray<string> | undefined;
  readonly reason?: string | undefined;
  readonly githubUserId?: string | undefined;
  readonly githubLogin?: string | undefined;
  readonly nowMs?: number | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = input.nowMs ?? Date.now();
    const explicitTeamId = (input.teamId ?? "").trim();
    const parsedTeamId = parseTeamCreditAccountId(input.accountId);
    const resolvedTeamId =
      explicitTeamId.length > 0 ? explicitTeamId : (parsedTeamId ?? "");
    const cleanAccount =
      resolvedTeamId.length > 0
        ? teamCreditAccountId(resolvedTeamId)
        : input.accountId.trim();
    const cleanGrantId = input.grantId.trim();
    const micros = Number.isFinite(input.amountMicros)
      ? Math.trunc(input.amountMicros)
      : 0;
    const expiry = Number.isFinite(input.expiresAtMs)
      ? Math.trunc(input.expiresAtMs)
      : 0;
    const cleanGrantType = (input.grantType ?? "").trim() || "manual_grant";
    const cleanReason = (input.reason ?? "").trim() || cleanGrantType;
    const cleanActorId = (input.actorAccountId ?? "").trim() || undefined;
    const cleanGithubUserId = (input.githubUserId ?? "").trim();
    const cleanGithubLogin = (input.githubLogin ?? "").trim();

    if (!cleanAccount || !cleanGrantId || micros <= 0 || expiry <= now) {
      return {
        ok: false as const,
        alreadyGranted: false,
        accountId: cleanAccount,
        nowMs: now,
        grantId: cleanGrantId,
        amountMicros: Math.max(0, micros),
        expiresAtMs: Math.max(0, expiry),
        code: "invalid_grant",
        message:
          "accountId, grantId, positive amountMicros, and future expiresAtMs are required.",
      };
    }

    if (isStarterGrantType(cleanGrantType)) {
      return {
        ok: false as const,
        alreadyGranted: false,
        accountId: cleanAccount,
        nowMs: now,
        grantId: cleanGrantId,
        amountMicros: micros,
        expiresAtMs: expiry,
        code: "reserved_grant_type",
        message: "Starter credit grants are disabled.",
      };
    }

    if (resolvedTeamId.length > 0) {
      const team = yield* reader
        .table("teams")
        .index("by_teamId", (q) => q.eq("teamId", resolvedTeamId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(team)) {
        return {
          ok: false as const,
          alreadyGranted: false,
          accountId: cleanAccount,
          nowMs: now,
          grantId: cleanGrantId,
          amountMicros: micros,
          expiresAtMs: expiry,
          code: "team_not_found",
          message: `Team ${resolvedTeamId} was not found.`,
        };
      }
    }

    const existing = yield* reader
      .table("creditGrants")
      .index("by_grantId", (q) => q.eq("grantId", cleanGrantId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existing)) {
      if (existing.value.accountId !== cleanAccount) {
        return {
          ok: false as const,
          alreadyGranted: false,
          accountId: cleanAccount,
          nowMs: now,
          grantId: cleanGrantId,
          amountMicros: existing.value.initialMicros,
          expiresAtMs: existing.value.expiresAtMs,
          code: "grant_id_conflict",
          message: `grantId ${cleanGrantId} is already assigned to another account.`,
        };
      }
      return {
        ok: true as const,
        alreadyGranted: true,
        accountId: cleanAccount,
        nowMs: now,
        grantId: existing.value.grantId,
        amountMicros: existing.value.initialMicros,
        expiresAtMs: existing.value.expiresAtMs,
      };
    }

    if (
      cleanGrantType === AGENT_GITHUB_GRANT_TYPE &&
      cleanGithubUserId.length > 0
    ) {
      const priorByGh = yield* reader
        .table("creditGrants")
        .index("by_githubUserId", (q) => q.eq("githubUserId", cleanGithubUserId))
        .collect()
        .pipe(Effect.orDie);
      const existingAgentGh = priorByGh.find(
        (g) => g.grantType === AGENT_GITHUB_GRANT_TYPE,
      );
      if (existingAgentGh !== undefined) {
        if (existingAgentGh.accountId === cleanAccount) {
          return {
            ok: true as const,
            alreadyGranted: true,
            accountId: cleanAccount,
            nowMs: now,
            grantId: existingAgentGh.grantId,
            amountMicros: existingAgentGh.initialMicros,
            expiresAtMs: existingAgentGh.expiresAtMs,
          };
        }
        return {
          ok: false as const,
          alreadyGranted: false,
          accountId: cleanAccount,
          nowMs: now,
          grantId: existingAgentGh.grantId,
          amountMicros: 0,
          expiresAtMs: existingAgentGh.expiresAtMs,
          code: "github_already_claimed",
          message:
            "This GitHub account has already claimed its $5.00 agent onboarding credit.",
        };
      }
    }

    const normalizedAllowedModels = resolveGrantAllowedModels({
      grantType: cleanGrantType,
      allowedModels: input.allowedModels,
    });

    yield* writer
      .table("creditGrants")
      .insert({
        grantId: cleanGrantId,
        grantType: cleanGrantType,
        accountId: cleanAccount,
        ...(resolvedTeamId.length > 0 ? { teamId: resolvedTeamId } : {}),
        ...(normalizedAllowedModels.length > 0
          ? { allowedModels: [...normalizedAllowedModels] }
          : {}),
        githubUserId: cleanGithubUserId,
        githubLogin: cleanGithubLogin,
        initialMicros: micros,
        remainingMicros: micros,
        grantedAtMs: now,
        expiresAtMs: expiry,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    const synced = yield* syncAccountBalanceFromGrantsInTx(cleanAccount, now);
    yield* recordCreditLedgerEntryInTx({
      entryId: `grant:${cleanGrantId}`,
      accountId: cleanAccount,
      ...(resolvedTeamId.length > 0 ? { teamId: resolvedTeamId } : {}),
      ...(cleanActorId !== undefined ? { actorAccountId: cleanActorId } : {}),
      kind: "grant",
      amountMicros: micros,
      balanceAfterMicros: synced.activePromo,
      reason: cleanReason,
      grantId: cleanGrantId,
      createdAtMs: now,
    });

    return {
      ok: true as const,
      alreadyGranted: false,
      accountId: cleanAccount,
      nowMs: now,
      grantId: cleanGrantId,
      amountMicros: micros,
      expiresAtMs: expiry,
    };
  });

export interface CreditLedgerDebitMeta {
  readonly teamId?: string | undefined;
  readonly actorAccountId?: string | undefined;
  readonly reason?: string | undefined;
  readonly model?: string | undefined;
  readonly conversationId?: string | undefined;
  readonly turnId?: string | undefined;
  readonly stopReason?: string | undefined;
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly cachedTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
}

export const deductAccountCreditsInTx = (
  accountId: string,
  amountMicros: number,
  nowMs: number,
  meta?: CreditLedgerDebitMeta,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const cleanTurnId = meta?.turnId?.trim() ?? "";
    if (cleanTurnId.length > 0) {
      const priorRows = yield* reader
        .table("creditLedger")
        .index("by_account_turn", (q) =>
          q.eq("accountId", accountId).eq("turnId", cleanTurnId),
        )
        .collect()
        .pipe(Effect.orDie);
      const existingDebit = priorRows.find((r) => r.kind === "debit");
      if (existingDebit !== undefined) {
        const activeBal = yield* readActiveAccountBalanceInTx(accountId, nowMs);
        return {
          ok: true,
          deductedMicros: existingDebit.amountMicros,
          alreadyDeducted: true,
          balanceUsdMicros: activeBal.balanceUsdMicros,
          nearestExpiryMs: activeBal.nearestExpiryMs,
        };
      }
    }

    const requested = Math.max(
      0,
      Math.trunc(Number.isFinite(amountMicros) ? amountMicros : 0),
    );

    const grants = yield* reader
      .table("creditGrants")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .collect()
      .pipe(Effect.orDie);

    // Strictly filter grants by model scope (fail-closed if model is missing),
    // spending soonest-expiring model-scoped grants (e.g. 3-day Helium Credits)
    // first before unrestricted general USD credits.
    const activeGrants = grants
      .filter(
        (g) =>
          nowMs < g.expiresAtMs &&
          g.remainingMicros > 0 &&
          isGrantEligibleForModel(g, meta?.model),
      )
      .sort((a, b) => {
        const aScoped = isModelScopedGrant(a) ? 0 : 1;
        const bScoped = isModelScopedGrant(b) ? 0 : 1;
        if (aScoped !== bScoped) return aScoped - bScoped;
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

    const hasTokenUsage =
      (meta?.inputTokens ?? 0) > 0 ||
      (meta?.outputTokens ?? 0) > 0 ||
      (meta?.reasoningTokens ?? 0) > 0;

    if (grants.length > 0) {
      const synced = yield* syncAccountBalanceFromGrantsInTx(accountId, nowMs);
      if (deducted > 0 || hasTokenUsage) {
        yield* recordCreditLedgerEntryInTx({
          accountId,
          teamId: meta?.teamId,
          actorAccountId: meta?.actorAccountId,
          kind: "debit",
          amountMicros: deducted,
          balanceAfterMicros: synced.activePromo,
          reason: meta?.reason ?? "usage_debit",
          model: meta?.model,
          conversationId: meta?.conversationId,
          turnId: meta?.turnId,
          stopReason: meta?.stopReason,
          inputTokens: meta?.inputTokens,
          outputTokens: meta?.outputTokens,
          cachedTokens: meta?.cachedTokens,
          reasoningTokens: meta?.reasoningTokens,
          createdAtMs: nowMs,
        });
      }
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
      if (hasTokenUsage) {
        yield* recordCreditLedgerEntryInTx({
          accountId,
          teamId: meta?.teamId,
          actorAccountId: meta?.actorAccountId,
          kind: "debit",
          amountMicros: 0,
          balanceAfterMicros: 0,
          reason: meta?.reason ?? "usage_debit",
          model: meta?.model,
          conversationId: meta?.conversationId,
          turnId: meta?.turnId,
          stopReason: meta?.stopReason,
          inputTokens: meta?.inputTokens,
          outputTokens: meta?.outputTokens,
          cachedTokens: meta?.cachedTokens,
          reasoningTokens: meta?.reasoningTokens,
          createdAtMs: nowMs,
        });
      }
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

    if (take > 0 || hasTokenUsage) {
      yield* recordCreditLedgerEntryInTx({
        accountId,
        teamId: meta?.teamId,
        actorAccountId: meta?.actorAccountId,
        kind: "debit",
        amountMicros: take,
        balanceAfterMicros: nextPromo,
        reason: meta?.reason ?? "usage_debit",
        model: meta?.model,
        conversationId: meta?.conversationId,
        turnId: meta?.turnId,
        stopReason: meta?.stopReason,
        inputTokens: meta?.inputTokens,
        outputTokens: meta?.outputTokens,
        cachedTokens: meta?.cachedTokens,
        reasoningTokens: meta?.reasoningTokens,
        createdAtMs: nowMs,
      });
    }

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
  readonly stopReason?: string | undefined;
  readonly usage: CloudTurnUsageSample | null;
}

export interface ManagedCloudTurnDeductionResult {
  readonly deductedMicros: number;
  readonly costMsat: number;
  readonly breakdown: CloudTurnCostBreakdown;
  readonly terminalKind: "completed" | "cancelled" | null;
  readonly stopReason: string;
}

const ZERO_BREAKDOWN: CloudTurnCostBreakdown = {
  costMicros: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  reasoningTokens: 0,
  hadUsageEvents: false,
};

/**
 * Computes and deducts managed USD credits once per completed/cancelled cloud or sandbox turn.
 * Local compute turns are skipped here because Desktop managed Neon inference meters via
 * `POST /api/v1/inference`. BYO provider turns are skipped via `isManagedProviderAccountId`.
 */
export const deductManagedCloudTurnCreditsInTx = (input: {
  readonly accountId: string;
  readonly teamId?: string | undefined;
  readonly actorAccountId?: string | undefined;
  readonly conversationId?: string | undefined;
  readonly turnId?: string | undefined;
  readonly compute: string;
  readonly providerAccountId?: string | null | undefined;
  readonly model?: string | undefined;
  readonly turnAlreadyTerminal: boolean;
  readonly priorTurnEvents: ReadonlyArray<TurnEventBillingLike>;
  readonly currentEvents: ReadonlyArray<TurnEventBillingLike>;
  readonly userPromptChars?: number | undefined;
  readonly nowMs: number;
}): Effect.Effect<ManagedCloudTurnDeductionResult, never, DatabaseReader | DatabaseWriter> =>
  Effect.gen(function* () {
    const empty: ManagedCloudTurnDeductionResult = {
      deductedMicros: 0,
      costMsat: 0,
      breakdown: ZERO_BREAKDOWN,
      terminalKind: null,
      stopReason: "",
    };

    if (input.compute !== "sandbox" && input.compute !== "cloud") {
      return empty;
    }
    if (!isManagedProviderAccountId(input.providerAccountId)) {
      return empty;
    }
    if (input.turnAlreadyTerminal) {
      return empty;
    }

    const terminalCurrent = input.currentEvents.find(
      (ev) =>
        (ev.kind === "completed" && ev.failed !== true) ||
        ev.kind === "cancelled",
    );
    if (!terminalCurrent) {
      return empty;
    }

    const priorHadTerminal = input.priorTurnEvents.some(
      (ev) =>
        (ev.kind === "completed" && ev.failed !== true) ||
        ev.kind === "cancelled",
    );
    if (priorHadTerminal) {
      return empty;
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

    const effectiveModel = input.model || "google/gemini-4-neon";
    const terminalKind: "completed" | "cancelled" =
      terminalCurrent.kind === "cancelled" ? "cancelled" : "completed";
    const stopReason =
      (terminalCurrent.stopReason && terminalCurrent.stopReason.trim()) ||
      (terminalKind === "cancelled" ? "stopped" : "finished");

    const breakdown = computeCloudTurnCostBreakdown({
      model: effectiveModel,
      usageEvents,
      completionText,
      streamedTextChars,
      userPromptChars,
      isCancelled: terminalKind === "cancelled",
    });

    if (breakdown.costMicros <= 0) {
      return {
        deductedMicros: 0,
        costMsat: 0,
        breakdown,
        terminalKind,
        stopReason,
      };
    }

    const cleanTeamId =
      input.teamId && input.teamId.trim().length > 0 ? input.teamId.trim() : undefined;
    const billingAccountId = resolveBillingAccountId(input.accountId, cleanTeamId);
    const cleanActorId =
      input.actorAccountId && input.actorAccountId.trim().length > 0
        ? input.actorAccountId.trim()
        : cleanTeamId !== undefined
          ? input.accountId
          : undefined;

    const res = yield* deductAccountCreditsInTx(
      billingAccountId,
      breakdown.costMicros,
      input.nowMs,
      {
        teamId: cleanTeamId,
        actorAccountId: cleanActorId,
        reason:
          input.turnId && input.turnId.trim().length > 0
            ? `${input.compute}_turn:${input.turnId.trim()}`
            : `${input.compute}_turn`,
        model: effectiveModel,
        conversationId: input.conversationId,
        turnId: input.turnId,
        stopReason,
        inputTokens: breakdown.inputTokens,
        outputTokens: breakdown.outputTokens,
        cachedTokens: breakdown.cachedTokens,
        reasoningTokens: breakdown.reasoningTokens,
      },
    );
    return {
      deductedMicros: res.deductedMicros,
      costMsat: usdMicrosToCostMsat(res.deductedMicros),
      breakdown,
      terminalKind,
      stopReason,
    };
  });
