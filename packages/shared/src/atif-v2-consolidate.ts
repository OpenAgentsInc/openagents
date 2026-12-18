/**
 * Normative ATIF v2.0 Three-Phase Stream Consolidation Algorithm (`events` -> `trajectories`)
 * and Trajectories Finalizer / Serializer (Harbor RFC 0004).
 *
 * Strictly browser + Node safe (zero `node:*` imports).
 */
import {
  buildConsolidatedRecordsFromUnits,
  buildConsolidatedTrajectoriesDocument,
  computeFinalMetricsFromSteps,
  getActiveCanonicalVariant,
  inferContentPartType,
  maxTimestamp,
  minTimestamp,
  normalizeActionStrict,
  normalizeContentPartStrict,
  parseAtifJsonlRecords,
  serializeAtifRecordsToJsonl,
  type ConsolidateAtifOptions,
  type TrajectoryBuildUnit
} from "./atif-v2-finalize.ts"
import {
  type AtifAction,
  type AtifAgentMetadata,
  type AtifCanonicalAction,
  type AtifContentPart,
  type AtifEnvironmentDefinition,
  type AtifEventRecord,
  type AtifExtensionRecord,
  type AtifExtensions,
  type AtifFieldModification,
  type AtifModelMetadata,
  type AtifOutputContentPart,
  type AtifRecord,
  type AtifSessionPatch,
  type AtifStep,
  type AtifStepMetrics,
  type AtifTrajectoryLineageReason,
  type AtifTrajectoryPatch
} from "./atif-v2-types.ts"

export {
  buildConsolidatedTrajectoriesDocument,
  computeFinalMetricsFromSteps,
  parseAtifJsonlRecords,
  serializeAtifRecordsToJsonl,
  type ConsolidateAtifOptions
}

const deepClone = <T>(val: T): T =>
  val === undefined ? val : (JSON.parse(JSON.stringify(val)) as T)

const mergeExtensions = (
  target: AtifExtensions | undefined,
  incoming: AtifExtensions | undefined
): AtifExtensions | undefined => {
  if (!incoming) return target
  return { ...(target ?? {}), ...deepClone(incoming) }
}

const mergeModifiedFields = (
  target: Record<string, AtifFieldModification> | undefined,
  incoming: Record<string, AtifFieldModification> | undefined
): Record<string, AtifFieldModification> | undefined => {
  if (!incoming) return target
  return { ...(target ?? {}), ...deepClone(incoming) }
}

const upsertKeyedByName = <T extends { readonly name?: string | undefined }>(
  existing: ReadonlyArray<T> | undefined,
  incoming: ReadonlyArray<T> | undefined
): ReadonlyArray<T> | undefined => {
  if (!incoming) return existing
  if (incoming.some((item) => !item.name)) {
    return deepClone(incoming)
  }
  const list: Array<T> = existing ? [...deepClone(existing)] : []
  for (const inc of incoming) {
    const idx = list.findIndex((e) => e.name === inc.name)
    if (idx >= 0) {
      list[idx] = { ...list[idx]!, ...deepClone(inc) }
    } else {
      list.push(deepClone(inc))
    }
  }
  return list
}

const mergeModelMetadata = (
  base: AtifModelMetadata | undefined,
  inc: AtifModelMetadata | undefined
): AtifModelMetadata | undefined => {
  if (!inc) return base
  if (!base) return deepClone(inc)
  return {
    ...base,
    ...deepClone(inc),
    ...(base.extensions || inc.extensions
      ? { extensions: mergeExtensions(base.extensions, inc.extensions) }
      : {})
  }
}

const mergeAgentMetadata = (
  base: AtifAgentMetadata | undefined,
  inc: AtifAgentMetadata | undefined
): AtifAgentMetadata | undefined => {
  if (!inc) return base
  if (!base) return deepClone(inc)
  const skills = upsertKeyedByName(base.skills, inc.skills)
  const mcpServers = upsertKeyedByName(base.mcp_servers, inc.mcp_servers)
  const subagents = upsertKeyedByName(base.subagents, inc.subagents)
  const tools = upsertKeyedByName(base.tools, inc.tools)
  const model = mergeModelMetadata(base.model, inc.model)
  const modified = mergeModifiedFields(base.modified_fields, inc.modified_fields)
  const extensions = mergeExtensions(base.extensions, inc.extensions)
  return {
    ...base,
    ...(inc.name !== undefined ? { name: inc.name } : {}),
    ...(inc.version !== undefined ? { version: inc.version } : {}),
    ...(inc.role !== undefined ? { role: inc.role } : {}),
    ...(inc.identifier !== undefined ? { identifier: inc.identifier } : {}),
    ...(inc.system_instructions !== undefined
      ? { system_instructions: inc.system_instructions }
      : {}),
    ...(model !== undefined ? { model } : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(mcpServers !== undefined ? { mcp_servers: mcpServers } : {}),
    ...(subagents !== undefined ? { subagents } : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(modified !== undefined ? { modified_fields: modified } : {}),
    ...(extensions !== undefined ? { extensions } : {})
  }
}

const mergeEnvironmentArray = (
  base: ReadonlyArray<AtifEnvironmentDefinition> | undefined,
  inc: ReadonlyArray<AtifEnvironmentDefinition> | undefined
): ReadonlyArray<AtifEnvironmentDefinition> | undefined => upsertKeyedByName(base, inc)

const mergeCanonicalAction = (
  base: AtifCanonicalAction | undefined,
  inc: AtifCanonicalAction | undefined
): AtifCanonicalAction | undefined => {
  if (!inc) return base
  if (!base) return deepClone(inc)
  const baseVar = getActiveCanonicalVariant(base)
  const incVar = getActiveCanonicalVariant(inc)
  const mergedMcp = inc.mcp ? { ...(base.mcp ?? {}), ...deepClone(inc.mcp) } : base.mcp
  const mergedExts = mergeExtensions(base.extensions, inc.extensions)

  if (incVar && baseVar && incVar === baseVar) {
    const bSub = (base as Record<string, unknown>)[incVar] as Record<string, unknown>
    const iSub = (inc as Record<string, unknown>)[incVar] as Record<string, unknown>
    const nextSub =
      incVar === "multi"
        ? deepClone(iSub)
        : { ...deepClone(bSub), ...deepClone(iSub) }
    return {
      ...(inc.type ?? base.type ? { type: inc.type ?? base.type } : {}),
      ...(inc.reason ?? base.reason ? { reason: inc.reason ?? base.reason } : {}),
      ...(mergedMcp ? { mcp: mergedMcp } : {}),
      [incVar]: nextSub,
      ...(mergedExts ? { extensions: mergedExts } : {})
    } as AtifCanonicalAction
  }

  if (incVar && incVar !== baseVar) {
    const iSub = (inc as Record<string, unknown>)[incVar]
    return {
      ...(inc.type ? { type: inc.type } : {}),
      ...(inc.reason ?? base.reason ? { reason: inc.reason ?? base.reason } : {}),
      ...(mergedMcp ? { mcp: mergedMcp } : {}),
      [incVar]: deepClone(iSub),
      ...(mergedExts ? { extensions: mergedExts } : {})
    } as AtifCanonicalAction
  }

  // Incoming only updated `mcp`, `reason`, or `extensions`
  return {
    ...deepClone(base),
    ...(inc.type ? { type: inc.type } : {}),
    ...(inc.reason ? { reason: inc.reason } : {}),
    ...(mergedMcp ? { mcp: mergedMcp } : {}),
    ...(mergedExts ? { extensions: mergedExts } : {})
  }
}

const isFoldEligible = (part: {
  readonly modified_fields?: Record<string, AtifFieldModification> | undefined
  readonly extensions?: AtifExtensions | undefined
}): boolean => {
  const hasMod = part.modified_fields && Object.keys(part.modified_fields).length > 0
  const hasExt = part.extensions && Object.keys(part.extensions).length > 0
  return !hasMod && !hasExt
}

const appendFoldedContentParts = (
  target: Array<AtifContentPart>,
  incoming: ReadonlyArray<AtifContentPart> | undefined
): void => {
  if (!incoming || incoming.length === 0) return
  for (const rawPart of incoming) {
    const next = deepClone(rawPart)
    const nextType = inferContentPartType(next)
    if (target.length > 0) {
      const prev = target[target.length - 1]!
      const prevType = inferContentPartType(prev)
      if (isFoldEligible(prev) && isFoldEligible(next)) {
        if (prevType === "text" && nextType === "text") {
          target[target.length - 1] = {
            ...prev,
            text: `${prev.text ?? ""}${next.text ?? ""}`
          }
          continue
        }
        if (
          prevType === "reasoning" &&
          nextType === "reasoning" &&
          prev.reasoning?.text !== undefined &&
          next.reasoning?.text !== undefined &&
          !prev.reasoning.signature &&
          !next.reasoning.signature &&
          (prev.reasoning.summarized ?? false) === (next.reasoning.summarized ?? false)
        ) {
          target[target.length - 1] = {
            ...prev,
            reasoning: {
              ...prev.reasoning,
              text: `${prev.reasoning.text}${next.reasoning.text}`
            }
          }
          continue
        }
      }
    }
    target.push(next)
  }
}

const mergeStepMetricsSnapshot = (
  base: AtifStepMetrics | undefined,
  inc: AtifStepMetrics | undefined,
  responseId: string | undefined
): AtifStepMetrics | undefined => {
  if (!inc && !base) return undefined
  const merged: Record<string, unknown> = { ...(base ? deepClone(base) : {}) }
  if (inc) {
    for (const [k, v] of Object.entries(inc)) {
      if (v === undefined || v === null) continue
      if (k === "extensions") {
        merged["extensions"] = mergeExtensions(
          base?.extensions,
          inc.extensions
        )
      } else {
        merged[k] = deepClone(v)
      }
    }
  }
  if (responseId && !merged["response_id"] && Object.keys(merged).length > 0) {
    merged["response_id"] = responseId
  }
  return Object.keys(merged).length > 0 ? (merged as AtifStepMetrics) : undefined
}

// ---- Phase 2 Turn Folding State Machine ----

interface MutableActionState {
  action: AtifAction
  stepIndex: number
}

interface TurnMachineState {
  mode: "IDLE" | "GENERATING" | "OBSERVED"
  steps: Array<AtifStep>
  currentStepIndex: number | null
  currentResponseId: string | undefined
  actionsById: Map<string, MutableActionState>
  stepsByResponseId: Map<string, number>
}

const createTurnMachine = (): TurnMachineState => ({
  mode: "IDLE",
  steps: [],
  currentStepIndex: null,
  currentResponseId: undefined,
  actionsById: new Map(),
  stepsByResponseId: new Map()
})

const cloneTurnMachineAtFork = (
  src: TurnMachineState,
  parentId: string,
  reason: AtifTrajectoryLineageReason
): TurnMachineState => {
  const clonedSteps: Array<AtifStep> = src.steps.map((s) => ({
    ...deepClone(s),
    original_trajectory_id: s.original_trajectory_id ?? parentId,
    original_trajectory_reason: s.original_trajectory_reason ?? reason
  }))
  const actionsById = new Map<string, MutableActionState>()
  for (let idx = 0; idx < clonedSteps.length; idx += 1) {
    const st = clonedSteps[idx]!
    if (st.actions) {
      for (const act of st.actions) {
        actionsById.set(act.action_id, { action: act, stepIndex: idx })
      }
    }
  }
  const stepsByResponseId = new Map<string, number>(src.stepsByResponseId)
  return {
    mode: src.mode,
    steps: clonedSteps,
    currentStepIndex: src.currentStepIndex,
    currentResponseId: src.currentResponseId,
    actionsById,
    stepsByResponseId
  }
}

const applyR2ActionUpdate = (
  machine: TurnMachineState,
  targetEntry: MutableActionState,
  incoming: AtifAction,
  eventId: string,
  eventTimestamp: string
): void => {
  const cur = targetEntry.action
  const eventIds = [...(cur.event_ids ?? []), eventId]
  const outParts: Array<AtifContentPart> = cur.output ? [...deepClone(cur.output)] : []
  if (incoming.output && incoming.output.length > 0) {
    appendFoldedContentParts(outParts, incoming.output)
  }
  const canonical = mergeCanonicalAction(cur.canonical, incoming.canonical)
  const approval = incoming.approval
    ? { ...(cur.approval ? deepClone(cur.approval) : {}), ...deepClone(incoming.approval) }
    : cur.approval
  const error = incoming.error
    ? { ...(cur.error ? deepClone(cur.error) : {}), ...deepClone(incoming.error) }
    : cur.error
  const errored =
    cur.errored === true || incoming.errored === true || incoming.error !== undefined
      ? true
      : incoming.errored ?? cur.errored
  const extensions = mergeExtensions(cur.extensions, incoming.extensions)
  const modified = mergeModifiedFields(cur.modified_fields, incoming.modified_fields)

  const hasTimingOrOutput =
    incoming.end_time !== undefined || (incoming.output !== undefined && incoming.output.length > 0)
  const incomingEnd = incoming.end_time ?? eventTimestamp
  const nextActionEnd = hasTimingOrOutput
    ? maxTimestamp(cur.end_time, incomingEnd)
    : cur.end_time

  const updatedAction: AtifAction = {
    ...cur,
    event_ids: eventIds,
    ...(incoming.type !== undefined ? { type: incoming.type } : {}),
    ...(incoming.parent_action_id !== undefined ? { parent_action_id: incoming.parent_action_id } : {}),
    ...(incoming.executor !== undefined ? { executor: incoming.executor } : {}),
    ...(incoming.environment_name !== undefined ? { environment_name: incoming.environment_name } : {}),
    ...(incoming.task_id !== undefined ? { task_id: incoming.task_id } : {}),
    ...(incoming.task_detached !== undefined ? { task_detached: incoming.task_detached } : {}),
    ...(errored !== undefined ? { errored } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(incoming.name !== undefined ? { name: incoming.name } : {}),
    ...(incoming.uri !== undefined ? { uri: incoming.uri } : {}),
    ...(incoming.arguments !== undefined ? { arguments: deepClone(incoming.arguments) } : {}),
    ...(approval !== undefined ? { approval } : {}),
    ...(outParts.length > 0 ? { output: outParts as ReadonlyArray<AtifOutputContentPart> } : {}),
    ...(canonical !== undefined ? { canonical } : {}),
    ...(incoming.model !== undefined ? { model: mergeModelMetadata(cur.model, incoming.model) } : {}),
    ...(incoming.metrics !== undefined
      ? { metrics: mergeStepMetricsSnapshot(cur.metrics, incoming.metrics, undefined) }
      : {}),
    ...(incoming.start_time !== undefined ? { start_time: incoming.start_time } : {}),
    ...(nextActionEnd !== undefined ? { end_time: nextActionEnd } : {}),
    ...(modified !== undefined ? { modified_fields: modified } : {}),
    ...(extensions !== undefined ? { extensions } : {})
  }

  targetEntry.action = updatedAction
  const step = machine.steps[targetEntry.stepIndex]
  if (step) {
    const nextActions = (step.actions ?? []).map((a) =>
      a.action_id === updatedAction.action_id ? updatedAction : a
    )
    const nextStepEnd =
      hasTimingOrOutput && nextActionEnd
        ? maxTimestamp(step.end_time, nextActionEnd)
        : step.end_time
    machine.steps[targetEntry.stepIndex] = {
      ...step,
      actions: nextActions,
      ...(nextStepEnd !== undefined ? { end_time: nextStepEnd } : {})
    }
  }

  if (machine.currentStepIndex === targetEntry.stepIndex) {
    machine.mode = "OBSERVED"
  }
}

const mergeEventIntoAgentStep = (
  machine: TurnMachineState,
  stepIndex: number,
  evRecord: AtifEventRecord
): void => {
  const ev = evRecord.event
  const existing = machine.steps[stepIndex]!
  const eventIds = [...(existing.event_ids ?? []), ev.event_id]
  const content: Array<AtifContentPart> = existing.content ? [...deepClone(existing.content)] : []
  const actions: Array<AtifAction> = existing.actions ? [...deepClone(existing.actions)] : []

  const registerDeclaredAction = (rawAct: AtifAction) => {
    const existingIdx = actions.findIndex((a) => a.action_id === rawAct.action_id)
    const actWithEv: AtifAction = {
      ...deepClone(rawAct),
      event_ids: [...(rawAct.event_ids ?? []), ev.event_id]
    }
    if (existingIdx >= 0) {
      actions[existingIdx] = { ...actions[existingIdx]!, ...actWithEv }
      machine.actionsById.set(rawAct.action_id, { action: actions[existingIdx]!, stepIndex })
    } else {
      actions.push(actWithEv)
      machine.actionsById.set(rawAct.action_id, { action: actWithEv, stepIndex })
    }
  }

  if (ev.step) {
    appendFoldedContentParts(content, ev.step.content)
    if (ev.step.actions) {
      for (const a of ev.step.actions) {
        registerDeclaredAction(a)
      }
    }
  }

  if (ev.action) {
    registerDeclaredAction(ev.action)
    if (!content.some((p) => p.action_id === ev.action!.action_id)) {
      content.push({ type: "action", action_id: ev.action.action_id })
    }
  }

  const startTime = minTimestamp(existing.start_time, ev.step?.start_time ?? ev.timestamp)
  const endTime = maxTimestamp(existing.end_time, ev.step?.end_time ?? ev.timestamp)
  const metrics = mergeStepMetricsSnapshot(existing.metrics, ev.step?.metrics, ev.response_id)
  const model = mergeModelMetadata(existing.model, ev.step?.model)
  const citations =
    ev.step?.citations && ev.step.citations.length > 0
      ? [...(existing.citations ?? []), ...deepClone(ev.step.citations)]
      : existing.citations
  const modified = mergeModifiedFields(existing.modified_fields, ev.step?.modified_fields)
  const extensions = mergeExtensions(existing.extensions, ev.step?.extensions)

  const nextStep: AtifStep = {
    ...existing,
    event_ids: eventIds,
    ...(ev.step?.agent_name !== undefined ? { agent_name: ev.step.agent_name } : {}),
    ...(startTime !== undefined ? { start_time: startTime } : {}),
    ...(endTime !== undefined ? { end_time: endTime } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(ev.step?.compaction !== undefined ? { compaction: deepClone(ev.step.compaction) } : {}),
    ...(content.length > 0 ? { content } : {}),
    ...(actions.length > 0 ? { actions } : {}),
    ...(citations && citations.length > 0 ? { citations } : {}),
    ...(ev.step?.error !== undefined ? { error: deepClone(ev.step.error) } : {}),
    ...(ev.step?.stop_reason !== undefined ? { stop_reason: ev.step.stop_reason } : {}),
    ...(metrics !== undefined ? { metrics } : {}),
    ...(modified !== undefined ? { modified_fields: modified } : {}),
    ...(extensions !== undefined ? { extensions } : {})
  }

  machine.steps[stepIndex] = nextStep
  // Refresh action pointers to updated step actions array
  for (const act of nextStep.actions ?? []) {
    const entry = machine.actionsById.get(act.action_id)
    if (entry && entry.stepIndex === stepIndex) {
      entry.action = act
    }
  }
  if (ev.response_id) {
    machine.stepsByResponseId.set(ev.response_id, stepIndex)
  }
}

const isMetricsOrStopReasonOnlyAgentStep = (step: AtifStep): boolean => {
  if (step.source !== "agent") return false
  const hasContent = step.content !== undefined && step.content.length > 0
  const hasActions = step.actions !== undefined && step.actions.length > 0
  const hasCompaction = step.compaction !== undefined
  const hasError = step.error !== undefined
  return (
    !hasContent &&
    !hasActions &&
    !hasCompaction &&
    !hasError &&
    (step.metrics !== undefined || step.stop_reason !== undefined)
  )
}

const feedEventToTurnMachine = (machine: TurnMachineState, evRecord: AtifEventRecord): void => {
  const ev = evRecord.event

  // R2: Incoming `{ action }` updating an already-declared `action_id`
  if (ev.action && !ev.step) {
    const existingAction = machine.actionsById.get(ev.action.action_id)
    if (existingAction) {
      applyR2ActionUpdate(machine, existingAction, ev.action, ev.event_id, ev.timestamp)
      return
    }
  }

  // R3 / R4: `user` or `system` step
  if (ev.step && (ev.step.source === "user" || ev.step.source === "system")) {
    machine.currentStepIndex = null
    machine.currentResponseId = undefined
    machine.mode = "IDLE"

    // Coalesce summary-only compaction event onto immediately preceding system compaction boundary
    if (
      ev.step.source === "system" &&
      ev.step.compaction &&
      machine.steps.length > 0 &&
      machine.steps[machine.steps.length - 1]!.source === "system" &&
      machine.steps[machine.steps.length - 1]!.compaction &&
      !machine.steps[machine.steps.length - 1]!.compaction!.summary &&
      ev.step.compaction.summary
    ) {
      const prevIdx = machine.steps.length - 1
      const prev = machine.steps[prevIdx]!
      machine.steps[prevIdx] = {
        ...prev,
        event_ids: [...(prev.event_ids ?? []), ev.event_id],
        end_time: maxTimestamp(prev.end_time, ev.step.end_time ?? ev.timestamp),
        compaction: {
          ...prev.compaction,
          ...deepClone(ev.step.compaction)
        }
      }
      return
    }

    const content: Array<AtifContentPart> = []
    appendFoldedContentParts(content, ev.step.content)
    const actions: Array<AtifAction> = ev.step.actions
      ? ev.step.actions.map((a) => ({
          ...deepClone(a),
          event_ids: [...(a.event_ids ?? []), ev.event_id]
        }))
      : []

    const newIdx = machine.steps.length
    const newStep: AtifStep = {
      ...deepClone(ev.step),
      event_ids: [ev.event_id],
      start_time: ev.step.start_time ?? ev.timestamp,
      end_time: ev.step.end_time ?? ev.step.start_time ?? ev.timestamp,
      ...(content.length > 0 ? { content } : {}),
      ...(actions.length > 0 ? { actions } : {})
    }
    machine.steps.push(newStep)
    for (const act of actions) {
      machine.actionsById.set(act.action_id, { action: act, stepIndex: newIdx })
    }
    return
  }

  if (!ev.step && !ev.action) {
    return
  }

  // R5: `response_id` matches an existing agent step
  if (ev.response_id && machine.stepsByResponseId.has(ev.response_id)) {
    const matchedIdx = machine.stepsByResponseId.get(ev.response_id)!
    mergeEventIntoAgentStep(machine, matchedIdx, evRecord)
    return
  }

  // R9: Late `metrics` and/or `stop_reason` only event
  if (ev.step && isMetricsOrStopReasonOnlyAgentStep(ev.step) && !ev.response_id) {
    let targetIdx: number | null = machine.currentStepIndex
    if (targetIdx === null) {
      for (let i = machine.steps.length - 1; i >= 0; i -= 1) {
        if (machine.steps[i]!.source === "agent") {
          targetIdx = i
          break
        }
      }
    }
    if (targetIdx !== null) {
      mergeEventIntoAgentStep(machine, targetIdx, evRecord)
    }
    return
  }

  // R7: Coalesce into `current_step` when `GENERATING`
  if (machine.mode === "GENERATING" && machine.currentStepIndex !== null) {
    const curStep = machine.steps[machine.currentStepIndex]!
    const sameResp = ev.response_id !== undefined && ev.response_id === machine.currentResponseId
    const openUnkeyed = ev.response_id === undefined && curStep.stop_reason === undefined
    if (sameResp || openUnkeyed) {
      mergeEventIntoAgentStep(machine, machine.currentStepIndex, evRecord)
      return
    }
  }

  // R6 / R8 / R10: Open a new `agent` Step
  const newIdx = machine.steps.length
  const seedStep: AtifStep = {
    source: "agent",
    event_ids: [],
    start_time: ev.step?.start_time ?? ev.timestamp,
    end_time: ev.step?.end_time ?? ev.timestamp
  }
  machine.steps.push(seedStep)
  machine.currentStepIndex = newIdx
  machine.currentResponseId = ev.response_id
  machine.mode = "GENERATING"
  mergeEventIntoAgentStep(machine, newIdx, evRecord)
}

// ---- Phase 1 + Phase 2 + Phase 3 Orchestration ----

export const consolidateAtifEvents = (
  records: ReadonlyArray<AtifRecord>,
  options?: ConsolidateAtifOptions
): ReadonlyArray<AtifRecord> => {
  const deltaBranches = options?.deltaBranches !== false
  const includeManifest = options?.includeManifest !== false

  const extensionRecords: Array<AtifExtensionRecord> = []
  const sessionPatches = new Map<string, AtifSessionPatch>()
  const sessionOrder: Array<string> = []
  const seenSessionEvents = new Set<string>()

  interface TrajGraph {
    trajectoryId: string
    sessionId?: string | undefined
    sharedPatch: AtifTrajectoryPatch
    trunkPatch: AtifTrajectoryPatch
    seenEventIds: Set<string>
    eventsById: Map<string, AtifEventRecord>
    branchAliases: Map<string, string | null>
    prev: Map<string, string | null>
    head: string | null
    displacedTips: Array<{ readonly leafId: string; readonly reason?: string | undefined }>
    actionDeclEvent: Map<string, string>
    earliestEventTs?: string | undefined
    latestEventTs?: string | undefined
  }

  const graphs = new Map<string, TrajGraph>()
  const trajOrder: Array<string> = []
  let headerCreateTime: string | undefined

  const getOrCreateGraph = (trajectoryId: string, sessionId?: string): TrajGraph => {
    let g = graphs.get(trajectoryId)
    if (!g) {
      g = {
        trajectoryId,
        sessionId,
        sharedPatch: {},
        trunkPatch: {},
        seenEventIds: new Set(),
        eventsById: new Map(),
        branchAliases: new Map(),
        prev: new Map(),
        head: null,
        displacedTips: [],
        actionDeclEvent: new Map()
      }
      graphs.set(trajectoryId, g)
      trajOrder.push(trajectoryId)
    } else if (!g.sessionId && sessionId) {
      g.sessionId = sessionId
    }
    return g
  }

  const isOnChain = (g: TrajGraph, ancestorId: string, startHead: string | null): boolean => {
    let cur = startHead
    const guard = new Set<string>()
    while (cur !== null && !guard.has(cur)) {
      if (cur === ancestorId) return true
      guard.add(cur)
      cur = g.prev.get(cur) ?? null
    }
    return false
  }

  // Phase 1: Linearize event graph and accumulate metadata patches
  for (const rec of records) {
    if (rec.type === "meta") {
      if (!headerCreateTime && rec.meta.create_time) {
        headerCreateTime = rec.meta.create_time
      }
      continue
    }
    if (rec.type === "extension") {
      extensionRecords.push(deepClone(rec))
      continue
    }
    if (rec.type !== "event") continue

    const ev = rec.event
    if (ev.session && rec.session_id) {
      const dedupKey = `${rec.session_id}\0${ev.event_id}`
      if (seenSessionEvents.has(dedupKey)) continue
      seenSessionEvents.add(dedupKey)
      if (!sessionPatches.has(rec.session_id)) {
        sessionOrder.push(rec.session_id)
      }
      const prev = sessionPatches.get(rec.session_id) ?? {}
      sessionPatches.set(rec.session_id, {
        ...prev,
        ...(ev.session.title !== undefined ? { title: ev.session.title } : {}),
        ...(ev.session.principal !== undefined ? { principal: deepClone(ev.session.principal) } : {}),
        ...(ev.session.tags !== undefined ? { tags: [...ev.session.tags] } : {}),
        ...(ev.session.final_metrics !== undefined
          ? { final_metrics: deepClone(ev.session.final_metrics) }
          : {}),
        ...(ev.session.extensions || prev.extensions
          ? { extensions: mergeExtensions(prev.extensions, ev.session.extensions) }
          : {})
      })
      if (!rec.trajectory_id) continue
    }

    const tid = rec.trajectory_id ?? rec.session_id ?? "traj-1"
    const g = getOrCreateGraph(tid, rec.session_id)
    if (rec.session_id && !sessionPatches.has(rec.session_id)) {
      sessionOrder.push(rec.session_id)
      sessionPatches.set(rec.session_id, {})
    }
    if (g.seenEventIds.has(ev.event_id)) continue
    g.seenEventIds.add(ev.event_id)
    g.earliestEventTs = minTimestamp(g.earliestEventTs, ev.timestamp)
    g.latestEventTs = maxTimestamp(g.latestEventTs, ev.timestamp)

    if (ev.trajectory) {
      const tp = ev.trajectory
      g.sharedPatch = {
        ...g.sharedPatch,
        ...(tp.version !== undefined ? { version: tp.version } : {}),
        ...(tp.title !== undefined ? { title: tp.title } : {}),
        ...(tp.principal !== undefined ? { principal: deepClone(tp.principal) } : {}),
        ...(tp.agent !== undefined ? { agent: mergeAgentMetadata(g.sharedPatch.agent, tp.agent) } : {}),
        ...(tp.environments !== undefined
          ? { environments: mergeEnvironmentArray(g.sharedPatch.environments, tp.environments) }
          : {}),
        ...(tp.tags !== undefined ? { tags: [...tp.tags] } : {}),
        ...(tp.notes !== undefined ? { notes: tp.notes } : {}),
        ...(tp.modified_fields || g.sharedPatch.modified_fields
          ? { modified_fields: mergeModifiedFields(g.sharedPatch.modified_fields, tp.modified_fields) }
          : {}),
        ...(tp.extensions || g.sharedPatch.extensions
          ? { extensions: mergeExtensions(g.sharedPatch.extensions, tp.extensions) }
          : {})
      }
      g.trunkPatch = {
        ...g.trunkPatch,
        ...(tp.parent_trajectory_id !== undefined ? { parent_trajectory_id: tp.parent_trajectory_id } : {}),
        ...(tp.parent_reason !== undefined ? { parent_reason: tp.parent_reason } : {}),
        ...(tp.parent_event_id !== undefined ? { parent_event_id: tp.parent_event_id } : {}),
        ...(tp.parent_action_id !== undefined ? { parent_action_id: tp.parent_action_id } : {}),
        ...(tp.parent_steps_excluded !== undefined ? { parent_steps_excluded: tp.parent_steps_excluded } : {}),
        ...(tp.status !== undefined ? { status: tp.status } : {}),
        ...(tp.error !== undefined ? { error: deepClone(tp.error) } : {}),
        ...(tp.final_metrics !== undefined ? { final_metrics: deepClone(tp.final_metrics) } : {})
      }
      if (!ev.step && !ev.action && !ev.branch) continue
    }

    const resolveAlias = (id: string | undefined): string | null | "unknown" => {
      if (id === undefined) return null
      if (g.branchAliases.has(id)) return g.branchAliases.get(id)!
      if (g.eventsById.has(id)) return id
      return "unknown"
    }

    if (ev.branch && !ev.action) {
      const resolvedTarget = resolveAlias(ev.branch.after_event_id)
      if (resolvedTarget !== "unknown") {
        if (g.head !== null && g.head !== resolvedTarget) {
          g.displacedTips.push({ leafId: g.head, reason: ev.branch.reason })
        }
        g.head = resolvedTarget
      }
      if (!ev.step) {
        g.branchAliases.set(ev.event_id, g.head)
        continue
      }
    }

    g.eventsById.set(ev.event_id, rec)

    if (ev.action && !ev.step) {
      const declId = g.actionDeclEvent.get(ev.action.action_id)
      if (declId && !isOnChain(g, declId, g.head)) {
        // Attach late action update to the displaced branch owning `declId`
        const tipIdx = g.displacedTips.findIndex((t) => isOnChain(g, declId, t.leafId))
        if (tipIdx >= 0) {
          const tip = g.displacedTips[tipIdx]!
          g.prev.set(ev.event_id, tip.leafId)
          g.displacedTips[tipIdx] = { ...tip, leafId: ev.event_id }
          continue
        }
      }
      g.prev.set(ev.event_id, g.head)
      g.head = ev.event_id
      if (!declId) {
        g.actionDeclEvent.set(ev.action.action_id, ev.event_id)
      }
      continue
    }

    g.prev.set(ev.event_id, g.head)
    g.head = ev.event_id
    if (ev.step?.actions) {
      for (const act of ev.step.actions) {
        if (!g.actionDeclEvent.has(act.action_id)) {
          g.actionDeclEvent.set(act.action_id, ev.event_id)
        }
      }
    }
  }

  // Phase 2: Fold trunk and off-trunk branches for each trajectory graph
  const units: Array<TrajectoryBuildUnit> = []
  const usedTrajectoryIds = new Set<string>(trajOrder)
  const eventOwnerStep = new Map<string, { trajectoryId: string; stepId: number }>()
  const actionOwnerStep = new Map<string, { trajectoryId: string; stepId: number }>()

  for (const tid of trajOrder) {
    const g = graphs.get(tid)!
    const walkChain = (leaf: string | null): Array<string> => {
      const rev: Array<string> = []
      let cur = leaf
      const guard = new Set<string>()
      while (cur !== null && !guard.has(cur)) {
        rev.push(cur)
        guard.add(cur)
        cur = g.prev.get(cur) ?? null
      }
      return rev.reverse()
    }

    const trunkEventIds = walkChain(g.head)
    const trunkSet = new Set<string>(trunkEventIds)
    const snapshotsAfterEvent = new Map<string, TurnMachineState>()
    const trunkMachine = createTurnMachine()

    for (const eid of trunkEventIds) {
      const evRec = g.eventsById.get(eid)
      if (evRec) {
        feedEventToTurnMachine(trunkMachine, evRec)
        snapshotsAfterEvent.set(eid, deepClone(trunkMachine))
        // Note: `Map` instances inside `TurnMachineState` aren't preserved by JSON clone; store clean snapshot helper
      }
    }

    // Re-run trunk cleanly while recording exact `TurnMachineState` checkpoints at fork events
    const forkTargets = new Set<string>()
    for (const tip of g.displacedTips) {
      let cur: string | null = tip.leafId
      const guard = new Set<string>()
      while (cur !== null && !guard.has(cur)) {
        if (trunkSet.has(cur)) {
          forkTargets.add(cur)
          break
        }
        guard.add(cur)
        cur = g.prev.get(cur) ?? null
      }
    }

    const liveTrunk = createTurnMachine()
    const forkCheckpoints = new Map<string, { machine: TurnMachineState; ownerTrajId: string }>()
    for (const eid of trunkEventIds) {
      const evRec = g.eventsById.get(eid)
      if (evRec) {
        feedEventToTurnMachine(liveTrunk, evRec)
        if (forkTargets.has(eid)) {
          forkCheckpoints.set(eid, {
            machine: cloneTurnMachineAtFork(liveTrunk, tid, "rewind"),
            ownerTrajId: tid
          })
        }
      }
    }
    snapshotsAfterEvent.clear()

    const finalizeMachineSteps = (
      steps: ReadonlyArray<AtifStep>,
      startNumberAt = 1
    ): Array<AtifStep> => {
      const numbered: Array<AtifStep> = []
      const eventToStepId = new Map<string, number>()
      for (let i = 0; i < steps.length; i += 1) {
        const sid = startNumberAt + i
        for (const eid of steps[i]!.event_ids ?? []) {
          eventToStepId.set(eid, sid)
        }
      }
      for (let i = 0; i < steps.length; i += 1) {
        const raw = steps[i]!
        const stepId = startNumberAt + i
        const content = raw.content?.map((p) => normalizeContentPartStrict(p, options))
        const actions = raw.actions?.map((a) => normalizeActionStrict(a, options))
        let compaction = raw.compaction ? { ...deepClone(raw.compaction) } : undefined
        if (compaction) {
          const sStart =
            compaction.step_id_start ??
            (compaction.event_id_start ? eventToStepId.get(compaction.event_id_start) : undefined)
          const sEnd =
            compaction.step_id_end ??
            (compaction.event_id_end ? eventToStepId.get(compaction.event_id_end) : undefined)
          compaction = {
            ...compaction,
            ...(sStart !== undefined ? { step_id_start: sStart } : {}),
            ...(sEnd !== undefined ? { step_id_end: sEnd } : {})
          }
        }
        numbered.push({
          step_id: stepId,
          ...(raw.event_ids && raw.event_ids.length > 0 ? { event_ids: [...raw.event_ids] } : {}),
          ...(raw.original_trajectory_id ? { original_trajectory_id: raw.original_trajectory_id } : {}),
          ...(raw.original_trajectory_reason
            ? { original_trajectory_reason: raw.original_trajectory_reason }
            : {}),
          source: raw.source,
          ...(raw.agent_name !== undefined ? { agent_name: raw.agent_name } : {}),
          ...(raw.start_time !== undefined ? { start_time: raw.start_time } : {}),
          ...(raw.end_time !== undefined ? { end_time: raw.end_time } : {}),
          ...(raw.model !== undefined ? { model: deepClone(raw.model) } : {}),
          ...(compaction !== undefined ? { compaction } : {}),
          ...(content && content.length > 0 ? { content } : {}),
          ...(actions && actions.length > 0 ? { actions } : {}),
          ...(raw.citations && raw.citations.length > 0 ? { citations: deepClone(raw.citations) } : {}),
          ...(raw.error !== undefined ? { error: deepClone(raw.error) } : {}),
          ...(raw.stop_reason !== undefined ? { stop_reason: raw.stop_reason } : {}),
          ...(raw.metrics !== undefined ? { metrics: deepClone(raw.metrics) } : {}),
          ...(raw.modified_fields && Object.keys(raw.modified_fields).length > 0
            ? { modified_fields: deepClone(raw.modified_fields) }
            : {}),
          ...(raw.extensions && Object.keys(raw.extensions).length > 0
            ? { extensions: deepClone(raw.extensions) }
            : {})
        })
      }
      return numbered
    }

    const finalizedTrunkSteps = finalizeMachineSteps(liveTrunk.steps, 1)
    for (const st of finalizedTrunkSteps) {
      for (const eid of st.event_ids ?? []) {
        eventOwnerStep.set(`${tid}\0${eid}`, { trajectoryId: tid, stepId: st.step_id! })
      }
      for (const act of st.actions ?? []) {
        actionOwnerStep.set(`${tid}\0${act.action_id}`, { trajectoryId: tid, stepId: st.step_id! })
        for (const aeid of act.event_ids ?? []) {
          eventOwnerStep.set(`${tid}\0${aeid}`, { trajectoryId: tid, stepId: st.step_id! })
        }
      }
    }

    units.push({
      trajectoryId: tid,
      sessionId: g.sessionId,
      basePatch: g.sharedPatch,
      trunkOnlyPatch: g.trunkPatch,
      isOffTrunkBranch: false,
      steps: finalizedTrunkSteps,
      firstStepId: 1,
      fallbackTimestamp: g.earliestEventTs
    })

    // Extract off-trunk displaced branches in chronological order
    const visitedBranchEvents = new Set<string>(trunkEventIds)
    const reasonCounters = new Map<string, number>()

    for (const tip of g.displacedTips) {
      if (visitedBranchEvents.has(tip.leafId)) continue
      const branchEventsRev: Array<string> = []
      let cur: string | null = tip.leafId
      let forkEvent: string | null = null
      const guard = new Set<string>()
      while (cur !== null && !guard.has(cur)) {
        if (visitedBranchEvents.has(cur)) {
          forkEvent = cur
          break
        }
        branchEventsRev.push(cur)
        guard.add(cur)
        cur = g.prev.get(cur) ?? null
      }
      const branchEventIds = branchEventsRev.reverse()
      if (branchEventIds.length === 0) continue
      for (const id of branchEventIds) visitedBranchEvents.add(id)

      const checkpoint = forkEvent ? forkCheckpoints.get(forkEvent) : undefined
      const parentTrajId = checkpoint?.ownerTrajId ?? tid
      const preForkCount = checkpoint ? checkpoint.machine.steps.length : 0

      // Provisional fold to inspect branch steps and infer default reason ("retry" vs "rewind")
      const branchMachine = checkpoint
        ? cloneTurnMachineAtFork(checkpoint.machine, parentTrajId, tip.reason ?? "retry")
        : createTurnMachine()

      for (const eid of branchEventIds) {
        const evRec = g.eventsById.get(eid)
        if (evRec) {
          feedEventToTurnMachine(branchMachine, evRec)
        }
      }

      const allBranchSteps = finalizeMachineSteps(branchMachine.steps, 1)
      const addedOrDivergedSteps = allBranchSteps.slice(preForkCount)
      const inferredReason: AtifTrajectoryLineageReason =
        tip.reason ??
        (addedOrDivergedSteps.length === 1 && addedOrDivergedSteps[0]!.source === "agent"
          ? "retry"
          : "rewind")

      // Stamp copied prefix reason accurately if default was inferred
      for (let i = 0; i < preForkCount && i < allBranchSteps.length; i += 1) {
        allBranchSteps[i] = {
          ...allBranchSteps[i]!,
          original_trajectory_id: parentTrajId,
          original_trajectory_reason: inferredReason
        }
      }

      const countKey = `${parentTrajId}\0${inferredReason}`
      let k = (reasonCounters.get(countKey) ?? 0) + 1
      let branchTrajId = `${parentTrajId}#${inferredReason}-${k}`
      while (usedTrajectoryIds.has(branchTrajId)) {
        k += 1
        branchTrajId = `${parentTrajId}#${inferredReason}-${k}`
      }
      reasonCounters.set(countKey, k)
      usedTrajectoryIds.add(branchTrajId)

      // Save checkpoint at tip in case a nested branch forked off this displaced branch
      forkCheckpoints.set(tip.leafId, {
        machine: branchMachine,
        ownerTrajId: branchTrajId
      })

      const useDelta = deltaBranches && preForkCount > 0
      const emittedSteps = useDelta ? allBranchSteps.slice(preForkCount) : allBranchSteps
      const firstStepId = useDelta ? preForkCount + 1 : 1

      for (const st of emittedSteps) {
        for (const eid of st.event_ids ?? []) {
          eventOwnerStep.set(`${tid}\0${eid}`, { trajectoryId: branchTrajId, stepId: st.step_id! })
        }
      }

      const lastBranchStep = emittedSteps[emittedSteps.length - 1]
      const branchStatus =
        lastBranchStep?.stop_reason === "errored" || lastBranchStep?.stop_reason === "timed_out"
          ? "failed"
          : "cancelled"

      units.push({
        trajectoryId: branchTrajId,
        sessionId: g.sessionId,
        basePatch: g.sharedPatch,
        trunkOnlyPatch: {
          parent_trajectory_id: parentTrajId,
          parent_reason: inferredReason,
          ...(forkEvent ? { parent_event_id: forkEvent } : {}),
          ...(useDelta ? { parent_steps_excluded: true } : {}),
          status: branchStatus
        },
        isOffTrunkBranch: true,
        steps: emittedSteps,
        firstStepId
      })
    }
  }

  return buildConsolidatedRecordsFromUnits({
    units,
    sessionOrder,
    sessionPatches,
    extensionRecords,
    eventOwnerStep,
    actionOwnerStep,
    createTime: options?.createTime ?? headerCreateTime ?? new Date().toISOString(),
    includeManifest
  })
}
