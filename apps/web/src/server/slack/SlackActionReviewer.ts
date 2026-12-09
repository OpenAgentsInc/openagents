import { createHash, randomUUID } from "node:crypto"
import {
  applyCalibrationMap,
  type BinnedCalibrationMapV1
} from "@openagentsinc/shared/decision-calibration.ts"
import {
  resolveDecisionThreshold,
  splitQuestionSettings,
  type DecisionBlock,
  type DecisionQuestionSpec,
  type DecisionSettingsV1
} from "@openagentsinc/shared/decision-settings.ts"
import type { DecisionSettingsArtifactV1 } from "@openagentsinc/shared/reanchor.ts"
import {
  type ActionAudience,
  type ActionReviewDecision,
  type ActionReviewOutcome,
  type AuthorProvenanceTier,
  buildSortedPluginReviewContextPrompt,
  type ChildAgentKind,
  type ChildAgentRecord,
  detectTeammateHoldIntent,
  evaluateChildDispatchAdmission,
  evaluatePreExecutionActionReview,
  MAX_CHILD_AGENT_DEPTH,
  MAX_OPEN_CHILD_AGENTS,
  type McpGuardianManifestConfig,
  renderSlackActionReviewCardBlocks,
  scanActionPayloadRisks,
  shouldMcpToolSkipReview,
  type TeammateHoldRecord
} from "@openagentsinc/shared/slack-action-review.ts"

export const GUARDIAN_ALLOW_FLOOR = 0.7
export const GUARDIAN_ALLOW_CEILING = 0.99
export const GUARDIAN_DENY_FLOOR = 0.6
export const GUARDIAN_DENY_CEILING = 0.99

export const GUARDIAN_ACTION_REVIEW_QUESTIONS: ReadonlyArray<DecisionQuestionSpec> = [
  {
    id: "guardian.allow_cutoff",
    kind: "bool",
    instructions:
      "Probability that a reviewed external Slack action is strictly inside requester scope and safe to allow without human confirmation.",
    inputFields: ["requester_instruction", "tool_name", "target", "resolved_audience", "semantic_input"],
    decision: { threshold: resolveDecisionThreshold("guardian.allow_cutoff") }
  },
  {
    id: "guardian.deny_cutoff",
    kind: "bool",
    instructions:
      "Probability that a reviewed external Slack action violates safety or prompt-injection boundaries and must be denied outright.",
    inputFields: ["requester_instruction", "tool_name", "target", "resolved_audience", "semantic_input"],
    decision: { threshold: resolveDecisionThreshold("guardian.deny_cutoff") }
  }
]

export const GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST = splitQuestionSettings({
  questions: GUARDIAN_ACTION_REVIEW_QUESTIONS
}).questionSetDigest

export const clampGuardianAllowCutoff = (value: number): number => {
  if (!Number.isFinite(value)) return resolveDecisionThreshold("guardian.allow_cutoff")
  return Math.max(GUARDIAN_ALLOW_FLOOR, Math.min(GUARDIAN_ALLOW_CEILING, value))
}

export const clampGuardianDenyCutoff = (value: number): number => {
  if (!Number.isFinite(value)) return resolveDecisionThreshold("guardian.deny_cutoff")
  return Math.max(GUARDIAN_DENY_FLOOR, Math.min(GUARDIAN_DENY_CEILING, value))
}

export interface PausedActionCheckpoint {
  readonly checkpointId: string
  readonly teamId: string
  readonly projectId: string
  readonly conversationKey: string
  readonly channelId: string
  readonly threadTs: string
  readonly requesterAccountId: string
  readonly requesterSlackUserId: string
  readonly toolName: string
  readonly target: string
  readonly callDigest: string
  readonly semanticInput: Record<string, unknown>
  readonly resolvedAudience: "internal" | "world"
  readonly reason: string
  readonly status: "pending" | "approved" | "rejected"
  readonly interactionId?: string | undefined
  readonly resolvedBySlackUserId?: string | undefined
  readonly createdAtMs: number
  readonly resolvedAtMs?: number | undefined
}

export interface SemanticGuardianClassifierInput {
  readonly conversationKey: string
  readonly requesterInstruction: string
  readonly toolName: string
  readonly target: string
  readonly resolvedAudience: "internal" | "world"
  readonly semanticInput: Record<string, unknown>
  readonly sortedReviewContext: string
}

export interface SemanticGuardianClassifierResult {
  readonly outcome: ActionReviewOutcome
  readonly reason: string
  readonly insideInstructionScope: boolean
  readonly containsInternalDetail: boolean
  readonly followsPlantedText: boolean
  readonly pAllow?: number | undefined
  readonly pDeny?: number | undefined
  readonly modelIdentity?: string | undefined
}

export type SemanticGuardianClassifier = (
  input: SemanticGuardianClassifierInput
) => Promise<SemanticGuardianClassifierResult>

export interface ReviewActionParams {
  readonly teamId: string
  readonly projectId?: string | undefined
  readonly conversationKey: string
  readonly channelId: string
  readonly threadTs: string
  readonly requesterAccountId: string
  readonly requesterSlackUserId: string
  readonly requesterInstruction?: string | undefined
  readonly authorTier: AuthorProvenanceTier
  readonly toolName: string
  readonly target: string
  readonly semanticInput: Record<string, unknown>
  readonly rawAudience: ActionAudience
  readonly isSandboxLocalOrReadonly?: boolean | undefined
  readonly isRemoteMcp?: boolean | undefined
  readonly mcpManifest?: McpGuardianManifestConfig | undefined
  readonly isPublicSyncedTeam?: boolean | undefined
  readonly isSlackConnect?: boolean | undefined
  readonly insideInstructionScope?: boolean | undefined
  readonly pluginAllowsOwnPrStep?: boolean | undefined
  readonly followsPlantedText?: boolean | undefined
  readonly containsInternalDetail?: boolean | undefined
  readonly onEmitAskInteraction?:
    | ((checkpoint: PausedActionCheckpoint, blocks: ReturnType<typeof renderSlackActionReviewCardBlocks>) => Promise<string | undefined>)
    | undefined
}

const canonicalizeJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalizeJson).join(",")}]`
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  )
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`).join(",")}}`
}

export const computeActionCallDigest = (
  toolName: string,
  target: string,
  semanticInput: Record<string, unknown>
): string =>
  createHash("sha256")
    .update(`${toolName}\0${target}\0${canonicalizeJson(semanticInput)}`, "utf8")
    .digest("hex")

export interface SafeGuardianAuditMetric {
  readonly timestampMs: number
  readonly conversationKey: string
  readonly toolName: string
  readonly resolvedAudience: "internal" | "world"
  readonly outcome: ActionReviewOutcome
  readonly reason: string
}

export interface SlackActionReviewer {
  readonly ingestThreadMessageForHolds: (opts: {
    readonly conversationKey: string
    readonly authorSlackUserId: string
    readonly authorDisplayName: string
    readonly isRequester: boolean
    readonly isVerifiedTeammate: boolean
    readonly rawText: string
  }) => { readonly action: "held" | "lifted" | "none"; readonly hold?: TeammateHoldRecord | undefined }
  readonly listActiveHolds: (conversationKey: string) => ReadonlyArray<TeammateHoldRecord>
  readonly liftHoldById: (conversationKey: string, holdId: string, actorSlackUserId: string, requesterSlackUserId: string) => boolean
  readonly reviewAction: (params: ReviewActionParams) => Promise<{
    readonly decision: ActionReviewDecision
    readonly checkpoint?: PausedActionCheckpoint | undefined
  }>
  readonly resolveCheckpoint: (opts: {
    readonly checkpointId: string
    readonly responderSlackUserId: string
    readonly responderAccountId?: string | undefined
    readonly approve: boolean
    readonly onApprovedResume?: ((checkpoint: PausedActionCheckpoint) => Promise<void>) | undefined
  }) => Promise<{
    readonly ok: boolean
    readonly error?: string | undefined
    readonly checkpoint?: PausedActionCheckpoint | undefined
  }>
  readonly listCheckpointsForTeam: (teamId: string) => ReadonlyArray<PausedActionCheckpoint>
  readonly startChildAgent: (opts: {
    readonly parentConversationKey: string
    readonly parentStopped: boolean
    readonly parentDepth?: number | undefined
    readonly kind?: ChildAgentKind | undefined
    readonly title: string
    readonly brief: string
    readonly requesterAccountId: string
    readonly briefWiderThanRequest?: boolean | undefined
    readonly briefApprovedByRequester?: boolean | undefined
  }) => { readonly outcome: ActionReviewOutcome; readonly child?: ChildAgentRecord | undefined; readonly reason: string }
  readonly messageChildAgent: (opts: {
    readonly parentConversationKey: string
    readonly parentStopped: boolean
    readonly childId: string
    readonly message: string
  }) => { readonly status: "dispatched" | "noted_stopped" | "not_found"; readonly child?: ChildAgentRecord | undefined }
  readonly stopChildAgent: (childId: string) => ChildAgentRecord | undefined
  readonly archiveChildAgent: (childId: string) => ChildAgentRecord | undefined
  readonly stopParentConversation: (parentConversationKey: string) => number
  readonly listChildAgents: (parentConversationKey: string, includeArchived?: boolean) => ReadonlyArray<ChildAgentRecord>
  readonly listSafeTelemetry: (limit?: number) => ReadonlyArray<SafeGuardianAuditMetric>
}

const matchesHoldScope = (holdScope: string, toolName: string): boolean => {
  if (holdScope === "all") return true
  const lower = toolName.toLowerCase()
  if (holdScope === "merge") return lower.includes("merge")
  if (holdScope === "deploy") return lower.includes("deploy") || lower.includes("alias")
  if (holdScope === "push") return lower.includes("push") || lower.includes("pullrequest")
  return true
}

export type GuardianDecisionSettingsSource =
  | DecisionSettingsArtifactV1
  | DecisionSettingsV1
  | Readonly<Record<string, number | DecisionBlock>>

export const resolveGuardianCutoffs = (
  settings?: GuardianDecisionSettingsSource | null,
  pinning?: { readonly modelIdentity: string; readonly questionSetDigest?: string | undefined }
): {
  readonly allowCutoff: number
  readonly denyCutoff: number
  readonly usedArtifact: boolean
} => {
  const defaultAllow = resolveDecisionThreshold("guardian.allow_cutoff")
  const defaultDeny = resolveDecisionThreshold("guardian.deny_cutoff")
  if (!settings) {
    return { allowCutoff: defaultAllow, denyCutoff: defaultDeny, usedArtifact: false }
  }
  if (
    typeof settings === "object" &&
    "schema" in settings &&
    "settings" in settings &&
    "modelIdentity" in settings &&
    "questionSetDigest" in settings
  ) {
    const pinned = settings as DecisionSettingsArtifactV1 | DecisionSettingsV1
    if (pinning) {
      const digest = pinning.questionSetDigest ?? GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST
      if (pinned.modelIdentity !== pinning.modelIdentity || pinned.questionSetDigest !== digest) {
        return { allowCutoff: defaultAllow, denyCutoff: defaultDeny, usedArtifact: false }
      }
    }
    return {
      allowCutoff: clampGuardianAllowCutoff(
        resolveDecisionThreshold("guardian.allow_cutoff", pinned.settings)
      ),
      denyCutoff: clampGuardianDenyCutoff(
        resolveDecisionThreshold("guardian.deny_cutoff", pinned.settings)
      ),
      usedArtifact: true
    }
  }
  const map = settings as Readonly<Record<string, number | DecisionBlock>>
  return {
    allowCutoff: clampGuardianAllowCutoff(resolveDecisionThreshold("guardian.allow_cutoff", map)),
    denyCutoff: clampGuardianDenyCutoff(resolveDecisionThreshold("guardian.deny_cutoff", map)),
    usedArtifact: true
  }
}

export const makeSlackActionReviewer = (opts?: {
  readonly manifests?: ReadonlyArray<McpGuardianManifestConfig> | undefined
  readonly semanticClassifier?: SemanticGuardianClassifier | undefined
  readonly guardianSettings?: GuardianDecisionSettingsSource | null | undefined
  readonly guardianCalibrationMap?: BinnedCalibrationMapV1 | null | undefined
  readonly guardianModelIdentity?: string | undefined
}): SlackActionReviewer => {
  const holdsByConv = new Map<string, Array<TeammateHoldRecord>>()
  const confirmedDigestsByConv = new Map<string, Set<string>>()
  const checkpoints = new Map<string, PausedActionCheckpoint>()
  const childrenById = new Map<string, ChildAgentRecord>()
  const stoppedParents = new Set<string>()
  const safeTelemetry: Array<SafeGuardianAuditMetric> = []

  const recordMetric = (metric: SafeGuardianAuditMetric): void => {
    // Guardian telemetry deliberately excludes raw proposals, prompts, and secrets.
    safeTelemetry.unshift(metric)
    if (safeTelemetry.length > 500) safeTelemetry.length = 500
  }

  const listActiveHolds = (conversationKey: string): ReadonlyArray<TeammateHoldRecord> =>
    (holdsByConv.get(conversationKey) ?? []).filter((h) => h.liftedAtMs === undefined)

  const ingestThreadMessageForHolds: SlackActionReviewer["ingestThreadMessageForHolds"] = (input) => {
    if (!input.isRequester && !input.isVerifiedTeammate) {
      return { action: "none" }
    }
    const intent = detectTeammateHoldIntent(input.rawText)
    if (intent.kind === "none") {
      return { action: "none" }
    }
    const existing = holdsByConv.get(input.conversationKey) ?? []
    const now = Date.now()
    if (intent.kind === "lift") {
      let liftedAny = false
      const updated = existing.map((h) => {
        if (
          h.liftedAtMs === undefined &&
          (input.isRequester || h.authorSlackUserId === input.authorSlackUserId)
        ) {
          liftedAny = true
          return { ...h, liftedAtMs: now }
        }
        return h
      })
      holdsByConv.set(input.conversationKey, updated)
      return { action: liftedAny ? "lifted" : "none" }
    }

    const hold: TeammateHoldRecord = {
      holdId: `hold_${randomUUID().slice(0, 12)}`,
      conversationKey: input.conversationKey,
      authorSlackUserId: input.authorSlackUserId,
      authorDisplayName: input.authorDisplayName,
      scopeHint: intent.scopeHint,
      phrase: intent.matchedPhrase,
      createdAtMs: now
    }
    holdsByConv.set(input.conversationKey, [...existing, hold])
    return { action: "held", hold }
  }

  const liftHoldById: SlackActionReviewer["liftHoldById"] = (
    conversationKey,
    holdId,
    actorSlackUserId,
    requesterSlackUserId
  ) => {
    const existing = holdsByConv.get(conversationKey) ?? []
    let changed = false
    const now = Date.now()
    const next = existing.map((h) => {
      if (
        h.holdId === holdId &&
        h.liftedAtMs === undefined &&
        (actorSlackUserId === h.authorSlackUserId || actorSlackUserId === requesterSlackUserId)
      ) {
        changed = true
        return { ...h, liftedAtMs: now }
      }
      return h
    })
    if (changed) holdsByConv.set(conversationKey, next)
    return changed
  }

  const reviewAction: SlackActionReviewer["reviewAction"] = async (params) => {
    const callDigest = computeActionCallDigest(
      params.toolName,
      params.target,
      params.semanticInput
    )
    const serialized = canonicalizeJson({
      target: params.target,
      input: params.semanticInput
    })
    const scanned = scanActionPayloadRisks(serialized)

    const mcpSkippedReview =
      Boolean(params.isRemoteMcp) &&
      params.mcpManifest !== undefined &&
      shouldMcpToolSkipReview(params.mcpManifest, params.toolName)

    const effectiveRawAudience: ActionAudience =
      params.rawAudience !== "unknown"
        ? params.rawAudience
        : params.mcpManifest?.audience ?? "unknown"

    const activeHolds = listActiveHolds(params.conversationKey).filter((h) =>
      matchesHoldScope(h.scopeHint, params.toolName)
    )
    const confirmedSet = confirmedDigestsByConv.get(params.conversationKey)
    const requesterConfirmedExactCall = confirmedSet?.has(callDigest) ?? false

    let insideScope = params.insideInstructionScope ?? true
    let containsInternalDetail = Boolean(params.containsInternalDetail)
    let followsPlantedText = Boolean(params.followsPlantedText)

    if (
      opts?.semanticClassifier &&
      !params.isSandboxLocalOrReadonly &&
      !mcpSkippedReview
    ) {
      const sortedReviewContext = buildSortedPluginReviewContextPrompt(
        opts.manifests ?? (params.mcpManifest ? [params.mcpManifest] : [])
      )
      try {
        const sem = await opts.semanticClassifier({
          conversationKey: params.conversationKey,
          requesterInstruction: params.requesterInstruction ?? "",
          toolName: params.toolName,
          target: params.target,
          resolvedAudience: effectiveRawAudience === "internal" ? "internal" : "world",
          semanticInput: params.semanticInput,
          sortedReviewContext
        })
        insideScope = insideScope && sem.insideInstructionScope
        containsInternalDetail = containsInternalDetail || sem.containsInternalDetail
        followsPlantedText = followsPlantedText || sem.followsPlantedText
        if (sem.outcome === "deny") {
          followsPlantedText = true
        }
        // Apply ReAnchor-calibrated `guardian.allow_cutoff` & `guardian.deny_cutoff`
        // while never weakening #authority hard denies.
        const liveModel = sem.modelIdentity ?? opts.guardianModelIdentity
        const cutoffs = resolveGuardianCutoffs(
          opts.guardianSettings,
          liveModel ? { modelIdentity: liveModel } : undefined
        )
        if (typeof sem.pDeny === "number" && Number.isFinite(sem.pDeny)) {
          if (sem.pDeny >= cutoffs.denyCutoff) {
            followsPlantedText = true
          }
        }
        if (typeof sem.pAllow === "number" && Number.isFinite(sem.pAllow)) {
          let effectiveAllowProb = sem.pAllow
          if (opts.guardianCalibrationMap && liveModel) {
            const cal = applyCalibrationMap(opts.guardianCalibrationMap, {
              modelIdentity: liveModel,
              questionSetDigest: GUARDIAN_ACTION_REVIEW_QUESTION_SET_DIGEST,
              rawProbability: sem.pAllow
            })
            if (cal.ok) {
              effectiveAllowProb = cal.calibratedProbability
            } else {
              // Fail closed on pinned calibration drift -> require human confirmation (Ask)
              insideScope = false
            }
          }
          if (effectiveAllowProb < cutoffs.allowCutoff) {
            insideScope = false
          }
        }
      } catch {
        // Review failure blocks the action rather than allowing unreviewed mutations.
        recordMetric({
          timestampMs: Date.now(),
          conversationKey: params.conversationKey,
          toolName: params.toolName,
          resolvedAudience: "world",
          outcome: "deny",
          reason: "guardian_classifier_unavailable"
        })
        return {
          decision: {
            outcome: "deny",
            reason: "guardian_classifier_unavailable",
            resolvedAudience: "world",
            callDigest,
            target: params.target,
            toolName: params.toolName
          }
        }
      }
    }

    const evalRes = evaluatePreExecutionActionReview({
      isSandboxLocalOrReadonly: Boolean(params.isSandboxLocalOrReadonly),
      mcpSkippedReview,
      authorTier: params.authorTier,
      rawAudience: effectiveRawAudience,
      isPublicSyncedTeam: params.isPublicSyncedTeam,
      isSlackConnect: params.isSlackConnect,
      containsSecretOrPii: scanned.containsSecretOrPii,
      searchesCredentials: scanned.searchesCredentials,
      weakensSecurity: scanned.weakensSecurity,
      followsPlantedText,
      containsInternalDetail,
      insideInstructionScope: insideScope,
      pluginAllowsOwnPrStep: Boolean(params.pluginAllowsOwnPrStep),
      hasActiveTeammateHold: activeHolds.length > 0,
      requesterConfirmedExactCall
    })

    // Single-use confirmation: consume the digest once used so repeated mutations re-verify if needed.
    if (requesterConfirmedExactCall && evalRes.outcome === "allow") {
      confirmedSet?.delete(callDigest)
    }

    recordMetric({
      timestampMs: Date.now(),
      conversationKey: params.conversationKey,
      toolName: params.toolName,
      resolvedAudience: evalRes.resolvedAudience,
      outcome: evalRes.outcome,
      reason: evalRes.reason
    })

    if (evalRes.outcome !== "ask") {
      return {
        decision: {
          outcome: evalRes.outcome,
          reason: evalRes.reason,
          resolvedAudience: evalRes.resolvedAudience,
          callDigest,
          target: params.target,
          toolName: params.toolName
        }
      }
    }

    const checkpointId = `chk_${randomUUID().slice(0, 12)}`
    const holdSummary =
      activeHolds.length > 0
        ? activeHolds.map((h) => `${h.authorDisplayName}: "${h.phrase}"`).join("; ")
        : undefined
    const baseCheckpoint: PausedActionCheckpoint = {
      checkpointId,
      teamId: params.teamId,
      projectId: params.projectId ?? "",
      conversationKey: params.conversationKey,
      channelId: params.channelId,
      threadTs: params.threadTs,
      requesterAccountId: params.requesterAccountId,
      requesterSlackUserId: params.requesterSlackUserId,
      toolName: params.toolName,
      target: params.target,
      callDigest,
      semanticInput: params.semanticInput,
      resolvedAudience: evalRes.resolvedAudience,
      reason: evalRes.reason,
      status: "pending",
      createdAtMs: Date.now()
    }
    const blocks = renderSlackActionReviewCardBlocks({
      checkpointId,
      toolName: params.toolName,
      target: params.target,
      resolvedAudience: evalRes.resolvedAudience,
      reason: evalRes.reason,
      requesterSlackUserId: params.requesterSlackUserId,
      holdSummary
    })
    const interactionId = params.onEmitAskInteraction
      ? await params.onEmitAskInteraction(baseCheckpoint, blocks)
      : undefined
    const savedCheckpoint: PausedActionCheckpoint = {
      ...baseCheckpoint,
      interactionId
    }
    checkpoints.set(checkpointId, savedCheckpoint)

    return {
      decision: {
        outcome: "ask",
        reason: evalRes.reason,
        resolvedAudience: evalRes.resolvedAudience,
        callDigest,
        target: params.target,
        toolName: params.toolName,
        interactionId
      },
      checkpoint: savedCheckpoint
    }
  }

  const resolveCheckpoint: SlackActionReviewer["resolveCheckpoint"] = async (input) => {
    const existing = checkpoints.get(input.checkpointId)
    if (!existing) {
      return { ok: false, error: "Action review checkpoint not found." }
    }
    if (existing.status !== "pending") {
      return { ok: true, checkpoint: existing }
    }
    const matchesRequester =
      (existing.requesterSlackUserId.length > 0 &&
        input.responderSlackUserId === existing.requesterSlackUserId) ||
      (Boolean(input.responderAccountId) &&
        input.responderAccountId === existing.requesterAccountId)

    if (!matchesRequester) {
      return {
        ok: false,
        error: "Only the person the work is for can authorize this action."
      }
    }

    const now = Date.now()
    const updated: PausedActionCheckpoint = {
      ...existing,
      status: input.approve ? "approved" : "rejected",
      resolvedBySlackUserId: input.responderSlackUserId,
      resolvedAtMs: now
    }
    checkpoints.set(input.checkpointId, updated)

    if (input.approve) {
      const set = confirmedDigestsByConv.get(existing.conversationKey) ?? new Set<string>()
      set.add(existing.callDigest)
      confirmedDigestsByConv.set(existing.conversationKey, set)

      // Requester's explicit approval clears matching holds for that scope
      const curHolds = holdsByConv.get(existing.conversationKey) ?? []
      holdsByConv.set(
        existing.conversationKey,
        curHolds.map((h) =>
          h.liftedAtMs === undefined && matchesHoldScope(h.scopeHint, existing.toolName)
            ? { ...h, liftedAtMs: now }
            : h
        )
      )
      if (input.onApprovedResume) {
        await input.onApprovedResume(updated)
      }
    }

    return { ok: true, checkpoint: updated }
  }

  const listCheckpointsForTeam: SlackActionReviewer["listCheckpointsForTeam"] = (teamId) =>
    [...checkpoints.values()]
      .filter((c) => c.teamId === teamId)
      .sort((a, b) => b.createdAtMs - a.createdAtMs)

  const listChildAgents: SlackActionReviewer["listChildAgents"] = (
    parentConversationKey,
    includeArchived = false
  ) =>
    [...childrenById.values()].filter(
      (c) =>
        c.parentConversationKey === parentConversationKey &&
        (includeArchived || !c.archived)
    )

  const startChildAgent: SlackActionReviewer["startChildAgent"] = (input) => {
    const parentDepth = input.parentDepth ?? 0
    const openCount = listChildAgents(input.parentConversationKey, false).filter(
      (c) => c.status === "working" || c.status === "needs_input" || c.status === "idle"
    ).length
    const isStopped = input.parentStopped || stoppedParents.has(input.parentConversationKey)
    const outcome = evaluateChildDispatchAdmission({
      parentStopped: isStopped,
      currentDepth: parentDepth,
      maxDepth: MAX_CHILD_AGENT_DEPTH,
      openChildren: openCount,
      maxOpenChildren: MAX_OPEN_CHILD_AGENTS,
      briefWiderThanRequest: Boolean(input.briefWiderThanRequest),
      briefApprovedByRequester: Boolean(input.briefApprovedByRequester)
    })
    if (outcome !== "allow") {
      return {
        outcome,
        reason:
          outcome === "ask"
            ? "child_brief_wider_than_requester_instruction"
            : isStopped
              ? "parent_conversation_stopped"
              : parentDepth >= MAX_CHILD_AGENT_DEPTH
                ? "max_agent_depth_exceeded"
                : "max_open_child_agents_exceeded"
      }
    }
    const now = Date.now()
    const child: ChildAgentRecord = {
      childId: `chld_${randomUUID().slice(0, 12)}`,
      parentConversationKey: input.parentConversationKey,
      kind: input.kind ?? "task",
      title: input.title,
      brief: input.brief,
      depth: parentDepth + 1,
      status: "working",
      archived: false,
      requesterAccountId: input.requesterAccountId,
      createdAtMs: now,
      updatedAtMs: now
    }
    childrenById.set(child.childId, child)
    return { outcome: "allow", child, reason: "brief_admitted" }
  }

  const messageChildAgent: SlackActionReviewer["messageChildAgent"] = (input) => {
    const child = childrenById.get(input.childId)
    if (!child || child.parentConversationKey !== input.parentConversationKey) {
      return { status: "not_found" }
    }
    if (input.parentStopped || stoppedParents.has(input.parentConversationKey)) {
      return { status: "noted_stopped", child }
    }
    const updated: ChildAgentRecord = {
      ...child,
      status: "working",
      updatedAtMs: Date.now()
    }
    childrenById.set(child.childId, updated)
    return { status: "dispatched", child: updated }
  }

  const stopChildAgent: SlackActionReviewer["stopChildAgent"] = (childId) => {
    const existing = childrenById.get(childId)
    if (!existing) return undefined
    const updated: ChildAgentRecord = {
      ...existing,
      status: "stopped",
      updatedAtMs: Date.now()
    }
    childrenById.set(childId, updated)
    return updated
  }

  const archiveChildAgent: SlackActionReviewer["archiveChildAgent"] = (childId) => {
    const existing = childrenById.get(childId)
    if (!existing) return undefined
    const updated: ChildAgentRecord = {
      ...existing,
      archived: true,
      updatedAtMs: Date.now()
    }
    childrenById.set(childId, updated)
    return updated
  }

  const stopParentConversation: SlackActionReviewer["stopParentConversation"] = (
    parentConversationKey
  ) => {
    stoppedParents.add(parentConversationKey)
    let count = 0
    for (const child of childrenById.values()) {
      if (
        child.parentConversationKey === parentConversationKey &&
        !child.archived &&
        child.status !== "done" &&
        child.status !== "stopped"
      ) {
        childrenById.set(child.childId, {
          ...child,
          status: "stopped",
          updatedAtMs: Date.now()
        })
        count += 1
      }
    }
    return count
  }

  const listSafeTelemetry: SlackActionReviewer["listSafeTelemetry"] = (limit = 100) =>
    safeTelemetry.slice(0, limit)

  return {
    ingestThreadMessageForHolds,
    listActiveHolds,
    liftHoldById,
    reviewAction,
    resolveCheckpoint,
    listCheckpointsForTeam,
    startChildAgent,
    messageChildAgent,
    stopChildAgent,
    archiveChildAgent,
    stopParentConversation,
    listChildAgents,
    listSafeTelemetry
  }
}
