/**
 * ATIF v2.0 consolidated document builder, delegated subagent trajectory builder, and event-stream serializer.
 */
import crypto from "node:crypto"
import {
  deriveDurableSpanId,
  deriveDurableTraceId,
  redactToolDefinitionsForTelemetry
} from "@openagentsinc/agent/psionic-engine/DurableTelemetry.ts"
import {
  HOST_SANDBOX_AUDITED_OFF_EVENT,
  type HostSandboxPolicy,
  type SandboxNetworkPolicy
} from "@openagentsinc/agent/psionic-engine/PermissionService.ts"
import {
  ATIF_EXT_HARBOR_V1,
  ATIF_EXT_OPENAGENTS_TRACE,
  ATIF_EXT_PSIONIC_CODE,
  ATIF_EXT_SYSTEMONE,
  buildConsolidatedTrajectoriesDocument,
  inferActionExecutor,
  inferCanonicalAction,
  serializeAtifRecordsToJsonl,
  type AtifAction,
  type AtifContentPart,
  type AtifEnvironmentDefinition,
  type AtifEventRecord,
  type AtifExtensionRecord,
  type AtifExtensions,
  type AtifFieldModification,
  type AtifMetaRecord,
  type AtifOutputContentPart,
  type AtifRecord,
  type AtifSessionRecord,
  type AtifStep,
  type AtifStepRecord,
  type AtifTrajectoryPatch,
  type AtifTrajectoryRecord
} from "@openagentsinc/shared/atif-v2.ts"
import { PSIONIC_CODE_VERSION } from "../../version.ts"
import type { SubagentRecord } from "../subagent.ts"
import {
  ATIF_AGENT_NAME,
  ATIF_EXT_OPENAGENTS_SECURITY,
  ATIF_RAW_ARGS_KEY,
  ATIF_SCHEMA_VERSION,
  ATIF_SECURITY_EVENTS_SCHEMA,
  ATIF_SEMANTIC_EDGES_SCHEMA,
  ATIF_SUBAGENT_NAME,
  detectGitBranch,
  parseToolArgumentsObject,
  READ_TOOLS,
  resolveShouldRedactSecrets,
  SEARCH_TOOLS,
  type AtifActionWithRawArgs,
  type AtifSecurityEvent,
  type AtifSemanticEdge,
  type AtifSemanticEdgeKind,
  type AtifStepSemanticMetadata,
  type AtifV2DocumentBundle,
  type BuildAtifDocumentOptions,
  type SubagentBuildOptions
} from "./typesAndArgs.ts"
import {
  dedupeSemanticEdges,
  extractAtifRawArgumentsMap,
  extractAtifSecurityEvents,
  extractAtifSemanticEdges,
  isCompactionSummaryContent,
  isGoalOrPersistentContinuationContent,
  isToolErrorContent,
  redactValueDeepCounting,
  scrubSemanticEdge,
  stampAtifHostSandboxAuditedOffEvent,
  toEngineSecurityEventInput
} from "./semanticAndSecurityMetadata.ts"

function matchSubagentForToolCall(
  args: Record<string, unknown>,
  content: string,
  subagents: ReadonlyArray<SubagentRecord>,
  matchedIds: Set<string>
): SubagentRecord | undefined {
  for (const record of subagents) {
    if (content.includes(record.id)) {
      matchedIds.add(record.id)
      return record
    }
  }
  const desc = typeof args["description"] === "string" ? args["description"].trim() : ""
  const prompt = typeof args["prompt"] === "string" ? args["prompt"].trim() : ""
  for (const record of subagents) {
    if (matchedIds.has(record.id)) continue
    if (desc.length > 0 && record.description === desc) {
      matchedIds.add(record.id)
      return record
    }
    if (prompt.length > 0 && record.prompt === prompt) {
      matchedIds.add(record.id)
      return record
    }
  }
  return undefined
}

function buildHostEnvironment(
  cwd: string,
  gitBranch?: string,
  sandboxPolicy?: {
    readonly hostSandboxPolicy?: HostSandboxPolicy | undefined
    readonly sandboxNetworkPolicy?: SandboxNetworkPolicy | undefined
  }
): AtifEnvironmentDefinition {
  const hasSandboxPolicy =
    sandboxPolicy?.hostSandboxPolicy !== undefined ||
    sandboxPolicy?.sandboxNetworkPolicy !== undefined
  const effectiveHostPolicy = sandboxPolicy?.hostSandboxPolicy ?? "enforced"
  return {
    name: "host",
    os: process.platform,
    arch: process.arch,
    cwd,
    ...(hasSandboxPolicy
      ? {
          sandbox: {
            type: effectiveHostPolicy === "audited_off" ? "audited_off" : "host_shell",
            filesystem_restricted: effectiveHostPolicy !== "audited_off",
            network_restricted: sandboxPolicy?.sandboxNetworkPolicy === "isolated",
            extensions: {
              [ATIF_EXT_PSIONIC_CODE]: {
                host_sandbox_policy: effectiveHostPolicy,
                ...(sandboxPolicy?.sandboxNetworkPolicy
                  ? { sandbox_network_policy: sandboxPolicy.sandboxNetworkPolicy }
                  : {})
              }
            }
          }
        }
      : {}),
    ...(gitBranch
      ? {
          vcs: {
            system: "git",
            branch: gitBranch
          }
        }
      : {})
  }
}

function buildContentParts(
  text: string,
  reasoning?: string | undefined,
  actionIds?: ReadonlyArray<string> | undefined
): ReadonlyArray<AtifContentPart> {
  const parts: Array<AtifContentPart> = []
  if (reasoning && reasoning.trim().length > 0) {
    parts.push({ type: "reasoning", reasoning: { text: reasoning } })
  }
  if (text.length > 0) {
    parts.push({ type: "text", text })
  }
  if (actionIds && actionIds.length > 0) {
    for (const actionId of actionIds) {
      parts.push({ type: "action", action_id: actionId })
    }
  }
  return parts
}

function buildModifiedFieldsForRedactions(
  redactionCount: number
): Record<string, AtifFieldModification> | undefined {
  if (redactionCount <= 0) return undefined
  return {
    trajectory: {
      redactions: [
        {
          strategy: "masked",
          reason: "secret",
          code: "openagents.secret_scrubber",
          count: redactionCount
        }
      ]
    }
  }
}

function buildBundleFromConsolidatedRecords(params: {
  readonly sessionId: string
  readonly rootTrajectoryId: string
  readonly records: ReadonlyArray<AtifRecord>
}): AtifV2DocumentBundle {
  const metaRec = params.records.find((r): r is AtifMetaRecord => r.type === "meta")
  const sessionRec = params.records.find((r): r is AtifSessionRecord => r.type === "session")
  const trajectories = params.records.filter(
    (r): r is AtifTrajectoryRecord => r.type === "trajectory"
  )
  const allSteps = params.records.filter((r): r is AtifStepRecord => r.type === "step")
  const rootTrajRec =
    trajectories.find((t) => t.trajectory_id === params.rootTrajectoryId) ??
    trajectories.find((t) => !t.trajectory.parent_trajectory_id) ??
    trajectories[0]

  const rootSteps = allSteps
    .filter((s) => s.trajectory_id === (rootTrajRec?.trajectory_id ?? params.rootTrajectoryId))
    .map((s) => s.step)

  const canonicalJsonl = serializeAtifRecordsToJsonl(params.records)
  return {
    schema_version: ATIF_SCHEMA_VERSION,
    session_id: params.sessionId,
    trajectory_id: rootTrajRec?.trajectory_id ?? params.rootTrajectoryId,
    meta: metaRec?.meta ?? {
      schema_version: ATIF_SCHEMA_VERSION,
      document_type: "trajectories"
    },
    ...(sessionRec ? { session: sessionRec.session } : {}),
    trajectory: rootTrajRec?.trajectory ?? { status: "completed" },
    trajectories,
    steps: rootSteps,
    all_steps: allSteps,
    records: params.records,
    canonical_jsonl: canonicalJsonl,
    raw_arguments_by_action_id: extractAtifRawArgumentsMap(params.records),
    semantic_edges: extractAtifSemanticEdges(params.records),
    security_events: extractAtifSecurityEvents(params.records)
  }
}

export function buildSubagentTrajectoryUnit(
  record: SubagentRecord,
  options: SubagentBuildOptions
): {
  readonly sessionId?: string | undefined
  readonly trajectoryId: string
  readonly trajectory: AtifTrajectoryPatch
  readonly steps: ReadonlyArray<AtifStep>
} {
  const exportedAt = options.exportedAt ?? new Date()
  const createdAt = new Date(record.startTime).toISOString()
  const endedAt = record.endTime !== undefined ? new Date(record.endTime).toISOString() : undefined
  const status: AtifTrajectoryPatch["status"] =
    record.status === "completed"
      ? "completed"
      : record.status === "failed"
        ? "failed"
        : "cancelled"
  const state: "ended" | "interrupted" = record.status === "completed" ? "ended" : "interrupted"
  const redact = resolveShouldRedactSecrets(options)
  const redactionCounter = { count: 0 }
  const scrubString = (s: string): string =>
    redact ? (redactValueDeepCounting(s, redactionCounter) as string) : s

  const steps: Array<AtifStep> = []
  let nextStepId = 1
  let pendingReasoning = ""
  let callsTotal = 0
  let failedCalls = 0
  let readsTotal = 0
  let searchCallsTotal = 0
  let largestToolResultChars = 0

  const stepExt = {
    [ATIF_EXT_PSIONIC_CODE]: {
      subagent_type: record.subagentType,
      subagent_id: record.id
    }
  }

  for (const entry of record.entries) {
    if (entry.kind === "prompt") {
      steps.push({
        step_id: nextStepId,
        source: "user",
        start_time: createdAt,
        content: [{ type: "text", text: scrubString(entry.text) }],
        extensions: stepExt
      })
      nextStepId += 1
      continue
    }
    if (entry.kind === "thinking") {
      pendingReasoning =
        pendingReasoning.length > 0 ? `${pendingReasoning}\n${entry.text}` : entry.text
      continue
    }
    if (entry.kind === "tool") {
      callsTotal += 1
      const isError = entry.status === "error"
      if (isError) failedCalls += 1
      if (READ_TOOLS.has(entry.name)) readsTotal += 1
      if (SEARCH_TOOLS.has(entry.name)) searchCallsTotal += 1
      if (entry.preview.length > largestToolResultChars) {
        largestToolResultChars = entry.preview.length
      }
      const scrubbedSummary = scrubString(entry.summary)
      const scrubbedPreview = scrubString(entry.preview)
      const callArgs = { summary: scrubbedSummary }
      const canonical = inferCanonicalAction({
        name: entry.name,
        arguments: callArgs,
        outputText: entry.status !== "running" ? scrubbedPreview : undefined,
        errored: isError,
        cwd: options.cwd
      })
      const action: AtifAction = {
        action_id: entry.id,
        type: "tool",
        name: entry.name,
        arguments: callArgs,
        executor: inferActionExecutor(entry.name),
        environment_name: "host",
        ...(isError ? { errored: true } : {}),
        ...(canonical ? { canonical } : {}),
        ...(entry.durationMs !== undefined
          ? { extensions: { [ATIF_EXT_PSIONIC_CODE]: { duration_ms: entry.durationMs } } }
          : {}),
        ...(entry.status !== "running"
          ? {
              output: [{ type: "text", text: scrubbedPreview } satisfies AtifOutputContentPart]
            }
          : {})
      }
      const content = buildContentParts(
        "",
        pendingReasoning.trim().length > 0 ? scrubString(pendingReasoning.trim()) : undefined,
        [action.action_id]
      )
      steps.push({
        step_id: nextStepId,
        source: "agent",
        model: { name: record.model },
        stop_reason: "tools",
        content,
        actions: [action],
        extensions: stepExt
      })
      pendingReasoning = ""
      nextStepId += 1
      continue
    }
    if (entry.kind === "reply") {
      const content = buildContentParts(
        scrubString(entry.text),
        pendingReasoning.trim().length > 0 ? scrubString(pendingReasoning.trim()) : undefined
      )
      steps.push({
        step_id: nextStepId,
        source: "agent",
        ...(endedAt !== undefined ? { start_time: endedAt, end_time: endedAt } : {}),
        model: { name: record.model },
        stop_reason: "completed",
        ...(content.length > 0 ? { content } : {}),
        extensions: stepExt
      })
      pendingReasoning = ""
      nextStepId += 1
      continue
    }
    if (entry.kind === "error") {
      const errText = scrubString(entry.text)
      const content = buildContentParts(
        `Error: ${errText}`,
        pendingReasoning.trim().length > 0 ? scrubString(pendingReasoning.trim()) : undefined
      )
      steps.push({
        step_id: nextStepId,
        source: "agent",
        ...(endedAt !== undefined ? { start_time: endedAt, end_time: endedAt } : {}),
        model: { name: record.model },
        stop_reason: "errored",
        error: { message: errText },
        content,
        extensions: {
          [ATIF_EXT_PSIONIC_CODE]: {
            ...stepExt[ATIF_EXT_PSIONIC_CODE],
            error: true
          }
        }
      })
      pendingReasoning = ""
      nextStepId += 1
    }
  }

  if (steps.length === 0) {
    steps.push({
      step_id: 1,
      source: "user",
      start_time: createdAt,
      content: [{ type: "text", text: scrubString(record.prompt) }],
      extensions: stepExt
    })
  }

  const completionTokens = Math.max(0, Math.floor(record.tokenCount))
  if (completionTokens > 0) {
    for (let idx = steps.length - 1; idx >= 0; idx -= 1) {
      if (steps[idx]!.source === "agent") {
        steps[idx] = {
          ...steps[idx]!,
          metrics: {
            ...(steps[idx]!.metrics ?? {}),
            input_tokens: 0,
            output_tokens: completionTokens
          }
        }
        break
      }
    }
  }

  const wallSeconds =
    Math.max(0, (record.endTime ?? exportedAt.getTime()) - record.startTime) / 1000
  const modFields = buildModifiedFieldsForRedactions(redactionCounter.count)

  const trajectory: AtifTrajectoryPatch = {
    ...(options.parentTrajectoryId
      ? {
          parent_trajectory_id: options.parentTrajectoryId,
          parent_reason: "subagent",
          ...(options.parentActionId ? { parent_action_id: options.parentActionId } : {})
        }
      : {}),
    title: scrubString(record.description || record.prompt.slice(0, 120)),
    status,
    agent: {
      name: ATIF_SUBAGENT_NAME,
      version: PSIONIC_CODE_VERSION,
      role: record.subagentType,
      model: {
        name: record.model,
        ...(options.provider ? { provider: options.provider } : {}),
        ...(record.reasoningEffort ? { reasoning_effort: record.reasoningEffort } : {})
      },
      extensions: {
        [ATIF_EXT_PSIONIC_CODE]: {
          door: ATIF_AGENT_NAME,
          subagent_type: record.subagentType,
          ...(record.harness ? { harness: record.harness } : {}),
          ...(record.billingSource ? { billing_source: record.billingSource } : {})
        }
      }
    },
    environments: [buildHostEnvironment(options.cwd, options.gitBranch)],
    final_metrics: {
      total_steps: steps.length,
      total_input_tokens: 0,
      total_output_tokens: completionTokens,
      ...(record.estimatedUsd !== undefined
        ? {
            total_cost_usd: Number(record.estimatedUsd.toFixed(6)),
            cost_source: "estimated"
          }
        : {}),
      extensions: {
        [ATIF_EXT_PSIONIC_CODE]: {
          door: ATIF_AGENT_NAME,
          calls_total: callsTotal,
          tool_calls_total: callsTotal,
          tool_calls_failed: failedCalls,
          reads_total: readsTotal,
          search_calls_total: searchCallsTotal,
          largest_tool_result_chars: largestToolResultChars,
          wall_seconds: Number(wallSeconds.toFixed(3))
        }
      }
    },
    ...(modFields ? { modified_fields: modFields } : {}),
    extensions: {
      [ATIF_EXT_OPENAGENTS_TRACE]: {
        exporter: ATIF_AGENT_NAME,
        exported_at: exportedAt.toISOString(),
        source_harness: "openagents",
        cwd: options.cwd,
        ...(options.gitBranch ? { git_branch: options.gitBranch } : {}),
        directive: scrubString(record.prompt),
        started_at: createdAt,
        ...(endedAt ? { ended_at: endedAt } : {}),
        state
      },
      [ATIF_EXT_PSIONIC_CODE]: {
        subagent_type: record.subagentType,
        subagent_id: record.id,
        description: scrubString(record.description),
        status: record.status
      }
    }
  }

  return {
    sessionId: options.sessionId ?? record.id,
    trajectoryId: record.id,
    trajectory,
    steps
  }
}

export function buildSubagentAtifDocument(
  record: SubagentRecord,
  options: {
    readonly cwd: string
    readonly provider?: string | undefined
    readonly exportedAt?: Date | undefined
    readonly gitBranch?: string | undefined
    readonly redact?: boolean | undefined
  }
): AtifV2DocumentBundle {
  const exportedAt = options.exportedAt ?? new Date()
  const unit = buildSubagentTrajectoryUnit(record, {
    cwd: options.cwd,
    sessionId: record.id,
    provider: options.provider,
    exportedAt,
    gitBranch: options.gitBranch,
    redact: options.redact
  })
  const records = buildConsolidatedTrajectoriesDocument({
    trajectories: [unit],
    sessions: [
      {
        sessionId: record.id,
        session: {
          title: unit.trajectory.title
        }
      }
    ],
    createTime: exportedAt.toISOString()
  })
  return buildBundleFromConsolidatedRecords({
    sessionId: record.id,
    rootTrajectoryId: record.id,
    records
  })
}

export function buildAtifDocument(options: BuildAtifDocumentOptions): AtifV2DocumentBundle {
  const exportedAt = options.exportedAt ?? new Date()
  const createdAt = options.startedAt ?? exportedAt.toISOString()
  const gitBranch = options.gitBranch ?? detectGitBranch(options.cwd)
  const subagents = options.subagents ?? []
  const matchedSubagentIds = new Set<string>()
  const subagentParentActionIds = new Map<string, string>()
  const subagentParentStepIds = new Map<string, number>()

  const redact = resolveShouldRedactSecrets(options)
  const redactionCounter = { count: 0 }
  const scrubString = (s: string): string =>
    redact ? (redactValueDeepCounting(s, redactionCounter) as string) : s
  const scrubUnknown = <T>(val: T): T =>
    redact ? (redactValueDeepCounting(val, redactionCounter) as T) : val

  const steps: Array<AtifStep> = []
  const inferredSemanticEdges: Array<AtifSemanticEdge> = []
  const explicitStepMeta = options.stepSemanticMetadata ?? {}

  const buildStepExtensions = (
    stepId: number,
    inferredMeta?: AtifStepSemanticMetadata,
    rawArgsByActionId?: Readonly<Record<string, string>>
  ): AtifExtensions | undefined => {
    const callerMeta = explicitStepMeta[stepId]
    const mergedMeta: AtifStepSemanticMetadata | undefined =
      callerMeta || inferredMeta
        ? {
            ...(inferredMeta ?? {}),
            ...(callerMeta ?? {})
          }
        : undefined

    const psionicStepExt: Record<string, unknown> = {}
    if (mergedMeta) {
      if (mergedMeta.parentStepId !== undefined) {
        psionicStepExt["parentStepId"] = Math.floor(mergedMeta.parentStepId)
        psionicStepExt["parent_step_id"] = Math.floor(mergedMeta.parentStepId)
      }
      if (mergedMeta.semanticEdge !== undefined) {
        psionicStepExt["semanticEdge"] = mergedMeta.semanticEdge
        psionicStepExt["semantic_edge"] = mergedMeta.semanticEdge
      }
      if (mergedMeta.targetTrajectoryId !== undefined) {
        const scrubbedTarget = scrubString(mergedMeta.targetTrajectoryId)
        psionicStepExt["targetTrajectoryId"] = scrubbedTarget
        psionicStepExt["target_trajectory_id"] = scrubbedTarget
      }
      if (mergedMeta.targetStepId !== undefined) {
        psionicStepExt["targetStepId"] = Math.floor(mergedMeta.targetStepId)
        psionicStepExt["target_step_id"] = Math.floor(mergedMeta.targetStepId)
      }
      if (mergedMeta.reason !== undefined) {
        psionicStepExt["reason"] = scrubString(mergedMeta.reason)
      }

      if (mergedMeta.semanticEdge !== undefined) {
        inferredSemanticEdges.push({
          kind: mergedMeta.semanticEdge,
          fromTrajectoryId: options.sessionId,
          ...(mergedMeta.parentStepId !== undefined
            ? { fromStepId: Math.floor(mergedMeta.parentStepId) }
            : {}),
          toTrajectoryId: mergedMeta.targetTrajectoryId
            ? scrubString(mergedMeta.targetTrajectoryId)
            : options.sessionId,
          toStepId:
            mergedMeta.targetStepId !== undefined ? Math.floor(mergedMeta.targetStepId) : stepId,
          ...(mergedMeta.reason ? { reason: scrubString(mergedMeta.reason) } : {})
        })
      }
    }

    const v1StepExtra: Record<string, unknown> = {}
    if (rawArgsByActionId && Object.keys(rawArgsByActionId).length > 0) {
      v1StepExtra[ATIF_RAW_ARGS_KEY] = rawArgsByActionId
    }
    if (Object.keys(psionicStepExt).length > 0) {
      v1StepExtra["semantic_step_metadata"] = psionicStepExt
    }

    const extensions: AtifExtensions = {
      ...(Object.keys(psionicStepExt).length > 0 ? { [ATIF_EXT_PSIONIC_CODE]: psionicStepExt } : {}),
      ...(Object.keys(v1StepExtra).length > 0
        ? { [ATIF_EXT_HARBOR_V1]: { extra: v1StepExtra } }
        : {})
    }
    return Object.keys(extensions).length > 0 ? extensions : undefined
  }

  let nextStepId = 1
  let directive = ""
  let callsTotal = 0
  let failedCalls = 0
  let readsTotal = 0
  let searchCallsTotal = 0
  let largestToolResultChars = 0

  const history = options.history
  for (let i = 0; i < history.length; i += 1) {
    const msg = history[i]!
    if (msg.role === "system") {
      if (msg.content.trim().length === 0) continue
      const inferredMeta: AtifStepSemanticMetadata | undefined =
        isCompactionSummaryContent(msg.content)
          ? {
              ...(nextStepId > 1 ? { parentStepId: nextStepId - 1 } : {}),
              semanticEdge: "compaction"
            }
          : undefined
      const stepExtensions = buildStepExtensions(nextStepId, inferredMeta)
      steps.push({
        step_id: nextStepId,
        source: "system",
        start_time: createdAt,
        content: [{ type: "text", text: scrubString(msg.content) }],
        ...(stepExtensions ? { extensions: stepExtensions } : {})
      })
      nextStepId += 1
      continue
    }

    if (msg.role === "user") {
      const scrubbed = scrubString(msg.content)
      if (directive.length === 0 && scrubbed.trim().length > 0 && !isCompactionSummaryContent(msg.content)) {
        directive = scrubbed.trim()
      }
      const inferredMeta: AtifStepSemanticMetadata | undefined =
        isCompactionSummaryContent(msg.content)
          ? {
              ...(nextStepId > 1 ? { parentStepId: nextStepId - 1 } : {}),
              semanticEdge: "compaction"
            }
          : nextStepId > 1 && isGoalOrPersistentContinuationContent(msg.content)
            ? {
                parentStepId: nextStepId - 1,
                semanticEdge: "continuation"
              }
            : undefined
      const stepExtensions = buildStepExtensions(nextStepId, inferredMeta)
      steps.push({
        step_id: nextStepId,
        source: "user",
        ...(nextStepId === 1 ? { start_time: createdAt } : {}),
        content: [{ type: "text", text: scrubbed }],
        ...(stepExtensions ? { extensions: stepExtensions } : {})
      })
      nextStepId += 1
      continue
    }

    if (msg.role === "assistant") {
      interface PendingAction {
        readonly id: string
        readonly name: string
        readonly args: Record<string, unknown>
        readonly rawArgs: string
        resultContent?: string | undefined
        isError?: boolean | undefined
        matchedSubagent?: SubagentRecord | undefined
      }
      const pendingActions: Array<PendingAction> = []
      const expectedByCallId = new Map<string, PendingAction>()

      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const call of msg.toolCalls) {
          const { parsedArgs: rawParsed, embeddedRawArgs } = parseToolArgumentsObject(call.arguments)
          const parsedArgs = scrubUnknown(rawParsed)
          const verbatimWireArgs =
            embeddedRawArgs !== undefined ? embeddedRawArgs : call.arguments
          const scrubbedRawArgs = scrubString(verbatimWireArgs)
          const pending: PendingAction = {
            id: call.id,
            name: call.name,
            args: parsedArgs,
            rawArgs: scrubbedRawArgs
          }
          pendingActions.push(pending)
          expectedByCallId.set(call.id, pending)
          callsTotal += 1
          if (READ_TOOLS.has(call.name)) readsTotal += 1
          if (SEARCH_TOOLS.has(call.name)) searchCallsTotal += 1
        }

        // Consume immediately following `role: "tool"` messages belonging to this assistant turn.
        while (i + 1 < history.length && history[i + 1]!.role === "tool") {
          const toolMsg = history[i + 1]!
          const callId = toolMsg.toolCallId ?? ""
          if (expectedByCallId.size > 0 && callId.length > 0 && !expectedByCallId.has(callId)) {
            break
          }
          i += 1
          const rawContent = toolMsg.content
          if (rawContent.length > largestToolResultChars) {
            largestToolResultChars = rawContent.length
          }
          const isError = isToolErrorContent(rawContent)
          if (isError) failedCalls += 1

          const targetPending =
            expectedByCallId.get(callId) ??
            pendingActions.find((pa) => pa.resultContent === undefined)
          const scrubbedContent = scrubString(rawContent)

          if (targetPending) {
            targetPending.resultContent = scrubbedContent
            targetPending.isError = isError
            if (targetPending.name === "agent" && subagents.length > 0) {
              const sub = matchSubagentForToolCall(
                targetPending.args,
                rawContent,
                subagents,
                matchedSubagentIds
              )
              if (sub) {
                targetPending.matchedSubagent = sub
                subagentParentActionIds.set(sub.id, targetPending.id)
                subagentParentStepIds.set(sub.id, nextStepId)
              }
            }
          }
        }
      }

      const stepRawArgsByActionId: Record<string, string> = {}
      const actions: Array<AtifAction> = pendingActions.map((pa) => {
        const hasResult = pa.resultContent !== undefined
        const isErr = pa.isError === true
        stepRawArgsByActionId[pa.id] = pa.rawArgs
        const canonical = inferCanonicalAction({
          name: pa.name,
          arguments: pa.args,
          outputText: pa.resultContent,
          errored: isErr,
          cwd: options.cwd,
          ...(pa.matchedSubagent
            ? {
                subagent: {
                  trajectory_id: pa.matchedSubagent.id,
                  agent_name: pa.matchedSubagent.subagentType,
                  prompt: scrubString(pa.matchedSubagent.prompt)
                }
              }
            : {})
        })
        const actionWithRaw: AtifActionWithRawArgs = {
          action_id: pa.id,
          type: "tool",
          name: pa.name,
          arguments: pa.args,
          raw_arguments: pa.rawArgs,
          rawArgumentsJson: pa.rawArgs,
          executor: inferActionExecutor(pa.name),
          environment_name: "host",
          ...(isErr ? { errored: true } : {}),
          ...(canonical ? { canonical } : {}),
          extensions: {
            [ATIF_EXT_PSIONIC_CODE]: {
              raw_arguments: pa.rawArgs,
              rawArgumentsJson: pa.rawArgs,
              [ATIF_RAW_ARGS_KEY]: pa.rawArgs
            }
          },
          ...(hasResult && pa.resultContent !== undefined
            ? {
                output: [{ type: "text", text: pa.resultContent } satisfies AtifOutputContentPart]
              }
            : {})
        }
        return actionWithRaw
      })

      const contentParts = buildContentParts(
        scrubString(msg.content),
        msg.reasoningContent && msg.reasoningContent.trim().length > 0
          ? scrubString(msg.reasoningContent)
          : undefined,
        actions.map((a) => a.action_id)
      )

      const stepExtensions = buildStepExtensions(
        nextStepId,
        undefined,
        stepRawArgsByActionId
      )

      const step: AtifStep = {
        step_id: nextStepId,
        source: "agent",
        model: { name: options.model },
        stop_reason: actions.length > 0 ? "tools" : "completed",
        ...(contentParts.length > 0 ? { content: contentParts } : {}),
        ...(actions.length > 0 ? { actions } : {}),
        ...(stepExtensions ? { extensions: stepExtensions } : {})
      }
      steps.push(step)
      nextStepId += 1
      continue
    }

    if (msg.role === "tool") {
      // Orphan tool result (e.g., after compaction) — preserve as a single-action agent step.
      const isError = isToolErrorContent(msg.content)
      if (isError) failedCalls += 1
      if (msg.content.length > largestToolResultChars) {
        largestToolResultChars = msg.content.length
      }
      const toolName = msg.toolName ?? "tool"
      const callId = msg.toolCallId ?? `orphan-${nextStepId}`
      const scrubbedContent = scrubString(msg.content)
      const stepExtensions = buildStepExtensions(nextStepId)
      steps.push({
        step_id: nextStepId,
        source: "agent",
        model: { name: options.model },
        stop_reason: "tools",
        content: [{ type: "action", action_id: callId }],
        actions: [
          {
            action_id: callId,
            type: "tool",
            name: toolName,
            arguments: {},
            executor: inferActionExecutor(toolName),
            environment_name: "host",
            ...(isError ? { errored: true } : {}),
            output: [{ type: "text", text: scrubbedContent }]
          }
        ],
        ...(stepExtensions ? { extensions: stepExtensions } : {})
      })
      nextStepId += 1
    }
  }

  const totalInputTokens = Math.max(0, Math.floor(options.totalInputTokens ?? 0))
  const totalOutputTokens = Math.max(0, Math.floor(options.totalOutputTokens ?? 0))

  // Stamp end_time and aggregate token totals on the final agent step when per-step metrics
  // were not individually recorded so consolidated Trajectory.final_metrics rolls up cleanly.
  if (steps.length > 0) {
    const lastIdx = steps.length - 1
    steps[lastIdx] = {
      ...steps[lastIdx]!,
      end_time: exportedAt.toISOString()
    }
    if (totalInputTokens > 0 || totalOutputTokens > 0) {
      for (let idx = steps.length - 1; idx >= 0; idx -= 1) {
        if (steps[idx]!.source === "agent") {
          steps[idx] = {
            ...steps[idx]!,
            metrics: {
              input_tokens: totalInputTokens,
              output_tokens: totalOutputTokens
            }
          }
          break
        }
      }
    }
  }

  const startedMs = Date.parse(createdAt)
  const wallSeconds = Number.isFinite(startedMs)
    ? Math.max(0, (exportedAt.getTime() - startedMs) / 1000)
    : 0
  const state = options.state ?? "ended"
  const status: AtifTrajectoryPatch["status"] = state === "interrupted" ? "cancelled" : "completed"

  const subagentUnits = subagents.map((record) =>
    buildSubagentTrajectoryUnit(record, {
      cwd: options.cwd,
      sessionId: options.sessionId,
      parentTrajectoryId: options.sessionId,
      parentActionId: subagentParentActionIds.get(record.id),
      provider: options.provider,
      exportedAt,
      gitBranch,
      redact
    })
  )

  for (let subIdx = 0; subIdx < subagents.length; subIdx += 1) {
    const sub = subagents[subIdx]!
    const unit = subagentUnits[subIdx]!
    const parentStepId = subagentParentStepIds.get(sub.id)
    const parentActionId = subagentParentActionIds.get(sub.id)
    inferredSemanticEdges.push({
      kind: "subagent_call",
      fromTrajectoryId: options.sessionId,
      ...(parentStepId !== undefined ? { fromStepId: parentStepId } : {}),
      ...(parentActionId ? { fromActionId: parentActionId } : {}),
      toTrajectoryId: sub.id,
      toStepId: 1
    })
    const terminalEdgeKind: AtifSemanticEdgeKind =
      sub.status === "stopped" || sub.status === "running"
        ? "subagent_cancel"
        : "subagent_return"
    inferredSemanticEdges.push({
      kind: terminalEdgeKind,
      fromTrajectoryId: sub.id,
      fromStepId: Math.max(1, unit.steps.length),
      toTrajectoryId: options.sessionId,
      ...(parentStepId !== undefined ? { toStepId: parentStepId } : {}),
      ...(parentActionId ? { toActionId: parentActionId } : {})
    })
  }

  const callerEdges = (options.semanticEdges ?? []).map((edge) =>
    scrubSemanticEdge(edge, scrubString)
  )
  const allSemanticEdges = dedupeSemanticEdges([...inferredSemanticEdges, ...callerEdges])

  const systemOneExt: Record<string, unknown> = {
    ...(options.decisionReceipts && options.decisionReceipts.length > 0
      ? { decision_receipts: scrubUnknown(options.decisionReceipts) }
      : {}),
    ...(options.policyManifest
      ? {
          policy_manifest_digest: options.policyManifest.manifestDigest,
          policy_manifest: scrubUnknown(options.policyManifest)
        }
      : {}),
    ...(options.componentSpans && options.componentSpans.length > 0
      ? { component_spans: scrubUnknown(options.componentSpans) }
      : {}),
    ...(options.replayLabels ? { replay_labels: options.replayLabels } : {})
  }

  const normalizedSecurityEvents: Array<AtifSecurityEvent> = []
  let prevSecDigest: `urn:sha256:${string}` | undefined
  for (const rawEv of options.securityEvents ?? []) {
    const normalized = toEngineSecurityEventInput(
      rawEv,
      options.sessionId,
      prevSecDigest,
      scrubString
    )
    normalizedSecurityEvents.push(normalized)
    prevSecDigest = normalized.digest
  }
  if (
    options.hostSandboxPolicy === "audited_off" &&
    !normalizedSecurityEvents.some((ev) => ev.event === HOST_SANDBOX_AUDITED_OFF_EVENT)
  ) {
    const synthesized = stampAtifHostSandboxAuditedOffEvent({
      sessionId: scrubString(options.sessionId),
      recordedAt: createdAt,
      actor: "policy",
      reason: options.hostSandboxOffReason ? scrubString(options.hostSandboxOffReason) : undefined,
      sandboxNetworkPolicy: options.sandboxNetworkPolicy,
      prevDigest: prevSecDigest
    })
    normalizedSecurityEvents.push(synthesized)
    prevSecDigest = synthesized.digest
  }

  const securityChainDigest: `urn:sha256:${string}` | undefined =
    normalizedSecurityEvents.length > 0
      ? `urn:sha256:${crypto
          .createHash("sha256")
          .update(JSON.stringify(normalizedSecurityEvents.map((e) => e.digest)))
          .digest("hex")}`
      : undefined

  const securityExtObj: Record<string, unknown> | undefined =
    normalizedSecurityEvents.length > 0 ||
    options.hostSandboxPolicy !== undefined ||
    options.sandboxNetworkPolicy !== undefined
      ? {
          schema: ATIF_SECURITY_EVENTS_SCHEMA,
          host_sandbox_policy: options.hostSandboxPolicy ?? "enforced",
          ...(options.sandboxNetworkPolicy
            ? { sandbox_network_policy: options.sandboxNetworkPolicy }
            : {}),
          ...(securityChainDigest ? { chain_digest: securityChainDigest } : {}),
          events: normalizedSecurityEvents
        }
      : undefined

  const psionicExt: Record<string, unknown> = {
    ...(options.persistentMode ? { persistent: true } : {}),
    ...(options.executionMode ? { execution_mode: options.executionMode } : {}),
    ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
    ...(options.hostSandboxPolicy ? { host_sandbox_policy: options.hostSandboxPolicy } : {}),
    ...(options.sandboxNetworkPolicy
      ? { sandbox_network_policy: options.sandboxNetworkPolicy }
      : {}),
    ...(normalizedSecurityEvents.length > 0
      ? {
          security_events_schema: ATIF_SECURITY_EVENTS_SCHEMA,
          ...(securityChainDigest ? { security_events_chain_digest: securityChainDigest } : {}),
          security_events: normalizedSecurityEvents
        }
      : {}),
    ...(allSemanticEdges.length > 0
      ? {
          semantic_edges_schema: ATIF_SEMANTIC_EDGES_SCHEMA,
          semantic_edges: allSemanticEdges
        }
      : {}),
    ...(options.goal
      ? {
          goal: scrubUnknown({
            id: options.goal.goalId,
            objective: options.goal.objective,
            status: options.goal.status,
            continuations: options.goal.continuationTurns,
            tokens_used: options.goal.tokensUsed,
            time_used_seconds: options.goal.timeUsedSeconds,
            ...(options.goal.tokenBudget !== undefined
              ? { token_budget: options.goal.tokenBudget }
              : {})
          })
        }
      : {})
  }

  const modFields = buildModifiedFieldsForRedactions(redactionCounter.count)

  const rootTrajectoryPatch: AtifTrajectoryPatch = {
    ...(directive.length > 0 ? { title: directive.slice(0, 140) } : {}),
    status,
    agent: {
      name: ATIF_AGENT_NAME,
      version: PSIONIC_CODE_VERSION,
      model: {
        name: options.model,
        provider: options.provider,
        ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {})
      },
      extensions: {
        [ATIF_EXT_PSIONIC_CODE]: {
          door: ATIF_AGENT_NAME,
          provider: options.provider,
          ...(options.executionMode ? { execution_mode: options.executionMode } : {}),
          ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {})
        }
      }
    },
    environments: [
      buildHostEnvironment(options.cwd, gitBranch, {
        hostSandboxPolicy: options.hostSandboxPolicy,
        sandboxNetworkPolicy: options.sandboxNetworkPolicy
      })
    ],
    final_metrics: {
      total_steps: steps.length,
      total_input_tokens: totalInputTokens,
      total_output_tokens: totalOutputTokens,
      extensions: {
        [ATIF_EXT_PSIONIC_CODE]: {
          door: ATIF_AGENT_NAME,
          calls_total: callsTotal,
          tool_calls_total: callsTotal,
          tool_calls_failed: failedCalls,
          reads_total: readsTotal,
          search_calls_total: searchCallsTotal,
          largest_tool_result_chars: largestToolResultChars,
          subagents_total: subagents.length,
          wall_seconds: Number(wallSeconds.toFixed(3))
        }
      }
    },
    ...(modFields ? { modified_fields: modFields } : {}),
    extensions: {
      [ATIF_EXT_OPENAGENTS_TRACE]: {
        exporter: ATIF_AGENT_NAME,
        exported_at: exportedAt.toISOString(),
        source_harness: "openagents",
        durable_trace_id: deriveDurableTraceId(options.sessionId),
        durable_root_span_id: deriveDurableSpanId(options.sessionId, "trajectory"),
        cwd: options.cwd,
        ...(gitBranch ? { git_branch: gitBranch } : {}),
        directive,
        started_at: createdAt,
        ended_at: exportedAt.toISOString(),
        state,
        ...(options.toolDefinitions && options.toolDefinitions.length > 0
          ? { tool_definitions: redactToolDefinitionsForTelemetry(options.toolDefinitions) }
          : {})
      },
      ...(Object.keys(psionicExt).length > 0 ? { [ATIF_EXT_PSIONIC_CODE]: psionicExt } : {}),
      ...(securityExtObj ? { [ATIF_EXT_OPENAGENTS_SECURITY]: securityExtObj } : {}),
      ...(Object.keys(systemOneExt).length > 0 ? { [ATIF_EXT_SYSTEMONE]: systemOneExt } : {})
    }
  }

  const securityExtensionRecords: ReadonlyArray<AtifExtensionRecord> =
    securityExtObj !== undefined
      ? [
          {
            type: "extension",
            session_id: options.sessionId,
            trajectory_id: options.sessionId,
            extension: {
              namespace: ATIF_EXT_OPENAGENTS_SECURITY,
              data: securityExtObj
            }
          }
        ]
      : []

  const records = buildConsolidatedTrajectoriesDocument({
    trajectories: [
      {
        sessionId: options.sessionId,
        trajectoryId: options.sessionId,
        trajectory: rootTrajectoryPatch,
        steps
      },
      ...subagentUnits
    ],
    sessions: [
      {
        sessionId: options.sessionId,
        session: {
          ...(directive.length > 0 ? { title: directive.slice(0, 140) } : {})
        }
      }
    ],
    ...(securityExtensionRecords.length > 0 ? { extensions: securityExtensionRecords } : {}),
    createTime: exportedAt.toISOString()
  })

  return buildBundleFromConsolidatedRecords({
    sessionId: options.sessionId,
    rootTrajectoryId: options.sessionId,
    records
  })
}

export function buildAtifEventStreamJsonl(bundle: AtifV2DocumentBundle): string {
  const createTime = bundle.meta.create_time ?? new Date().toISOString()
  const lines: Array<string> = [
    JSON.stringify({
      type: "meta",
      meta: {
        schema_version: ATIF_SCHEMA_VERSION,
        document_type: "events",
        create_time: createTime
      }
    } satisfies AtifMetaRecord)
  ]

  let seq = 0
  const nextId = (): string => {
    seq += 1
    return `ev-${seq}`
  }

  for (const trajRec of bundle.trajectories) {
    const traj = trajRec.trajectory
    lines.push(
      JSON.stringify({
        type: "event",
        ...(trajRec.session_id ? { session_id: trajRec.session_id } : {}),
        trajectory_id: trajRec.trajectory_id,
        event: {
          event_id: nextId(),
          seq,
          timestamp: traj.start_time ?? createTime,
          trajectory: {
            ...(traj.parent_trajectory_id
              ? { parent_trajectory_id: traj.parent_trajectory_id }
              : {}),
            ...(traj.parent_reason ? { parent_reason: traj.parent_reason } : {}),
            ...(traj.parent_action_id ? { parent_action_id: traj.parent_action_id } : {}),
            ...(traj.title ? { title: traj.title } : {}),
            status: "running",
            ...(traj.agent ? { agent: traj.agent } : {}),
            ...(traj.environments ? { environments: traj.environments } : {}),
            ...(traj.modified_fields ? { modified_fields: traj.modified_fields } : {}),
            ...(traj.extensions ? { extensions: traj.extensions } : {})
          }
        }
      } satisfies AtifEventRecord)
    )

    const trajSteps = bundle.all_steps.filter((s) => s.trajectory_id === trajRec.trajectory_id)
    for (const stepRec of trajSteps) {
      const st = stepRec.step
      lines.push(
        JSON.stringify({
          type: "event",
          ...(trajRec.session_id ? { session_id: trajRec.session_id } : {}),
          trajectory_id: trajRec.trajectory_id,
          event: {
            event_id: nextId(),
            seq,
            timestamp: st.start_time ?? st.end_time ?? createTime,
            step: {
              source: st.source,
              ...(st.model ? { model: st.model } : {}),
              ...(st.content ? { content: st.content } : {}),
              ...(st.actions ? { actions: st.actions } : {}),
              ...(st.stop_reason ? { stop_reason: st.stop_reason } : {}),
              ...(st.metrics ? { metrics: st.metrics } : {}),
              ...(st.extensions ? { extensions: st.extensions } : {})
            }
          }
        } satisfies AtifEventRecord)
      )
    }

    lines.push(
      JSON.stringify({
        type: "event",
        ...(trajRec.session_id ? { session_id: trajRec.session_id } : {}),
        trajectory_id: trajRec.trajectory_id,
        event: {
          event_id: nextId(),
          seq,
          timestamp: traj.end_time ?? createTime,
          trajectory: {
            status: traj.status ?? "completed",
            ...(traj.final_metrics ? { final_metrics: traj.final_metrics } : {})
          }
        }
      } satisfies AtifEventRecord)
    )
  }

  for (const rec of bundle.records) {
    if (rec.type === "extension") {
      lines.push(JSON.stringify(rec))
    }
  }

  return `${lines.join("\n")}\n`
}
