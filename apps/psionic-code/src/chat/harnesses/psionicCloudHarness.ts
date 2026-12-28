/**
 * Layer 2 — Psionic Neon Subagent Harness (`psionic-cloud`, Psionic Code v0.3+).
 *
 * Strictly imported via `#capabilities/delegates` (`delegates.live.ts`) when
 * `cloudCapabilities.cloudEnabled === true` — guaranteed 0 bytes in v0.2 builds.
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  createCachedOpenAgentsAuthAndBalanceController,
  type OpenAgentsStoredAuth
} from "../../auth/openagentsAuth.ts"
import {
  createLiveSubagentUsageMeter,
  resolveModelPricing,
  type LiveSubagentUsageTotals
} from "../../telemetry/costLedger.ts"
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

const CLOUD_SUBAGENT_MODELS = [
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
  const authCtl = createCachedOpenAgentsAuthAndBalanceController({
    getCloudAuth: options.getCloudAuth,
    resolveFetch: () => options.getFetchImpl?.() ?? options.fetchImpl ?? fetch,
    isLiveNetworkFetch: () => options.fetchImpl === undefined && options.getFetchImpl?.() === undefined,
    nowMs: options.nowMs ?? (() => Date.now()),
    balanceCacheTtlMs: CLOUD_BALANCE_CACHE_TTL_MS
  })

  const makeAvailability = (
    ready: boolean,
    statusSummary: string,
    unavailableReason?: string,
    creditsRemainingUsd?: number
  ): SubagentHarnessAvailability => ({
    harness: "psionic-cloud",
    displayName: "Psionic Cloud (Neon)",
    ready,
    billingSource: "openagents-credits",
    models: CLOUD_SUBAGENT_MODELS,
    statusSummary,
    ...(unavailableReason !== undefined ? { unavailableReason } : {}),
    ...(creditsRemainingUsd !== undefined ? { creditsRemainingUsd } : {})
  })

  return {
    id: "psionic-cloud",
    displayName: "Psionic Cloud (Neon)",
    billingSource: "openagents-credits",

    probeAvailability: () =>
      Effect.gen(function* () {
        if (!cloudCapabilities.cloudEnabled) {
          return makeAvailability(
            false,
            "Cloud disabled",
            "OpenAgents Cloud is not enabled in this build."
          )
        }
        const auth = yield* Effect.promise(authCtl.resolveFreshCloudAuth)
        if (!auth) {
          return makeAvailability(
            false,
            "Not logged in",
            "Not logged in to OpenAgents Cloud. Run /login (or `psi login`) to unlock Psionic Neon subagents using your OpenAgents USD credits."
          )
        }
        const bal = yield* authCtl.getUsdBalance(auth)
        if (!bal.ok) {
          return makeAvailability(false, "Auth expired", bal.error)
        }
        if (bal.creditsUsd !== undefined && bal.creditsUsd <= 0) {
          return makeAvailability(
            false,
            "$0.00 credits",
            "OpenAgents USD credit balance is $0.00. Add credits at https://openagents.com/settings/billing.",
            0
          )
        }
        return makeAvailability(
          true,
          bal.creditsUsd !== undefined
            ? `$${bal.creditsUsd.toFixed(2)} OpenAgents credits`
            : "OpenAgents Cloud credits",
          undefined,
          bal.creditsUsd
        )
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
        const auth = yield* Effect.promise(authCtl.resolveFreshCloudAuth)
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
              message: "Internal error: psionic-cloud harness invoked without child session factory."
            })
          )
        }

        const resolvedModel = resolvePsionicCloudModelId(input.target.model)
        const endpoint = cloudCapabilities.buildOpenAgentsCloudEndpoint(auth, resolvedModel, options.env)
        const effort = resolveSubagentReasoningEffort(
          input.target.effort ?? activeReq.requestedEffort,
          options.getParentReasoningEffort(),
          options.getDefaultSubagentEffort()
        )
        const maxSpendUsd = input.maxSpendUsd
        const innerSession = factory({ endpoint, effort, maxSpendUsd })
        const meter = createLiveSubagentUsageMeter({
          model: resolvedModel,
          rates: resolveModelPricing(resolvedModel, "openagents"),
          getExportStats: innerSession.getExportStats?.bind(innerSession),
          getCachedInputTokens: innerSession.getCachedInputTokens?.bind(innerSession)
        })

        const meteredSession: SubagentSessionLike & {
          readonly getCloudUsageTotals: () => LiveSubagentUsageTotals
        } = {
          getCloudUsageTotals: meter.getTotals,
          ...(innerSession.getExportStats
            ? { getExportStats: innerSession.getExportStats.bind(innerSession) }
            : {}),
          ...(innerSession.getCachedInputTokens
            ? { getCachedInputTokens: innerSession.getCachedInputTokens.bind(innerSession) }
            : {}),
          ...(innerSession.getMidTurnCompacts
            ? { getMidTurnCompacts: innerSession.getMidTurnCompacts.bind(innerSession) }
            : {}),
          streamTurn: (userPrompt, streamOpts) => {
            const capAbort = new AbortController()
            const parentSignal = streamOpts?.signal
            const onParentAbort = () => capAbort.abort()
            if (parentSignal) {
              if (parentSignal.aborted) capAbort.abort()
              else parentSignal.addEventListener("abort", onParentAbort, { once: true })
            }
            let capExceeded = false
            const baseline = meter.captureTurnBaseline()
            const checkSpendCap = (): void => {
              if (maxSpendUsd !== undefined && maxSpendUsd > 0 && meter.getEstimatedUsd() >= maxSpendUsd && !capExceeded) {
                capExceeded = true
                capAbort.abort()
              }
            }

            return innerSession.streamTurn(userPrompt, { ...streamOpts, signal: capAbort.signal }).pipe(
              Stream.tap((event: ChatTurnEvent) =>
                Effect.sync(() => {
                  const shouldCheck = meter.noteStreamEvent(
                    event._tag,
                    event._tag === "Done" ? event.usage : undefined,
                    baseline
                  )
                  if (shouldCheck) checkSpendCap()
                })
              ),
              Stream.catch((err) => {
                const usd = meter.getEstimatedUsd()
                if (capExceeded && maxSpendUsd !== undefined) {
                  return Stream.fail({
                    message: `Psionic Cloud subagent reached its USD credit cap ($${usd.toFixed(4)} / $${maxSpendUsd.toFixed(2)}). Increase cap via /delegation budget.`
                  })
                }
                if (/\b402\b|insufficient[_ ]credits|payment required/i.test(err.message)) {
                  authCtl.markZeroBalance(auth)
                  return Stream.fail({
                    message:
                      "OpenAgents Cloud USD credits exhausted (HTTP 402). Add credits at https://openagents.com/settings/billing or switch to local PQ4A."
                  })
                }
                return Stream.fail(err)
              }),
              Stream.ensuring(
                Effect.sync(() => {
                  meter.sync()
                  parentSignal?.removeEventListener("abort", onParentAbort)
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
          getEstimatedUsd: meter.getEstimatedUsd
        }
      })
  }
}
