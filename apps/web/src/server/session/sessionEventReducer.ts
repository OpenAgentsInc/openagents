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
} from "@openagentsinc/shared/activity-fold.ts"
import { sanitizeCapabilityProvenanceList } from "@openagentsinc/shared/plugin-vnext.ts"
import type {
  ChatMessage,
  SessionSnapshot,
  ToolCallEntry,
  WorkerEvent
} from "@openagentsinc/shared/wire.ts"
import type { ManagedSession } from "./sessionHubTypes.ts"

export const defaultCwd = (): string => {
  const explicit = (process.env["OA_SPIKE_CWD"] ?? "").trim()
  if (explicit.length > 0) return explicit
  if (process.env["VERCEL"] === "1" || process.env["VERCEL"] === "true") return ""
  return process.cwd()
}

export const ensureActiveAssistant = (
  session: ManagedSession,
  messages: ReadonlyArray<ChatMessage>,
  turn: number,
  nowMs = Date.now()
): Array<ChatMessage> => {
  const next = [...messages]
  const last = next[next.length - 1]
  if (last && last.role === "assistant" && last.streaming) {
    return next
  }
  const msgModel = session.snapshot.model
  session.nextMsgSeq += 1
  next.push({
    id: `msg-${session.nextMsgSeq}`,
    role: "assistant",
    turn,
    thinking: "",
    text: "",
    tools: [],
    activity: [],
    startedAtMs: nowMs,
    ...(msgModel.length > 0 ? { model: msgModel } : {}),
    ...(session.activeProviderAccountId
      ? { providerAccountId: session.activeProviderAccountId }
      : {}),
    ...(session.activeProviderLabel ? { providerLabel: session.activeProviderLabel } : {}),
    ...(session.activeHarness ? { harness: session.activeHarness } : {}),
    ending: null,
    streaming: true
  })
  return next
}

const stripMultiplayerSpeakerPrefix = (text: string): string =>
  text.replace(/^\[Speaker: [^\n\]]+\]\n/, "")

const matchesEchoedUserText = (existingText: string, echoedText: string): boolean => {
  if (existingText === echoedText) return true
  const stripped = stripMultiplayerSpeakerPrefix(echoedText)
  return stripped !== echoedText && existingText === stripped
}

export const appendSteerMessage = (
  session: ManagedSession,
  messages: ReadonlyArray<ChatMessage>,
  text: string,
  turn: number
): Array<ChatMessage> => {
  const trimmed = text.trim()
  if (trimmed.length === 0) return [...messages]
  const next = [...messages]
  const last = next[next.length - 1]
  // Deduplicate when both SessionHub.steer and bridge NDJSON echo the same steer text
  // (including multiplayer `[Speaker: ...]` prefixed steers).
  if (last && last.role === "user" && matchesEchoedUserText(last.text, trimmed)) {
    return next
  }
  if (
    last &&
    last.role === "assistant" &&
    last.streaming &&
    next.length >= 2 &&
    next[next.length - 2]?.role === "user" &&
    matchesEchoedUserText(next[next.length - 2]!.text, trimmed)
  ) {
    return next
  }
  const nowMs = Date.now()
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
  session.nextMsgSeq += 1
  next.push({
    id: `msg-${session.nextMsgSeq}`,
    role: "user",
    turn,
    thinking: "",
    text: trimmed,
    tools: [],
    ending: null,
    streaming: false
  })
  return ensureActiveAssistant(session, next, turn, nowMs)
}

export const applyWorkerEvent = (session: ManagedSession, event: WorkerEvent): SessionSnapshot => {
  const cur = session.snapshot
  const seq = cur.seq + 1

  switch (event.kind) {
    case "ready": {
      if (event.turnId && event.turnId.length > 0) {
        session.currentTurnId = event.turnId
      }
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
    }

    case "journal":
    case "stream_rollover":
      return { ...cur, seq }

    case "phase": {
      const nowMs = Date.now()
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn || 1, nowMs)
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
      if (event.turnId && event.turnId.length > 0) {
        session.currentTurnId = event.turnId
      }
      if (event.source === "resume") {
        const nowMs = Date.now()
        const base = ensureActiveAssistant(
          session,
          cur.messages,
          cur.activeTurn || event.turn || 1,
          nowMs
        )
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
      const eventAttachments =
        event.attachments && event.attachments.length > 0 ? [...event.attachments] : undefined
      if (event.text.length > 0 || eventAttachments !== undefined) {
        const tail = base[base.length - 1]
        const prevUser =
          tail?.role === "user"
            ? tail
            : tail?.role === "assistant" &&
                tail.streaming &&
                base.length >= 2 &&
                base[base.length - 2]?.role === "user"
              ? base[base.length - 2]
              : undefined
        const alreadyHaveUser =
          prevUser !== undefined &&
          (matchesEchoedUserText(prevUser.text, event.text) ||
            (prevUser.turn === turn && (prevUser.attachments?.length ?? 0) > 0))
        if (!alreadyHaveUser) {
          session.nextMsgSeq += 1
          base.push({
            id: `msg-${session.nextMsgSeq}`,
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
      const messages = ensureActiveAssistant(session, base, turn)
      const keepExistingPhase =
        typeof cur.phase === "string" && cur.phase.length > 0 && cur.phase !== "Starting sandbox…"
      return {
        ...cur,
        seq,
        status: "running",
        activeTurn: turn,
        messages,
        pendingPermit: null,
        lastError: null,
        phase: keepExistingPhase ? cur.phase : "Preparing sandbox…",
        phaseDetail: keepExistingPhase ? (cur.phaseDetail ?? null) : null
      }
    }

    case "thought": {
      const nowMs = Date.now()
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn, nowMs)
      const idx = messages.length - 1
      const tail = messages[idx]!
      messages[idx] = applyThoughtToMessage(tail, event.text, nowMs)
      return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
    }

    case "reply": {
      const nowMs = Date.now()
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn, nowMs)
      const idx = messages.length - 1
      const tail = messages[idx]!
      messages[idx] = applyReplyToMessage(tail, event.text, nowMs)
      return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
    }

    case "command": {
      const nowMs = Date.now()
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn, nowMs)
      const idx = messages.length - 1
      const tail = messages[idx]!
      session.nextToolSeq += 1
      const entry: ToolCallEntry = {
        id: `tool-${session.nextToolSeq}`,
        kind: "command",
        command: event.command,
        path: "",
        found: true,
        exit: event.exit,
        timedOut: event.timedOut,
        output: event.output
      }
      messages[idx] = applyCommandResultToMessage(tail, entry, nowMs)
      return {
        ...cur,
        seq,
        status: "running",
        messages,
        pendingPermit: null,
        phase: null,
        phaseDetail: null
      }
    }

    case "view": {
      const nowMs = Date.now()
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn, nowMs)
      const idx = messages.length - 1
      const tail = messages[idx]!
      session.nextToolSeq += 1
      const entry: ToolCallEntry = {
        id: `tool-${session.nextToolSeq}`,
        kind: "view",
        command: "",
        path: event.path,
        found: event.found,
        exit: null,
        timedOut: false,
        output: ""
      }
      messages[idx] = applyViewResultToMessage(tail, entry, nowMs)
      return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
    }

    case "ask": {
      if (event.command.trim().length > 0) {
        const nowMs = Date.now()
        const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn, nowMs)
        const idx = messages.length - 1
        const tail = messages[idx]!
        messages[idx] = applyRunningToolToMessage(tail, {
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
      const nowMs = Date.now()
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn || 1, nowMs)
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
      const nowMs = Date.now()
      const { kind: _evKind, ...diffEntry } = event
      const nextDiffs = [...(cur.diffs ?? [])]
      const existingIdx = nextDiffs.findIndex((d) => d.filePath === diffEntry.filePath)
      if (existingIdx >= 0) {
        nextDiffs[existingIdx] = diffEntry
      } else {
        nextDiffs.push(diffEntry)
      }
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn || 1, nowMs)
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
        const candidate = messages[i]!
        if (candidate.role === "assistant") {
          messages[i] = { ...candidate, stats: nextStats }
          break
        }
      }
      return {
        ...cur,
        seq,
        messages,
        stats: nextStats
      }
    }

    case "meta":
      return {
        ...cur,
        seq,
        title: event.title || cur.title
      }

    case "steer": {
      if (event.turnId && event.turnId.length > 0) {
        session.currentTurnId = event.turnId
      }
      if (event.text && event.text.trim().length > 0) {
        const turn = event.turn > 0 ? event.turn : cur.activeTurn
        const messages = appendSteerMessage(session, cur.messages, event.text, turn)
        return { ...cur, seq, status: "running", messages }
      }
      return { ...cur, seq }
    }

    case "ended": {
      const nowMs = Date.now()
      session.activeRoute = null
      session.activeTargetHostId = null
      session.activeTargetHostLabel = null
      session.activeTurnStartedAtMs = 0
      const endedProvenance = sanitizeCapabilityProvenanceList(event.capabilityProvenance)
      const messages = [...cur.messages]
      const last = messages[messages.length - 1]
      if (last && last.role === "assistant" && last.streaming) {
        const settled = settleMessageActivity(last, {
          ending: event.ending,
          finalText: event.text,
          nowMs
        })
        messages[messages.length - 1] =
          endedProvenance !== undefined
            ? { ...settled, capabilityProvenance: endedProvenance }
            : settled
      } else if (event.text.length > 0) {
        session.nextMsgSeq += 1
        messages.push({
          id: `msg-${session.nextMsgSeq}`,
          role: "assistant",
          turn: cur.activeTurn,
          thinking: "",
          text: event.text,
          tools: [],
          activity: [],
          ...(cur.model.length > 0 ? { model: cur.model } : {}),
          ...(endedProvenance !== undefined ? { capabilityProvenance: endedProvenance } : {}),
          ending: event.ending,
          streaming: false
        })
      } else if (last && last.role === "assistant" && endedProvenance !== undefined) {
        messages[messages.length - 1] = {
          ...last,
          capabilityProvenance: endedProvenance
        }
      }
      const failed =
        event.ending === "failed" ||
        event.ending === "bad_replies" ||
        event.ending === "no_capacity" ||
        event.ending === "usage_limit"
      return {
        ...cur,
        seq,
        status: "ready",
        messages,
        pendingPermit: null,
        lastError: failed ? event.text || event.ending : null,
        phase: null,
        phaseDetail: null
      }
    }
  }
}
