/**
 * ATIF v2.0 semantic edge extraction, verbatim raw-argument preservation, and SHA-256 security event chain.
 */
import * as Option from "effect/Option"
import {
  computeSecurityAuditEventDigest,
  HOST_SANDBOX_AUDITED_OFF_EVENT,
  type EngineSecurityAuditEvent,
  type SandboxNetworkPolicy
} from "@openagentsinc/agent/psionic-engine/PermissionService.ts"
import { redactAtifContent } from "@openagentsinc/shared/atif-traces.ts"
import {
  ATIF_EXT_HARBOR_V1,
  ATIF_EXT_PSIONIC_CODE,
  upgradeAnyAtifToV2Jsonl,
  type AtifAction,
  type AtifRecord,
  type AtifStep,
  type AtifTrajectoryRecord
} from "@openagentsinc/shared/atif-v2.ts"
import {
  ATIF_EXT_OPENAGENTS_SECURITY,
  ATIF_RAW_ARGS_KEY,
  ATIF_SEMANTIC_EDGE_KIND_SET,
  decodeJsonUnknown,
  type AtifActionWithRawArgs,
  type AtifSecurityEvent,
  type AtifSemanticEdge,
  type AtifSemanticEdgeKind,
  type AtifStepSemanticMetadata
} from "./typesAndArgs.ts"

export function isSemanticEdgeKind(val: unknown): val is AtifSemanticEdgeKind {
  return typeof val === "string" && ATIF_SEMANTIC_EDGE_KIND_SET.has(val)
}

export function parseSemanticEdgeObject(raw: unknown): AtifSemanticEdge | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const kind = rec["kind"] ?? rec["semanticEdge"] ?? rec["semantic_edge"]
  if (!isSemanticEdgeKind(kind)) return undefined
  const fromTrajectoryId =
    typeof rec["fromTrajectoryId"] === "string"
      ? rec["fromTrajectoryId"]
      : typeof rec["from_trajectory_id"] === "string"
        ? rec["from_trajectory_id"]
        : undefined
  const fromStepRaw = rec["fromStepId"] ?? rec["from_step_id"]
  const fromStepId =
    typeof fromStepRaw === "number" && Number.isFinite(fromStepRaw)
      ? Math.floor(fromStepRaw)
      : undefined
  const fromActionId =
    typeof rec["fromActionId"] === "string"
      ? rec["fromActionId"]
      : typeof rec["from_action_id"] === "string"
        ? rec["from_action_id"]
        : undefined
  const toTrajectoryId =
    typeof rec["toTrajectoryId"] === "string"
      ? rec["toTrajectoryId"]
      : typeof rec["to_trajectory_id"] === "string"
        ? rec["to_trajectory_id"]
        : undefined
  const toStepRaw = rec["toStepId"] ?? rec["to_step_id"]
  const toStepId =
    typeof toStepRaw === "number" && Number.isFinite(toStepRaw) ? Math.floor(toStepRaw) : undefined
  const toActionId =
    typeof rec["toActionId"] === "string"
      ? rec["toActionId"]
      : typeof rec["to_action_id"] === "string"
        ? rec["to_action_id"]
        : undefined
  const reason = typeof rec["reason"] === "string" ? rec["reason"] : undefined

  return {
    kind,
    ...(fromTrajectoryId ? { fromTrajectoryId } : {}),
    ...(fromStepId !== undefined ? { fromStepId } : {}),
    ...(fromActionId ? { fromActionId } : {}),
    ...(toTrajectoryId ? { toTrajectoryId } : {}),
    ...(toStepId !== undefined ? { toStepId } : {}),
    ...(toActionId ? { toActionId } : {}),
    ...(reason ? { reason } : {})
  }
}

export function dedupeSemanticEdges(edges: ReadonlyArray<AtifSemanticEdge>): ReadonlyArray<AtifSemanticEdge> {
  const seen = new Set<string>()
  const out: Array<AtifSemanticEdge> = []
  for (const edge of edges) {
    const key = [
      edge.kind,
      edge.fromTrajectoryId ?? "",
      edge.fromStepId !== undefined ? String(edge.fromStepId) : "",
      edge.fromActionId ?? "",
      edge.toTrajectoryId ?? "",
      edge.toStepId !== undefined ? String(edge.toStepId) : "",
      edge.toActionId ?? "",
      edge.reason ?? ""
    ].join("\0")
    if (seen.has(key)) continue
    seen.add(key)
    out.push(edge)
  }
  return out
}

export function scrubSemanticEdge(
  edge: AtifSemanticEdge,
  scrubString: (s: string) => string
): AtifSemanticEdge {
  return {
    kind: edge.kind,
    ...(edge.fromTrajectoryId ? { fromTrajectoryId: scrubString(edge.fromTrajectoryId) } : {}),
    ...(edge.fromStepId !== undefined ? { fromStepId: Math.floor(edge.fromStepId) } : {}),
    ...(edge.fromActionId ? { fromActionId: scrubString(edge.fromActionId) } : {}),
    ...(edge.toTrajectoryId ? { toTrajectoryId: scrubString(edge.toTrajectoryId) } : {}),
    ...(edge.toStepId !== undefined ? { toStepId: Math.floor(edge.toStepId) } : {}),
    ...(edge.toActionId ? { toActionId: scrubString(edge.toActionId) } : {}),
    ...(edge.reason ? { reason: scrubString(edge.reason) } : {})
  }
}

export function isCompactionSummaryContent(content: string): boolean {
  const trimmed = content.trimStart()
  return (
    trimmed.startsWith("Compacted session summary:") ||
    trimmed.startsWith("Compacted mid-turn context:") ||
    trimmed.startsWith("<compaction_summary>") ||
    trimmed.startsWith("[Compacted conversation summary]")
  )
}

export function isGoalOrPersistentContinuationContent(content: string): boolean {
  return (
    content.includes("Continue working toward the active thread goal.") ||
    content.startsWith("Persistent mode continuation:")
  )
}

/**
 * Extract the verbatim wire tool-call JSON string (`raw_arguments` / `rawArgumentsJson` /
 * `__atif_raw_args__`) from an ATIF v2.0 `AtifAction` (or v1-compat step extension) when
 * available so RL/SFT pipelines and `/resume` replay never reorder JSON keys or whitespace.
 */
export function extractActionRawArguments(
  action: AtifAction,
  step?: AtifStep
): string | undefined {
  const actWithRaw = action as AtifActionWithRawArgs
  if (typeof actWithRaw.raw_arguments === "string") {
    return actWithRaw.raw_arguments
  }
  if (typeof actWithRaw.rawArgumentsJson === "string") {
    return actWithRaw.rawArgumentsJson
  }
  const psionicExt = action.extensions?.[ATIF_EXT_PSIONIC_CODE]
  if (psionicExt) {
    if (typeof psionicExt["rawArgumentsJson"] === "string") {
      return psionicExt["rawArgumentsJson"]
    }
    if (typeof psionicExt["raw_arguments"] === "string") {
      return psionicExt["raw_arguments"]
    }
    if (typeof psionicExt[ATIF_RAW_ARGS_KEY] === "string") {
      return psionicExt[ATIF_RAW_ARGS_KEY] as string
    }
  }
  if (action.arguments && typeof action.arguments[ATIF_RAW_ARGS_KEY] === "string") {
    return action.arguments[ATIF_RAW_ARGS_KEY] as string
  }
  const v1StepExtra = step?.extensions?.[ATIF_EXT_HARBOR_V1]?.["extra"]
  if (typeof v1StepExtra === "object" && v1StepExtra !== null && !Array.isArray(v1StepExtra)) {
    const rawMap = (v1StepExtra as Record<string, unknown>)[ATIF_RAW_ARGS_KEY]
    if (
      typeof rawMap === "object" &&
      rawMap !== null &&
      !Array.isArray(rawMap) &&
      typeof (rawMap as Record<string, unknown>)[action.action_id] === "string"
    ) {
      return (rawMap as Record<string, string>)[action.action_id]
    }
  }
  return undefined
}

function resolveRecordsFromInput(
  recordsOrRaw: ReadonlyArray<AtifRecord> | string
): ReadonlyArray<AtifRecord> {
  if (typeof recordsOrRaw !== "string") {
    return recordsOrRaw
  }
  const upgraded = upgradeAnyAtifToV2Jsonl(recordsOrRaw)
  return upgraded.ok ? upgraded.records : []
}

export function extractAtifRawArgumentsMap(
  recordsOrRaw: ReadonlyArray<AtifRecord> | string
): Readonly<Record<string, string>> {
  const records = resolveRecordsFromInput(recordsOrRaw)
  const out: Record<string, string> = {}
  for (const rec of records) {
    if (rec.type !== "step") continue
    for (const action of rec.step.actions ?? []) {
      const raw = extractActionRawArguments(action, rec.step)
      if (raw !== undefined && action.action_id.length > 0) {
        out[action.action_id] = raw
      }
    }
  }
  return out
}

export function extractAtifStepSemanticMetadata(
  recordsOrRaw: ReadonlyArray<AtifRecord> | string,
  trajectoryId?: string
): Readonly<Record<number, AtifStepSemanticMetadata>> {
  const records = resolveRecordsFromInput(recordsOrRaw)
  const trajectories = records.filter((r): r is AtifTrajectoryRecord => r.type === "trajectory")
  const targetTrajId =
    trajectoryId ??
    (trajectories.find((t) => !t.trajectory.parent_trajectory_id) ?? trajectories[0])?.trajectory_id

  const out: Record<number, AtifStepSemanticMetadata> = {}
  for (const rec of records) {
    if (rec.type !== "step") continue
    if (targetTrajId && rec.trajectory_id !== targetTrajId) continue
    const sid = rec.step.step_id
    if (typeof sid !== "number" || !Number.isFinite(sid)) continue

    const psionicExt = rec.step.extensions?.[ATIF_EXT_PSIONIC_CODE]
    const v1ExtraRaw = rec.step.extensions?.[ATIF_EXT_HARBOR_V1]?.["extra"]
    const v1Extra =
      typeof v1ExtraRaw === "object" && v1ExtraRaw !== null && !Array.isArray(v1ExtraRaw)
        ? (v1ExtraRaw as Record<string, unknown>)
        : undefined
    const v1MetaRaw = v1Extra?.["semantic_step_metadata"]
    const v1Meta =
      typeof v1MetaRaw === "object" && v1MetaRaw !== null && !Array.isArray(v1MetaRaw)
        ? (v1MetaRaw as Record<string, unknown>)
        : undefined

    const sourceObj = psionicExt ?? v1Meta
    if (!sourceObj) continue

    const rawParent = sourceObj["parentStepId"] ?? sourceObj["parent_step_id"]
    const parentStepId =
      typeof rawParent === "number" && Number.isFinite(rawParent)
        ? Math.floor(rawParent)
        : undefined
    const rawKind = sourceObj["semanticEdge"] ?? sourceObj["semantic_edge"]
    const semanticEdge = isSemanticEdgeKind(rawKind) ? rawKind : undefined
    const targetTrajectoryId =
      typeof sourceObj["targetTrajectoryId"] === "string"
        ? sourceObj["targetTrajectoryId"]
        : typeof sourceObj["target_trajectory_id"] === "string"
          ? sourceObj["target_trajectory_id"]
          : undefined
    const rawTargetStep = sourceObj["targetStepId"] ?? sourceObj["target_step_id"]
    const targetStepId =
      typeof rawTargetStep === "number" && Number.isFinite(rawTargetStep)
        ? Math.floor(rawTargetStep)
        : undefined
    const reason = typeof sourceObj["reason"] === "string" ? sourceObj["reason"] : undefined

    if (
      parentStepId !== undefined ||
      semanticEdge !== undefined ||
      targetTrajectoryId !== undefined ||
      targetStepId !== undefined
    ) {
      out[sid] = {
        ...(parentStepId !== undefined ? { parentStepId } : {}),
        ...(semanticEdge !== undefined ? { semanticEdge } : {}),
        ...(targetTrajectoryId !== undefined ? { targetTrajectoryId } : {}),
        ...(targetStepId !== undefined ? { targetStepId } : {}),
        ...(reason !== undefined ? { reason } : {})
      }
    }
  }
  return out
}

export function extractAtifSemanticEdges(
  recordsOrRaw: ReadonlyArray<AtifRecord> | string
): ReadonlyArray<AtifSemanticEdge> {
  const records = resolveRecordsFromInput(recordsOrRaw)
  const collected: Array<AtifSemanticEdge> = []

  for (const rec of records) {
    if (rec.type === "trajectory") {
      const psionicExt = rec.trajectory.extensions?.[ATIF_EXT_PSIONIC_CODE]
      const v1ExtraRaw = rec.trajectory.extensions?.[ATIF_EXT_HARBOR_V1]?.["extra"]
      const v1Extra =
        typeof v1ExtraRaw === "object" && v1ExtraRaw !== null && !Array.isArray(v1ExtraRaw)
          ? (v1ExtraRaw as Record<string, unknown>)
          : undefined
      const rawArrays = [
        psionicExt?.["semantic_edges"],
        psionicExt?.["semanticEdges"],
        v1Extra?.["semantic_edges"],
        v1Extra?.["semanticEdges"]
      ]
      for (const candidate of rawArrays) {
        if (!Array.isArray(candidate)) continue
        for (const item of candidate) {
          const parsed = parseSemanticEdgeObject(item)
          if (parsed) collected.push(parsed)
        }
      }
    } else if (rec.type === "step") {
      const psionicExt = rec.step.extensions?.[ATIF_EXT_PSIONIC_CODE]
      const stepEdges = psionicExt?.["semantic_edges"] ?? psionicExt?.["semanticEdges"]
      if (Array.isArray(stepEdges)) {
        for (const item of stepEdges) {
          const parsed = parseSemanticEdgeObject(item)
          if (parsed) collected.push(parsed)
        }
      }
    }
  }

  return dedupeSemanticEdges(collected)
}

export function toEngineSecurityEventInput(
  item: EngineSecurityAuditEvent | AtifSecurityEvent,
  fallbackSessionId: string,
  prevDigest: `urn:sha256:${string}` | undefined,
  scrubString: (s: string) => string
): AtifSecurityEvent {
  const isSnake = "recorded_at" in item
  const recordedAt = isSnake ? item.recorded_at : item.recordedAt
  const sessionId = scrubString((isSnake ? item.session_id : item.sessionId) || fallbackSessionId)
  const reason = scrubString(item.reason)
  const hostSandboxPolicy = isSnake ? item.host_sandbox_policy : item.hostSandboxPolicy
  const sandboxNetworkPolicy = isSnake ? item.sandbox_network_policy : item.sandboxNetworkPolicy
  const binaryName = isSnake ? item.binary_name : item.binaryName
  const rawRealpath = isSnake ? item.binary_realpath : item.binaryRealpath
  const binaryRealpath = rawRealpath ? scrubString(rawRealpath) : undefined
  const binarySha256 = isSnake ? item.binary_sha256 : item.binarySha256

  const canonicalPayload: Omit<EngineSecurityAuditEvent, "digest"> = {
    event: item.event,
    recordedAt,
    sessionId,
    actor: item.actor,
    reason,
    ...(hostSandboxPolicy ? { hostSandboxPolicy } : {}),
    ...(sandboxNetworkPolicy ? { sandboxNetworkPolicy } : {}),
    ...(binaryName ? { binaryName } : {}),
    ...(binaryRealpath ? { binaryRealpath } : {}),
    ...(binarySha256 ? { binarySha256 } : {}),
    ...(prevDigest ? { prevDigest } : {})
  }
  const digest = computeSecurityAuditEventDigest(canonicalPayload)
  return {
    event: item.event,
    recorded_at: recordedAt,
    session_id: sessionId,
    actor: item.actor,
    reason,
    ...(hostSandboxPolicy ? { host_sandbox_policy: hostSandboxPolicy } : {}),
    ...(sandboxNetworkPolicy ? { sandbox_network_policy: sandboxNetworkPolicy } : {}),
    ...(binaryName ? { binary_name: binaryName } : {}),
    ...(binaryRealpath ? { binary_realpath: binaryRealpath } : {}),
    ...(binarySha256 ? { binary_sha256: binarySha256 } : {}),
    ...(prevDigest ? { prev_digest: prevDigest } : {}),
    digest
  }
}

export function stampAtifHostSandboxAuditedOffEvent(params: {
  readonly sessionId: string
  readonly recordedAt?: string | undefined
  readonly actor?: EngineSecurityAuditEvent["actor"] | undefined
  readonly reason?: string | undefined
  readonly sandboxNetworkPolicy?: SandboxNetworkPolicy | undefined
  readonly prevDigest?: `urn:sha256:${string}` | undefined
}): AtifSecurityEvent {
  const recordedAt = params.recordedAt ?? new Date().toISOString()
  const actor = params.actor ?? "policy"
  const reason =
    params.reason?.trim() ||
    "Host OS shell sandbox disabled via PermissionService hostSandboxPolicy='audited_off'"
  const base: Omit<EngineSecurityAuditEvent, "digest"> = {
    event: HOST_SANDBOX_AUDITED_OFF_EVENT,
    recordedAt,
    sessionId: params.sessionId,
    actor,
    reason,
    hostSandboxPolicy: "audited_off",
    ...(params.sandboxNetworkPolicy ? { sandboxNetworkPolicy: params.sandboxNetworkPolicy } : {}),
    ...(params.prevDigest ? { prevDigest: params.prevDigest } : {})
  }
  const digest = computeSecurityAuditEventDigest(base)
  return {
    event: HOST_SANDBOX_AUDITED_OFF_EVENT,
    recorded_at: recordedAt,
    session_id: params.sessionId,
    actor,
    reason,
    host_sandbox_policy: "audited_off",
    ...(params.sandboxNetworkPolicy
      ? { sandbox_network_policy: params.sandboxNetworkPolicy }
      : {}),
    ...(params.prevDigest ? { prev_digest: params.prevDigest } : {}),
    digest
  }
}

export function verifyAtifSecurityEventsChain(
  events: ReadonlyArray<AtifSecurityEvent>
): boolean {
  let expectedPrev: `urn:sha256:${string}` | undefined
  for (const ev of events) {
    if (ev.prev_digest !== expectedPrev) return false
    const recomputed = computeSecurityAuditEventDigest({
      event: ev.event,
      recordedAt: ev.recorded_at,
      sessionId: ev.session_id,
      actor: ev.actor,
      reason: ev.reason,
      ...(ev.host_sandbox_policy ? { hostSandboxPolicy: ev.host_sandbox_policy } : {}),
      ...(ev.sandbox_network_policy ? { sandboxNetworkPolicy: ev.sandbox_network_policy } : {}),
      ...(ev.binary_name ? { binaryName: ev.binary_name } : {}),
      ...(ev.binary_realpath ? { binaryRealpath: ev.binary_realpath } : {}),
      ...(ev.binary_sha256 ? { binarySha256: ev.binary_sha256 } : {}),
      ...(ev.prev_digest ? { prevDigest: ev.prev_digest } : {})
    })
    if (ev.digest !== recomputed) return false
    expectedPrev = ev.digest
  }
  return true
}

export function extractAtifSecurityEvents(
  recordsOrRaw: ReadonlyArray<AtifRecord> | string
): ReadonlyArray<AtifSecurityEvent> {
  const records = resolveRecordsFromInput(recordsOrRaw)
  for (const rec of records) {
    if (rec.type === "extension" && rec.extension.namespace === ATIF_EXT_OPENAGENTS_SECURITY) {
      const evs = rec.extension.data["events"]
      if (Array.isArray(evs)) {
        return evs as ReadonlyArray<AtifSecurityEvent>
      }
    }
  }
  for (const rec of records) {
    if (rec.type === "trajectory") {
      const secExt = rec.trajectory.extensions?.[ATIF_EXT_OPENAGENTS_SECURITY]
      if (secExt && Array.isArray(secExt["events"])) {
        return secExt["events"] as ReadonlyArray<AtifSecurityEvent>
      }
      const psionicExt = rec.trajectory.extensions?.[ATIF_EXT_PSIONIC_CODE]
      if (psionicExt && Array.isArray(psionicExt["security_events"])) {
        return psionicExt["security_events"] as ReadonlyArray<AtifSecurityEvent>
      }
    }
  }
  return []
}

export function isToolErrorContent(content: string): boolean {
  const trimmed = content.trim()
  if (trimmed.length === 0) return false
  if (
    trimmed.startsWith("Error:") ||
    trimmed.startsWith("error:") ||
    trimmed.startsWith("Tool error:") ||
    trimmed.startsWith("Permission denied")
  ) {
    return true
  }
  const decoded = decodeJsonUnknown(trimmed)
  if (Option.isSome(decoded)) {
    const val = decoded.value
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>
      if (rec["ok"] === false || rec["is_error"] === true || typeof rec["error"] === "string") {
        return true
      }
    }
  }
  return false
}

export function redactValueDeepCounting(value: unknown, counter: { count: number }): unknown {
  if (typeof value === "string") {
    const redacted = redactAtifContent(value)
    if (redacted !== value) {
      counter.count += 1
    }
    return redacted
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValueDeepCounting(item, counter))
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value)) {
      out[key] = redactValueDeepCounting(val, counter)
    }
    return out
  }
  return value
}
