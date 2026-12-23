/**
 * Live `#capabilities/delegates` adapter enabled ONLY in Psionic Code v0.3+
 * (`--conditions=psionic-delegates` or `--conditions=psionic-cloud`).
 *
 * Never imported in `v0.2` (`local-psionic`) builds.
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { classifyProviderUsageLimit } from "@openagentsinc/shared/provider-adapter-core.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  DelegationPolicyStore,
  createDelegationPolicyTools,
  formatDelegationPolicyPromptSection
} from "../chat/delegationPolicy.ts"
import { resolveDelegationRoute } from "../chat/delegationRouter.ts"
import {
  executeDelegationSlashCommandEffect,
  executeDelegationSlashCommandSync
} from "../chat/delegationCommands.ts"
import {
  SubagentHarnessError,
  SubagentHarnessRegistry,
  type SubagentHarnessAdapter,
  type SubagentHarnessAvailability,
  type SubagentHarnessDispatchInput,
  type SubagentHarnessSessionHandle,
  type SubagentHarnessTarget
} from "../chat/subagentHarnesses.ts"
import {
  isSupportedLocalModel,
  matchCatalogModel,
  optionToEndpoint,
  resolveKnownCloudModel,
  type ChatTurnEvent
} from "../chat/provider.ts"
import {
  formatLocalCrossModelDelegationError,
  isLocalSubagentEndpoint,
  isSameLocalSubagentModel,
  resolveSubagentReasoningEffort
} from "../chat/subagent.ts"
import { createPsionicCloudHarnessAdapter } from "../chat/harnesses/psionicCloudHarness.ts"
import {
  createAntigravityHarnessController,
  rememberAcpSessionTurn,
  type AcpExtendedDispatchInput,
  type AcpExtendedSessionHandle
} from "../delegates/antigravityHarnessAdapter.ts"
import { loadConfiguredGenericAcpHarnesses } from "../delegates/genericAcpHarness.ts"
import type {
  CreateSessionDelegationHostOptions,
  DelegatesCapabilities,
  DispatchedSubagentSession,
  PriorConversationHandoffTurn,
  SessionDelegationDispatchRequest,
  SessionDelegationHost
} from "./delegates.types.ts"

const FALLBACK_ELIGIBLE_HTTP_STATUS_RE =
  /\b(?:http(?:\/\d(?:\.\d)?)?\s*|status(?:\s*code)?\s*[:=]?\s*)(401|402|403|408|429|500|502|503|504|529)\b/i

const FALLBACK_ELIGIBLE_PROVIDER_ERR_RE =
  /\b(?:failed\s+to\s+start\b|session\/new\s+failed|exited\s+before\s+init|spawn\s+\S+\s+enoent|enoent|eacces|econnrefused|econnreset|etimedout|fetch\s+failed|bad\s+gateway|service\s+unavailable|gateway\s+timeout|internal\s+server\s+error|insufficient[_\s-]*(?:credits|quota)|quota[_\s-]*(?:exhausted|exceeded|limit)|usage[_\s-]*limit|rate[_\s-]*limit|resource[_\s-]*exhausted|overloaded|no[_\s-]*capacity|auth(?:entication)?\s+(?:required|expired|failed)|login\s+required|not\s+logged\s+in|unauthorized)\b/i

const NON_FALLBACK_ERR_RE =
  /\b(?:usd\s+credit\s+cap|spend\s+cap|outside\s+allowed\s+workspace\s+roots|read-only\s+mode|policy[_\s-]*denied)\b/i

function getErrorToolCallsCount(err: unknown): number {
  if (typeof err === "object" && err !== null) {
    const count = (err as { readonly toolCallsCount?: unknown }).toolCallsCount
    if (typeof count === "number" && Number.isFinite(count) && count > 0) {
      return count
    }
  }
  return 0
}

export function isFallbackEligibleTurnFailure(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return typeof err === "string" && isFallbackEligibleTurnFailure({ message: err })
  }
  if (getErrorToolCallsCount(err) > 0) {
    return false
  }
  const rec = err as Record<string, unknown>
  const kind = typeof rec["kind"] === "string" ? rec["kind"] : ""
  const code = typeof rec["code"] === "string" ? rec["code"] : ""
  const retryable = rec["retryable"]
  const msg = typeof rec["message"] === "string" ? rec["message"] : String(err)

  if (kind === "Cancelled" || retryable === false) {
    return false
  }
  if (code === "spend_cap_reached" || code === "policy_denied" || NON_FALLBACK_ERR_RE.test(msg)) {
    return false
  }
  if (/\babort(?:ed)?\b/i.test(msg) && !/\btimeout\b/i.test(msg)) {
    return false
  }
  if (
    kind === "UsageLimitFailure" ||
    kind === "SpawnFailed" ||
    kind === "ProviderFailure" ||
    code === "quota_exhausted" ||
    code === "insufficient_credits" ||
    code === "auth_required" ||
    code === "unavailable" ||
    code === "launch_failed"
  ) {
    return true
  }
  if (classifyProviderUsageLimit({ text: msg }) !== null) {
    return true
  }
  if (FALLBACK_ELIGIBLE_HTTP_STATUS_RE.test(msg) || FALLBACK_ELIGIBLE_PROVIDER_ERR_RE.test(msg)) {
    return true
  }
  return false
}

function buildActiveLocalPsionicAvailability(
  options: CreateSessionDelegationHostOptions
): SubagentHarnessAvailability {
  const ep = options.getEndpoint()
  const catalog = options.getCatalog()
  const parentIsLocal = isLocalSubagentEndpoint(ep)
  if (parentIsLocal) {
    const matched = matchCatalogModel(catalog, ep.model)
    const activeEntry = {
      id: ep.model,
      label: matched?.label ?? ep.model,
      aliases: matched?.aliases ? [...matched.aliases] : []
    }
    return {
      harness: "psionic-local",
      displayName: "Local Psionic",
      ready: true,
      billingSource: "local-free",
      models: [activeEntry],
      statusSummary: `$0.00 · ${ep.model} (${ep.provider})`
    }
  }
  const liveLocalModels = catalog
    .filter(
      (m) =>
        m.status === "live" &&
        isLocalSubagentEndpoint({
          provider: m.provider,
          model: m.id,
          baseUrl: m.baseUrl,
          status: m.status
        })
    )
    .map((m) => ({
      id: m.id,
      label: m.label,
      aliases: [...(m.aliases ?? [])]
    }))
  const models =
    liveLocalModels.length > 0
      ? liveLocalModels
      : [{ id: ep.model, label: ep.model, aliases: [] }]
  return {
    harness: "psionic-local",
    displayName: "Local Psionic",
    ready: true,
    billingSource: "local-free",
    models,
    statusSummary: `$0.00 · ${models[0]!.id} (${ep.provider})`
  }
}

function createLocalPsionicAdapter(
  options: CreateSessionDelegationHostOptions,
  getActiveDispatchRequest: () => SessionDelegationDispatchRequest | undefined
): SubagentHarnessAdapter {
  return {
    id: "psionic-local",
    displayName: "Local Psionic",
    billingSource: "local-free",
    probeAvailability: () => Effect.sync(() => buildActiveLocalPsionicAvailability(options)),
    createSession: (input: SubagentHarnessDispatchInput) =>
      Effect.gen(function* () {
        const activeReq = getActiveDispatchRequest()
        if (!activeReq) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: "psionic-local",
              code: "launch_failed",
              message: "Internal error: local Psionic harness invoked without dispatch context."
            })
          )
        }
        const parentEndpoint = options.getEndpoint()
        const catalog = options.getCatalog()
        const parentIsLocal = isLocalSubagentEndpoint(parentEndpoint)
        let resolvedEndpoint = parentEndpoint
        const requestedModel = input.target.model?.trim()
        const explicitRequested =
          activeReq.requestedModel?.trim() || input.customProfile?.model?.trim() || ""

        if (parentIsLocal) {
          // Local models must NEVER delegate to a different local model (users normally only
          // have one local model loaded in memory). Explicit cross-local overrides fail fast,
          // while stale policy defaults (e.g. saved `local/pq4a`) inherit the active local model.
          if (
            explicitRequested.length > 0 &&
            explicitRequested.toLowerCase() !== "inherit"
          ) {
            const matchedExplicit = matchCatalogModel(catalog, explicitRequested)
            if (!isSameLocalSubagentModel(explicitRequested, parentEndpoint, matchedExplicit)) {
              return yield* Effect.fail(
                new SubagentHarnessError({
                  harness: "psionic-local",
                  code: "policy_denied",
                  retryable: false,
                  message: formatLocalCrossModelDelegationError(
                    parentEndpoint.model,
                    matchedExplicit?.id ?? explicitRequested
                  )
                })
              )
            }
          }
          resolvedEndpoint = parentEndpoint
        } else if (requestedModel && requestedModel.length > 0 && requestedModel.toLowerCase() !== "inherit") {
          const matched = matchCatalogModel(catalog, requestedModel)
          if (matched && matched.status !== "local-installed" && matched.status !== "not-installed") {
            resolvedEndpoint = optionToEndpoint(matched)
          } else if (
            activeReq.requestedModel?.trim() === requestedModel ||
            input.customProfile?.model?.trim() === requestedModel
          ) {
            resolvedEndpoint = {
              ...parentEndpoint,
              model: requestedModel
            }
          }
        }
        const effort = resolveSubagentReasoningEffort(
          input.target.effort ?? activeReq.requestedEffort,
          options.getParentReasoningEffort(),
          options.getDefaultSubagentEffort()
        )
        const session = activeReq.createLocalChildSession({
          endpoint: resolvedEndpoint,
          effort,
          maxSpendUsd: input.maxSpendUsd
        })
        return {
          session,
          resolvedHarness: "psionic-local",
          resolvedModel: resolvedEndpoint.model,
          resolvedEffort: effort,
          billingSource: "local-free",
          localEndpoint: resolvedEndpoint,
          getEstimatedUsd: () => 0
        }
      })
  }
}

function makeSessionDelegationHost(
  options: CreateSessionDelegationHostOptions
): SessionDelegationHost {
  const store = new DelegationPolicyStore({
    cwd: options.cwd,
    homeDir: options.homeDir,
    getManagedCeiling: options.getManagedCeiling
  })
  const registry = new SubagentHarnessRegistry()

  let currentDispatchReq: SessionDelegationDispatchRequest | undefined
  let cachedAvailabilities: ReadonlyArray<SubagentHarnessAvailability> = [
    buildActiveLocalPsionicAvailability(options)
  ]
  let sessionSpentUsd = 0
  let hasConfirmedPaidInSession = false
  let advisorHint: string | undefined
  const externalSessionIds = new Map<string, string>()
  const hostSessionTurnHistory = new Map<string, Array<PriorConversationHandoffTurn>>()

  const withDispatchContext = <A, E>(
    req: SessionDelegationDispatchRequest,
    eff: Effect.Effect<A, E>
  ): Effect.Effect<A, E> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const prev = currentDispatchReq
        currentDispatchReq = req
        return prev
      }),
      () => eff,
      (prev) =>
        Effect.sync(() => {
          currentDispatchReq = prev
        })
    )

  const antigravityController = createAntigravityHarnessController({
    runtime: {
      homeDir: options.homeDir,
      env: options.env
    }
  })

  registry.register(createLocalPsionicAdapter(options, () => currentDispatchReq))
  if (cloudCapabilities.cloudEnabled) {
    registry.register(
      createPsionicCloudHarnessAdapter({
        getCloudAuth: options.getCloudAuth,
        getMode: options.getMode,
        getParentReasoningEffort: options.getParentReasoningEffort,
        getDefaultSubagentEffort: options.getDefaultSubagentEffort,
        getActiveDispatchRequest: () => currentDispatchReq,
        fetchImpl: options.fetchImpl,
        getFetchImpl: options.getFetchImpl,
        env: options.env
      })
    )
  }
  registry.register(antigravityController.adapter)
  for (const genericAdapter of loadConfiguredGenericAcpHarnesses({
    homeDir: options.homeDir,
    pool: antigravityController.pool,
    env: options.env
  })) {
    if (!registry.has(genericAdapter.id)) {
      registry.register(genericAdapter)
    }
  }
  if (options.extraHarnesses) {
    for (const adapter of options.extraHarnesses) {
      registry.register(adapter)
    }
  }

  const refreshAvailabilities = (): Effect.Effect<ReadonlyArray<SubagentHarnessAvailability>> =>
    registry.probeAll().pipe(
      Effect.tap((list) =>
        Effect.sync(() => {
          cachedAvailabilities = list
        })
      )
    )

  const policyTools = createDelegationPolicyTools({
    store,
    getDepth: options.getDepth,
    getPermissionMode: options.getPermissionMode,
    getActiveApprovalHandler: options.getActiveApprovalHandler,
    getSessionSpentUsd: () => sessionSpentUsd,
    probeAvailabilities: refreshAvailabilities
  })

  return {
    store,
    getPolicyTools: () => policyTools,
    formatPromptSection: () => {
      if (options.getDepth() > 0) return ""
      const liveLocal = buildActiveLocalPsionicAvailability(options)
      const hasLocal = cachedAvailabilities.some(
        (a) => a.harness.trim().toLowerCase() === "psionic-local"
      )
      const freshAvailabilities = hasLocal
        ? cachedAvailabilities.map((a) =>
            a.harness.trim().toLowerCase() === "psionic-local" ? liveLocal : a
          )
        : [liveLocal, ...cachedAvailabilities]
      return formatDelegationPolicyPromptSection({
        snapshot: store.getEffective(),
        availabilities: freshAvailabilities,
        sessionSpentUsd,
        advisorHint
      })
    },
    refreshAvailabilities,
    setAdvisorHint: (hint) => {
      advisorHint = hint
    },
    getSessionSpentUsd: () => sessionSpentUsd,
    recordSubagentSpendUsd: (usd) => {
      if (Number.isFinite(usd) && usd > 0) {
        sessionSpentUsd += usd
      }
    },
    lookupExternalSessionId: (subagentId) => externalSessionIds.get(subagentId),
    rememberExternalSessionId: (subagentId, extId) => {
      if (extId.trim().length > 0) {
        externalSessionIds.set(subagentId, extId.trim())
      }
    },
    registerHarness: (adapter) => {
      registry.register(adapter)
    },
    dispatchSubagent: (request) =>
      Effect.gen(function* () {
        const snapshot = store.getEffective()
        const parentEndpoint = options.getEndpoint()
        const catalog = options.getCatalog()
        const parentIsLocal = isLocalSubagentEndpoint(parentEndpoint)
        const explicitRequestedModel =
          request.requestedModel?.trim() || request.customProfile?.model?.trim() || ""
        const explicitRequestedHarness =
          request.requestedHarness?.trim().toLowerCase() ||
          request.customProfile?.harness?.trim().toLowerCase() ||
          ""

        // Disallow a local model from delegating subagents to a different local model
        // (users normally only keep 1 local model in memory).
        if (
          parentIsLocal &&
          explicitRequestedModel.length > 0 &&
          explicitRequestedModel.toLowerCase() !== "inherit"
        ) {
          const matchedExplicit = matchCatalogModel(catalog, explicitRequestedModel)
          const explicitLower = explicitRequestedModel.toLowerCase()
          const isExplicitCloudModel =
            resolveKnownCloudModel(explicitRequestedModel) !== undefined ||
            (matchedExplicit !== undefined &&
              !isLocalSubagentEndpoint({
                provider: matchedExplicit.provider,
                model: matchedExplicit.id,
                status: matchedExplicit.status
              }))
          const targetsLocalHarness =
            explicitRequestedHarness === "" ||
            explicitRequestedHarness === "auto" ||
            explicitRequestedHarness === "psionic-local" ||
            explicitRequestedHarness === "local"
          const isExplicitLocalTarget =
            isSupportedLocalModel(explicitRequestedModel) ||
            explicitLower.startsWith("local/") ||
            explicitLower.startsWith("psionic/") ||
            (matchedExplicit !== undefined &&
              isLocalSubagentEndpoint({
                provider: matchedExplicit.provider,
                model: matchedExplicit.id,
                status: matchedExplicit.status
              })) ||
            (targetsLocalHarness && !isExplicitCloudModel)
          if (
            isExplicitLocalTarget &&
            !isSameLocalSubagentModel(explicitRequestedModel, parentEndpoint, matchedExplicit)
          ) {
            return {
              ok: false as const,
              error: formatLocalCrossModelDelegationError(
                parentEndpoint.model,
                matchedExplicit?.id ?? explicitRequestedModel
              )
            }
          }
        }

        // When no user/project/session delegation policy has been customized yet AND the parent
        // session is ALREADY running on OpenAgents Cloud (explicit `--cloud` / cloud parent model),
        // preserve seamless OpenAgents Cloud subagent model selection (`neon`/`carbon`) without
        // blocking on local-first defaults. Local parents remain strictly fail-closed
        // (`allowPaidCredits: false`, `allowExternalHarness: false`) until the user opts in.
        const parentIsAlreadyCloud =
          parentEndpoint.provider === "openagents" || options.getMode() === "cloud"
        const requestedCloudModel =
          typeof request.requestedModel === "string" &&
          request.requestedModel.trim().length > 0 &&
          request.requestedModel.trim().toLowerCase() !== "inherit" &&
          (resolveKnownCloudModel(request.requestedModel.trim()) !== undefined ||
            matchCatalogModel(catalog, request.requestedModel.trim())?.provider === "openagents")
        const explicitLegacyCloudModelRequest =
          snapshot.activeScope === "default" &&
          options.getCloudAuth() !== undefined &&
          options.getMode() !== "local" &&
          request.requestedHarness === undefined &&
          request.tier === undefined &&
          requestedCloudModel
        const effectivePolicy =
          snapshot.activeScope === "default" && (parentIsAlreadyCloud || explicitLegacyCloudModelRequest)
            ? {
                ...snapshot.policy,
                defaults: {
                  ...snapshot.policy.defaults,
                  easyHarness: parentIsAlreadyCloud
                    ? { harness: "psionic-cloud" as const, model: parentEndpoint.model }
                    : snapshot.policy.defaults.easyHarness,
                  ...(parentIsAlreadyCloud
                    ? { standardHarness: { harness: "psionic-cloud" as const, model: parentEndpoint.model } }
                    : {}),
                  escalateHarness: {
                    harness: "psionic-cloud" as const,
                    model: parentIsAlreadyCloud ? parentEndpoint.model : "google/gemini-4-neon"
                  },
                  fallbackChain: [
                    {
                      harness: "psionic-cloud" as const,
                      model: parentIsAlreadyCloud ? parentEndpoint.model : "google/gemini-4-neon"
                    },
                    { harness: "psionic-local" as const, model: "inherit" }
                  ]
                },
                guardrails: {
                  ...snapshot.policy.guardrails,
                  allowPaidCredits: snapshot.layers.managed?.allowPaidCredits !== false,
                  confirmBeforePaidEscalation: "never" as const
                }
              }
            : snapshot.policy

        const isDefaultCloudBypass =
          snapshot.activeScope === "default" && (parentIsAlreadyCloud || explicitLegacyCloudModelRequest)

        const availabilities: ReadonlyArray<SubagentHarnessAvailability> = isDefaultCloudBypass
          ? [
              buildActiveLocalPsionicAvailability(options),
              {
                harness: "psionic-cloud",
                displayName: "Psionic Cloud (Neon)",
                ready: options.getCloudAuth() !== undefined && options.getMode() !== "local",
                billingSource: "openagents-credits",
                models: [
                  { id: "google/gemini-helium", label: "Gemini Helium", aliases: ["helium"] },
                  { id: "google/gemini-4-neon", label: "Gemini 4 Neon", aliases: ["neon"] },
                  { id: "google/gemini-4-carbon", label: "Gemini 4 Carbon", aliases: ["carbon"] }
                ],
                statusSummary: "OpenAgents Cloud credits"
              }
            ]
          : yield* refreshAvailabilities()

        const route = yield* resolveDelegationRoute(
          {
            description: request.description,
            prompt: request.prompt,
            evidenceBriefing: request.evidenceBriefing,
            requestedHarness: request.requestedHarness,
            requestedModel: request.requestedModel,
            requestedEffort: request.requestedEffort,
            tier: request.tier,
            customProfile: request.customProfile
          },
          {
            policy: effectivePolicy,
            managedCeiling: snapshot.layers.managed,
            availabilities,
            sessionSpentUsd,
            hasConfirmedPaidInSession,
            permissionMode: request.permissionMode,
            onApprovalRequest: request.onApprovalRequest
          }
        )

        if (!route.ok) {
          return { ok: false as const, error: route.error }
        }
        if (route.paidConfirmedNow) {
          hasConfirmedPaidInSession = true
        }

        // Try selected target first, then walk remaining ready fallback candidates if session creation fails.
        const selectedAdapter = registry.get(route.selected.harness)
        if (!selectedAdapter) {
          return {
            ok: false as const,
            error: `Selected subagent harness '${route.selected.harness}' is not registered.`
          }
        }

        const rememberedPriorTurns =
          request.priorTurns ??
          (request.resumeExternalSessionId
            ? hostSessionTurnHistory.get(request.resumeExternalSessionId)
            : undefined) ??
          hostSessionTurnHistory.get(request.subagentId)

        const effectiveMcpManager = request.mcpManager ?? options.getMcpManager?.()
        const effectiveAllowedMcpServerNames =
          request.allowedMcpServerNames ?? request.customProfile?.mcpServers
        const effectiveAskUserQuestion =
          request.onAskUserQuestion ?? options.getAskUserQuestionHandler?.()

        const buildDispatchInput = (
          target: SubagentHarnessTarget = route.selected,
          effectiveMaxSpendUsd: number | undefined = route.effectiveMaxSpendUsd
        ): AcpExtendedDispatchInput => ({
          subagentId: request.subagentId,
          subagentType: request.subagentType,
          customProfile: request.customProfile,
          description: request.description,
          prompt: request.prompt,
          target,
          cwd: request.cwd,
          worktreePath: request.worktreePath,
          worktreeNotice: request.worktreeNotice,
          permissionMode: request.permissionMode,
          maxTurns: request.maxTurns,
          parentForkSnapshot: request.parentForkSnapshot,
          forkTurns: request.forkTurns,
          evidenceBriefing: request.evidenceBriefing,
          resumeExternalSessionId: request.resumeExternalSessionId,
          fallbackHandoffContext: request.fallbackHandoffContext,
          priorTurns: rememberedPriorTurns,
          modifiedFiles: request.modifiedFiles,
          maxSpendUsd: effectiveMaxSpendUsd,
          sidechainWriter: request.sidechainWriter,
          ...(effectiveMcpManager ? { mcpManager: effectiveMcpManager } : {}),
          ...(effectiveAllowedMcpServerNames
            ? { allowedMcpServerNames: effectiveAllowedMcpServerNames }
            : {}),
          ...(effectiveAskUserQuestion ? { onAskUserQuestion: effectiveAskUserQuestion } : {})
        })

        const failedHarnesses = new Map<string, string>()

        const acquireNextFallbackHandle = (
          failedHarnessId: string,
          failureMessage: string,
          previousNotice: string | undefined
        ): Effect.Effect<
          | {
              readonly handle: SubagentHarnessSessionHandle
              readonly fallbackNotice: string
            }
          | undefined
        > =>
          Effect.gen(function* () {
            failedHarnesses.set(failedHarnessId.trim().toLowerCase(), failureMessage)

            for (const fb of effectivePolicy.defaults.fallbackChain) {
              const fbLower = fb.harness.trim().toLowerCase()
              if (failedHarnesses.has(fbLower)) continue

              const updatedAvailabilities = availabilities.map((a) => {
                const reason = failedHarnesses.get(a.harness.trim().toLowerCase())
                return reason !== undefined
                  ? { ...a, ready: false, unavailableReason: reason }
                  : a
              })

              const fbRoute = yield* resolveDelegationRoute(
                {
                  description: request.description,
                  prompt: request.prompt,
                  evidenceBriefing: request.evidenceBriefing,
                  requestedHarness: fb.harness,
                  requestedModel: fb.model,
                  requestedEffort: fb.effort ?? request.requestedEffort,
                  customProfile: request.customProfile
                },
                {
                  policy: effectivePolicy,
                  managedCeiling: snapshot.layers.managed,
                  availabilities: updatedAvailabilities,
                  sessionSpentUsd,
                  hasConfirmedPaidInSession,
                  permissionMode: request.permissionMode,
                  onApprovalRequest: request.onApprovalRequest
                }
              )
              if (!fbRoute.ok) {
                failedHarnesses.set(fbLower, fbRoute.error)
                continue
              }
              if (fbRoute.paidConfirmedNow) {
                hasConfirmedPaidInSession = true
              }

              const fbAdapter = registry.get(fbRoute.selected.harness)
              if (!fbAdapter) {
                failedHarnesses.set(
                  fbRoute.selected.harness.trim().toLowerCase(),
                  `Harness '${fbRoute.selected.harness}' is not registered.`
                )
                continue
              }

              const fbAttempt = yield* Effect.result(
                withDispatchContext(
                  request,
                  fbAdapter.createSession(
                    buildDispatchInput(fbRoute.selected, fbRoute.effectiveMaxSpendUsd)
                  )
                )
              )
              if (fbAttempt._tag === "Success") {
                const nextHandle = fbAttempt.success
                const hopNotice = `${failedHarnessId} failed (${failureMessage}) -> fell back to ${nextHandle.resolvedHarness} (${nextHandle.resolvedModel})`
                const combinedNotice = previousNotice
                  ? `${previousNotice}; ${hopNotice}`
                  : hopNotice
                return {
                  handle: nextHandle,
                  fallbackNotice: combinedNotice
                }
              }
              failedHarnesses.set(
                fbRoute.selected.harness.trim().toLowerCase(),
                fbAttempt.failure.message
              )
            }
            return undefined
          })

        let initialHandle: SubagentHarnessSessionHandle | undefined
        let initialFallbackNotice: string | undefined = route.fallbackNotice

        const primaryAttempt = yield* Effect.result(
          withDispatchContext(
            request,
            selectedAdapter.createSession(buildDispatchInput(route.selected))
          )
        )
        if (primaryAttempt._tag === "Success") {
          initialHandle = primaryAttempt.success
        } else {
          const primaryErr = primaryAttempt.failure
          const eagerFallback = yield* acquireNextFallbackHandle(
            route.selected.harness,
            primaryErr.message,
            route.fallbackNotice
          )
          if (!eagerFallback) {
            return {
              ok: false as const,
              error: `Harness '${route.selected.harness}' failed: ${primaryErr.message}`
            }
          }
          initialHandle = eagerFallback.handle
          initialFallbackNotice = eagerFallback.fallbackNotice
        }

        let activeHandle: SubagentHarnessSessionHandle = initialHandle
        let latestFallbackNotice: string | undefined = initialFallbackNotice
        let completedTurns = 0

        const readHandoffExt = (): AcpExtendedSessionHandle =>
          activeHandle as SubagentHarnessSessionHandle & AcpExtendedSessionHandle

        const recordHostTurn = (
          userPrompt: string,
          assistantText: string,
          modifiedFiles: ReadonlyArray<string>
        ): void => {
          rememberAcpSessionTurn(hostSessionTurnHistory, request.subagentId, {
            userPrompt,
            assistantText,
            modifiedFiles
          })
          const extSid = activeHandle.getExternalSessionId?.()
          if (extSid) {
            rememberAcpSessionTurn(hostSessionTurnHistory, extSid, {
              userPrompt,
              assistantText,
              modifiedFiles
            })
          }
        }

        const runFirstTurnWithFallback = (
          candidateHandle: SubagentHarnessSessionHandle,
          userPrompt: string,
          turnOptions?: Parameters<DispatchedSubagentSession["streamTurn"]>[1]
        ): Stream.Stream<ChatTurnEvent, { readonly message: string }> => {
          let attemptToolCalls = 0
          let attemptMutated = false
          let emittedPartialChunks = false
          const touchedFiles = new Set<string>()

          return candidateHandle.session
            .streamTurn(userPrompt, turnOptions)
            .pipe(
              Stream.tap((event) =>
                Effect.sync(() => {
                  if (event._tag === "Delta" || event._tag === "ReasoningDelta") {
                    emittedPartialChunks = true
                  } else if (
                    event._tag === "ToolCallStart" ||
                    event._tag === "ToolCallReady"
                  ) {
                    attemptToolCalls += 1
                  } else if (event._tag === "ToolCallResult") {
                    attemptToolCalls += 1
                    if (event.mutated === true) {
                      attemptMutated = true
                    }
                  } else if (event._tag === "Done") {
                    completedTurns += 1
                    recordHostTurn(userPrompt, event.text, [...touchedFiles])
                  }
                })
              ),
              Stream.catch((err) =>
                Stream.unwrap(
                  Effect.gen(function* () {
                    const canFailover =
                      completedTurns === 0 &&
                      !turnOptions?.signal?.aborted &&
                      attemptToolCalls === 0 &&
                      !attemptMutated &&
                      isFallbackEligibleTurnFailure(err)

                    if (!canFailover) {
                      return Stream.fail(err)
                    }

                    if (candidateHandle.release) {
                      yield* candidateHandle.release().pipe(Effect.catchCause(() => Effect.void))
                    }

                    const next = yield* acquireNextFallbackHandle(
                      candidateHandle.resolvedHarness,
                      err.message,
                      latestFallbackNotice
                    )
                    if (!next) {
                      return Stream.fail(err)
                    }

                    activeHandle = next.handle
                    latestFallbackNotice = next.fallbackNotice

                    const transitionEvents: Array<ChatTurnEvent> = []
                    if (emittedPartialChunks) {
                      transitionEvents.push({
                        _tag: "SystemOneNotice",
                        component: "round_discard",
                        summary: "",
                        latencyMs: 0,
                        fallback: true
                      })
                    }
                    transitionEvents.push({
                      _tag: "SystemOneNotice",
                      component: next.handle.resolvedHarness,
                      summary: next.fallbackNotice,
                      latencyMs: 0,
                      fallback: true
                    })

                    return Stream.concat(
                      Stream.fromIterable(transitionEvents),
                      runFirstTurnWithFallback(next.handle, userPrompt, turnOptions)
                    )
                  })
                )
              )
            )
        }

        const wrappedSession: DispatchedSubagentSession = {
          streamTurn: (userPrompt, turnOptions) => {
            if (completedTurns > 0) {
              return activeHandle.session.streamTurn(userPrompt, turnOptions).pipe(
                Stream.tap((event) =>
                  Effect.sync(() => {
                    if (event._tag === "Done") {
                      completedTurns += 1
                      recordHostTurn(userPrompt, event.text, [])
                    }
                  })
                )
              )
            }
            return runFirstTurnWithFallback(activeHandle, userPrompt, turnOptions)
          },

          runTurn: (userPrompt, turnOptions) =>
            Effect.gen(function* () {
              let finalText = ""
              let finalReasoning = ""
              let finishReason: string | undefined
              let toolCallsCount = 0

              yield* wrappedSession.streamTurn(userPrompt, turnOptions).pipe(
                Stream.runForEach((event) =>
                  Effect.sync(() => {
                    if (event._tag === "Delta") {
                      finalText += event.text
                    } else if (event._tag === "ReasoningDelta") {
                      finalReasoning += event.text
                    } else if (
                      event._tag === "SystemOneNotice" &&
                      event.component === "round_discard"
                    ) {
                      finalText = ""
                      finalReasoning = ""
                    } else if (event._tag === "ToolCallStart") {
                      toolCallsCount += 1
                    } else if (event._tag === "Done") {
                      finalText = event.text
                      finalReasoning = event.reasoning
                      finishReason = event.finishReason
                    }
                  })
                )
              )

              return {
                text: finalText,
                reasoning: finalReasoning,
                ...(finishReason !== undefined ? { finishReason } : {}),
                toolCallsCount,
                harness: activeHandle.resolvedHarness,
                model: activeHandle.resolvedModel,
                ...(latestFallbackNotice ? { fallbackNotice: latestFallbackNotice } : {}),
                resumedViaHandoffFallback: Boolean(
                  readHandoffExt().getResumedViaHandoffFallback?.()
                )
              }
            })
        }

        // Preserve duck-typed methods on underlying `ChatSession` child handles
        // (`getContainerBinding`, `getSystemPrompt`, `getTools`, `getToolSurfaceMode`, etc.)
        // while intercepting `streamTurn` and `runTurn` for Turn 1 lazy `fallbackChain` failover.
        const proxiedSession: DispatchedSubagentSession = new Proxy(wrappedSession, {
          get(target, prop) {
            if (prop === "streamTurn" || prop === "runTurn") {
              return target[prop]
            }
            const inner = activeHandle.session as unknown as Record<PropertyKey, unknown>
            const val = inner[prop]
            return typeof val === "function"
              ? (val as (...args: ReadonlyArray<unknown>) => unknown).bind(inner)
              : val
          },
          has(target, prop) {
            return (
              Reflect.has(target, prop) ||
              Reflect.has(activeHandle.session as object, prop)
            )
          }
        })

        return {
          ok: true as const,
          session: proxiedSession,
          harness: activeHandle.resolvedHarness,
          model: activeHandle.resolvedModel,
          effort: activeHandle.resolvedEffort,
          billingSource: activeHandle.billingSource,
          localEndpoint: activeHandle.localEndpoint,
          fallbackNotice: latestFallbackNotice,
          quotaNotice: activeHandle.quotaNotice,
          resumedViaHandoffFallback: Boolean(readHandoffExt().getResumedViaHandoffFallback?.()),
          getExternalSessionId: () => activeHandle.getExternalSessionId?.(),
          getEstimatedUsd: () => activeHandle.getEstimatedUsd?.() ?? 0,
          getFallbackNotice: () => latestFallbackNotice,
          getResolvedHarness: () => activeHandle.resolvedHarness,
          getResolvedModel: () => activeHandle.resolvedModel,
          getResumedViaHandoffFallback: () =>
            Boolean(readHandoffExt().getResumedViaHandoffFallback?.()),
          getHandoffFallbackWarning: () => readHandoffExt().getHandoffFallbackWarning?.(),
          release: () => (activeHandle.release ? activeHandle.release() : Effect.void)
        }
      }),
    executeSlashCommand: (rawArgs) =>
      executeDelegationSlashCommandEffect(rawArgs, {
        store,
        getSessionSpentUsd: () => sessionSpentUsd,
        probeAvailabilities: refreshAvailabilities,
        setupAntigravity: () => antigravityController.setupReport()
      }),
    executeSlashCommandSync: (rawArgs) =>
      executeDelegationSlashCommandSync(rawArgs, {
        store,
        getSessionSpentUsd: () => sessionSpentUsd,
        getCachedAvailabilities: () => cachedAvailabilities,
        getAntigravitySetupReportSync: () => {
          const agy = cachedAvailabilities.find((a) => a.harness === "antigravity-acp")
          return agy
            ? `Google Antigravity Harness (antigravity-acp): ${agy.ready ? "READY" : "NOT READY"} — ${agy.unavailableReason ?? agy.statusSummary}`
            : "Google Antigravity Harness (antigravity-acp): probing status..."
        }
      }),
    dispose: () => antigravityController.dispose()
  }
}

export const delegatesCapabilities: DelegatesCapabilities = {
  delegatesEnabled: true,

  getAgentToolExtraParameters() {
    return {
      harness: {
        type: "string",
        description:
          "Optional subagent execution harness ('auto', 'psionic-local', 'psionic-cloud', or 'antigravity-acp'). Defaults to 'auto' (follows the user's Delegation Policy Statement)."
      },
      tier: {
        type: "string",
        enum: ["easy", "standard", "escalate"],
        description:
          "Optional task difficulty tier ('easy', 'standard', 'escalate') mapped through the user's Delegation Policy Statement."
      },
      resume: {
        type: "string",
        description:
          "Optional prior subagentId to resume an earlier subagent session on the same harness."
      }
    }
  },

  getBuiltinSlashCommands() {
    return [
      {
        name: "delegation",
        kind: "local",
        description:
          "Inspect or update your subagent delegation policy statement, USD caps, and harness preferences",
        argumentHint: "[set|prefer|budget|confirm|setup|history|revert|reset]"
      }
    ]
  },

  formatHarnessBadgePrefix(harness?: string) {
    const lower = harness?.trim().toLowerCase()
    if (!lower || lower === "psionic-local") return ""
    if (lower === "psionic-cloud") return "Ψ "
    if (lower === "antigravity-acp") return "Antigravity · "
    return `${harness!.trim()} · `
  },

  createSessionDelegationHost(options) {
    if (options.getDepth() > 0) return undefined
    return makeSessionDelegationHost(options)
  }
}
