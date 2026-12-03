import { Session } from "@opencode/schema"
import { isOpaqueSubqReasoningToken } from "../subqProviderPlugin.ts"
import {
  extractLocationDirectory,
  type TrackedSubagentState,
  type TrackedToolCall
} from "./engineHelpers.ts"
import type { OpenAgentsEngineContext } from "./engineInternals.ts"
import type {
  EngineSubagentActivityDelta,
  EngineSubagentDetail,
  EngineSubagentSnapshot,
  EngineSubagentStatus
} from "./engineTypes.ts"
import {
  extractToolContentText,
  formatToolCommandLabel
} from "./sessionContextParsers.ts"
import { persistSessionTranscriptMirrorEffect } from "./sessionOperations.ts"

export type SubagentPatch = Partial<{
  readonly parentSessionId: string
  readonly agent: string
  readonly title: string
  readonly description: string
  readonly prompt: string
  readonly directory: string
  readonly status: EngineSubagentStatus
  readonly startedAtMs: number
  readonly endedAtMs: number | null
  readonly toolCount: number
  readonly currentAction: string
  readonly waitingPermission: boolean
  readonly reply: string
  readonly errorText: string
}>

export function snapshotSubagent(
  _ctx: OpenAgentsEngineContext,
  sub: TrackedSubagentState
): EngineSubagentSnapshot {
  return {
    id: sub.id,
    parentSessionId: sub.parentSessionId,
    agent: sub.agent,
    title: sub.title,
    description: sub.description,
    prompt: sub.prompt,
    directory: sub.directory,
    status: sub.status,
    startedAtMs: sub.startedAtMs,
    endedAtMs: sub.endedAtMs,
    toolCount: sub.toolCount,
    currentAction: sub.currentAction,
    waitingPermission: sub.waitingPermission,
    reply: sub.reply,
    errorText: sub.errorText
  }
}

export function detailSubagent(
  ctx: OpenAgentsEngineContext,
  sub: TrackedSubagentState
): EngineSubagentDetail {
  return {
    ...snapshotSubagent(ctx, sub),
    activity: [...sub.activity]
  }
}

export function belongsToActiveSession(
  ctx: OpenAgentsEngineContext,
  parentSessionId: string
): boolean {
  if (!ctx.activeSessionId) return true
  if (parentSessionId === ctx.activeSessionId) return true
  let cursor = parentSessionId
  const seen = new Set<string>()
  while (cursor.length > 0 && !seen.has(cursor)) {
    seen.add(cursor)
    const parentSub = ctx.subagents.get(cursor)
    if (!parentSub) break
    if (parentSub.parentSessionId === ctx.activeSessionId) return true
    cursor = parentSub.parentSessionId
  }
  return false
}

export function upsertSubagent(
  ctx: OpenAgentsEngineContext,
  id: string,
  patch: SubagentPatch
): TrackedSubagentState {
  const existing = ctx.subagents.get(id)
  if (existing) {
    if (patch.parentSessionId && patch.parentSessionId.length > 0) {
      existing.parentSessionId = patch.parentSessionId
    }
    if (patch.agent && patch.agent.length > 0) existing.agent = patch.agent
    if (patch.title && patch.title.length > 0) existing.title = patch.title
    if (patch.description && patch.description.length > 0) existing.description = patch.description
    if (patch.prompt && patch.prompt.length > 0) existing.prompt = patch.prompt
    if (patch.directory && patch.directory.length > 0) existing.directory = patch.directory
    if (patch.status !== undefined) existing.status = patch.status
    if (patch.startedAtMs !== undefined && patch.startedAtMs > 0) {
      existing.startedAtMs =
        existing.startedAtMs > 0
          ? Math.min(existing.startedAtMs, patch.startedAtMs)
          : patch.startedAtMs
    }
    if (patch.endedAtMs !== undefined) existing.endedAtMs = patch.endedAtMs
    if (patch.toolCount !== undefined) existing.toolCount = Math.max(existing.toolCount, patch.toolCount)
    if (patch.currentAction !== undefined) existing.currentAction = patch.currentAction
    if (patch.waitingPermission !== undefined) existing.waitingPermission = patch.waitingPermission
    if (patch.reply !== undefined && patch.reply.length > 0) existing.reply = patch.reply
    if (patch.errorText !== undefined) existing.errorText = patch.errorText
    return existing
  }
  const created: TrackedSubagentState = {
    id,
    parentSessionId: patch.parentSessionId || (ctx.activeSessionId ?? ""),
    agent: patch.agent || "general",
    title: patch.title || patch.description || "Subagent",
    description: patch.description || patch.title || "Subagent",
    prompt: patch.prompt || "",
    directory: patch.directory || ctx.cwd,
    status: patch.status ?? "running",
    startedAtMs: patch.startedAtMs && patch.startedAtMs > 0 ? patch.startedAtMs : Date.now(),
    endedAtMs: patch.endedAtMs ?? null,
    toolCount: patch.toolCount ?? 0,
    currentAction: patch.currentAction ?? "Working…",
    waitingPermission: patch.waitingPermission ?? false,
    reply: patch.reply ?? "",
    errorText: patch.errorText ?? "",
    activity: [],
    nextActSeq: 0
  }
  ctx.subagents.set(id, created)
  return created
}

export function emitSubagentUpdateIfActive(
  ctx: OpenAgentsEngineContext,
  sub: TrackedSubagentState
): void {
  if (belongsToActiveSession(ctx, sub.parentSessionId)) {
    ctx.emit({ kind: "subagent_update", subagent: snapshotSubagent(ctx, sub) })
  }
}

export function emitSubagentActivityIfActive(
  ctx: OpenAgentsEngineContext,
  sub: TrackedSubagentState,
  delta: EngineSubagentActivityDelta
): void {
  if (belongsToActiveSession(ctx, sub.parentSessionId)) {
    ctx.emit({ kind: "subagent_activity", subagentId: sub.id, delta })
  }
}

export function closeSubagentRunningThoughts(
  _ctx: OpenAgentsEngineContext,
  sub: TrackedSubagentState,
  nowMs: number
): void {
  for (let i = 0; i < sub.activity.length; i += 1) {
    const item = sub.activity[i]
    if (item && item.kind === "thought" && item.running === true) {
      const dur =
        item.startedAtMs !== undefined && item.startedAtMs > 0 && nowMs >= item.startedAtMs
          ? nowMs - item.startedAtMs
          : undefined
      sub.activity[i] = {
        ...item,
        running: false,
        ...(dur !== undefined ? { durationMs: dur } : {})
      }
    }
  }
}

export function promoteSubagentInterimReply(
  _ctx: OpenAgentsEngineContext,
  sub: TrackedSubagentState
): void {
  const trimmed = sub.reply.trim()
  if (trimmed.length > 0) {
    sub.nextActSeq += 1
    sub.activity.push({
      id: `sub-said-${sub.nextActSeq}`,
      kind: "said",
      text: trimmed,
      running: false
    })
  }
  sub.reply = ""
}

export function handleSubagentEvent(
  ctx: OpenAgentsEngineContext,
  sub: TrackedSubagentState,
  eventType: string,
  data: Record<string, unknown>
): void {
  const now = Date.now()
  let toolMap = ctx.subagentTrackedTools.get(sub.id)
  if (!toolMap) {
    toolMap = new Map<string, TrackedToolCall>()
    ctx.subagentTrackedTools.set(sub.id, toolMap)
  }

  switch (eventType) {
    case "session.execution.started": {
      sub.status = "running"
      sub.endedAtMs = null
      sub.waitingPermission = false
      if (!sub.currentAction) sub.currentAction = "Working…"
      emitSubagentActivityIfActive(ctx, sub, { kind: "status", status: "running" })
      emitSubagentUpdateIfActive(ctx, sub)
      break
    }

    case "session.moved": {
      const dir = extractLocationDirectory(data)
      if (dir.length > 0 && dir !== sub.directory) {
        sub.directory = dir
        emitSubagentActivityIfActive(ctx, sub, { kind: "moved", directory: dir })
        emitSubagentUpdateIfActive(ctx, sub)
      }
      break
    }

    case "session.renamed": {
      const title = typeof data["title"] === "string" ? data["title"].trim() : ""
      if (title.length > 0) {
        sub.title = title
        if (sub.description === "Subagent") sub.description = title
        emitSubagentUpdateIfActive(ctx, sub)
      }
      break
    }

    case "session.reasoning.delta": {
      const delta = typeof data["delta"] === "string" ? data["delta"] : ""
      if (delta.length === 0 || isOpaqueSubqReasoningToken(delta)) break
      if (sub.reply.length > 0) promoteSubagentInterimReply(ctx, sub)
      const tail = sub.activity[sub.activity.length - 1]
      if (tail && tail.kind === "thought" && tail.running === true) {
        sub.activity[sub.activity.length - 1] = {
          ...tail,
          text: `${tail.text ?? ""}${delta}`
        }
      } else {
        sub.nextActSeq += 1
        sub.activity.push({
          id: `sub-thought-${sub.nextActSeq}`,
          kind: "thought",
          text: delta,
          running: true,
          startedAtMs: now
        })
      }
      const actionChanged = sub.currentAction !== "Thinking…"
      sub.currentAction = "Thinking…"
      emitSubagentActivityIfActive(ctx, sub, { kind: "thought", text: delta })
      if (actionChanged) emitSubagentUpdateIfActive(ctx, sub)
      break
    }

    case "session.text.delta": {
      const delta = typeof data["delta"] === "string" ? data["delta"] : ""
      if (delta.length === 0) break
      closeSubagentRunningThoughts(ctx, sub, now)
      sub.reply += delta
      const actionChanged = sub.currentAction !== "Responding…"
      sub.currentAction = "Responding…"
      emitSubagentActivityIfActive(ctx, sub, { kind: "reply", text: delta })
      if (actionChanged) emitSubagentUpdateIfActive(ctx, sub)
      break
    }

    case "session.tool.input.started": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const name = typeof data["name"] === "string" ? data["name"] : "tool"
      if (id.length > 0) {
        toolMap.set(id, {
          id,
          name,
          ticket: ctx.nextTicket++,
          startedAtMs: now,
          command: name,
          filePath: ""
        })
      }
      break
    }

    case "session.tool.called": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const input =
        typeof data["input"] === "object" && data["input"] !== null
          ? (data["input"] as Record<string, unknown>)
          : {}
      const tracked = toolMap.get(id) ?? {
        id: id || `sub-call-${++sub.nextActSeq}`,
        name: "tool",
        ticket: ctx.nextTicket++,
        startedAtMs: now,
        command: "tool",
        filePath: ""
      }
      const formatted = formatToolCommandLabel(tracked.name, input)
      tracked.command = formatted.command
      tracked.filePath = formatted.filePath
      if (id.length > 0) toolMap.set(id, tracked)

      closeSubagentRunningThoughts(ctx, sub, now)
      if (sub.reply.length > 0) promoteSubagentInterimReply(ctx, sub)
      sub.toolCount += 1
      sub.currentAction = formatted.command

      if (tracked.name !== "read") {
        sub.activity.push({
          id: tracked.id,
          kind: "command",
          command: tracked.command,
          output: "",
          running: true,
          startedAtMs: now
        })
        emitSubagentActivityIfActive(ctx, sub, {
          kind: "ask",
          id: tracked.id,
          command: tracked.command,
          filePath: tracked.filePath
        })
      }
      emitSubagentUpdateIfActive(ctx, sub)
      break
    }

    case "session.tool.success": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const tracked = toolMap.get(id)
      toolMap.delete(id)
      const name = tracked?.name ?? "tool"
      const output = extractToolContentText(data["content"])
      closeSubagentRunningThoughts(ctx, sub, now)

      if (name === "read") {
        const readPath = tracked?.filePath || "file"
        const itemId = id || `sub-view-${++sub.nextActSeq}`
        sub.activity.push({
          id: itemId,
          kind: "view",
          path: readPath,
          found: true,
          running: false
        })
        emitSubagentActivityIfActive(ctx, sub, {
          kind: "view",
          id: itemId,
          path: readPath,
          found: true
        })
      } else {
        const meta =
          typeof data["metadata"] === "object" && data["metadata"] !== null
            ? (data["metadata"] as Record<string, unknown>)
            : null
        const exitCode = typeof meta?.["exit"] === "number" ? meta["exit"] : 0
        const timedOut = meta?.["timeout"] === true
        const cmd = tracked?.command || name
        const idx = id.length > 0 ? sub.activity.findIndex((a) => a.id === id) : -1
        if (idx >= 0) {
          const cur = sub.activity[idx]!
          const dur =
            cur.startedAtMs !== undefined && cur.startedAtMs > 0 && now >= cur.startedAtMs
              ? now - cur.startedAtMs
              : undefined
          sub.activity[idx] = {
            ...cur,
            command: cmd,
            exit: exitCode,
            timedOut,
            output,
            running: false,
            ...(dur !== undefined ? { durationMs: dur } : {})
          }
        } else {
          sub.activity.push({
            id: id || `sub-cmd-${++sub.nextActSeq}`,
            kind: "command",
            command: cmd,
            exit: exitCode,
            timedOut,
            output,
            running: false
          })
        }
        emitSubagentActivityIfActive(ctx, sub, {
          kind: "command",
          id: id || tracked?.id || `sub-cmd-${sub.nextActSeq}`,
          command: cmd,
          exit: exitCode,
          timed_out: timedOut,
          output
        })
      }
      emitSubagentUpdateIfActive(ctx, sub)
      break
    }

    case "session.tool.failed": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const tracked = toolMap.get(id)
      toolMap.delete(id)
      const name = tracked?.name ?? "tool"
      const errObj =
        typeof data["error"] === "object" && data["error"] !== null
          ? (data["error"] as Record<string, unknown>)
          : null
      const rawErrMsg = typeof errObj?.["message"] === "string" ? errObj["message"] : "Tool failed."
      const isGenericInterrupt =
        errObj?.["type"] === "aborted" || /tool execution interrupted/i.test(rawErrMsg)
      const fireLoopErr =
        ctx.fireLoopHaltedSessions.has(sub.id) && isGenericInterrupt
          ? ctx.fireLoopHaltSummaryBySession.get(sub.id) ||
            ctx.fireLoopHaltReasonBySession.get(sub.id) ||
            ""
          : ""
      const errMsg = fireLoopErr.length > 0 ? fireLoopErr : rawErrMsg
      const contentOut = extractToolContentText(data["content"])
      closeSubagentRunningThoughts(ctx, sub, now)

      if (name === "read") {
        const readPath = tracked?.filePath || "file"
        const itemId = id || `sub-view-${++sub.nextActSeq}`
        sub.activity.push({
          id: itemId,
          kind: "view",
          path: readPath,
          found: false,
          running: false
        })
        emitSubagentActivityIfActive(ctx, sub, {
          kind: "view",
          id: itemId,
          path: readPath,
          found: false
        })
      } else {
        const cmd = tracked?.command || name
        const out = contentOut || errMsg
        const idx = id.length > 0 ? sub.activity.findIndex((a) => a.id === id) : -1
        if (idx >= 0) {
          const cur = sub.activity[idx]!
          const dur =
            cur.startedAtMs !== undefined && cur.startedAtMs > 0 && now >= cur.startedAtMs
              ? now - cur.startedAtMs
              : undefined
          sub.activity[idx] = {
            ...cur,
            command: cmd,
            exit: 1,
            timedOut: false,
            output: out,
            running: false,
            ...(dur !== undefined ? { durationMs: dur } : {})
          }
        } else {
          sub.activity.push({
            id: id || `sub-cmd-${++sub.nextActSeq}`,
            kind: "command",
            command: cmd,
            exit: 1,
            timedOut: false,
            output: out,
            running: false
          })
        }
        emitSubagentActivityIfActive(ctx, sub, {
          kind: "command",
          id: id || tracked?.id || `sub-cmd-${sub.nextActSeq}`,
          command: cmd,
          exit: 1,
          timed_out: false,
          output: out
        })
      }
      emitSubagentUpdateIfActive(ctx, sub)
      break
    }

    case "permission.asked": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const action = typeof data["action"] === "string" ? data["action"] : "tool"
      const resources = Array.isArray(data["resources"])
        ? data["resources"].filter((r): r is string => typeof r === "string")
        : []
      const message = typeof data["message"] === "string" ? data["message"] : ""
      sub.waitingPermission = true
      sub.currentAction = "Waiting for approval"
      emitSubagentUpdateIfActive(ctx, sub)
      if (id.length > 0) {
        ctx.emit({
          kind: "permission_asked",
          id,
          sessionId: sub.id,
          action,
          resources,
          message: message || `[Subagent: ${sub.description}] ${action}`
        })
      }
      break
    }

    case "permission.replied": {
      const requestID = typeof data["requestID"] === "string" ? data["requestID"] : ""
      const rawReply = data["reply"]
      const reply = rawReply === "always" || rawReply === "reject" ? rawReply : "once"
      sub.waitingPermission = false
      if (sub.currentAction === "Waiting for approval") sub.currentAction = "Working…"
      emitSubagentUpdateIfActive(ctx, sub)
      if (requestID.length > 0) {
        ctx.emit({
          kind: "permission_replied",
          id: requestID,
          sessionId: sub.id,
          reply
        })
      }
      break
    }

    case "session.execution.succeeded": {
      closeSubagentRunningThoughts(ctx, sub, now)
      for (let i = 0; i < sub.activity.length; i += 1) {
        const item = sub.activity[i]
        if (item && item.running === true) {
          sub.activity[i] = { ...item, running: false }
        }
      }
      toolMap.clear()
      sub.status = "completed"
      sub.endedAtMs = now
      sub.currentAction = ""
      sub.waitingPermission = false
      emitSubagentActivityIfActive(ctx, sub, { kind: "status", status: "completed" })
      emitSubagentUpdateIfActive(ctx, sub)
      if (ctx.opencode) {
        ctx.runFork(
          persistSessionTranscriptMirrorEffect(
            ctx,
            ctx.opencode,
            Session.ID.make(sub.id),
            sub.parentSessionId
          )
        )
      }
      break
    }

    case "session.execution.interrupted": {
      closeSubagentRunningThoughts(ctx, sub, now)
      for (let i = 0; i < sub.activity.length; i += 1) {
        const item = sub.activity[i]
        if (item && item.running === true) {
          sub.activity[i] = { ...item, running: false, interrupted: true }
        }
      }
      toolMap.clear()
      sub.status = "stopped"
      sub.endedAtMs = now
      sub.currentAction = ""
      sub.waitingPermission = false
      emitSubagentActivityIfActive(ctx, sub, { kind: "status", status: "stopped" })
      emitSubagentUpdateIfActive(ctx, sub)
      break
    }

    case "session.execution.failed": {
      closeSubagentRunningThoughts(ctx, sub, now)
      for (let i = 0; i < sub.activity.length; i += 1) {
        const item = sub.activity[i]
        if (item && item.running === true) {
          sub.activity[i] = { ...item, running: false }
        }
      }
      toolMap.clear()
      const errObj =
        typeof data["error"] === "object" && data["error"] !== null
          ? (data["error"] as Record<string, unknown>)
          : null
      const errMsg =
        typeof errObj?.["message"] === "string" && errObj["message"].trim().length > 0
          ? errObj["message"].trim()
          : "Subagent failed."
      sub.status = "failed"
      sub.endedAtMs = now
      sub.errorText = errMsg
      sub.currentAction = ""
      sub.waitingPermission = false
      emitSubagentActivityIfActive(ctx, sub, { kind: "status", status: "failed", errorText: errMsg })
      emitSubagentUpdateIfActive(ctx, sub)
      break
    }

    default:
      break
  }
}
