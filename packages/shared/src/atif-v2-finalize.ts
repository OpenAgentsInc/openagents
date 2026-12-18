/**
 * ATIF v2.0 Phase 3 Trajectories Finalizer, Metrics Rollups, 16 KiB Inline Truncation,
 * and NDJSON Stream Parser / Serializer (Harbor RFC 0004).
 *
 * Strictly browser + Node safe (zero `node:*` imports).
 */
import {
  ATIF_CANONICAL_VARIANT_KEYS,
  ATIF_EXT_HARBOR_V1,
  ATIF_V2_SCHEMA_VERSION,
  DEFAULT_ATIF_INLINE_MAX_BYTES,
  truncateStringWithModification,
  type AtifAction,
  type AtifAgentMetadata,
  type AtifCanonicalAction,
  type AtifCanonicalActionType,
  type AtifContentPart,
  type AtifContentPartType,
  type AtifDocumentManifest,
  type AtifExtensionRecord,
  type AtifFinalMetrics,
  type AtifMetaRecord,
  type AtifOutputContentPartType,
  type AtifRecord,
  type AtifSession,
  type AtifSessionPatch,
  type AtifSessionRecord,
  type AtifStep,
  type AtifStepMetrics,
  type AtifStepRecord,
  type AtifTrajectory,
  type AtifTrajectoryPatch,
  type AtifTrajectoryRecord,
  type ExtractedAtifBlob
} from "./atif-v2-types.ts"

export interface ConsolidateAtifOptions {
  readonly createTime?: string | undefined
  readonly includeManifest?: boolean | undefined
  readonly maxInlineBytes?: number | undefined
  readonly collectBlobs?: Array<ExtractedAtifBlob> | undefined
  readonly deltaBranches?: boolean | undefined
}

export interface TrajectoryBuildUnit {
  trajectoryId: string
  sessionId?: string | undefined
  basePatch: AtifTrajectoryPatch
  trunkOnlyPatch: AtifTrajectoryPatch
  isOffTrunkBranch: boolean
  steps: Array<AtifStep>
  firstStepId: number
  fallbackTimestamp?: string | undefined
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const deepClone = <T>(val: T): T =>
  val === undefined ? val : (JSON.parse(JSON.stringify(val)) as T)

export const maxTimestamp = (a: string | undefined, b: string | undefined): string | undefined => {
  if (!a) return b
  if (!b) return a
  const ma = Date.parse(a)
  const mb = Date.parse(b)
  if (Number.isFinite(ma) && Number.isFinite(mb)) {
    return mb >= ma ? b : a
  }
  return b >= a ? b : a
}

export const minTimestamp = (a: string | undefined, b: string | undefined): string | undefined => {
  if (!a) return b
  if (!b) return a
  const ma = Date.parse(a)
  const mb = Date.parse(b)
  if (Number.isFinite(ma) && Number.isFinite(mb)) {
    return mb < ma ? b : a
  }
  return b < a ? b : a
}

export const getActiveCanonicalVariant = (c: AtifCanonicalAction | undefined): string | undefined => {
  if (!c) return undefined
  const rec = c as Record<string, unknown>
  for (const key of ATIF_CANONICAL_VARIANT_KEYS) {
    if (isObj(rec[key])) return key
  }
  return undefined
}

export const inferContentPartType = (part: AtifContentPart): AtifContentPartType => {
  if (part.type) return part.type
  if (part.action_id !== undefined) return "action"
  if (part.reasoning !== undefined) return "reasoning"
  if (part.data !== undefined) return "data"
  if (part.source !== undefined) {
    const mt = (part.source.media_type ?? "").toLowerCase()
    if (mt.startsWith("image/")) return "image"
    if (mt.startsWith("audio/")) return "audio"
    if (mt.startsWith("video/")) return "video"
    return "document"
  }
  return "text"
}

export const normalizeContentPartStrict = (
  part: AtifContentPart,
  opts?: ConsolidateAtifOptions
): AtifContentPart => {
  const type = inferContentPartType(part)
  let text = part.text
  let modified = part.modified_fields ? { ...deepClone(part.modified_fields) } : undefined

  if (type === "text" && typeof text === "string" && !modified?.["text"]?.truncation) {
    const tr = truncateStringWithModification(text, {
      maxInlineBytes: opts?.maxInlineBytes,
      collectBlobs: opts?.collectBlobs,
      mediaType: "text/plain"
    })
    if (tr.truncation) {
      text = tr.preview
      modified = {
        ...(modified ?? {}),
        text: {
          ...(modified?.["text"] ?? {}),
          truncation: tr.truncation
        }
      }
    }
  }

  let reasoning = part.reasoning ? { ...deepClone(part.reasoning) } : undefined
  if (
    type === "reasoning" &&
    reasoning?.text !== undefined &&
    !modified?.["reasoning.text"]?.truncation
  ) {
    const tr = truncateStringWithModification(reasoning.text, {
      maxInlineBytes: opts?.maxInlineBytes,
      collectBlobs: opts?.collectBlobs,
      mediaType: "text/plain"
    })
    if (tr.truncation) {
      reasoning = { ...reasoning, text: tr.preview }
      modified = {
        ...(modified ?? {}),
        "reasoning.text": {
          ...(modified?.["reasoning.text"] ?? {}),
          truncation: tr.truncation
        }
      }
    }
  }

  return {
    type,
    ...(text !== undefined ? { text } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(part.data !== undefined ? { data: deepClone(part.data) } : {}),
    ...(part.source !== undefined ? { source: deepClone(part.source) } : {}),
    ...(part.action_id !== undefined ? { action_id: part.action_id } : {}),
    ...(modified && Object.keys(modified).length > 0 ? { modified_fields: modified } : {}),
    ...(part.extensions && Object.keys(part.extensions).length > 0
      ? { extensions: deepClone(part.extensions) }
      : {})
  }
}

const normalizeCanonicalStrict = (
  canonical: AtifCanonicalAction | undefined
): AtifCanonicalAction | undefined => {
  if (!canonical) return undefined
  const activeVar = getActiveCanonicalVariant(canonical)
  const resolvedType: AtifCanonicalActionType | undefined =
    canonical.type ??
    (activeVar as AtifCanonicalActionType | undefined) ??
    (canonical.mcp ? "mcp_tool" : undefined)
  if (!resolvedType) return undefined
  return {
    type: resolvedType,
    ...deepClone(canonical),
    ...(resolvedType ? { type: resolvedType } : {})
  }
}

export const normalizeActionStrict = (
  action: AtifAction,
  opts?: ConsolidateAtifOptions
): AtifAction => {
  const output = action.output?.map((p) => {
    const norm = normalizeContentPartStrict(p, opts)
    const { action_id: _unused, type, ...rest } = norm
    const outType: AtifOutputContentPartType =
      type === "action" || type === undefined ? "text" : type
    return { type: outType, ...rest }
  })
  const canonical = normalizeCanonicalStrict(action.canonical)
  const errored = action.error !== undefined ? true : action.errored
  return {
    ...deepClone(action),
    name: action.name ?? "tool",
    ...(errored !== undefined ? { errored } : {}),
    ...(output && output.length > 0 ? { output } : {}),
    ...(canonical !== undefined ? { canonical } : {})
  }
}

const countStepLlmCalls = (step: AtifStep): number => {
  const v1Ext = step.extensions?.[ATIF_EXT_HARBOR_V1]
  if (v1Ext && typeof v1Ext["llm_call_count"] === "number" && v1Ext["llm_call_count"] >= 0) {
    return Math.floor(v1Ext["llm_call_count"])
  }
  const hasNonActionContent = (step.content ?? []).some((p) => inferContentPartType(p) !== "action")
  if (
    step.metrics !== undefined ||
    (step.source === "agent" && (hasNonActionContent || step.stop_reason !== undefined))
  ) {
    return 1
  }
  return 0
}

export const computeFinalMetricsFromSteps = (
  steps: ReadonlyArray<AtifStep>,
  startTime: string | undefined,
  endTime: string | undefined
): AtifFinalMetrics => {
  let hasInput = false
  let totalInput = 0
  let hasOutput = false
  let totalOutput = 0
  let hasCacheRead = false
  let totalCacheRead = 0
  let hasCacheWrite = false
  let totalCacheWrite = 0
  let hasReasoning = false
  let totalReasoning = 0

  let totalLlmCalls = 0
  let allCountedHaveCost = true
  let sawAnyCountedOrMetric = false
  let totalCostUsd = 0
  const costSources = new Set<string>()

  const accumulateMetrics = (m: AtifStepMetrics | undefined, countedCall: boolean) => {
    if (countedCall || m !== undefined) {
      sawAnyCountedOrMetric = true
      if (m?.cost_usd !== undefined && Number.isFinite(m.cost_usd)) {
        totalCostUsd += m.cost_usd
        if (m.cost_source) costSources.add(m.cost_source)
      } else {
        allCountedHaveCost = false
      }
    }
    if (!m) return
    if (m.input_tokens !== undefined) {
      hasInput = true
      totalInput += m.input_tokens
    }
    if (m.output_tokens !== undefined) {
      hasOutput = true
      totalOutput += m.output_tokens
    }
    if (m.cache_read_tokens !== undefined) {
      hasCacheRead = true
      totalCacheRead += m.cache_read_tokens
    }
    if (m.cache_write_tokens !== undefined) {
      hasCacheWrite = true
      totalCacheWrite += m.cache_write_tokens
    }
    if (m.reasoning_tokens !== undefined) {
      hasReasoning = true
      totalReasoning += m.reasoning_tokens
    }
  }

  for (const step of steps) {
    const stepCalls = countStepLlmCalls(step)
    totalLlmCalls += stepCalls
    accumulateMetrics(step.metrics, stepCalls > 0)
    for (const act of step.actions ?? []) {
      if (act.metrics !== undefined) {
        totalLlmCalls += 1
        accumulateMetrics(act.metrics, true)
      }
    }
  }

  let totalDurationMs: number | undefined
  if (startTime && endTime) {
    const sMs = Date.parse(startTime)
    const eMs = Date.parse(endTime)
    if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs >= sMs) {
      totalDurationMs = eMs - sMs
    }
  }

  const emitCost = sawAnyCountedOrMetric && allCountedHaveCost
  const roundedCost = emitCost ? Number(totalCostUsd.toFixed(10)) : undefined
  const costSource =
    emitCost && costSources.size === 1 ? Array.from(costSources)[0] : undefined

  return {
    ...(hasInput ? { total_input_tokens: totalInput } : {}),
    ...(hasOutput ? { total_output_tokens: totalOutput } : {}),
    ...(hasCacheRead ? { total_cache_read_tokens: totalCacheRead } : {}),
    ...(hasCacheWrite ? { total_cache_write_tokens: totalCacheWrite } : {}),
    ...(hasReasoning ? { total_reasoning_tokens: totalReasoning } : {}),
    ...(roundedCost !== undefined ? { total_cost_usd: roundedCost } : {}),
    ...(costSource !== undefined ? { cost_source: costSource } : {}),
    total_steps: steps.length,
    total_llm_calls: totalLlmCalls,
    ...(totalDurationMs !== undefined ? { total_duration_ms: totalDurationMs } : {})
  }
}

export const buildConsolidatedRecordsFromUnits = (params: {
  readonly units: ReadonlyArray<TrajectoryBuildUnit>
  readonly sessionOrder: ReadonlyArray<string>
  readonly sessionPatches: ReadonlyMap<string, AtifSessionPatch>
  readonly extensionRecords: ReadonlyArray<AtifExtensionRecord>
  readonly eventOwnerStep: ReadonlyMap<string, { trajectoryId: string; stepId: number }>
  readonly actionOwnerStep: ReadonlyMap<string, { trajectoryId: string; stepId: number }>
  readonly createTime?: string | undefined
  readonly includeManifest: boolean
}): ReadonlyArray<AtifRecord> => {
  const unitById = new Map<string, TrajectoryBuildUnit>()
  for (const u of params.units) {
    unitById.set(u.trajectoryId, u)
  }

  const childrenById = new Map<string, Array<string>>()
  for (const u of params.units) {
    const pid = u.trunkOnlyPatch.parent_trajectory_id
    if (pid) {
      const list = childrenById.get(pid) ?? []
      list.push(u.trajectoryId)
      childrenById.set(pid, list)
    }
  }

  const computeAncestors = (tid: string): Array<string> => {
    const chain: Array<string> = []
    let cur = unitById.get(tid)?.trunkOnlyPatch.parent_trajectory_id
    const guard = new Set<string>([tid])
    while (cur && !guard.has(cur)) {
      chain.push(cur)
      guard.add(cur)
      cur = unitById.get(cur)?.trunkOnlyPatch.parent_trajectory_id
    }
    return chain.reverse()
  }

  const resolveParentStepId = (u: TrajectoryBuildUnit): number | undefined => {
    const pid = u.trunkOnlyPatch.parent_trajectory_id
    if (!pid) return undefined
    const peid = u.trunkOnlyPatch.parent_event_id
    if (peid) {
      const hit = params.eventOwnerStep.get(`${pid}\0${peid}`)
      if (hit) return hit.stepId
    }
    const paid = u.trunkOnlyPatch.parent_action_id
    if (paid) {
      const hit = params.actionOwnerStep.get(`${pid}\0${paid}`)
      if (hit) return hit.stepId
      const parentUnit = unitById.get(pid)
      for (const st of parentUnit?.steps ?? []) {
        if ((st.actions ?? []).some((a) => a.action_id === paid)) {
          return st.step_id
        }
      }
    }
    return undefined
  }

  const trajRecords: Array<AtifTrajectoryRecord> = []
  const stepRecordsByTraj = new Map<string, Array<AtifStepRecord>>()

  for (const u of params.units) {
    const ancestors = computeAncestors(u.trajectoryId)
    const children = childrenById.get(u.trajectoryId)
    const parentStepId = resolveParentStepId(u)

    let startTime: string | undefined
    let endTime: string | undefined
    for (const st of u.steps) {
      startTime = minTimestamp(startTime, st.start_time)
      endTime = maxTimestamp(endTime, st.end_time ?? st.start_time)
      for (const act of st.actions ?? []) {
        endTime = maxTimestamp(endTime, act.end_time ?? act.start_time)
      }
    }
    if (u.steps.length === 0 && u.fallbackTimestamp) {
      startTime = u.fallbackTimestamp
      endTime = u.fallbackTimestamp
    }

    const lastStep = u.steps[u.steps.length - 1]
    const derivedStatus =
      u.trunkOnlyPatch.status ??
      (lastStep?.stop_reason === "errored" || lastStep?.stop_reason === "timed_out"
        ? "failed"
        : lastStep?.stop_reason === "cancelled"
          ? "cancelled"
          : lastStep?.stop_reason === "context_limit"
            ? "context_limit"
            : "completed")

    const finalMetrics =
      u.trunkOnlyPatch.final_metrics ?? computeFinalMetricsFromSteps(u.steps, startTime, endTime)
    const agent: AtifAgentMetadata = u.basePatch.agent ?? { name: "unknown" }

    const trajectory: AtifTrajectory = {
      ...(u.trunkOnlyPatch.parent_trajectory_id
        ? { parent_trajectory_id: u.trunkOnlyPatch.parent_trajectory_id }
        : {}),
      ...(u.trunkOnlyPatch.parent_reason
        ? { parent_reason: u.trunkOnlyPatch.parent_reason }
        : {}),
      ...(u.trunkOnlyPatch.parent_event_id
        ? { parent_event_id: u.trunkOnlyPatch.parent_event_id }
        : {}),
      ...(parentStepId !== undefined ? { parent_step_id: parentStepId } : {}),
      ...(u.trunkOnlyPatch.parent_action_id
        ? { parent_action_id: u.trunkOnlyPatch.parent_action_id }
        : {}),
      ...(u.trunkOnlyPatch.parent_steps_excluded !== undefined
        ? { parent_steps_excluded: u.trunkOnlyPatch.parent_steps_excluded }
        : {}),
      ancestor_trajectory_ids: ancestors,
      ...(children && children.length > 0 ? { child_trajectory_ids: children } : {}),
      trajectory_depth: ancestors.length,
      ...(u.basePatch.version !== undefined ? { version: u.basePatch.version } : {}),
      ...(u.basePatch.title !== undefined ? { title: u.basePatch.title } : {}),
      ...(u.basePatch.principal !== undefined ? { principal: u.basePatch.principal } : {}),
      status: derivedStatus,
      ...(u.trunkOnlyPatch.error !== undefined ? { error: u.trunkOnlyPatch.error } : {}),
      ...(startTime !== undefined ? { start_time: startTime } : {}),
      ...(endTime !== undefined ? { end_time: endTime } : {}),
      step_count: u.steps.length,
      ...(u.steps.length > 0 ? { first_step_id: u.firstStepId } : {}),
      agent,
      ...(u.basePatch.environments && u.basePatch.environments.length > 0
        ? { environments: u.basePatch.environments }
        : {}),
      final_metrics: finalMetrics,
      ...(u.basePatch.tags && u.basePatch.tags.length > 0 ? { tags: u.basePatch.tags } : {}),
      ...(u.basePatch.notes !== undefined ? { notes: u.basePatch.notes } : {}),
      ...(u.basePatch.modified_fields && Object.keys(u.basePatch.modified_fields).length > 0
        ? { modified_fields: u.basePatch.modified_fields }
        : {}),
      ...(u.basePatch.extensions && Object.keys(u.basePatch.extensions).length > 0
        ? { extensions: u.basePatch.extensions }
        : {})
    }

    trajRecords.push({
      type: "trajectory",
      ...(u.sessionId ? { session_id: u.sessionId } : {}),
      trajectory_id: u.trajectoryId,
      trajectory
    })

    stepRecordsByTraj.set(
      u.trajectoryId,
      u.steps.map((st) => ({
        type: "step",
        ...(u.sessionId ? { session_id: u.sessionId } : {}),
        trajectory_id: u.trajectoryId,
        step: st
      }))
    )
  }

  const sessionRecords: Array<AtifSessionRecord> = []
  for (const sid of params.sessionOrder) {
    const patch = params.sessionPatches.get(sid) ?? {}
    const matchingUnits = params.units.filter((u) => u.sessionId === sid)
    let startTime: string | undefined
    let endTime: string | undefined
    const nativeSteps: Array<AtifStep> = []

    for (const tr of trajRecords) {
      if (tr.session_id !== sid) continue
      startTime = minTimestamp(startTime, tr.trajectory.start_time)
      endTime = maxTimestamp(endTime, tr.trajectory.end_time)
    }
    for (const u of matchingUnits) {
      for (const st of u.steps) {
        if (!st.original_trajectory_id) {
          nativeSteps.push(st)
        }
      }
    }

    const sessionFinal =
      patch.final_metrics ?? computeFinalMetricsFromSteps(nativeSteps, startTime, endTime)
    const sessionObj: AtifSession = {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.principal !== undefined ? { principal: patch.principal } : {}),
      ...(startTime !== undefined ? { start_time: startTime } : {}),
      ...(endTime !== undefined ? { end_time: endTime } : {}),
      final_metrics: sessionFinal,
      ...(patch.tags && patch.tags.length > 0 ? { tags: patch.tags } : {}),
      ...(patch.extensions && Object.keys(patch.extensions).length > 0
        ? { extensions: patch.extensions }
        : {})
    }

    sessionRecords.push({
      type: "session",
      session_id: sid,
      session: sessionObj
    })
  }

  let manifest: AtifDocumentManifest | undefined
  if (params.includeManifest && (sessionRecords.length > 0 || trajRecords.length > 0)) {
    const manifestTrajs: Array<AtifTrajectoryRecord> = trajRecords.map((tr) => {
      const t = tr.trajectory
      const summaryAgent: AtifAgentMetadata | undefined = t.agent
        ? {
            ...(t.agent.name !== undefined ? { name: t.agent.name } : {}),
            ...(t.agent.role !== undefined ? { role: t.agent.role } : {}),
            ...(t.agent.model?.name !== undefined
              ? { model: { name: t.agent.model.name } }
              : {})
          }
        : undefined
      return {
        type: "trajectory",
        ...(tr.session_id ? { session_id: tr.session_id } : {}),
        trajectory_id: tr.trajectory_id,
        trajectory: {
          ...(t.parent_trajectory_id ? { parent_trajectory_id: t.parent_trajectory_id } : {}),
          ...(t.parent_reason ? { parent_reason: t.parent_reason } : {}),
          ...(t.parent_step_id !== undefined ? { parent_step_id: t.parent_step_id } : {}),
          ...(t.parent_steps_excluded !== undefined
            ? { parent_steps_excluded: t.parent_steps_excluded }
            : {}),
          ...(summaryAgent ? { agent: summaryAgent } : {}),
          ...(t.title !== undefined ? { title: t.title } : {}),
          ...(t.status !== undefined ? { status: t.status } : {}),
          ...(t.step_count !== undefined ? { step_count: t.step_count } : {}),
          ...(t.first_step_id !== undefined ? { first_step_id: t.first_step_id } : {}),
          ...(t.start_time !== undefined ? { start_time: t.start_time } : {}),
          ...(t.end_time !== undefined ? { end_time: t.end_time } : {}),
          ...(t.tags && t.tags.length > 0 ? { tags: t.tags } : {})
        }
      }
    })
    manifest = {
      ...(sessionRecords.length > 0 ? { sessions: sessionRecords } : {}),
      ...(manifestTrajs.length > 0 ? { trajectories: manifestTrajs } : {})
    }
  }

  const metaRec: AtifMetaRecord = {
    type: "meta",
    meta: {
      schema_version: ATIF_V2_SCHEMA_VERSION,
      document_type: "trajectories",
      ...(params.createTime ? { create_time: params.createTime } : {}),
      ...(manifest ? { manifest } : {})
    }
  }

  const out: Array<AtifRecord> = [metaRec, ...sessionRecords]
  for (const tr of trajRecords) {
    out.push(tr)
    const steps = stepRecordsByTraj.get(tr.trajectory_id) ?? []
    for (const st of steps) {
      out.push(st)
    }
  }
  for (const ext of params.extensionRecords) {
    out.push(ext)
  }

  return out
}

export const serializeAtifRecordsToJsonl = (records: ReadonlyArray<AtifRecord>): string =>
  `${records.map((r) => JSON.stringify(r)).join("\n")}\n`

export const parseAtifJsonlRecords = (
  rawText: string,
  options?: { readonly crashTolerantEvents?: boolean | undefined }
):
  | { readonly ok: true; readonly records: ReadonlyArray<AtifRecord> }
  | { readonly ok: false; readonly line: number; readonly message: string } => {
  const lines = rawText.split("\n")
  const effectiveLen =
    lines.length > 0 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length
  const out: Array<AtifRecord> = []
  let isEventsStream = options?.crashTolerantEvents === true

  for (let i = 0; i < effectiveLen; i += 1) {
    const line = lines[i]!.replace(/\r$/, "")
    if (line.trim().length === 0) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      if (isEventsStream && i === effectiveLen - 1) {
        break
      }
      return { ok: false, line: i + 1, message: `Malformed JSON on ATIF line ${i + 1}.` }
    }
    if (!isObj(parsed)) {
      return { ok: false, line: i + 1, message: `ATIF line ${i + 1} must be a JSON object.` }
    }
    const t = parsed["type"]
    if (t === "meta" && isObj(parsed["meta"]) && parsed["meta"]["document_type"] === "events") {
      isEventsStream = true
    } else if (i === 0 && t === "event") {
      isEventsStream = true
    }
    if (
      t === "meta" ||
      t === "event" ||
      t === "session" ||
      t === "trajectory" ||
      t === "step" ||
      t === "extension"
    ) {
      out.push(parsed as unknown as AtifRecord)
    }
  }

  return { ok: true, records: out }
}

/**
 * Finalizes directly constructed `TrajectoryRecord` + `StepRecord` sets into a
 * normative `ATIF-v2.0` `"trajectories"` document with derived lineage, metrics,
 * optional `SessionRecord`s, 16 KiB preview truncation, and `meta.manifest`.
 */
export const buildConsolidatedTrajectoriesDocument = (params: {
  readonly trajectories: ReadonlyArray<{
    readonly sessionId?: string | undefined
    readonly trajectoryId: string
    readonly trajectory: AtifTrajectoryPatch
    readonly steps: ReadonlyArray<AtifStep>
    readonly firstStepId?: number | undefined
  }>
  readonly sessions?: ReadonlyArray<{
    readonly sessionId: string
    readonly session: AtifSessionPatch
  }> | undefined
  readonly extensions?: ReadonlyArray<AtifExtensionRecord> | undefined
  readonly createTime?: string | undefined
  readonly includeManifest?: boolean | undefined
  readonly maxInlineBytes?: number | undefined
  readonly collectBlobs?: Array<ExtractedAtifBlob> | undefined
}): ReadonlyArray<AtifRecord> => {
  const sessionOrder: Array<string> = []
  const sessionPatches = new Map<string, AtifSessionPatch>()
  for (const s of params.sessions ?? []) {
    if (!sessionPatches.has(s.sessionId)) sessionOrder.push(s.sessionId)
    sessionPatches.set(s.sessionId, s.session)
  }

  const eventOwnerStep = new Map<string, { trajectoryId: string; stepId: number }>()
  const actionOwnerStep = new Map<string, { trajectoryId: string; stepId: number }>()

  const units: Array<TrajectoryBuildUnit> = params.trajectories.map((item) => {
    if (item.sessionId && !sessionPatches.has(item.sessionId)) {
      sessionOrder.push(item.sessionId)
      sessionPatches.set(item.sessionId, {})
    }
    const firstStepId = item.firstStepId ?? 1
    const numberedSteps: Array<AtifStep> = item.steps.map((raw, idx) => {
      const sid = raw.step_id ?? firstStepId + idx
      const content = raw.content?.map((p) =>
        normalizeContentPartStrict(p, {
          maxInlineBytes: params.maxInlineBytes ?? DEFAULT_ATIF_INLINE_MAX_BYTES,
          collectBlobs: params.collectBlobs
        })
      )
      const actions = raw.actions?.map((a) =>
        normalizeActionStrict(a, {
          maxInlineBytes: params.maxInlineBytes ?? DEFAULT_ATIF_INLINE_MAX_BYTES,
          collectBlobs: params.collectBlobs
        })
      )
      for (const act of actions ?? []) {
        actionOwnerStep.set(`${item.trajectoryId}\0${act.action_id}`, {
          trajectoryId: item.trajectoryId,
          stepId: sid
        })
      }
      return {
        ...deepClone(raw),
        step_id: sid,
        ...(content && content.length > 0 ? { content } : {}),
        ...(actions && actions.length > 0 ? { actions } : {})
      }
    })

    return {
      trajectoryId: item.trajectoryId,
      sessionId: item.sessionId,
      basePatch: item.trajectory,
      trunkOnlyPatch: item.trajectory,
      isOffTrunkBranch: false,
      steps: numberedSteps,
      firstStepId
    }
  })

  return buildConsolidatedRecordsFromUnits({
    units,
    sessionOrder,
    sessionPatches,
    extensionRecords: params.extensions ?? [],
    eventOwnerStep,
    actionOwnerStep,
    createTime: params.createTime ?? new Date().toISOString(),
    includeManifest: params.includeManifest !== false
  })
}
