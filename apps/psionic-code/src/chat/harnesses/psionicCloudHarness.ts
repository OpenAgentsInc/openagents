/**
 * Layer 2 — Psionic Neon Subagent Harness (`psionic-cloud`, Psionic Code v0.3+).
 *
 * Strictly imported via `#capabilities/delegates` (`delegates.live.ts`) when
 * `cloudCapabilities.cloudEnabled === true` — guaranteed 0 bytes in v0.2 builds.
 *
 * Runs Psionic Code's OWN clean-room `ChatSession` harness (100% identical workspace
 * tools, `.agents/skills`, MCP servers, hooks, custom profiles, cross-model `fork`
 * relay, and `enforcePermissionFloor`) against OpenAgents Cloud (`https://openagents.com/api/v1`)
 * for Gemini 4 Neon (`google/gemini-4-neon`) and Gemini 4 Carbon (`google/gemini-4-carbon`),
 * billed via OpenAgents USD credits with live per-subagent spend cap enforcement and
 * zero contention with local Metal/CUDA `:8093` slots.
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../../auth/openagentsAuth.ts"
import { computeUsageCostUsd, resolveModelPricing } from "../../telemetry/costLedger.ts"
import type { SessionDelegationDispatchRequest } from "../../capabilities/delegates.types.ts"
import {
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_HELIUM_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  resolveKnownCloudModel,
  type ChatTurnEvent,
  type ExecutionMode
} from "../provider.ts"
import type { ReasoningEffortProfile } from "../preferences.ts"
import { resolveSubagentReasoningEffort, type SubagentSessionLike } from "../subagent.ts"
import {
  SubagentHarnessError,
  type SubagentHarnessAdapter,
  type SubagentHarnessAvailability,
  type SubagentHarnessDispatchInput
} from "../subagentHarnesses.ts"

export const CLOUD_BALANCE_CACHE_TTL_MS = 60_000

export interface PsionicCloudHarnessOptions {
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getMode: () => ExecutionMode
  readonly getParentReasoningEffort: () => ReasoningEffortProfile
  readonly getDefaultSubagentEffort: () => ReasoningEffortProfile | undefined
  readonly getActiveDispatchRequest: () => SessionDelegationDispatchRequest | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly getFetchImpl?: (() => typeof fetch | undefined) | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly nowMs?: (() => number) | undefined
}

interface CachedBalance {
  readonly creditsUsd: number | undefined
  readonly fetchedAtMs: number
  readonly accountKey: string
}

async function fetchOpenAgentsUsdBalance(
  auth: OpenAgentsStoredAuth,
  fetchImpl: typeof fetch
): Promise<
  | { readonly ok: true; readonly creditsUsd?: number | undefined }
  | { readonly ok: false; readonly status: number; readonly error: string }
> {
  try {
    const res = await fetchImpl(`${auth.origin.replace(/\/+$/, "")}/api/auth/me`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${auth.accessToken}`,
        accept: "application/json"
      },
      signal: AbortSignal.timeout(5_000)
    })
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        error:
          "OpenAgents Cloud session expired. Run /login (or `psi login`) to refresh credentials."
      }
    }
    if (!res.ok) {
      return { ok: true, creditsUsd: undefined }
    }
    const raw = (await res.json()) as {
      readonly usd_credits_micros?: unknown
      readonly credits?: { readonly balanceUsdMicros?: unknown } | undefined
      readonly authenticated?: unknown
    }
    if (raw.authenticated === false) {
      return {
        ok: false,
        status: 401,
        error: "OpenAgents Cloud credentials are no longer authenticated. Run /login."
      }
    }
    const rawMicros = raw.usd_credits_micros ?? raw.credits?.balanceUsdMicros
    const micros =
      typeof rawMicros === "number" && Number.isFinite(rawMicros)
        ? rawMicros
        : undefined
    return {
      ok: true,
      creditsUsd: micros !== undefined ? Math.max(0, micros / 1_000_000) : undefined
    }
  } catch {
    // Transient network error on balance pre-check should not permanently brick cloud availability;
    // the actual inference turn will surface exact errors if unreachable.
    return { ok: true, creditsUsd: undefined }
  }
}

export function resolvePsionicCloudModelId(requestedModel: string | undefined): string {
  const trimmed = requestedModel?.trim()
  if (!trimmed || trimmed.length === 0 || trimmed.toLowerCase() === "inherit") {
    return OPENAGENTS_NEON_MODEL_ID
  }
  const known = resolveKnownCloudModel(trimmed)
  if (known) return known.id
  const lower = trimmed.toLowerCase()
  if (lower.includes("carbon")) return OPENAGENTS_CARBON_MODEL_ID
  if (lower.includes("neon")) return OPENAGENTS_NEON_MODEL_ID
  return trimmed
}

export function createPsionicCloudHarnessAdapter(
  options: PsionicCloudHarnessOptions
): SubagentHarnessAdapter {
  let cachedBalance: CachedBalance | undefined
  const nowMs = options.nowMs ?? (() => Date.now())
  const resolveFetch = (): typeof fetch => options.getFetchImpl?.() ?? options.fetchImpl ?? fetch

  const getUsdBalance = (auth: OpenAgentsStoredAuth) =>
    Effect.promise(async () => {
      const key = `${auth.origin}::${auth.accountId || auth.accessToken.slice(0, 12)}`
      const now = nowMs()
      if (
        cachedBalance &&
        cachedBalance.accountKey === key &&
        now - cachedBalance.fetchedAtMs < CLOUD_BALANCE_CACHE_TTL_MS
      ) {
        return { ok: true as const, creditsUsd: cachedBalance.creditsUsd }
      }
      const res = await fetchOpenAgentsUsdBalance(auth, resolveFetch())
      if (res.ok) {
        cachedBalance = { creditsUsd: res.creditsUsd, fetchedAtMs: now, accountKey: key }
      }
      return res
    })

  return {
    id: "psionic-cloud",
    displayName: "Psionic Cloud (Neon)",
    billingSource: "openagents-credits",

    probeAvailability: () =>
      Effect.gen(function* () {
        const models = [
          {
            id: OPENAGENTS_HELIUM_MODEL_ID,
            label: "Gemini Helium",
            aliases: ["helium", "gemini-helium", "openagents/helium"]
          },
          {
            id: OPENAGENTS_NEON_MODEL_ID,
            label: "Gemini 4 Neon",
            aliases: ["neon", "gemini-4-neon", "openagents/neon"]
          },
          {
            id: OPENAGENTS_CARBON_MODEL_ID,
            label: "Gemini 4 Carbon",
            aliases: ["carbon", "gemini-4-carbon", "openagents/carbon"]
          }
        ] as const

        if (!cloudCapabilities.cloudEnabled) {
          return {
            harness: "psionic-cloud",
            displayName: "Psionic Cloud (Neon)",
            ready: false,
            billingSource: "openagents-credits",
            models,
            statusSummary: "Cloud disabled",
            unavailableReason: "OpenAgents Cloud is not enabled in this build."
          } satisfies SubagentHarnessAvailability
        }

        const auth = options.getCloudAuth()
        if (!auth) {
          return {
            harness: "psionic-cloud",
            displayName: "Psionic Cloud (Neon)",
            ready: false,
            billingSource: "openagents-credits",
            models,
            statusSummary: "Not logged in",
            unavailableReason:
              "Not logged in to OpenAgents Cloud. Run /login (or `psi login`) to unlock Psionic Neon subagents using your OpenAgents USD credits."
          } satisfies SubagentHarnessAvailability
        }

        const bal = yield* getUsdBalance(auth)
        if (!bal.ok) {
          return {
            harness: "psionic-cloud",
            displayName: "Psionic Cloud (Neon)",
            ready: false,
            billingSource: "openagents-credits",
            models,
            statusSummary: "Auth expired",
            unavailableReason: bal.error
          } satisfies SubagentHarnessAvailability
        }

        if (bal.creditsUsd !== undefined && bal.creditsUsd <= 0) {
          return {
            harness: "psionic-cloud",
            displayName: "Psionic Cloud (Neon)",
            ready: false,
            billingSource: "openagents-credits",
            models,
            statusSummary: "$0.00 credits",
            creditsRemainingUsd: 0,
            unavailableReason:
              "OpenAgents USD credit balance is $0.00. Add credits at https://openagents.com/settings/billing."
          } satisfies SubagentHarnessAvailability
        }

        const statusSummary =
          bal.creditsUsd !== undefined
            ? `$${bal.creditsUsd.toFixed(2)} OpenAgents credits`
            : "OpenAgents Cloud credits"

        return {
          harness: "psionic-cloud",
          displayName: "Psionic Cloud (Neon)",
          ready: true,
          billingSource: "openagents-credits",
          models,
          statusSummary,
          ...(bal.creditsUsd !== undefined ? { creditsRemainingUsd: bal.creditsUsd } : {})
        } satisfies SubagentHarnessAvailability
      }),

    createSession: (input: SubagentHarnessDispatchInput) =>
      Effect.gen(function* () {
        if (!cloudCapabilities.cloudEnabled) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: "psionic-cloud",
              code: "unavailable",
              message: "OpenAgents Cloud is not enabled in this build."
            })
          )
        }
        const auth = options.getCloudAuth()
        if (!auth) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: "psionic-cloud",
              code: "auth_required",
              message:
                "OpenAgents Cloud login required for psionic-cloud subagents. Run /login (or `psi login`)."
            })
          )
        }
        const activeReq = options.getActiveDispatchRequest()
        const factory = activeReq?.createCloudChildSession ?? activeReq?.createLocalChildSession
        if (!activeReq || !factory) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: "psionic-cloud",
              code: "launch_failed",
              message:
                "Internal error: psionic-cloud harness invoked without child session factory."
            })
          )
        }

        const resolvedModel = resolvePsionicCloudModelId(input.target.model)
        const endpoint = cloudCapabilities.buildOpenAgentsCloudEndpoint(
          auth,
          resolvedModel,
          options.env
        )
        const effort = resolveSubagentReasoningEffort(
          input.target.effort ?? activeReq.requestedEffort,
          options.getParentReasoningEffort(),
          options.getDefaultSubagentEffort()
        )
        const rates = resolveModelPricing(resolvedModel, "openagents")
        const maxSpendUsd = input.maxSpendUsd

        let estimatedUsd = 0, totalInputTokens = 0, totalCachedInputTokens = 0, totalOutputTokens = 0
        const innerSession = factory({ endpoint, effort, maxSpendUsd })

        // Wrap child stream to meter USD spend live, enforce per-subagent USD cap,
        // and rewrite HTTP 402/401 errors with actionable OpenAgents USD credits guidance.
        const meteredSession: SubagentSessionLike & { readonly getCloudUsageTotals: () => { readonly model: string; readonly inputTokens: number; readonly cachedInputTokens: number; readonly outputTokens: number; readonly listCostUsd: number } } = {
          getCloudUsageTotals: () => ({ model: resolvedModel, inputTokens: totalInputTokens, cachedInputTokens: totalCachedInputTokens, outputTokens: totalOutputTokens, listCostUsd: estimatedUsd }),
          streamTurn: (userPrompt, streamOpts) => {
            const capAbort = new AbortController()
            const parentSignal = streamOpts?.signal
            const onParentAbort = () => capAbort.abort()
            if (parentSignal) {
              if (parentSignal.aborted) {
                capAbort.abort()
              } else {
                parentSignal.addEventListener("abort", onParentAbort, { once: true })
              }
            }
            let capExceeded = false

            return innerSession
              .streamTurn(userPrompt, {
                ...streamOpts,
                signal: capAbort.signal
              })
              .pipe(
                Stream.tap((event: ChatTurnEvent) =>
                  Effect.sync(() => {
                    if (event._tag === "Done" && event.usage) {
                      totalInputTokens += Math.max(0, Math.floor(event.usage.inputTokens ?? 0))
                      totalCachedInputTokens += Math.max(0, Math.floor(event.usage.cachedInputTokens ?? 0))
                      totalOutputTokens += Math.max(0, Math.floor(event.usage.outputTokens ?? 0))
                      const turnUsd = computeUsageCostUsd({
                        inputTokens: event.usage.inputTokens,
                        cachedInputTokens: event.usage.cachedInputTokens,
                        outputTokens: event.usage.outputTokens,
                        rates
                      })
                      estimatedUsd += turnUsd
                      if (
                        maxSpendUsd !== undefined &&
                        maxSpendUsd > 0 &&
                        estimatedUsd >= maxSpendUsd &&
                        !capExceeded
                      ) {
                        capExceeded = true
                        capAbort.abort()
                      }
                    }
                  })
                ),
                Stream.catch((err) => {
                  if (capExceeded && maxSpendUsd !== undefined) {
                    return Stream.fail({
                      message: `Psionic Cloud subagent reached its USD credit cap ($${estimatedUsd.toFixed(4)} / $${maxSpendUsd.toFixed(2)}). Increase cap via /delegation budget.`
                    })
                  }
                  const msg = err.message
                  if (/\b402\b|insufficient[_ ]credits|payment required/i.test(msg)) {
                    cachedBalance = {
                      creditsUsd: 0,
                      fetchedAtMs: nowMs(),
                      accountKey: `${auth.origin}::${auth.accountId || auth.accessToken.slice(0, 12)}`
                    }
                    return Stream.fail({
                      message:
                        "OpenAgents Cloud USD credits exhausted (HTTP 402). Add credits at https://openagents.com/settings/billing or switch to local PQ4A."
                    })
                  }
                  return Stream.fail(err)
                }),
                Stream.ensuring(
                  Effect.sync(() => {
                    if (parentSignal) {
                      parentSignal.removeEventListener("abort", onParentAbort)
                    }
                  })
                )
              )
          }
        }

        return {
          session: meteredSession,
          resolvedHarness: "psionic-cloud",
          resolvedModel,
          resolvedEffort: effort,
          billingSource: "openagents-credits",
          // Explicitly omit localEndpoint so LocalEndpointSlotGate does NOT serialize
          // cloud Neon subagents against local PQ4A (:8093).
          getEstimatedUsd: () => estimatedUsd
        }
      })
  }
}
