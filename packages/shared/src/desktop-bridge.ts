import { Option, Schema } from "effect"

const DesktopBridgeJsonRecordSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
)
const decodeDesktopBridgeJsonRecordOption = Schema.decodeUnknownOption(
  DesktopBridgeJsonRecordSchema
)
import {
  applyCommandResultToMessage,
  applyDiffToMessage,
  applyReplyToMessage,
  applyRunningToolToMessage,
  applySubagentToMessage,
  applyThoughtToMessage,
  applyViewResultToMessage,
  markInFlightToolsInterruptedForResume,
  settleMessageActivity
} from "./activity-fold.ts"
import type {
  ActivityItem,
  ChatMessage,
  SessionSnapshot,
  ToolCallEntry,
  WorkerEvent
} from "./wire.ts"

export const DesktopOS = Schema.Literals(["macos", "linux", "windows"])
export type DesktopOS = typeof DesktopOS.Type

export const DesktopCapabilities = Schema.Struct({
  psionicLocalModels: Schema.optional(Schema.Boolean),
  localCodingAgents: Schema.Boolean,
  localFilesystem: Schema.Boolean,
  gitWorktreesAndDiff: Schema.Boolean,
  nativeWindowChrome: Schema.Boolean,
  nativeUpdater: Schema.Boolean,
  cloudSync: Schema.Boolean
})
export type DesktopCapabilities = typeof DesktopCapabilities.Type

export const DesktopModelOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  provider: Schema.String,
  badge: Schema.optional(Schema.String),
  local: Schema.optional(Schema.Boolean)
})
export type DesktopModelOption = typeof DesktopModelOption.Type

export const DesktopHostState = Schema.Struct({
  os: DesktopOS,
  appVersion: Schema.String,
  fullscreen: Schema.Boolean,
  folder: Schema.String,
  folderLabel: Schema.String,
  gitBranch: Schema.String,
  gitDirty: Schema.Boolean,
  worktreeEnabled: Schema.Boolean,
  defaultModel: Schema.String,
  activeLocalModelId: Schema.optional(Schema.String),
  activeLocalModelLabel: Schema.optional(Schema.String),
  localModelReady: Schema.optional(Schema.Boolean),
  psionicServerState: Schema.optional(Schema.String),
  runningCount: Schema.Number,
  models: Schema.Array(DesktopModelOption),
  capabilities: DesktopCapabilities
})
export type DesktopHostState = typeof DesktopHostState.Type

export interface WorkerFoldCounters {
  nextMsgSeq: number
  nextToolSeq: number
}

const ensureActiveAssistant = (
  cur: SessionSnapshot,
  messages: ReadonlyArray<ChatMessage>,
  turn: number,
  counters: WorkerFoldCounters,
  nowMs: number
): Array<ChatMessage> => {
  const next = [...messages]
  const last = next[next.length - 1]
  if (last && last.role === "assistant" && last.streaming) {
    return next
  }
  counters.nextMsgSeq += 1
  next.push({
    id: `local-msg-${counters.nextMsgSeq}`,
    role: "assistant",
    turn,
    thinking: "",
    text: "",
    tools: [],
    activity: [],
    startedAtMs: nowMs,
    ...(cur.model.length > 0 ? { model: cur.model } : {}),
    ending: null,
    streaming: true
  })
  return next
}

const appendSteerMessage = (
  cur: SessionSnapshot,
  messages: ReadonlyArray<ChatMessage>,
  text: string,
  turn: number,
  counters: WorkerFoldCounters,
  nowMs: number
): Array<ChatMessage> => {
  const trimmed = text.trim()
  if (trimmed.length === 0) return [...messages]
  const next = [...messages]
  const last = next[next.length - 1]
  if (last && last.role === "user" && last.text === trimmed) {
    return next
  }
  if (
    last &&
    last.role === "assistant" &&
    last.streaming &&
    next.length >= 2 &&
    next[next.length - 2]?.role === "user" &&
    next[next.length - 2]?.text === trimmed
  ) {
    return next
  }
  if (last && last.role === "assistant" && last.streaming) {
    if (
      last.thinking.length > 0 ||
      last.text.length > 0 ||
      last.tools.length > 0 ||
      (last.activity?.length ?? 0) > 0
    ) {
      next[next.length - 1] = settleMessageActivity(last, { nowMs })
    } else {
      next.pop()
    }
  }
  counters.nextMsgSeq += 1
  next.push({
    id: `local-msg-${counters.nextMsgSeq}`,
    role: "user",
    turn,
    thinking: "",
    text: trimmed,
    tools: [],
    ending: null,
    streaming: false
  })
  return ensureActiveAssistant(cur, next, turn, counters, nowMs)
}

/**
 * Pure deterministic reducer folding a single `mcworker-wire.coax` `WorkerEvent`
 * into a UI-ready `SessionSnapshot` with interleaved `ActivityItem` blocks.
 */
export const reduceWorkerEventToSnapshot = (
  cur: SessionSnapshot,
  event: WorkerEvent,
  counters: WorkerFoldCounters,
  nowMs = Date.now()
): SessionSnapshot => {
  const seq = cur.seq + 1

  switch (event.kind) {
    case "ready":
      if (event.running === true) {
        return {
          ...cur,
          seq,
          status: cur.status === "waiting_approval" ? "waiting_approval" : "running"
        }
      }
      return {
        ...cur,
        seq,
        status: cur.status === "starting" ? "ready" : cur.status
      }

    case "journal":
    case "stream_rollover":
      return { ...cur, seq }

    case "phase": {
      const messages = ensureActiveAssistant(cur, cur.messages, cur.activeTurn || 1, counters, nowMs)
      return {
        ...cur,
        seq,
        status: "running",
        messages,
        phase: event.label,
        phaseDetail: event.detail ?? null
      }
    }

    case "turn": {
      if (event.source === "resume") {
        const base = ensureActiveAssistant(cur, cur.messages, cur.activeTurn || event.turn || 1, counters, nowMs)
        const idx = base.length - 1
        base[idx] = markInFlightToolsInterruptedForResume(base[idx]!, nowMs)
        return {
          ...cur,
          seq,
          status: "running",
          messages: base,
          pendingPermit: null,
          lastError: null,
          phase: "Resuming interrupted turn…",
          phaseDetail: null
        }
      }
      const turn = event.turn > 0 ? event.turn : cur.activeTurn + 1
      const base = [...cur.messages]
      const eventAttachments = event.attachments && event.attachments.length > 0 ? [...event.attachments] : undefined
      if (event.text.length > 0 || eventAttachments !== undefined) {
        const tail = base[base.length - 1]
        const prevUser =
          tail?.role === "user"
            ? tail
            : tail?.role === "assistant" && tail.streaming && base.length >= 2 && base[base.length - 2]?.role === "user"
              ? base[base.length - 2]
              : undefined
        const alreadyHaveUser =
          prevUser !== undefined &&
          (prevUser.text === event.text ||
            (prevUser.turn === turn && (prevUser.attachments?.length ?? 0) > 0))
        if (!alreadyHaveUser) {
          counters.nextMsgSeq += 1
          base.push({
            id: `local-msg-${counters.nextMsgSeq}`,
            role: "user",
            turn,
            thinking: "",
            text: event.text,
            ...(eventAttachments !== undefined ? { attachments: eventAttachments } : {}),
            tools: [],
            ending: null,
            streaming: false
          })
        }
      }
      const messages = ensureActiveAssistant(cur, base, turn, counters, nowMs)
      return {
        ...cur,
        seq,
        status: "running",
        activeTurn: turn,
        messages,
        pendingPermit: null,
        lastError: null,
        phase: cur.phase ?? null,
        phaseDetail: cur.phaseDetail ?? null
      }
    }

    case "thought": {
      const messages = ensureActiveAssistant(cur, cur.messages, cur.activeTurn || 1, counters, nowMs)
      const idx = messages.length - 1
      messages[idx] = applyThoughtToMessage(messages[idx]!, event.text, nowMs)
      return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
    }

    case "reply": {
      const messages = ensureActiveAssistant(cur, cur.messages, cur.activeTurn || 1, counters, nowMs)
      const idx = messages.length - 1
      messages[idx] = applyReplyToMessage(messages[idx]!, event.text, nowMs)
      return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
    }

    case "command": {
      const messages = ensureActiveAssistant(cur, cur.messages, cur.activeTurn || 1, counters, nowMs)
      const idx = messages.length - 1
      counters.nextToolSeq += 1
      const entry: ToolCallEntry = {
        id: `local-tool-${counters.nextToolSeq}`,
        kind: "command",
        command: event.command,
        path: "",
        found: true,
        exit: event.exit,
        timedOut: event.timedOut,
        output: event.output
      }
      messages[idx] = applyCommandResultToMessage(messages[idx]!, entry, nowMs)
      return { ...cur, seq, status: "running", messages, pendingPermit: null, phase: null, phaseDetail: null }
    }

    case "view": {
      const messages = ensureActiveAssistant(cur, cur.messages, cur.activeTurn || 1, counters, nowMs)
      const idx = messages.length - 1
      counters.nextToolSeq += 1
      const entry: ToolCallEntry = {
        id: `local-tool-${counters.nextToolSeq}`,
        kind: "view",
        command: "",
        path: event.path,
        found: event.found,
        exit: null,
        timedOut: false,
        output: ""
      }
      messages[idx] = applyViewResultToMessage(messages[idx]!, entry, nowMs)
      return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
    }

    case "ask": {
      if (event.command.trim().length > 0) {
        const messages = ensureActiveAssistant(cur, cur.messages, cur.activeTurn || 1, counters, nowMs)
        const idx = messages.length - 1
        messages[idx] = applyRunningToolToMessage(messages[idx]!, {
          kind: "command",
          command: event.command,
          nowMs
        })
        return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
      }
      return { ...cur, seq, status: "running", phase: null, phaseDetail: null }
    }

    case "permit":
      return {
        ...cur,
        seq,
        status: "waiting_approval",
        phase: null,
        phaseDetail: null,
        pendingPermit: {
          ticket: event.ticket,
          kind: "permit",
          question: event.question,
          title: event.title || (event.question ? "Question" : "Permission required"),
          command: event.command,
          options: [...event.options]
        }
      }

    case "todos":
      return { ...cur, seq, todos: [...event.todos] }

    case "subagent": {
      const messages = ensureActiveAssistant(cur, cur.messages, cur.activeTurn || 1, counters, nowMs)
      const idx = messages.length - 1
      messages[idx] = applySubagentToMessage(messages[idx]!, event, nowMs)
      return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
    }

    case "job": {
      const { kind: _evKind, ...jobEntry } = event
      const nextJobs = [...(cur.jobs ?? [])]
      const existingIdx = nextJobs.findIndex((j) => j.jobId === jobEntry.jobId)
      if (existingIdx >= 0) {
        nextJobs[existingIdx] = jobEntry
      } else {
        nextJobs.push(jobEntry)
      }
      return { ...cur, seq, jobs: nextJobs }
    }

    case "diff": {
      const { kind: _evKind, ...diffEntry } = event
      const nextDiffs = [...(cur.diffs ?? [])]
      const existingIdx = nextDiffs.findIndex((d) => d.filePath === diffEntry.filePath)
      if (existingIdx >= 0) {
        nextDiffs[existingIdx] = diffEntry
      } else {
        nextDiffs.push(diffEntry)
      }
      const messages = ensureActiveAssistant(cur, cur.messages, cur.activeTurn || 1, counters, nowMs)
      const idx = messages.length - 1
      messages[idx] = applyDiffToMessage(messages[idx]!, diffEntry, nowMs)
      return { ...cur, seq, messages, diffs: nextDiffs }
    }

    case "context_usage": {
      const { kind: _evKind, ...usage } = event
      return { ...cur, seq, contextUsage: usage }
    }

    case "stats": {
      const nextStats = {
        ttftMs: event.ttftMs,
        decodeMs: event.decodeMs,
        outputTokens: event.outputTokens
      }
      const messages = [...cur.messages]
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]!.role === "assistant") {
          messages[i] = { ...messages[i]!, stats: nextStats }
          break
        }
      }
      return { ...cur, seq, messages, stats: nextStats }
    }

    case "meta":
      return { ...cur, seq, title: event.title || cur.title }

    case "steer":
      if (event.text && event.text.trim().length > 0) {
        const turn = event.turn > 0 ? event.turn : cur.activeTurn || 1
        const messages = appendSteerMessage(cur, cur.messages, event.text, turn, counters, nowMs)
        return { ...cur, seq, status: "running", messages }
      }
      return { ...cur, seq }

    case "ended": {
      const messages = [...cur.messages]
      const last = messages[messages.length - 1]
      if (last && last.role === "assistant" && last.streaming) {
        messages[messages.length - 1] = settleMessageActivity(last, {
          ending: event.ending,
          finalText: event.text,
          nowMs
        })
      } else if (event.text.length > 0) {
        counters.nextMsgSeq += 1
        messages.push({
          id: `local-msg-${counters.nextMsgSeq}`,
          role: "assistant",
          turn: cur.activeTurn || 1,
          thinking: "",
          text: event.text,
          tools: [],
          activity: [],
          ...(cur.model.length > 0 ? { model: cur.model } : {}),
          ending: event.ending,
          streaming: false
        })
      }
      const failed =
        event.ending === "failed" ||
        event.ending === "bad_replies" ||
        event.ending === "no_capacity"
      return {
        ...cur,
        seq,
        status: "ready",
        messages,
        pendingPermit: null,
        lastError: failed ? (event.text || event.ending) : null,
        phase: null,
        phaseDetail: null
      }
    }
  }
}

/**
 * Converts a persisted `~/.openagents/chats/<id>.json` file (either native legacy Desktop
 * `{ model, turns: [{ ask, reply, thought, cmds, ... }] }` or Effect UI `{ schema: "oa.desktop.snapshot.v1", snapshot }`)
 * into a UI-ready `SessionSnapshot`.
 */
export const legacyDesktopChatToSnapshot = (
  sessionId: string,
  rawJson: string | null | undefined,
  meta?: {
    readonly title?: string | undefined
    readonly cwd?: string | undefined
    readonly model?: string | undefined
  }
): SessionSnapshot => {
  const empty: SessionSnapshot = {
    sessionId,
    seq: 1,
    status: "ready",
    activeTurn: 0,
    title: meta?.title ?? "",
    cwd: meta?.cwd ?? "",
    model: meta?.model ?? "google/gemini-4-neon",
    messages: [],
    pendingPermit: null,
    todos: [],
    stats: null,
    lastError: null,
    workerPid: null
  }
  if (!rawJson || rawJson.trim().length === 0) return empty
  const decoded = decodeDesktopBridgeJsonRecordOption(rawJson)
  if (Option.isNone(decoded)) return empty
  const parsed = decoded.value

  // Native snapshot envelope written by the new Effect UI Desktop host
  if (parsed["schema"] === "oa.desktop.snapshot.v1" && typeof parsed["snapshot"] === "object" && parsed["snapshot"] !== null) {
    const snap = parsed["snapshot"] as Partial<SessionSnapshot>
    return {
      ...empty,
      ...snap,
      sessionId,
      title: meta?.title || snap.title || empty.title,
      cwd: meta?.cwd || snap.cwd || empty.cwd,
      status: snap.status === "running" || snap.status === "waiting_approval" ? snap.status : "ready"
    }
  }

  const rawModel = typeof parsed["model"] === "string" && parsed["model"].length > 0
    ? parsed["model"]
    : empty.model
  const turns = Array.isArray(parsed["turns"]) ? parsed["turns"] : []
  const messages: Array<ChatMessage> = []
  let seqIdx = 0

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i]
    if (typeof t !== "object" || t === null) continue
    const rec = t as Record<string, unknown>
    const turnNum = i + 1
    const ask = typeof rec["ask"] === "string" ? rec["ask"] : ""
    const reply = typeof rec["reply"] === "string" ? rec["reply"] : ""
    const thought = typeof rec["thought"] === "string"
      ? rec["thought"]
      : typeof rec["thinking"] === "string"
        ? rec["thinking"]
        : ""
    const ending = typeof rec["ending"] === "string" ? rec["ending"] : "finished"

    if (ask.length > 0) {
      seqIdx += 1
      messages.push({
        id: `legacy-u-${turnNum}-${seqIdx}`,
        role: "user",
        turn: turnNum,
        thinking: "",
        text: ask,
        tools: [],
        ending: null,
        streaming: false
      })
    }

    const tools: Array<ToolCallEntry> = []
    const activity: Array<ActivityItem> = []
    const cmds = Array.isArray(rec["cmds"]) ? rec["cmds"] : []
    if (thought.trim().length > 0 && cmds.length === 0) {
      activity.push({
        id: `legacy-th-${turnNum}`,
        kind: "thought",
        text: thought,
        running: false
      })
    }
    for (let cIdx = 0; cIdx < cmds.length; cIdx++) {
      const c = cmds[cIdx]
      if (typeof c !== "object" || c === null) continue
      const crec = c as Record<string, unknown>
      const kind = typeof crec["kind"] === "string" ? crec["kind"] : "command"
      const text = typeof crec["text"] === "string" ? crec["text"] : ""
      const body = typeof crec["body"] === "string"
        ? crec["body"]
        : typeof crec["output"] === "string"
          ? crec["output"]
          : ""
      if (kind === "thought") {
        if (text.length > 0) {
          activity.push({ id: `legacy-a-${turnNum}-${cIdx}`, kind: "thought", text, running: false })
        }
      } else if (kind === "said") {
        if (text.length > 0) {
          activity.push({ id: `legacy-a-${turnNum}-${cIdx}`, kind: "said", text, running: false })
        }
      } else if (kind === "view") {
        const path = typeof crec["path"] === "string" ? crec["path"] : text
        const id = `legacy-v-${turnNum}-${cIdx}`
        tools.push({ id, kind: "view", command: "", path, found: true, exit: null, timedOut: false, output: "" })
        activity.push({ id, kind: "view", path, found: true, running: false })
      } else {
        const cmd = typeof crec["command"] === "string" ? crec["command"] : text
        const exit = typeof crec["exit"] === "number" ? crec["exit"] : 0
        const id = `legacy-c-${turnNum}-${cIdx}`
        tools.push({ id, kind: "command", command: cmd, path: "", found: true, exit, timedOut: false, output: body })
        activity.push({ id, kind: "command", command: cmd, exit, timedOut: false, output: body, running: false })
      }
    }

    if (reply.length > 0 || thought.length > 0 || tools.length > 0 || activity.length > 0) {
      seqIdx += 1
      messages.push({
        id: `legacy-a-${turnNum}-${seqIdx}`,
        role: "assistant",
        turn: turnNum,
        thinking: thought,
        text: reply,
        tools,
        activity,
        model: rawModel,
        ending,
        streaming: false
      })
    }
  }

  return {
    ...empty,
    seq: Math.max(1, messages.length),
    activeTurn: turns.length,
    model: rawModel,
    messages
  }
}
