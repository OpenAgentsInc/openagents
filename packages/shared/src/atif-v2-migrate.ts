/**
 * Normative 4-way ATIF format detection and lossless ATIF v1.0–v1.8 / legacy OpenAgents
 * `.atif.jsonl` <-> ATIF v2.0 migration (`com.harborframework.v1` round-trip).
 *
 * Strictly browser + Node safe (zero `node:*` imports).
 */
import {
  buildConsolidatedTrajectoriesDocument,
  consolidateAtifEvents,
  parseAtifJsonlRecords,
  serializeAtifRecordsToJsonl
} from "./atif-v2-consolidate.ts"
import {
  ATIF_EXT_HARBOR_V1,
  ATIF_EXT_OPENAGENTS_TRACE,
  ATIF_EXT_PSIONIC_CODE,
  ATIF_EXT_SYSTEMONE,
  inferActionExecutor,
  inferCanonicalAction,
  normalizeInclusiveStepMetrics,
  normalizeUtcRfc3339,
  sanitizeCanonicalAction,
  type AtifAction,
  type AtifAgentMetadata,
  type AtifCanonicalSubagent,
  type AtifCompactionInfo,
  type AtifContentPart,
  type AtifEnvironmentDefinition,
  type AtifExtensions,
  type AtifFinalMetrics,
  type AtifModelMetadata,
  type AtifOutputContentPart,
  type AtifRecord,
  type AtifStep,
  type AtifStepMetrics,
  type AtifToolDefinition,
  type AtifTrajectoryPatch,
  type ExtractedAtifBlob
} from "./atif-v2-types.ts"

export type DetectedAtifWireKind =
  | "v2_trajectories"
  | "v2_events"
  | "oa_v1_jsonl"
  | "v1_json"
  | "unknown"

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const asStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined

const asNum = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v.trim())) {
    const n = Number(v.trim())
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

/**
 * Normative 4-way format detector extending Harbor's v1/v2 detection rules
 * with OpenAgents' legacy `record: "session"` `.atif.jsonl` envelope.
 */
export const detectAtifFormat = (rawInput: string): DetectedAtifWireKind => {
  const trimmed = rawInput.trim()
  if (trimmed.length === 0) return "unknown"

  const nl = trimmed.indexOf("\n")
  const firstLine = (nl >= 0 ? trimmed.slice(0, nl) : trimmed).trim()

  try {
    const parsedLine1 = JSON.parse(firstLine) as unknown
    if (isObj(parsedLine1)) {
      if (parsedLine1["type"] === "meta" && isObj(parsedLine1["meta"])) {
        const dt = parsedLine1["meta"]["document_type"]
        if (dt === "events") return "v2_events"
        if (dt === "trajectories") return "v2_trajectories"
      }
      if (parsedLine1["type"] === "event") {
        return "v2_events"
      }
      if (parsedLine1["record"] === "session") {
        return "oa_v1_jsonl"
      }
      const sv1 = asStr(parsedLine1["schema_version"])
      if (sv1 && sv1.startsWith("ATIF-v1.")) {
        if (nl < 0 || Array.isArray(parsedLine1["steps"])) {
          return "v1_json"
        }
        return "oa_v1_jsonl"
      }
    }
  } catch {
    // Pretty-printed multi-line JSON document -> fall through to whole-document parse
  }

  try {
    const whole = JSON.parse(trimmed) as unknown
    if (isObj(whole)) {
      const sv = asStr(whole["schema_version"])
      if ((sv && sv.startsWith("ATIF-v1.")) || Array.isArray(whole["steps"])) {
        return "v1_json"
      }
    }
  } catch {
    // Not valid whole-file JSON
  }

  return "unknown"
}

const mapV1MetricsToV2 = (rawMetrics: Record<string, unknown> | null): AtifStepMetrics | undefined => {
  if (!rawMetrics) return undefined
  const extra = isObj(rawMetrics["extra"]) ? rawMetrics["extra"] : null
  const promptTokens = asNum(rawMetrics["prompt_tokens"]) ?? asNum(rawMetrics["input_tokens"])
  const completionTokens =
    asNum(rawMetrics["completion_tokens"]) ?? asNum(rawMetrics["output_tokens"])
  const cacheRead =
    asNum(rawMetrics["cached_tokens"]) ?? asNum(rawMetrics["cache_read_tokens"])
  const cacheWrite =
    asNum(rawMetrics["cache_write_tokens"]) ??
    asNum(extra?.["cache_write_tokens"]) ??
    asNum(extra?.["cache_write_input_tokens"]) ??
    asNum(extra?.["cache_creation_input_tokens"]) ??
    asNum(extra?.["cache_creation_tokens"])
  const reasoning =
    asNum(rawMetrics["reasoning_tokens"]) ??
    asNum(extra?.["reasoning_tokens"]) ??
    asNum(extra?.["reasoning_output_tokens"]) ??
    asNum(extra?.["thoughts_tokens"]) ??
    asNum(extra?.["thoughts"])
  const costUsd = asNum(rawMetrics["cost_usd"])
  const costSource = asStr(rawMetrics["cost_source"]) ?? asStr(extra?.["cost_source"])
  const durationMs = asNum(rawMetrics["duration_ms"]) ?? asNum(extra?.["duration_ms"])
  const ttftMs =
    asNum(rawMetrics["time_to_first_token_ms"]) ?? asNum(extra?.["time_to_first_token_ms"])
  const responseId = asStr(rawMetrics["response_id"]) ?? asStr(extra?.["response_id"])
  const promptTokenIds = Array.isArray(rawMetrics["prompt_token_ids"])
    ? (rawMetrics["prompt_token_ids"].filter((x) => typeof x === "number") as Array<number>)
    : undefined
  const completionTokenIds = Array.isArray(rawMetrics["completion_token_ids"])
    ? (rawMetrics["completion_token_ids"].filter((x) => typeof x === "number") as Array<number>)
    : undefined
  const logprobs = Array.isArray(rawMetrics["logprobs"])
    ? (rawMetrics["logprobs"].filter((x) => typeof x === "number") as Array<number>)
    : undefined

  return normalizeInclusiveStepMetrics(
    {
      inputTokens: promptTokens,
      outputTokens: completionTokens,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      reasoningTokens: reasoning,
      costUsd,
      costSource,
      durationMs,
      timeToFirstTokenMs: ttftMs,
      responseId,
      promptTokenIds,
      completionTokenIds,
      logprobs
    },
    "inclusive"
  )
}

const mapV1ContentItemToV2 = (item: unknown): AtifContentPart | null => {
  if (typeof item === "string") {
    return { type: "text", text: item }
  }
  if (!isObj(item)) return null
  const t = asStr(item["type"]) ?? "text"
  if (t === "text") {
    return { type: "text", text: typeof item["text"] === "string" ? item["text"] : "" }
  }
  if (t === "image" || t === "audio" || t === "video" || t === "document") {
    const src = isObj(item["source"]) ? item["source"] : null
    if (!src) return null
    const mediaType = asStr(src["media_type"]) ?? "application/octet-stream"
    const uri = asStr(src["uri"]) ?? asStr(src["path"]) ?? "blob:omitted"
    const durationSec = asNum(src["duration_sec"])
    return {
      type: t,
      source: {
        media_type: mediaType,
        uri,
        ...(durationSec !== undefined && durationSec >= 0 ? { duration_sec: durationSec } : {})
      }
    }
  }
  if (typeof item["text"] === "string") {
    return { type: "text", text: item["text"] }
  }
  return { type: "data", data: item }
}

const convertV1StepToV2 = (
  rawStep: Record<string, unknown>,
  fallbackStepId: number,
  usedActionIds: Set<string>,
  parentTrajectoryId: string | undefined,
  parentReason: string | undefined,
  cwd: string | undefined
): AtifStep => {
  const stepId = Math.max(1, Math.floor(asNum(rawStep["step_id"]) ?? fallbackStepId))
  const rawSource = rawStep["source"]
  const source: "system" | "user" | "agent" =
    rawSource === "system" || rawSource === "user" || rawSource === "agent" ? rawSource : "agent"
  const normTs = normalizeUtcRfc3339(asStr(rawStep["timestamp"]))
  const stepExtra = isObj(rawStep["extra"]) ? { ...rawStep["extra"] } : undefined
  const endTime = normalizeUtcRfc3339(asStr(stepExtra?.["end_time"])) ?? normTs

  const modelName = asStr(rawStep["model_name"])
  const rawEffort = rawStep["reasoning_effort"]
  let model: AtifModelMetadata | undefined
  if (modelName || rawEffort !== undefined) {
    model = {
      ...(modelName ? { name: modelName } : {}),
      ...(typeof rawEffort === "string" && rawEffort.length > 0
        ? { reasoning_effort: rawEffort }
        : {}),
      ...(typeof rawEffort === "number" && Number.isFinite(rawEffort)
        ? { reasoning_budget: rawEffort }
        : {})
    }
  }

  const content: Array<AtifContentPart> = []
  let messageWasString = false
  const reasoningContent = typeof rawStep["reasoning_content"] === "string" ? rawStep["reasoning_content"] : undefined
  if (reasoningContent !== undefined && reasoningContent.length > 0) {
    content.push({
      type: "reasoning",
      reasoning: { text: reasoningContent }
    })
  }

  const rawMsg = rawStep["message"]
  if (typeof rawMsg === "string") {
    messageWasString = true
    if (rawMsg.length > 0 || source === "user" || source === "system") {
      content.push({ type: "text", text: rawMsg })
    }
  } else if (Array.isArray(rawMsg)) {
    for (const part of rawMsg) {
      const mapped = mapV1ContentItemToV2(part)
      if (mapped) content.push(mapped)
    }
  }

  // Context management -> CompactionInfo
  let compaction: AtifCompactionInfo | undefined
  if (stepExtra && isObj(stepExtra["context_management"])) {
    const cm = stepExtra["context_management"]
    delete stepExtra["context_management"]
    compaction = {
      ...(asStr(cm["type"]) ? { trigger: asStr(cm["type"]) } : {}),
      ...(asStr(cm["boundary"]) ? { boundary: asStr(cm["boundary"]) } : {}),
      ...(asNum(cm["tokens_before"]) !== undefined
        ? { tokens_before: Math.floor(asNum(cm["tokens_before"])!) }
        : {}),
      ...(asNum(cm["tokens_after"]) !== undefined
        ? { tokens_after: Math.floor(asNum(cm["tokens_after"])!) }
        : {})
    }
  }

  // Join `tool_calls` + `observation.results` into `Step.actions`
  const rawCalls = Array.isArray(rawStep["tool_calls"]) ? rawStep["tool_calls"] : []
  const obsObj = isObj(rawStep["observation"]) ? rawStep["observation"] : null
  const rawResults = obsObj && Array.isArray(obsObj["results"]) ? obsObj["results"] : []

  const resultsByCallId = new Map<string, Array<Record<string, unknown>>>()
  const unlinkedResults: Array<Record<string, unknown>> = []
  for (const r of rawResults) {
    if (!isObj(r)) continue
    const scid = asStr(r["source_call_id"])
    if (scid) {
      const arr = resultsByCallId.get(scid) ?? []
      arr.push(r)
      resultsByCallId.set(scid, arr)
    } else {
      unlinkedResults.push(r)
    }
  }

  const actions: Array<AtifAction> = []
  for (let idx = 0; idx < rawCalls.length; idx += 1) {
    const tc = rawCalls[idx]
    if (!isObj(tc)) continue
    const origCallId = asStr(tc["tool_call_id"]) ?? asStr(tc["id"]) ?? `call-${stepId}-${idx + 1}`
    let actionId = origCallId
    let renamedId = false
    if (usedActionIds.has(actionId)) {
      actionId = `${stepId}:${origCallId}`
      renamedId = true
    }
    usedActionIds.add(actionId)

    const fnName = asStr(tc["function_name"]) ?? asStr(tc["name"]) ?? "tool"
    const rawArgs = tc["arguments"]
    const argsObj: Record<string, unknown> = isObj(rawArgs)
      ? rawArgs
      : typeof rawArgs === "string"
        ? (() => {
            try {
              const p = JSON.parse(rawArgs) as unknown
              return isObj(p) ? p : { value: p }
            } catch {
              return { raw: rawArgs }
            }
          })()
        : {}

    const matchedResults = resultsByCallId.get(origCallId) ?? []
    resultsByCallId.delete(origCallId)

    const outputParts: Array<AtifOutputContentPart> = []
    let errored = false
    let durationMs: number | undefined
    let subagentMeta: AtifCanonicalSubagent | undefined
    const rawSubRefs: Array<Record<string, unknown>> = []
    let obsExtraOut: Record<string, unknown> | undefined

    for (const res of matchedResults) {
      const resContent = res["content"]
      if (typeof resContent === "string") {
        if (resContent.length > 0 || matchedResults.length === 1) {
          outputParts.push({ type: "text", text: resContent })
        }
      } else if (Array.isArray(resContent)) {
        for (const item of resContent) {
          const mapped = mapV1ContentItemToV2(item)
          if (mapped && mapped.type !== "action") {
            outputParts.push(mapped as AtifOutputContentPart)
          }
        }
      }
      const rExtra = isObj(res["extra"]) ? { ...res["extra"] } : undefined
      if (res["is_error"] === true || rExtra?.["is_error"] === true) {
        errored = true
      }
      if (rExtra) {
        if (typeof rExtra["duration_ms"] === "number") {
          durationMs = rExtra["duration_ms"]
        }
        delete rExtra["is_error"]
        if (Object.keys(rExtra).length > 0) {
          obsExtraOut = { ...(obsExtraOut ?? {}), ...rExtra }
        }
      }
      if (Array.isArray(res["subagent_trajectory_ref"])) {
        for (const sr of res["subagent_trajectory_ref"]) {
          if (!isObj(sr)) continue
          rawSubRefs.push(sr)
          if (!subagentMeta) {
            const srExtra = isObj(sr["extra"]) ? sr["extra"] : null
            subagentMeta = {
              ...(asStr(sr["trajectory_id"]) ? { trajectory_id: asStr(sr["trajectory_id"]) } : {}),
              ...(asStr(sr["trajectory_path"]) ? { uri: asStr(sr["trajectory_path"]) } : {}),
              ...(asStr(srExtra?.["agent_name"]) ?? asStr(srExtra?.["agent"])
                ? { agent_name: asStr(srExtra?.["agent_name"]) ?? asStr(srExtra?.["agent"]) }
                : {})
            }
          }
        }
      }
    }

    const outTextPreview = outputParts
      .map((p) => (p.type === "text" ? (p.text ?? "") : ""))
      .join("\n")

    const canonical = inferCanonicalAction({
      name: fnName,
      arguments: argsObj,
      outputText: outTextPreview,
      errored,
      cwd,
      subagent: subagentMeta
    })

    const tcExtra = isObj(tc["extra"]) ? tc["extra"] : undefined
    const v1ActCompat: Record<string, unknown> = {
      ...(renamedId ? { original_tool_call_id: origCallId } : {}),
      ...(tcExtra && Object.keys(tcExtra).length > 0 ? { tool_call_extra: tcExtra } : {}),
      ...(obsExtraOut ? { observation_extra: obsExtraOut } : {}),
      ...(rawSubRefs.length > 0 ? { subagent_trajectory_ref: rawSubRefs } : {})
    }

    let actStartTime = normTs
    let actEndTime = normTs
    if (normTs && durationMs !== undefined && durationMs >= 0) {
      const baseMs = Date.parse(normTs)
      if (Number.isFinite(baseMs)) {
        actEndTime = new Date(baseMs + Math.round(durationMs)).toISOString().replace(/\.000Z$/, "Z")
      }
    }

    content.push({ type: "action", action_id: actionId })
    actions.push({
      action_id: actionId,
      type: "tool",
      executor: inferActionExecutor(fnName),
      name: fnName,
      arguments: argsObj,
      ...(errored ? { errored: true } : {}),
      ...(outputParts.length > 0 ? { output: outputParts } : {}),
      ...(canonical ? { canonical } : {}),
      ...(actStartTime ? { start_time: actStartTime } : {}),
      ...(actEndTime ? { end_time: actEndTime } : {}),
      ...(Object.keys(v1ActCompat).length > 0
        ? { extensions: { [ATIF_EXT_HARBOR_V1]: v1ActCompat } }
        : {})
    })
  }

  // Remaining orphan results (not matched to a tool_call in this step)
  let orphanIdx = 0
  for (const [, list] of resultsByCallId) {
    for (const r of list) unlinkedResults.push(r)
  }
  for (const r of unlinkedResults) {
    orphanIdx += 1
    const rawId = asStr(r["source_call_id"]) ?? `${stepId}-obs-${orphanIdx}`
    const actionId = usedActionIds.has(rawId) ? `${stepId}:${rawId}` : rawId
    usedActionIds.add(actionId)
    const rExtra = isObj(r["extra"]) ? r["extra"] : undefined
    const errored = r["is_error"] === true || rExtra?.["is_error"] === true
    const toolName = asStr(rExtra?.["tool_name"]) ?? "observation"
    const text =
      typeof r["content"] === "string" ? r["content"] : JSON.stringify(r["content"] ?? "")

    if (compaction && source === "system" && !compaction.summary && text.length > 0) {
      compaction = { ...compaction, summary: text }
      continue
    }

    content.push({ type: "action", action_id: actionId })
    actions.push({
      action_id: actionId,
      type: asStr(r["source_call_id"]) ? "tool" : "internal",
      name: toolName,
      ...(errored ? { errored: true } : {}),
      output: [{ type: "text", text }]
    })
  }

  const metrics = mapV1MetricsToV2(isObj(rawStep["metrics"]) ? rawStep["metrics"] : null)
  const isCopied = rawStep["is_copied_context"] === true
  const llmCallCount = asNum(rawStep["llm_call_count"])

  const stepV1Compat: Record<string, unknown> = {
    ...(messageWasString ? { message_was_string: true } : {}),
    ...(llmCallCount !== undefined ? { llm_call_count: Math.floor(llmCallCount) } : {}),
    ...(stepExtra && Object.keys(stepExtra).length > 0 ? { extra: stepExtra } : {})
  }

  const stopReason =
    source === "agent"
      ? actions.some((a) => a.type === "tool")
        ? "tools"
        : "completed"
      : undefined

  return {
    step_id: stepId,
    ...(isCopied
      ? {
          original_trajectory_id: parentTrajectoryId ?? "(unknown)",
          original_trajectory_reason: parentReason ?? "continuation"
        }
      : {}),
    source,
    ...(normTs ? { start_time: normTs } : {}),
    ...(endTime ? { end_time: endTime } : {}),
    ...(model ? { model } : {}),
    ...(compaction ? { compaction } : {}),
    ...(content.length > 0 ? { content } : {}),
    ...(actions.length > 0 ? { actions } : {}),
    ...(stopReason ? { stop_reason: stopReason } : {}),
    ...(metrics ? { metrics } : {}),
    ...(Object.keys(stepV1Compat).length > 0
      ? { extensions: { [ATIF_EXT_HARBOR_V1]: stepV1Compat } }
      : {})
  }
}

interface FlattenedTrajItem {
  readonly sessionId?: string | undefined
  readonly trajectoryId: string
  readonly trajectory: AtifTrajectoryPatch
  readonly steps: ReadonlyArray<AtifStep>
}

const flattenV1TrajectoryTree = (
  doc: Record<string, unknown>,
  parentInfo?: {
    readonly sessionId?: string | undefined
    readonly parentTrajectoryId: string
    readonly parentActionId?: string | undefined
    readonly index: number
  }
): Array<FlattenedTrajItem> => {
  const origSchema = asStr(doc["schema_version"]) ?? "ATIF-v1.8"
  const rawSessionId = asStr(doc["session_id"])
  const rawTrajectoryId = asStr(doc["trajectory_id"])
  const omittedSessionId = rawSessionId === undefined
  const omittedTrajectoryId = rawTrajectoryId === undefined

  const sessionId = rawSessionId ?? parentInfo?.sessionId
  const trajectoryId =
    rawTrajectoryId ??
    rawSessionId ??
    (parentInfo ? `${parentInfo.parentTrajectoryId}#sub-${parentInfo.index}` : "traj-1")

  const agentRaw = isObj(doc["agent"]) ? doc["agent"] : {}
  const agentExtra = isObj(agentRaw["extra"]) ? { ...agentRaw["extra"] } : {}
  const docExtra = isObj(doc["extra"]) ? { ...doc["extra"] } : {}

  const cwd = asStr(docExtra["cwd"]) ?? asStr(agentExtra["cwd"])
  const gitBranch = asStr(docExtra["git_branch"]) ?? asStr(agentExtra["git_branch"])
  const sourceHarness = asStr(docExtra["source_harness"])
  const explicitTitle = asStr(doc["title"]) ?? asStr(docExtra["title"])
  const sysInstructions =
    asStr(agentExtra["system_instructions"]) ?? asStr(agentExtra["instructions"])

  delete agentExtra["cwd"]
  delete agentExtra["git_branch"]
  delete agentExtra["system_instructions"]
  delete agentExtra["instructions"]

  // Extract structured System One / Psionic Code metadata into typed OpenAgents extension namespaces
  const systemOneExt: Record<string, unknown> = {}
  if (docExtra["policy_manifest_digest"] !== undefined) {
    systemOneExt["policy_manifest_digest"] = docExtra["policy_manifest_digest"]
    delete docExtra["policy_manifest_digest"]
  }
  if (docExtra["policy_manifest"] !== undefined) {
    systemOneExt["policy_manifest"] = docExtra["policy_manifest"]
    delete docExtra["policy_manifest"]
  }
  if (docExtra["component_spans"] !== undefined) {
    systemOneExt["component_spans"] = docExtra["component_spans"]
    delete docExtra["component_spans"]
  }
  if (docExtra["replay_labels"] !== undefined) {
    systemOneExt["replay_labels"] = docExtra["replay_labels"]
    delete docExtra["replay_labels"]
  }
  if (docExtra["decision_receipts"] !== undefined) {
    systemOneExt["decision_receipts"] = docExtra["decision_receipts"]
    delete docExtra["decision_receipts"]
  }

  const psionicExt: Record<string, unknown> = {}
  if (docExtra["goal"] !== undefined) {
    psionicExt["goal"] = docExtra["goal"]
    delete docExtra["goal"]
  }
  if (docExtra["persistent"] !== undefined) {
    psionicExt["persistent"] = docExtra["persistent"]
    delete docExtra["persistent"]
  }
  if (agentExtra["execution_mode"] !== undefined) {
    psionicExt["execution_mode"] = agentExtra["execution_mode"]
  }

  const oaTraceExt: Record<string, unknown> = {
    ...(sourceHarness ? { source_harness: sourceHarness } : {}),
    ...(asStr(docExtra["exporter"]) ? { exporter: asStr(docExtra["exporter"]) } : {})
  }

  const rawModelName = asStr(agentRaw["model_name"])
  const provider = asStr(agentExtra["provider"])
  const reasoningEffort = asStr(agentExtra["reasoning_effort"])

  let tools: Array<AtifToolDefinition> | undefined
  if (Array.isArray(agentRaw["tool_definitions"])) {
    tools = []
    for (const td of agentRaw["tool_definitions"]) {
      if (!isObj(td)) continue
      const fn = isObj(td["function"]) ? td["function"] : td
      const tName = asStr(fn["name"])
      if (!tName) continue
      tools.push({
        name: tName,
        ...(asStr(fn["description"]) ? { description: asStr(fn["description"]) } : {}),
        ...(isObj(fn["parameters"]) ? { input_schema: fn["parameters"] } : {})
      })
    }
  }

  const agent: AtifAgentMetadata = {
    name: asStr(agentRaw["name"]) ?? "unknown",
    ...(asStr(agentRaw["version"]) ? { version: asStr(agentRaw["version"]) } : {}),
    ...(rawModelName || provider || reasoningEffort
      ? {
          model: {
            ...(rawModelName ? { name: rawModelName } : {}),
            ...(provider ? { provider } : {}),
            ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {})
          }
        }
      : {}),
    ...(sysInstructions ? { system_instructions: sysInstructions } : {}),
    ...(tools && tools.length > 0 ? { tools } : {}),
    ...(Object.keys(agentExtra).length > 0
      ? { extensions: { [ATIF_EXT_HARBOR_V1]: { extra: agentExtra } } }
      : {})
  }

  const environments: Array<AtifEnvironmentDefinition> = []
  if (cwd || gitBranch) {
    environments.push({
      ...(cwd ? { cwd } : {}),
      ...(gitBranch ? { vcs: { system: "git", branch: gitBranch } } : {})
    })
  }

  const usedActionIds = new Set<string>()
  const rawSteps = Array.isArray(doc["steps"]) ? doc["steps"] : []
  const subParentActionMap = new Map<string, string>()
  const convertedSteps: Array<AtifStep> = []

  for (let i = 0; i < rawSteps.length; i += 1) {
    const st = rawSteps[i]
    if (!isObj(st)) continue
    const v2Step = convertV1StepToV2(
      st,
      i + 1,
      usedActionIds,
      parentInfo?.parentTrajectoryId,
      parentInfo ? "subagent" : undefined,
      cwd
    )
    for (const act of v2Step.actions ?? []) {
      const subId = act.canonical?.subagent?.trajectory_id
      if (subId && !subParentActionMap.has(subId)) {
        subParentActionMap.set(subId, act.action_id)
      }
    }
    convertedSteps.push(v2Step)
  }

  const rawState = asStr(doc["state"]) ?? asStr(docExtra["state"])
  const status = rawState === "interrupted" ? "cancelled" : "completed"

  const rawFinal = isObj(doc["final_metrics"]) ? doc["final_metrics"] : null
  let explicitFinalMetrics: AtifFinalMetrics | undefined
  if (rawFinal) {
    const fmIn = asNum(rawFinal["total_prompt_tokens"]) ?? asNum(rawFinal["total_input_tokens"])
    const fmOut =
      asNum(rawFinal["total_completion_tokens"]) ?? asNum(rawFinal["total_output_tokens"])
    const fmCache =
      asNum(rawFinal["total_cached_tokens"]) ?? asNum(rawFinal["total_cache_read_tokens"])
    const fmCost = asNum(rawFinal["total_cost_usd"])
    const stepSumIn = convertedSteps.reduce((acc, s) => acc + (s.metrics?.input_tokens ?? 0), 0)
    const stepSumOut = convertedSteps.reduce((acc, s) => acc + (s.metrics?.output_tokens ?? 0), 0)
    if (
      (fmIn !== undefined && fmIn > stepSumIn) ||
      (fmOut !== undefined && fmOut > stepSumOut)
    ) {
      explicitFinalMetrics = {
        ...(fmIn !== undefined ? { total_input_tokens: Math.floor(fmIn) } : {}),
        ...(fmOut !== undefined ? { total_output_tokens: Math.floor(fmOut) } : {}),
        ...(fmCache !== undefined ? { total_cache_read_tokens: Math.floor(fmCache) } : {}),
        ...(fmCost !== undefined ? { total_cost_usd: fmCost } : {}),
        total_steps: convertedSteps.length,
        total_llm_calls: convertedSteps.filter((s) => s.source === "agent").length
      }
    }
  }

  const trajV1Compat: Record<string, unknown> = {
    schema_version: origSchema,
    ...(omittedSessionId ? { omitted_session_id: true } : {}),
    ...(omittedTrajectoryId ? { omitted_trajectory_id: true } : {}),
    ...(asStr(doc["continued_trajectory_ref"])
      ? { continued_trajectory_ref: asStr(doc["continued_trajectory_ref"]) }
      : {}),
    ...(Object.keys(docExtra).length > 0 ? { extra: docExtra } : {})
  }

  const trajExtensions: AtifExtensions = {
    [ATIF_EXT_HARBOR_V1]: trajV1Compat,
    ...(Object.keys(oaTraceExt).length > 0 ? { [ATIF_EXT_OPENAGENTS_TRACE]: oaTraceExt } : {}),
    ...(Object.keys(psionicExt).length > 0 ? { [ATIF_EXT_PSIONIC_CODE]: psionicExt } : {}),
    ...(Object.keys(systemOneExt).length > 0 ? { [ATIF_EXT_SYSTEMONE]: systemOneExt } : {})
  }

  const currentItem: FlattenedTrajItem = {
    sessionId,
    trajectoryId,
    trajectory: {
      ...(parentInfo
        ? {
            parent_trajectory_id: parentInfo.parentTrajectoryId,
            parent_reason: "subagent",
            ...(parentInfo.parentActionId ? { parent_action_id: parentInfo.parentActionId } : {})
          }
        : asStr(doc["continued_trajectory_ref"])
          ? { parent_reason: "continuation" }
          : {}),
      ...(explicitTitle ? { title: explicitTitle } : {}),
      status,
      agent,
      ...(environments.length > 0 ? { environments } : {}),
      ...(explicitFinalMetrics ? { final_metrics: explicitFinalMetrics } : {}),
      ...(typeof doc["notes"] === "string" ? { notes: doc["notes"] } : {}),
      extensions: trajExtensions
    },
    steps: convertedSteps
  }

  const out: Array<FlattenedTrajItem> = [currentItem]
  const rawSubs = Array.isArray(doc["subagent_trajectories"]) ? doc["subagent_trajectories"] : []
  for (let sIdx = 0; sIdx < rawSubs.length; sIdx += 1) {
    const subDoc = rawSubs[sIdx]
    if (!isObj(subDoc)) continue
    const subTid = asStr(subDoc["trajectory_id"]) ?? asStr(subDoc["session_id"])
    const parentActionId = subTid ? subParentActionMap.get(subTid) : undefined
    out.push(
      ...flattenV1TrajectoryTree(subDoc, {
        sessionId,
        parentTrajectoryId: trajectoryId,
        parentActionId,
        index: sIdx + 1
      })
    )
  }

  return out
}

export const upgradeV1DocumentToV2Records = (
  doc: Record<string, unknown>,
  options?: {
    readonly createTime?: string | undefined
    readonly includeManifest?: boolean | undefined
    readonly maxInlineBytes?: number | undefined
    readonly collectBlobs?: Array<ExtractedAtifBlob> | undefined
  }
): ReadonlyArray<AtifRecord> => {
  const items = flattenV1TrajectoryTree(doc)
  const docExtra = isObj(doc["extra"]) ? doc["extra"] : null
  const createTime =
    options?.createTime ??
    normalizeUtcRfc3339(asStr(doc["created_at"]) ?? asStr(docExtra?.["exported_at"])) ??
    new Date().toISOString()

  return buildConsolidatedTrajectoriesDocument({
    trajectories: items,
    createTime,
    includeManifest: options?.includeManifest !== false,
    maxInlineBytes: options?.maxInlineBytes,
    collectBlobs: options?.collectBlobs
  })
}

export const upgradeOaV1JsonlToV2Records = (
  rawJsonl: string,
  options?: {
    readonly createTime?: string | undefined
    readonly includeManifest?: boolean | undefined
    readonly maxInlineBytes?: number | undefined
  }
): { readonly ok: true; readonly records: ReadonlyArray<AtifRecord> } | { readonly ok: false; readonly message: string } => {
  const lines = rawJsonl.split("\n")
  const effectiveLen =
    lines.length > 0 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length

  let schemaVersion = "ATIF-v1.8"
  let trajectoryId = ""
  let sessionId = ""
  let agentObj: Record<string, unknown> = { name: "unknown" }
  let extraObj: Record<string, unknown> = {}
  let createdAt: string | undefined
  let endedAt: string | undefined
  let state: "ended" | "interrupted" = "ended"
  let hasSession = false
  let hasEnd = false
  const steps: Array<Record<string, unknown>> = []

  for (let i = 0; i < effectiveLen; i += 1) {
    const line = lines[i]!.replace(/\r$/, "")
    if (line.trim().length === 0) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return { ok: false, message: `Malformed JSON on ATIF log line ${i + 1}.` }
    }
    if (!isObj(parsed)) {
      return { ok: false, message: `ATIF log line ${i + 1} must be a JSON object.` }
    }
    if (hasEnd) {
      return { ok: false, message: `Unexpected record after 'end' on line ${i + 1}.` }
    }

    const recType = parsed["record"]
    if (recType === "session" || (i === 0 && typeof parsed["schema_version"] === "string")) {
      if (hasSession) {
        return { ok: false, message: `Duplicate 'session' record on line ${i + 1}.` }
      }
      const ver = asStr(parsed["schema_version"]) ?? "ATIF-v1.8"
      if (!/^ATIF-v1\.[0-8]$/.test(ver)) {
        return { ok: false, message: `Unsupported ATIF schema_version "${ver}" on line ${i + 1}.` }
      }
      const sess = recType === "session" ? (isObj(parsed["session"]) ? parsed["session"] : null) : parsed
      if (!sess) {
        return { ok: false, message: `Missing 'session' object on line ${i + 1}.` }
      }
      hasSession = true
      schemaVersion = ver
      createdAt = asStr(parsed["at"]) ?? asStr(sess["created_at"])
      trajectoryId = asStr(sess["trajectory_id"]) ?? asStr(sess["session_id"]) ?? "traj-1"
      sessionId = asStr(sess["session_id"]) ?? trajectoryId
      if (isObj(sess["agent"])) agentObj = sess["agent"]
      if (isObj(sess["extra"])) extraObj = { ...sess["extra"] }
    } else if (recType === "step" || (!recType && typeof parsed["source"] === "string")) {
      if (!hasSession) {
        return { ok: false, message: `ATIF 'step' record before 'session' on line ${i + 1}.` }
      }
      const st = recType === "step" ? (isObj(parsed["step"]) ? parsed["step"] : null) : parsed
      if (!st) {
        return { ok: false, message: `Missing 'step' object on line ${i + 1}.` }
      }
      steps.push(st)
    } else if (recType === "end") {
      if (!hasSession) {
        return { ok: false, message: `ATIF 'end' record before 'session' on line ${i + 1}.` }
      }
      hasEnd = true
      endedAt = asStr(parsed["at"])
      state = parsed["state"] === "interrupted" ? "interrupted" : "ended"
    } else {
      return {
        ok: false,
        message: `Unknown ATIF record type "${String(recType)}" on line ${i + 1}.`
      }
    }
  }

  if (!hasSession) {
    return { ok: false, message: "ATIF log is missing its opening 'session' record." }
  }
  if (!hasEnd && lines.some((l) => l.includes('"record":"session"') || l.includes('"record": "session"'))) {
    state = "interrupted"
  }

  const syntheticV1Doc: Record<string, unknown> = {
    schema_version: schemaVersion,
    session_id: sessionId,
    trajectory_id: trajectoryId,
    ...(createdAt ? { created_at: createdAt } : {}),
    state,
    agent: agentObj,
    steps,
    extra: {
      ...extraObj,
      ...(createdAt && !extraObj["started_at"] ? { started_at: createdAt } : {}),
      ...(endedAt && !extraObj["ended_at"] ? { ended_at: endedAt } : {}),
      state
    }
  }

  return {
    ok: true,
    records: upgradeV1DocumentToV2Records(syntheticV1Doc, options)
  }
}

/**
 * Accepts ANY supported ATIF input (`ATIF-v2.0` `trajectories`, `ATIF-v2.0` `events`,
 * legacy OpenAgents `record:"session"` `.atif.jsonl`, or archival `ATIF-v1.0..v1.8` JSON)
 * and returns consolidated `ATIF-v2.0` `"trajectories"` records + serialized `.atif.jsonl`.
 */
export const upgradeAnyAtifToV2Jsonl = (
  rawInput: string,
  options?: {
    readonly createTime?: string | undefined
    readonly includeManifest?: boolean | undefined
    readonly maxInlineBytes?: number | undefined
  }
):
  | {
      readonly ok: true
      readonly detectedKind: Exclude<DetectedAtifWireKind, "unknown">
      readonly records: ReadonlyArray<AtifRecord>
      readonly jsonl: string
    }
  | { readonly ok: false; readonly message: string } => {
  const kind = detectAtifFormat(rawInput)
  if (kind === "unknown") {
    return {
      ok: false,
      message:
        "Unrecognized ATIF payload. Expected ATIF-v2.0 (.atif.jsonl / .atif-e.jsonl) or ATIF-v1.0..v1.8 (.atif.json / .atif.jsonl)."
    }
  }

  if (kind === "v2_trajectories") {
    const parsed = parseAtifJsonlRecords(rawInput)
    if (!parsed.ok) return { ok: false, message: parsed.message }
    const cwdByTraj = new Map<string, string>()
    for (const r of parsed.records) {
      if (r.type === "trajectory") {
        const cwd = r.trajectory.environments?.[0]?.cwd
        if (cwd) cwdByTraj.set(r.trajectory_id, cwd)
      }
    }
    let sanitizedAny = false
    const records = parsed.records.map((r): AtifRecord => {
      if (r.type !== "step" || !r.step.actions || r.step.actions.length === 0) return r
      const cwd = cwdByTraj.get(r.trajectory_id)
      let stepChanged = false
      const nextActions = r.step.actions.map((act): AtifAction => {
        if (!act.canonical) return act
        const nextCanonical = sanitizeCanonicalAction(act, cwd)
        if (nextCanonical === act.canonical) return act
        stepChanged = true
        sanitizedAny = true
        const { canonical: _omitted, ...rest } = act
        return nextCanonical ? { ...rest, canonical: nextCanonical } : rest
      })
      return stepChanged ? { ...r, step: { ...r.step, actions: nextActions } } : r
    })
    const normalizedJsonl = sanitizedAny
      ? serializeAtifRecordsToJsonl(records)
      : rawInput.endsWith("\n")
        ? rawInput
        : `${rawInput}\n`
    return {
      ok: true,
      detectedKind: kind,
      records,
      jsonl: normalizedJsonl
    }
  }

  if (kind === "v2_events") {
    const parsed = parseAtifJsonlRecords(rawInput, { crashTolerantEvents: true })
    if (!parsed.ok) return { ok: false, message: parsed.message }
    const consolidated = consolidateAtifEvents(parsed.records, options)
    return {
      ok: true,
      detectedKind: kind,
      records: consolidated,
      jsonl: serializeAtifRecordsToJsonl(consolidated)
    }
  }

  if (kind === "oa_v1_jsonl") {
    const upgraded = upgradeOaV1JsonlToV2Records(rawInput, options)
    if (!upgraded.ok) return { ok: false, message: upgraded.message }
    return {
      ok: true,
      detectedKind: kind,
      records: upgraded.records,
      jsonl: serializeAtifRecordsToJsonl(upgraded.records)
    }
  }

  // `v1_json`
  let doc: unknown
  try {
    doc = JSON.parse(rawInput.trim())
  } catch {
    return { ok: false, message: "Malformed ATIF v1.x JSON document." }
  }
  if (!isObj(doc)) {
    return { ok: false, message: "ATIF JSON root must be an object." }
  }
  const ver = asStr(doc["schema_version"]) ?? ""
  if (!/^ATIF-v1\.[0-8]$/.test(ver)) {
    return {
      ok: false,
      message: `Unsupported ATIF schema_version "${ver}". Expected ATIF-v2.0 or ATIF-v1.0..ATIF-v1.8.`
    }
  }
  const records = upgradeV1DocumentToV2Records(doc, options)
  return {
    ok: true,
    detectedKind: kind,
    records,
    jsonl: serializeAtifRecordsToJsonl(records)
  }
}

/**
 * Losslessly downgrades an `ATIF-v2.0` `"trajectories"` record stream to an
 * archival `ATIF-v1.8` single-object JSON document (for `--atif-v1` legacy tools).
 */
export const downgradeV2RecordsToV1Document = (
  records: ReadonlyArray<AtifRecord>
): Record<string, unknown> => {
  const trajectories = records.filter((r): r is Extract<AtifRecord, { type: "trajectory" }> => r.type === "trajectory")
  const stepRecs = records.filter((r): r is Extract<AtifRecord, { type: "step" }> => r.type === "step")

  const stepsByTraj = new Map<string, Array<AtifStep>>()
  for (const sr of stepRecs) {
    const arr = stepsByTraj.get(sr.trajectory_id) ?? []
    arr.push(sr.step)
    stepsByTraj.set(sr.trajectory_id, arr)
  }

  const buildV1ForTraj = (tr: Extract<AtifRecord, { type: "trajectory" }>): Record<string, unknown> => {
    const t = tr.trajectory
    const v1Ext = t.extensions?.[ATIF_EXT_HARBOR_V1]
    const oaTrace = t.extensions?.[ATIF_EXT_OPENAGENTS_TRACE]
    const psionic = t.extensions?.[ATIF_EXT_PSIONIC_CODE]
    const sysOne = t.extensions?.[ATIF_EXT_SYSTEMONE]

    const schemaVersion = asStr(v1Ext?.["schema_version"]) ?? "ATIF-v1.8"
    const env0 = t.environments?.[0]
    const steps = (stepsByTraj.get(tr.trajectory_id) ?? []).map((st, idx) => {
      const textParts: Array<string> = []
      const reasoningParts: Array<string> = []
      for (const p of st.content ?? []) {
        if (p.type === "text" && p.text !== undefined) textParts.push(p.text)
        else if (p.type === "reasoning" && p.reasoning?.text !== undefined) {
          reasoningParts.push(p.reasoning.text)
        }
      }
      const toolCalls = (st.actions ?? [])
        .filter((a) => a.type !== "internal")
        .map((a) => ({
          tool_call_id: a.action_id,
          function_name: a.name ?? "tool",
          arguments: a.arguments ?? {}
        }))
      const obsResults = (st.actions ?? [])
        .filter((a) => a.output && a.output.length > 0)
        .map((a) => ({
          source_call_id: a.action_id,
          content: (a.output ?? [])
            .map((o) => (o.type === "text" ? (o.text ?? "") : JSON.stringify(o)))
            .join("\n"),
          ...(a.canonical?.subagent?.trajectory_id
            ? {
                subagent_trajectory_ref: [
                  {
                    ...(tr.session_id ? { session_id: tr.session_id } : {}),
                    trajectory_id: a.canonical.subagent.trajectory_id
                  }
                ]
              }
            : {}),
          ...(a.errored ? { extra: { is_error: true } } : {})
        }))

      return {
        step_id: st.step_id ?? idx + 1,
        source: st.source,
        ...(st.start_time ? { timestamp: normalizeUtcRfc3339(st.start_time) } : {}),
        ...(st.model?.name ? { model_name: st.model.name } : {}),
        message: textParts.join("\n"),
        ...(reasoningParts.length > 0 ? { reasoning_content: reasoningParts.join("\n") } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        ...(obsResults.length > 0 ? { observation: { results: obsResults } } : {}),
        ...(st.metrics
          ? {
              metrics: {
                ...(st.metrics.input_tokens !== undefined
                  ? { prompt_tokens: st.metrics.input_tokens }
                  : {}),
                ...(st.metrics.output_tokens !== undefined
                  ? { completion_tokens: st.metrics.output_tokens }
                  : {}),
                ...(st.metrics.cache_read_tokens !== undefined
                  ? { cached_tokens: st.metrics.cache_read_tokens }
                  : {}),
                ...(st.metrics.cost_usd !== undefined ? { cost_usd: st.metrics.cost_usd } : {})
              }
            }
          : {}),
        ...(isObj(st.extensions?.[ATIF_EXT_HARBOR_V1]?.["extra"])
          ? { extra: st.extensions![ATIF_EXT_HARBOR_V1]!["extra"] }
          : {})
      }
    })

    const children = trajectories.filter(
      (c) =>
        c.trajectory.parent_trajectory_id === tr.trajectory_id &&
        c.trajectory.parent_reason === "subagent"
    )
    const subagentTrajectories = children.map((c) => buildV1ForTraj(c))

    const mergedExtra: Record<string, unknown> = {
      ...(isObj(v1Ext?.["extra"]) ? (v1Ext!["extra"] as Record<string, unknown>) : {}),
      ...(oaTrace ?? {}),
      ...(psionic ?? {}),
      ...(sysOne ?? {}),
      ...(env0?.cwd ? { cwd: env0.cwd } : {}),
      ...(env0?.vcs?.branch ? { git_branch: env0.vcs.branch } : {})
    }

    return {
      schema_version: schemaVersion,
      ...(tr.session_id && !v1Ext?.["omitted_session_id"] ? { session_id: tr.session_id } : {}),
      ...(!v1Ext?.["omitted_trajectory_id"] ? { trajectory_id: tr.trajectory_id } : {}),
      agent: {
        name: t.agent?.name ?? "unknown",
        ...(t.agent?.version ? { version: t.agent.version } : {}),
        ...(t.agent?.model?.name ? { model_name: t.agent.model.name } : {})
      },
      steps,
      ...(subagentTrajectories.length > 0 ? { subagent_trajectories: subagentTrajectories } : {}),
      ...(t.final_metrics
        ? {
            final_metrics: {
              total_prompt_tokens: t.final_metrics.total_input_tokens ?? 0,
              total_completion_tokens: t.final_metrics.total_output_tokens ?? 0,
              ...(t.final_metrics.total_cache_read_tokens !== undefined
                ? { total_cached_tokens: t.final_metrics.total_cache_read_tokens }
                : {}),
              ...(t.final_metrics.total_cost_usd !== undefined
                ? { total_cost_usd: t.final_metrics.total_cost_usd }
                : {}),
              total_steps: steps.length
            }
          }
        : {}),
      ...(Object.keys(mergedExtra).length > 0 ? { extra: mergedExtra } : {})
    }
  }

  const root =
    trajectories.find((t) => !t.trajectory.parent_trajectory_id) ?? trajectories[0]
  if (!root) {
    return {
      schema_version: "ATIF-v1.8",
      session_id: "empty",
      agent: { name: "unknown" },
      steps: []
    }
  }
  return buildV1ForTraj(root)
}
