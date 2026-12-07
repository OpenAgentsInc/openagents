// Firm reason: 1 (Effect v4 control-plane service for cross-project Global Attention Inbox routing rules and target-session routing, #14384).
import { randomBytes } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import type {
  AttentionRoutingRule,
  AttentionRoutingRulesResponse,
  CreateAttentionRoutingRuleRequest,
  InteractionRecord,
  RouteInteractionRequest,
  RouteInteractionResponse
} from "@openagentsinc/shared/interactions.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { InteractionService, InteractionServiceError } from "./InteractionService.ts"
import { hydrateAttentionRulesFromConvex } from "./proConvexReadThrough.ts"
import { ProjectWorkspaceStore, type ProjectWorkspaceStoreApi } from "./ProjectWorkspaceStore.ts"
import { SessionEventStore, type SessionEventStoreApi } from "./SessionEventStore.ts"
import { SessionHub, type SessionContext } from "./SessionHub.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"

export interface AttentionRoutingServiceApi {
  readonly listRules: (
    accountId: string
  ) => Effect.Effect<AttentionRoutingRulesResponse, InteractionServiceError>
  readonly upsertRule: (
    accountId: string,
    req: CreateAttentionRoutingRuleRequest
  ) => Effect.Effect<AttentionRoutingRule, InteractionServiceError>
  readonly deleteRule: (
    accountId: string,
    ruleId: string
  ) => Effect.Effect<{ readonly deleted: boolean }, InteractionServiceError>
  readonly routeInteraction: (
    accountId: string,
    interactionId: string,
    req: RouteInteractionRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<RouteInteractionResponse, InteractionServiceError>
  readonly autoRouteInteractionIfMatched: (
    accountId: string,
    interaction: InteractionRecord,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<InteractionRecord, InteractionServiceError>
}

const makeRuleId = (): string => `arule_${randomBytes(8).toString("hex")}`

const normalizePattern = (raw: string): string => raw.trim().toLowerCase()

const matchesRule = (rule: AttentionRoutingRule, ixn: InteractionRecord): boolean => {
  if (!rule.enabled) return false
  const pat = normalizePattern(rule.senderPattern)
  if (!pat) return false

  const candidates = [
    ixn.recipientRef ?? "",
    ixn.accountId,
    ...ixn.externalBindings.map((b) => b.recipient)
  ]
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0)

  const senderMatches =
    pat === "*" || candidates.some((c) => c === pat || c.includes(pat) || pat.includes(c))
  if (!senderMatches) return false

  if (rule.subjectContains && rule.subjectContains.trim().length > 0) {
    const sub = rule.subjectContains.trim().toLowerCase()
    const hay = `${ixn.title}\n${ixn.prompt}`.toLowerCase()
    if (!hay.includes(sub)) return false
  }
  return true
}

export const makeAttentionRoutingServiceImpl = (deps: {
  readonly interactions: InteractionService["Service"]
  readonly teamProjects: TeamProjectStoreApi
  readonly workspaceStore: ProjectWorkspaceStoreApi
  readonly eventStore: SessionEventStoreApi
  readonly hub: SessionHub["Service"]
  readonly convexClient?: ConvexAdminClientApi | null | undefined
}): AttentionRoutingServiceApi => {
  const { interactions, teamProjects, workspaceStore, eventStore, hub, convexClient } = deps
  const rulesByAccount = new Map<string, Map<string, AttentionRoutingRule>>()
  const hydratedAccounts = new Set<string>()
  const routedTargetOverrides = new Map<
    string,
    { readonly projectId: string; readonly conversationId: string; readonly updatedMs: number }
  >()

  const getAccountRuleMap = (accountId: string): Map<string, AttentionRoutingRule> => {
    let map = rulesByAccount.get(accountId)
    if (!map) {
      map = new Map()
      rulesByAccount.set(accountId, map)
    }
    return map
  }

  const verifyProjectAccess = (accountId: string, projectId: string) =>
    Effect.gen(function*() {
      const proj = yield* teamProjects
        .getProject(accountId, projectId)
        .pipe(Effect.catch(() => Effect.succeed(null)))
      if (!proj || proj.archived) {
        return yield* Effect.fail(
          new InteractionServiceError(`Target project "${projectId}" is not accessible.`, 403)
        )
      }
      return proj
    })

  const injectRoutedAskIntoConversation = (input: {
    readonly accountId: string
    readonly projectId: string
    readonly teamId?: string | null | undefined
    readonly conversationId: string
    readonly interaction: InteractionRecord
    readonly ctx?: SessionContext | undefined
  }) =>
    Effect.gen(function*() {
      const choiceLines = input.interaction.choices
        .map((c, idx) => `${idx + 1}. ${c.label}${c.recommended ? " (Recommended)" : ""}`)
        .join("\n")
      const routedPrompt = [
        `**[Routed Ask \`${input.interaction.interactionId}\`]** ${input.interaction.title}`,
        input.interaction.prompt,
        choiceLines ? `\nOptions:\n${choiceLines}` : ""
      ]
        .filter((s) => s.length > 0)
        .join("\n\n")

      yield* eventStore
        .ensureConversation(input.accountId, input.conversationId, {
          projectId: input.projectId,
          ...(input.teamId ? { teamId: input.teamId } : {})
        })
        .pipe(Effect.ignore)

      const turnId = makeTurnId()
      yield* eventStore
        .appendEvent(input.accountId, {
          conversation: input.conversationId,
          turn: turnId,
          event: { kind: "user_message", text: routedPrompt }
        })
        .pipe(Effect.ignore)

      const effectiveCtx: SessionContext = input.ctx ?? {
        accountId: input.accountId,
        accountKind: "person"
      }
      yield* hub
        .enqueueTurn(
          input.conversationId,
          {
            task: routedPrompt,
            model: "google/gemini-4-neon",
            effort: "medium",
            gated: false
          },
          effectiveCtx
        )
        .pipe(Effect.ignore)
    })

  const upsertRuleImpl: AttentionRoutingServiceApi["upsertRule"] = (accountId, req) =>
    Effect.gen(function*() {
      const senderPattern = req.senderPattern.trim()
      if (!senderPattern) {
        return yield* Effect.fail(
          new InteractionServiceError("senderPattern is required for a routing rule.", 400)
        )
      }
      yield* verifyProjectAccess(accountId, req.targetProjectId)

      const map = getAccountRuleMap(accountId)
      const norm = normalizePattern(senderPattern)
      const existing = [...map.values()].find(
        (r) =>
          normalizePattern(r.senderPattern) === norm &&
          (r.subjectContains ?? "") === (req.subjectContains?.trim() ?? "")
      )
      const nowMs = Date.now()
      const rule: AttentionRoutingRule = {
        ruleId: existing?.ruleId ?? makeRuleId(),
        accountId,
        senderPattern,
        ...(req.subjectContains?.trim() ? { subjectContains: req.subjectContains.trim() } : {}),
        targetProjectId: req.targetProjectId.trim(),
        ...(req.targetConversationId?.trim()
          ? { targetConversationId: req.targetConversationId.trim() }
          : {}),
        autoInject: req.autoInject ?? true,
        enabled: true,
        hitCount: existing?.hitCount ?? 0,
        createdMs: existing?.createdMs ?? nowMs,
        updatedMs: nowMs
      }
      map.set(rule.ruleId, rule)
      hydratedAccounts.add(accountId)
      if (convexClient) {
        yield* convexClient
          .mutation("projectPrimitives:upsertAttentionRoutingRuleInternal", {
            ruleId: rule.ruleId,
            accountId: rule.accountId,
            senderPattern: rule.senderPattern,
            ...(rule.subjectContains ? { subjectContains: rule.subjectContains } : {}),
            targetProjectId: rule.targetProjectId,
            ...(rule.targetConversationId
              ? { targetConversationId: rule.targetConversationId }
              : {}),
            autoInject: rule.autoInject,
            enabled: rule.enabled,
            hitCount: rule.hitCount,
            nowMs
          })
          .pipe(Effect.catch(() => Effect.void))
      }
      return rule
    })

  const ensureRulesHydrated = (accountId: string) =>
    Effect.gen(function*() {
      if (hydratedAccounts.has(accountId)) return getAccountRuleMap(accountId)
      hydratedAccounts.add(accountId)
      const map = getAccountRuleMap(accountId)
      if (convexClient) {
        const remote = yield* hydrateAttentionRulesFromConvex(convexClient, accountId)
        for (const r of remote) {
          if (!map.has(r.ruleId)) map.set(r.ruleId, r)
        }
      }
      return map
    })

  const listRulesImpl: AttentionRoutingServiceApi["listRules"] = (accountId) =>
    Effect.gen(function*() {
      const map = yield* ensureRulesHydrated(accountId)
      const rules = [...map.values()].sort((a, b) => b.updatedMs - a.updatedMs)
      return { rules }
    })

  const deleteRuleImpl: AttentionRoutingServiceApi["deleteRule"] = (accountId, ruleId) =>
    Effect.gen(function*() {
      const map = yield* ensureRulesHydrated(accountId)
      const cleanRuleId = ruleId.trim()
      const deletedLocal = map.delete(cleanRuleId)
      let deletedRemote = false
      if (convexClient) {
        deletedRemote = yield* convexClient
          .mutation<boolean>("projectPrimitives:deleteAttentionRoutingRuleInternal", {
            accountId,
            ruleId: cleanRuleId
          })
          .pipe(Effect.catch(() => Effect.succeed(false)))
      }
      return { deleted: deletedLocal || deletedRemote }
    })

  const resolveConversationIdForProject = (
    accountId: string,
    projectId: string,
    explicitConversationId?: string | undefined
  ) =>
    Effect.gen(function*() {
      const cleanConv = (explicitConversationId ?? "").trim()
      if (cleanConv) return cleanConv
      const ws = yield* workspaceStore
        .getWorkspace(accountId, projectId)
        .pipe(Effect.catch(() => Effect.succeed(null)))
      const coord = ws?.project.coordinatorConversationId
      if (coord && coord.trim().length > 0) return coord.trim()
      return `coord_${projectId}`
    })

  const routeInteractionImpl: AttentionRoutingServiceApi["routeInteraction"] = (
    accountId,
    interactionId,
    req,
    ctx
  ) =>
    Effect.gen(function*() {
      const proj = yield* verifyProjectAccess(accountId, req.targetProjectId)
      const inbox = yield* interactions.listAttentionInbox(accountId, { limit: 250 })
      let found = inbox.interactions.find((i) => i.interactionId === interactionId)
      if (!found && req.sourceProjectId) {
        const projList = yield* interactions
          .listProjectInteractions(accountId, req.sourceProjectId, { limit: 250 })
          .pipe(Effect.catch(() => Effect.succeed(null)))
        found = projList?.interactions.find((i) => i.interactionId === interactionId)
      }
      if (!found) {
        return yield* Effect.fail(new InteractionServiceError("Interaction not found", 404))
      }

      const targetConversationId = yield* resolveConversationIdForProject(
        accountId,
        proj.id,
        req.targetConversationId
      )

      yield* injectRoutedAskIntoConversation({
        accountId,
        projectId: proj.id,
        teamId: proj.teamId,
        conversationId: targetConversationId,
        interaction: found,
        ctx
      })

      const nowMs = Date.now()
      routedTargetOverrides.set(interactionId, {
        projectId: proj.id,
        conversationId: targetConversationId,
        updatedMs: nowMs
      })

      let createdRule: AttentionRoutingRule | undefined
      if (req.saveAsRule) {
        const inferredPattern =
          req.senderPattern?.trim() ||
          found.recipientRef?.trim() ||
          found.externalBindings[0]?.recipient ||
          found.accountId
        createdRule = yield* upsertRuleImpl(accountId, {
          senderPattern: inferredPattern,
          targetProjectId: proj.id,
          targetConversationId,
          autoInject: true
        })
      }

      const updatedInteraction = yield* interactions
        .retargetInteraction(accountId, interactionId, {
          projectId: proj.id,
          teamId: proj.teamId,
          targetConversationId
        })
        .pipe(
          Effect.catch(() =>
            Effect.succeed<InteractionRecord>({
              ...found,
              projectId: proj.id,
              targetKind: "conversation",
              targetId: targetConversationId,
              updatedMs: nowMs
            })
          )
        )

      return {
        interaction: updatedInteraction,
        routedProjectId: proj.id,
        routedConversationId: targetConversationId,
        ...(createdRule ? { createdRule } : {})
      }
    })

  const autoRouteInteractionIfMatchedImpl: AttentionRoutingServiceApi["autoRouteInteractionIfMatched"] =
    (accountId, interaction, ctx) =>
      Effect.gen(function*() {
        const map = getAccountRuleMap(accountId)
        const matching = [...map.values()].find((r) => matchesRule(r, interaction))
        if (!matching) {
          const override = routedTargetOverrides.get(interaction.interactionId)
          if (!override) return interaction
          return {
            ...interaction,
            projectId: override.projectId,
            targetKind: "conversation",
            targetId: override.conversationId,
            updatedMs: Math.max(interaction.updatedMs, override.updatedMs)
          }
        }

        const proj = yield* teamProjects
          .getProject(accountId, matching.targetProjectId)
          .pipe(Effect.catch(() => Effect.succeed(null)))
        if (!proj) return interaction

        const targetConversationId = yield* resolveConversationIdForProject(
          accountId,
          proj.id,
          matching.targetConversationId
        )

        if (matching.autoInject) {
          yield* injectRoutedAskIntoConversation({
            accountId,
            projectId: proj.id,
            teamId: proj.teamId,
            conversationId: targetConversationId,
            interaction,
            ctx
          })
        }

        const nowMs = Date.now()
        const bumped: AttentionRoutingRule = {
          ...matching,
          hitCount: matching.hitCount + 1,
          updatedMs: nowMs
        }
        map.set(bumped.ruleId, bumped)
        routedTargetOverrides.set(interaction.interactionId, {
          projectId: proj.id,
          conversationId: targetConversationId,
          updatedMs: nowMs
        })

        return {
          ...interaction,
          projectId: proj.id,
          targetKind: "conversation",
          targetId: targetConversationId,
          updatedMs: nowMs
        }
      })

  return {
    listRules: listRulesImpl,
    upsertRule: upsertRuleImpl,
    deleteRule: deleteRuleImpl,
    routeInteraction: routeInteractionImpl,
    autoRouteInteractionIfMatched: autoRouteInteractionIfMatchedImpl
  }
}

export class AttentionRoutingService extends Context.Service<
  AttentionRoutingService,
  AttentionRoutingServiceApi
>()("openagents/AttentionRoutingService") {
  static readonly layerMemory = (opts?: {
    readonly convexClient?: ConvexAdminClientApi | null | undefined
  }) =>
    Layer.effect(
      AttentionRoutingService,
      Effect.gen(function*() {
        const interactions = yield* InteractionService
        const teamProjects = yield* TeamProjectStore
        const workspaceStore = yield* ProjectWorkspaceStore
        const eventStore = yield* SessionEventStore
        const hub = yield* SessionHub
        return AttentionRoutingService.of(
          makeAttentionRoutingServiceImpl({
            interactions,
            teamProjects,
            workspaceStore,
            eventStore,
            hub,
            convexClient: opts?.convexClient ?? null
          })
        )
      })
    )

  static readonly layer = AttentionRoutingService.layerMemory()

  static readonly layerFromEnv = Layer.unwrap(
    Effect.gen(function*() {
      const env = resolveConvexAdminEnv()
      if (!env) {
        return AttentionRoutingService.layer
      }
      return Layer.effect(
        AttentionRoutingService,
        Effect.gen(function*() {
          const convexClient = yield* ConvexAdminClient
          const interactions = yield* InteractionService
          const teamProjects = yield* TeamProjectStore
          const workspaceStore = yield* ProjectWorkspaceStore
          const eventStore = yield* SessionEventStore
          const hub = yield* SessionHub
          return AttentionRoutingService.of(
            makeAttentionRoutingServiceImpl({
              interactions,
              teamProjects,
              workspaceStore,
              eventStore,
              hub,
              convexClient
            })
          )
        })
      ).pipe(
        Layer.provide(
          ConvexAdminClient.layer({
            convexUrl: env.convexUrl,
            deployKey: env.deployKey
          })
        )
      )
    })
  )
}
