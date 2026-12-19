/**
 * Live `#capabilities/delegates` adapter enabled ONLY in Psionic Code v0.3+
 * (`--conditions=psionic-delegates` or `--conditions=psionic-cloud`).
 *
 * Never imported in `v0.2` (`local-psionic`) builds.
 */
import * as Effect from "effect/Effect"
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
  type SubagentHarnessDispatchInput
} from "../chat/subagentHarnesses.ts"
import { matchCatalogModel, optionToEndpoint } from "../chat/provider.ts"
import { resolveSubagentReasoningEffort } from "../chat/subagent.ts"
import { createPsionicCloudHarnessAdapter } from "../chat/harnesses/psionicCloudHarness.ts"
import { createAntigravityHarnessController } from "../delegates/antigravityHarnessAdapter.ts"
import { loadConfiguredGenericAcpHarnesses } from "../delegates/genericAcpHarness.ts"
import type {
  CreateSessionDelegationHostOptions,
  DelegatesCapabilities,
  SessionDelegationDispatchRequest,
  SessionDelegationHost
} from "./delegates.types.ts"

function createLocalPsionicAdapter(
  options: CreateSessionDelegationHostOptions,
  getActiveDispatchRequest: () => SessionDelegationDispatchRequest | undefined
): SubagentHarnessAdapter {
  return {
    id: "psionic-local",
    displayName: "Local Psionic",
    billingSource: "local-free",
    probeAvailability: () =>
      Effect.sync(() => {
        const ep = options.getEndpoint()
        const catalog = options.getCatalog()
        const localModels = catalog
          .filter((m) => m.status === "live" || m.provider.startsWith("psionic-"))
          .map((m) => ({
            id: m.id,
            label: m.label,
            aliases: [...(m.aliases ?? [])]
          }))
        const models =
          localModels.length > 0
            ? localModels
            : [{ id: ep.model, label: ep.model, aliases: ["pq4a", "local"] }]
        return {
          harness: "psionic-local",
          displayName: "Local Psionic",
          ready: true,
          billingSource: "local-free",
          models,
          statusSummary: `$0.00 · ${ep.model} (${ep.provider})`
        } satisfies SubagentHarnessAvailability
      }),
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
        let resolvedEndpoint = parentEndpoint
        const requestedModel = input.target.model?.trim()
        if (requestedModel && requestedModel.length > 0 && requestedModel !== "inherit") {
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
    {
      harness: "psionic-local",
      displayName: "Local Psionic",
      ready: true,
      billingSource: "local-free",
      models: [{ id: options.getEndpoint().model, label: options.getEndpoint().model, aliases: ["pq4a"] }],
      statusSummary: `$0.00 · ${options.getEndpoint().model}`
    }
  ]
  let sessionSpentUsd = 0
  let hasConfirmedPaidInSession = false
  let advisorHint: string | undefined
  const externalSessionIds = new Map<string, string>()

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
      return formatDelegationPolicyPromptSection({
        snapshot: store.getEffective(),
        availabilities: cachedAvailabilities,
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
        // When no user/project/session delegation policy has been customized yet AND the parent
        // session is ALREADY running on OpenAgents Cloud (explicit `--cloud` / cloud parent model),
        // preserve seamless OpenAgents Cloud subagent model selection (`neon`/`carbon`) without
        // blocking on local-first defaults. Local PQ4A parents remain strictly fail-closed
        // (`allowPaidCredits: false`, `allowExternalHarness: false`) until the user opts in.
        const parentIsAlreadyCloud =
          parentEndpoint.provider === "openagents" || options.getMode() === "cloud"
        const explicitLegacyCloudModelRequest =
          snapshot.activeScope === "default" &&
          options.getCloudAuth() !== undefined &&
          options.getMode() !== "local" &&
          request.requestedHarness === undefined &&
          request.tier === undefined &&
          typeof request.requestedModel === "string" &&
          request.requestedModel.trim().length > 0 &&
          request.requestedModel.trim().toLowerCase() !== "inherit"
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
                    { harness: "psionic-local" as const, model: parentEndpoint.model }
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
              {
                harness: "psionic-local",
                displayName: "Local Psionic",
                ready: true,
                billingSource: "local-free",
                models: [{ id: parentEndpoint.model, label: parentEndpoint.model, aliases: ["pq4a"] }],
                statusSummary: `$0.00 · ${parentEndpoint.model}`
              },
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

        const buildDispatchInput = (target = route.selected): SubagentHarnessDispatchInput => ({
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
          maxSpendUsd: route.effectiveMaxSpendUsd,
          sidechainWriter: request.sidechainWriter
        })

        currentDispatchReq = request
        try {
          const primaryAttempt = yield* Effect.result(
            selectedAdapter.createSession(buildDispatchInput(route.selected))
          )
          if (primaryAttempt._tag === "Success") {
            const handle = primaryAttempt.success
            return {
              ok: true as const,
              session: handle.session,
              harness: handle.resolvedHarness,
              model: handle.resolvedModel,
              effort: handle.resolvedEffort,
              billingSource: handle.billingSource,
              localEndpoint: handle.localEndpoint,
              fallbackNotice: route.fallbackNotice,
              quotaNotice: handle.quotaNotice,
              getExternalSessionId: handle.getExternalSessionId,
              getEstimatedUsd: handle.getEstimatedUsd,
              release: handle.release
            }
          }

          // Runtime fallback if primary harness failed at launch/quota time
          const primaryErr = primaryAttempt.failure
          for (const fb of snapshot.policy.defaults.fallbackChain) {
            if (fb.harness.toLowerCase() === route.selected.harness.toLowerCase()) continue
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
                policy: snapshot.policy,
                managedCeiling: snapshot.layers.managed,
                availabilities: availabilities.map((a) =>
                  a.harness.toLowerCase() === route.selected.harness.toLowerCase()
                    ? { ...a, ready: false, unavailableReason: primaryErr.message }
                    : a
                ),
                sessionSpentUsd,
                hasConfirmedPaidInSession,
                permissionMode: request.permissionMode,
                onApprovalRequest: request.onApprovalRequest
              }
            )
            if (!fbRoute.ok) continue
            const fbAdapter = registry.get(fbRoute.selected.harness)
            if (!fbAdapter) continue
            const fbAttempt = yield* Effect.result(
              fbAdapter.createSession(buildDispatchInput(fbRoute.selected))
            )
            if (fbAttempt._tag === "Success") {
              const handle = fbAttempt.success
              return {
                ok: true as const,
                session: handle.session,
                harness: handle.resolvedHarness,
                model: handle.resolvedModel,
                effort: handle.resolvedEffort,
                billingSource: handle.billingSource,
                localEndpoint: handle.localEndpoint,
                fallbackNotice: `${route.selected.harness} failed (${primaryErr.message}) -> fell back to ${handle.resolvedHarness} (${handle.resolvedModel})`,
                quotaNotice: handle.quotaNotice,
                getExternalSessionId: handle.getExternalSessionId,
                getEstimatedUsd: handle.getEstimatedUsd,
                release: handle.release
              }
            }
          }

          return {
            ok: false as const,
            error: `Harness '${route.selected.harness}' failed: ${primaryErr.message}`
          }
        } finally {
          currentDispatchReq = undefined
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
