// Effect v4.2.0 Operator Role Service: CRUD, 10 built-in template instantiation,
// onboarding discovery, first-use tool consent tracking, and multi-Operator handoff dispatch (Phase O1 #14563).
import { randomUUID } from "node:crypto"
import { Clock, Context, Effect, Layer, Ref, Semaphore } from "effect"
import { evaluateOperatorHandoffPolicy } from "@openagentsinc/shared/operator-identity-policy.ts"
import {
  DEFAULT_OPERATOR_AMBIENT_THRESHOLD,
  getOperatorRoleTemplate,
  instantiateStarterGoalsFromTemplate,
  OPERATOR_ROLE_TEMPLATES,
  OperatorRoleError,
  type DispatchOperatorHandoffRequest,
  type HireOperatorRequest,
  type OperatorDiscoveryResult,
  type OperatorFirstMonthGoal,
  type OperatorHandoffEnvelope,
  type OperatorRoleSpec,
  type OperatorStatus,
  type StakeholderPreferenceNode,
  type UpdateOperatorRequest
} from "@openagentsinc/shared/operator-roles.ts"
import { PromiseLedgerService } from "./PromiseLedgerService.ts"

const MIN_AMBIENT_THRESHOLD = 0.6
const MAX_AMBIENT_THRESHOLD = 0.95
const DEFAULT_HANDOFF_DUE_OFFSET_MS = 24 * 60 * 60 * 1_000
const DEFAULT_DISCOVERY_PROMISE_DUE_MS = 7 * 24 * 60 * 60 * 1_000

export interface OperatorRoleServiceApi {
  readonly listOperators: (teamId: string) => Effect.Effect<ReadonlyArray<OperatorRoleSpec>>
  readonly getOperator: (
    teamId: string,
    operatorId: string
  ) => Effect.Effect<OperatorRoleSpec, OperatorRoleError>
  readonly findOperatorByEmail: (
    emailAddress: string
  ) => Effect.Effect<OperatorRoleSpec | null>
  readonly hireOperator: (
    teamId: string,
    hiredByAccountId: string,
    req: HireOperatorRequest
  ) => Effect.Effect<
    {
      readonly operator: OperatorRoleSpec
      readonly discovery: OperatorDiscoveryResult | null
    },
    OperatorRoleError
  >
  readonly updateOperator: (
    teamId: string,
    operatorId: string,
    req: UpdateOperatorRequest
  ) => Effect.Effect<OperatorRoleSpec, OperatorRoleError>
  readonly setOperatorStatus: (
    teamId: string,
    operatorId: string,
    status: OperatorStatus
  ) => Effect.Effect<OperatorRoleSpec, OperatorRoleError>
  readonly recordToolApproval: (
    teamId: string,
    operatorId: string,
    toolName: string
  ) => Effect.Effect<ReadonlyArray<string>, OperatorRoleError>
  readonly isToolApprovedForOperator: (
    teamId: string,
    operatorId: string,
    toolName: string
  ) => Effect.Effect<boolean>
  readonly runOnboardingDiscovery: (
    teamId: string,
    operatorId: string,
    opts?: {
      readonly managerAccountId?: string | undefined
      readonly managerDisplayName?: string | undefined
      readonly managerEmail?: string | undefined
    }
  ) => Effect.Effect<OperatorDiscoveryResult, OperatorRoleError>
  readonly dispatchHandoff: (
    teamId: string,
    req: DispatchOperatorHandoffRequest
  ) => Effect.Effect<OperatorHandoffEnvelope, OperatorRoleError>
  readonly listHandoffs: (
    teamId: string,
    operatorId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<OperatorHandoffEnvelope>>
  readonly completeHandoff: (
    teamId: string,
    handoffId: string,
    closedEvidenceRef: string
  ) => Effect.Effect<OperatorHandoffEnvelope, OperatorRoleError>
}

const clampAmbientThreshold = (raw: number | undefined, fallback: number): number => {
  if (raw === undefined || !Number.isFinite(raw)) return fallback
  return Math.min(MAX_AMBIENT_THRESHOLD, Math.max(MIN_AMBIENT_THRESHOLD, raw))
}

export class OperatorRoleService extends Context.Service<
  OperatorRoleService,
  OperatorRoleServiceApi
>()("openagents/OperatorRoleService") {
  static readonly Live = Layer.effect(
    OperatorRoleService,
    Effect.gen(function*() {
      const promises = yield* PromiseLedgerService
      const operatorsRef = yield* Ref.make<ReadonlyMap<string, OperatorRoleSpec>>(new Map())
      const handoffsRef = yield* Ref.make<ReadonlyMap<string, OperatorHandoffEnvelope>>(new Map())
      const approvedToolsRef = yield* Ref.make<ReadonlyMap<string, ReadonlySet<string>>>(new Map())
      const writeLock = yield* Semaphore.make(1)

      const getOperatorUnlocked = Effect.fn("OperatorRoleService.getOperatorUnlocked")(function*(
        teamId: string,
        operatorId: string
      ) {
        const all = yield* Ref.get(operatorsRef)
        const found = all.get(operatorId)
        if (!found || found.teamId !== teamId) {
          return yield* Effect.fail(
            new OperatorRoleError({
              code: "not_found",
              status: 404,
              message: `Operator ${operatorId} not found in team ${teamId}.`
            })
          )
        }
        return found
      })

      const listOperators = Effect.fn("OperatorRoleService.listOperators")(function*(teamId: string) {
        const all = yield* Ref.get(operatorsRef)
        return [...all.values()]
          .filter((op) => op.teamId === teamId)
          .sort((a, b) => a.createdMs - b.createdMs)
      })

      const getOperator = Effect.fn("OperatorRoleService.getOperator")(function*(
        teamId: string,
        operatorId: string
      ) {
        return yield* getOperatorUnlocked(teamId, operatorId)
      })

      const findOperatorByEmail = Effect.fn("OperatorRoleService.findOperatorByEmail")(function*(
        emailAddress: string
      ) {
        const target = emailAddress.trim().toLowerCase()
        if (target.length === 0) return null
        const all = yield* Ref.get(operatorsRef)
        for (const op of all.values()) {
          if (
            op.status !== "offboarded" &&
            op.inbox !== null &&
            op.inbox.enabled &&
            op.inbox.emailAddress.trim().toLowerCase() === target
          ) {
            return op
          }
        }
        return null
      })

      const runOnboardingDiscoveryInternal = Effect.fn(
        "OperatorRoleService.runOnboardingDiscoveryInternal"
      )(function*(
        operator: OperatorRoleSpec,
        opts?: {
          readonly managerAccountId?: string | undefined
          readonly managerDisplayName?: string | undefined
          readonly managerEmail?: string | undefined
        }
      ) {
        const nowMs = yield* Clock.currentTimeMillis
        const discoveredStakeholders: Array<StakeholderPreferenceNode> = [...operator.stakeholderMap]
        const managerAcct = opts?.managerAccountId ?? operator.hiredByAccountId
        if (!discoveredStakeholders.some((s) => s.accountId === managerAcct)) {
          discoveredStakeholders.push({
            stakeholderId: `stk_${randomUUID().replace(/-/g, "").slice(0, 10)}`,
            accountId: managerAcct,
            ...(opts?.managerEmail ? { email: opts.managerEmail } : {}),
            displayName: opts?.managerDisplayName ?? "Hiring Manager",
            orgRole: "Hiring Manager",
            ownedDomains: [operator.roleTitle],
            communicationStyleNotes: ["Decision up front; keep updates concise and grounded."],
            reviewAuthorityDomains: ["high_stakes_approvals", "external_commitments"],
            updatedMs: nowMs
          })
        }

        const createdPromiseIds: Array<string> = []
        for (const goal of operator.firstMonthGoals.slice(0, 2)) {
          const prm = yield* promises.createPromise(operator.teamId, {
            operatorId: operator.operatorId,
            title: goal.title,
            outcomeDefinition: goal.successCriteria,
            sourceSurface: "web",
            sourceThreadRef: `onboarding:${operator.operatorId}:${goal.goalId}`,
            promisedToLabel: opts?.managerDisplayName ?? "Hiring Manager",
            dueAtMs: goal.targetByMs ?? nowMs + DEFAULT_DISCOVERY_PROMISE_DUE_MS
          })
          createdPromiseIds.push(prm.promiseId)
        }

        const updatedOperator: OperatorRoleSpec = {
          ...operator,
          stakeholderMap: discoveredStakeholders,
          status: operator.status === "onboarding" ? "active" : operator.status,
          updatedMs: nowMs
        }
        yield* Ref.update(operatorsRef, (current) => {
          const next = new Map(current)
          next.set(updatedOperator.operatorId, updatedOperator)
          return next
        })

        const channelCount = operator.ownedSlackChannelIds.length
        const projectCount = operator.boundProjectIds.length
        const introPlanMarkdown =
          `${operator.displayName} is ready in ${operator.executionTarget === "self_hosted_agent_q" ? "Self-Hosted Agent Q (Local Psionic)" : "OpenAgents Cloud"} mode ` +
          `covering ${channelCount} Slack channel(s) and ${projectCount} project(s). ` +
          `Mission: ${operator.mission} ` +
          `Seeded ${createdPromiseIds.length} initial first-week promise(s) and ${discoveredStakeholders.length} stakeholder preference node(s) awaiting manager sign-off (zero uninvited channel posts sent).`

        yield* Effect.logInfo("Completed operator onboarding discovery").pipe(
          Effect.annotateLogs({
            teamId: operator.teamId,
            operatorId: operator.operatorId,
            promiseCount: createdPromiseIds.length
          })
        )

        return {
          operatorId: operator.operatorId,
          teamId: operator.teamId,
          introPlanMarkdown,
          discoveredStakeholders,
          createdPromiseIds,
          completedAtMs: nowMs
        } satisfies OperatorDiscoveryResult
      })

      const hireOperator = Effect.fn("OperatorRoleService.hireOperator")(function*(
        teamId: string,
        hiredByAccountId: string,
        req: HireOperatorRequest
      ) {
        const cleanTeamId = teamId.trim()
        const cleanHirer = hiredByAccountId.trim()
        if (!cleanTeamId || !cleanHirer) {
          return yield* Effect.fail(
            new OperatorRoleError({
              code: "invalid_payload",
              status: 400,
              message: "teamId and hiredByAccountId are required to hire an Operator."
            })
          )
        }

        const template =
          req.templateId === "custom" ? undefined : getOperatorRoleTemplate(req.templateId)
        if (req.templateId !== "custom" && !template) {
          return yield* Effect.fail(
            new OperatorRoleError({
              code: "invalid_payload",
              status: 400,
              message: `Unknown operator templateId "${req.templateId}".`
            })
          )
        }

        const nowMs = yield* Clock.currentTimeMillis
        const operatorId = `opr_${randomUUID().replace(/-/g, "").slice(0, 12)}`
        const managedAgentId = `agent_${randomUUID().replace(/-/g, "").slice(0, 12)}`

        const displayName = (req.displayName ?? template?.defaultDisplayName ?? "").trim()
        const roleTitle = (req.roleTitle ?? template?.defaultRoleTitle ?? "").trim()
        const mission = (req.mission ?? template?.defaultMission ?? "").trim()
        if (!displayName || !roleTitle || !mission) {
          return yield* Effect.fail(
            new OperatorRoleError({
              code: "invalid_payload",
              status: 400,
              message: "Custom Operators require non-empty displayName, roleTitle, and mission."
            })
          )
        }

        const firstMonthGoals: ReadonlyArray<OperatorFirstMonthGoal> = req.firstMonthGoals
          ? req.firstMonthGoals.map((g, idx) => ({
              goalId: `goal_${idx + 1}`,
              title: g.title.trim(),
              successCriteria: g.successCriteria.trim(),
              priority: g.priority ?? "p1",
              status: "not_started" as const,
              ...(g.ownerHumanSlackUserId ? { ownerHumanSlackUserId: g.ownerHumanSlackUserId } : {}),
              ...(g.targetByMs !== undefined ? { targetByMs: g.targetByMs } : {}),
              updatedMs: nowMs
            }))
          : template
            ? instantiateStarterGoalsFromTemplate(template, nowMs)
            : []

        const budgetMicros = Math.max(
          0,
          Math.floor(req.monthlyBudgetUsdMicros ?? template?.defaultMonthlyBudgetUsdMicros ?? 50_000_000)
        )

        const spec: OperatorRoleSpec = {
          operatorId,
          teamId: cleanTeamId,
          managedAgentId,
          templateId: req.templateId,
          displayName,
          roleTitle,
          mission,
          jobDescriptionMarkdown: (
            req.jobDescriptionMarkdown ??
            template?.defaultJobDescriptionMarkdown ??
            mission
          ).trim(),
          firstMonthGoals,
          stakeholderMap: req.stakeholderMap ?? [],
          boundProjectIds: req.boundProjectIds ?? [],
          ownedSlackChannelIds: req.ownedSlackChannelIds ?? [],
          inbox: req.inbox ?? null,
          delegationRoutes: req.delegationRoutes ?? [],
          executionTarget: req.executionTarget ?? template?.defaultExecutionTarget ?? "cloud",
          baseModel: (req.baseModel ?? template?.defaultBaseModel ?? "gemini-4-neon").trim(),
          companyLoraAdapterId: null,
          companyLoraSha256: null,
          ambientInterjectThreshold: clampAmbientThreshold(
            req.ambientInterjectThreshold,
            template?.defaultAmbientThreshold ?? DEFAULT_OPERATOR_AMBIENT_THRESHOLD
          ),
          monthlyBudgetUsdMicros: budgetMicros,
          spentMonthUsdMicros: 0,
          status: req.runOnboardingDiscovery ? "onboarding" : "active",
          hiredByAccountId: cleanHirer,
          createdMs: nowMs,
          updatedMs: nowMs
        }

        return yield* writeLock.withPermits(1)(
          Effect.gen(function*() {
            yield* Ref.update(operatorsRef, (current) => {
              const next = new Map(current)
              next.set(spec.operatorId, spec)
              return next
            })
            yield* Effect.logInfo("Hired company-aligned Operator").pipe(
              Effect.annotateLogs({
                teamId: cleanTeamId,
                operatorId: spec.operatorId,
                templateId: spec.templateId
              })
            )
            if (req.runOnboardingDiscovery) {
              const discovery = yield* runOnboardingDiscoveryInternal(spec, {
                managerAccountId: cleanHirer
              })
              const refreshed = yield* getOperatorUnlocked(cleanTeamId, spec.operatorId)
              return { operator: refreshed, discovery }
            }
            return { operator: spec, discovery: null }
          })
        )
      })

      const updateOperator = Effect.fn("OperatorRoleService.updateOperator")(function*(
        teamId: string,
        operatorId: string,
        req: UpdateOperatorRequest
      ) {
        const nowMs = yield* Clock.currentTimeMillis
        return yield* writeLock.withPermits(1)(
          Effect.gen(function*() {
            const existing = yield* getOperatorUnlocked(teamId, operatorId)
            const updated: OperatorRoleSpec = {
              ...existing,
              displayName: req.displayName !== undefined ? req.displayName.trim() : existing.displayName,
              roleTitle: req.roleTitle !== undefined ? req.roleTitle.trim() : existing.roleTitle,
              mission: req.mission !== undefined ? req.mission.trim() : existing.mission,
              jobDescriptionMarkdown:
                req.jobDescriptionMarkdown !== undefined
                  ? req.jobDescriptionMarkdown.trim()
                  : existing.jobDescriptionMarkdown,
              firstMonthGoals: req.firstMonthGoals ?? existing.firstMonthGoals,
              stakeholderMap: req.stakeholderMap ?? existing.stakeholderMap,
              boundProjectIds: req.boundProjectIds ?? existing.boundProjectIds,
              ownedSlackChannelIds: req.ownedSlackChannelIds ?? existing.ownedSlackChannelIds,
              inbox: req.inbox !== undefined ? req.inbox : existing.inbox,
              delegationRoutes: req.delegationRoutes ?? existing.delegationRoutes,
              executionTarget: req.executionTarget ?? existing.executionTarget,
              baseModel: req.baseModel !== undefined ? req.baseModel.trim() : existing.baseModel,
              ambientInterjectThreshold: clampAmbientThreshold(
                req.ambientInterjectThreshold,
                existing.ambientInterjectThreshold
              ),
              monthlyBudgetUsdMicros:
                req.monthlyBudgetUsdMicros !== undefined
                  ? Math.max(0, Math.floor(req.monthlyBudgetUsdMicros))
                  : existing.monthlyBudgetUsdMicros,
              status: req.status ?? existing.status,
              updatedMs: nowMs
            }
            yield* Ref.update(operatorsRef, (current) => {
              const next = new Map(current)
              next.set(operatorId, updated)
              return next
            })
            return updated
          })
        )
      })

      const setOperatorStatus = Effect.fn("OperatorRoleService.setOperatorStatus")(function*(
        teamId: string,
        operatorId: string,
        status: OperatorStatus
      ) {
        return yield* updateOperator(teamId, operatorId, { status })
      })

      const recordToolApproval = Effect.fn("OperatorRoleService.recordToolApproval")(function*(
        teamId: string,
        operatorId: string,
        toolName: string
      ) {
        const cleanTool = toolName.trim().toLowerCase()
        if (cleanTool.length === 0) {
          return yield* Effect.fail(
            new OperatorRoleError({
              code: "invalid_payload",
              status: 400,
              message: "toolName must be non-empty."
            })
          )
        }
        yield* getOperatorUnlocked(teamId, operatorId)
        const key = `${teamId}:${operatorId}`
        return yield* writeLock.withPermits(1)(
          Effect.gen(function*() {
            let nextTools: ReadonlyArray<string> = []
            yield* Ref.update(approvedToolsRef, (current) => {
              const next = new Map(current)
              const set = new Set(current.get(key) ?? [])
              set.add(cleanTool)
              next.set(key, set)
              nextTools = [...set].sort()
              return next
            })
            return nextTools
          })
        )
      })

      const isToolApprovedForOperator = Effect.fn("OperatorRoleService.isToolApprovedForOperator")(
        function*(teamId: string, operatorId: string, toolName: string) {
          const map = yield* Ref.get(approvedToolsRef)
          const set = map.get(`${teamId}:${operatorId}`)
          return set ? set.has(toolName.trim().toLowerCase()) : false
        }
      )

      const runOnboardingDiscovery = Effect.fn("OperatorRoleService.runOnboardingDiscovery")(
        function*(
          teamId: string,
          operatorId: string,
          opts?: {
            readonly managerAccountId?: string | undefined
            readonly managerDisplayName?: string | undefined
            readonly managerEmail?: string | undefined
          }
        ) {
          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const operator = yield* getOperatorUnlocked(teamId, operatorId)
              return yield* runOnboardingDiscoveryInternal(operator, opts)
            })
          )
        }
      )

      const dispatchHandoff = Effect.fn("OperatorRoleService.dispatchHandoff")(function*(
        teamId: string,
        req: DispatchOperatorHandoffRequest
      ) {
        const nowMs = yield* Clock.currentTimeMillis
        return yield* writeLock.withPermits(1)(
          Effect.gen(function*() {
            const fromOp = yield* getOperatorUnlocked(teamId, req.fromOperatorId)
            const toOp = yield* getOperatorUnlocked(teamId, req.toOperatorId)

            let depth = req.depth ?? 1
            let ancestryIds: ReadonlyArray<string> = req.ancestryIds ?? [fromOp.operatorId]
            let senderTainted = req.tainted

            if (req.parentHandoffId) {
              const allHandoffs = yield* Ref.get(handoffsRef)
              const parent = allHandoffs.get(req.parentHandoffId)
              if (!parent || parent.teamId !== teamId) {
                return yield* Effect.fail(
                  new OperatorRoleError({
                    code: "not_found",
                    status: 404,
                    message: `Parent handoff ${req.parentHandoffId} not found in team ${teamId}.`
                  })
                )
              }
              depth = parent.depth + 1
              ancestryIds = [...parent.ancestryIds, fromOp.operatorId]
              senderTainted = parent.tainted || req.tainted
            }

            const verdict = evaluateOperatorHandoffPolicy({
              fromOperatorId: fromOp.operatorId,
              toOperatorId: toOp.operatorId,
              depth,
              ancestryIds,
              senderTainted,
              externalInput: req.tainted
            })

            if (!verdict.admitted) {
              const code =
                verdict.reason === "handoff_depth_exceeded"
                  ? "handoff_depth_exceeded"
                  : verdict.reason === "handoff_cycle_detected" || verdict.reason === "handoff_self_loop"
                    ? "handoff_cycle_detected"
                    : "invalid_payload"
              return yield* Effect.fail(
                new OperatorRoleError({
                  code,
                  status: code === "invalid_payload" ? 400 : 409,
                  message: `Multi-Operator handoff rejected by #authority policy (${verdict.reason}).`
                })
              )
            }

            let correlationPromiseId = req.correlationPromiseId?.trim() ?? ""
            if (correlationPromiseId.length === 0) {
              const createdPromise = yield* promises.createPromise(teamId, {
                operatorId: fromOp.operatorId,
                title: `Handoff to ${toOp.displayName}: ${req.title}`,
                outcomeDefinition:
                  req.acceptanceCriteria.join("; ") || req.scopedProblemStatement,
                sourceSurface: "web",
                sourceThreadRef: `handoff:${fromOp.operatorId}->${toOp.operatorId}`,
                promisedToLabel: toOp.displayName,
                status: "waiting_on_operator",
                dueAtMs: nowMs + DEFAULT_HANDOFF_DUE_OFFSET_MS
              })
              correlationPromiseId = createdPromise.promiseId
            }

            const matchingRoute = fromOp.delegationRoutes.find(
              (r) => r.targetOperatorId === toOp.operatorId
            )
            const needsHumanReview =
              verdict.propagatedTainted || Boolean(matchingRoute?.requireHumanReviewBeforeDispatch)

            const envelope: OperatorHandoffEnvelope = {
              handoffId: `hnd_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
              fromOperatorId: fromOp.operatorId,
              toOperatorId: toOp.operatorId,
              teamId,
              depth,
              ancestryIds: [...ancestryIds],
              correlationPromiseId,
              title: req.title.trim(),
              evidenceLinks: [...req.evidenceLinks],
              scopedProblemStatement: req.scopedProblemStatement.trim(),
              acceptanceCriteria: [...req.acceptanceCriteria],
              tainted: verdict.propagatedTainted,
              status: needsHumanReview ? "awaiting_human_approval" : "dispatched",
              createdMs: nowMs,
              updatedMs: nowMs
            }

            yield* Ref.update(handoffsRef, (current) => {
              const next = new Map(current)
              next.set(envelope.handoffId, envelope)
              return next
            })

            yield* Effect.logInfo("Dispatched multi-Operator handoff").pipe(
              Effect.annotateLogs({
                teamId,
                handoffId: envelope.handoffId,
                fromOperatorId: fromOp.operatorId,
                toOperatorId: toOp.operatorId,
                depth,
                tainted: envelope.tainted
              })
            )

            return envelope
          })
        )
      })

      const listHandoffs = Effect.fn("OperatorRoleService.listHandoffs")(function*(
        teamId: string,
        operatorId?: string | undefined
      ) {
        const all = yield* Ref.get(handoffsRef)
        return [...all.values()]
          .filter(
            (h) =>
              h.teamId === teamId &&
              (!operatorId || h.fromOperatorId === operatorId || h.toOperatorId === operatorId)
          )
          .sort((a, b) => b.createdMs - a.createdMs)
      })

      const completeHandoff = Effect.fn("OperatorRoleService.completeHandoff")(function*(
        teamId: string,
        handoffId: string,
        closedEvidenceRef: string
      ) {
        const nowMs = yield* Clock.currentTimeMillis
        return yield* writeLock.withPermits(1)(
          Effect.gen(function*() {
            const all = yield* Ref.get(handoffsRef)
            const existing = all.get(handoffId)
            if (!existing || existing.teamId !== teamId) {
              return yield* Effect.fail(
                new OperatorRoleError({
                  code: "not_found",
                  status: 404,
                  message: `Handoff ${handoffId} not found in team ${teamId}.`
                })
              )
            }
            yield* promises.verifyPromise(teamId, existing.correlationPromiseId, closedEvidenceRef)
            const completed: OperatorHandoffEnvelope = {
              ...existing,
              status: "completed",
              closedEvidenceRef: closedEvidenceRef.trim(),
              updatedMs: nowMs
            }
            yield* Ref.update(handoffsRef, (current) => {
              const next = new Map(current)
              next.set(handoffId, completed)
              return next
            })
            return completed
          })
        )
      })

      return OperatorRoleService.of({
        listOperators,
        getOperator,
        findOperatorByEmail,
        hireOperator,
        updateOperator,
        setOperatorStatus,
        recordToolApproval,
        isToolApprovedForOperator,
        runOnboardingDiscovery,
        dispatchHandoff,
        listHandoffs,
        completeHandoff
      })
    })
  )

  static readonly templates = OPERATOR_ROLE_TEMPLATES
}
