import { type Command, type Component } from "effect/ui"
import { sanitizeCapabilityProvenanceList } from "@openagentsinc/shared/plugin-vnext.ts"
import { type ActivityItem } from "@openagentsinc/shared/wire.ts"
import { generateAppUuid } from "../services/AppConvexSync.ts"
import {
  type AppBackgroundJobSnapshot,
  type AppBackgroundJobState,
  type AppMessage,
  type AppModel,
  type AppSubagentActivityDelta,
  type AppSubagentSnapshot,
  type AppSubagentState,
  type AppThreadSnapshot,
  type AppWorkerEvent
} from "./schemas.ts"
import { upsertConversationChronological, writeCachedAppMsgStats } from "./helpers.ts"
import { type AppMsg } from "./msg.ts"
import { clearAppStreamDeltaBuffer, queueAppStreamDelta, scanByMessageId } from "./bridge.ts"
import {
  HydrateAppConvex,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SubmitAppPrompt
} from "./commands.ts"
import { notifyVoiceDispatchedOutcome } from "./subscriptions.ts"

export type AppStreamCommand =
  | Command.Command<
      AppMsg,
      ScheduleAppStreamFlush | ScheduleAppFadeSettle | HydrateAppConvex | SubmitAppPrompt
    >
  | Command.Command<Component.Noop, SaveAppAssistantTurn | SaveAppUserMessage>

export interface WorkerUpdateResult {
  readonly model: AppModel
  readonly commands: ReadonlyArray<AppStreamCommand>
}

export const durationBetween = (
  startedAtMs: number | undefined,
  endedAtMs: number
): number | undefined => {
  if (startedAtMs === undefined || startedAtMs <= 0 || endedAtMs < startedAtMs) {
    return undefined
  }
  return endedAtMs - startedAtMs
}

export const scrollSubagentPaneToBottom = (): void => {
  if (typeof document === "undefined") return
  const run = () => {
    const el = document.querySelector<HTMLElement>('[data-testid="app-subagent-scroll"]')
    if (!el) return
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    if (dist < 140) {
      el.scrollTop = el.scrollHeight
    }
  }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(run)
  } else {
    run()
  }
}

export const scrollJobPaneToBottom = (): void => {
  if (typeof document === "undefined") return
  const run = () => {
    const el = document.querySelector<HTMLElement>('[data-testid="app-job-scroll"]')
    if (!el) return
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    if (dist < 160) {
      el.scrollTop = el.scrollHeight
    }
  }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(run)
  } else {
    run()
  }
}

export const sortAppBackgroundJobs = (
  list: ReadonlyArray<AppBackgroundJobState>
): ReadonlyArray<AppBackgroundJobState> =>
  [...list].sort((a, b) => {
    if (a.status === "running" && b.status !== "running") return -1
    if (a.status !== "running" && b.status === "running") return 1
    return b.startedAtMs - a.startedAtMs
  })

export const upsertAppBackgroundJobSnapshot = (
  list: ReadonlyArray<AppBackgroundJobState>,
  snap: AppBackgroundJobSnapshot
): ReadonlyArray<AppBackgroundJobState> => {
  const idx = list.findIndex((j) => j.id === snap.id)
  if (idx === -1) {
    return sortAppBackgroundJobs([
      ...list,
      {
        ...snap,
        output: "",
        outputBytes: 0,
        outputTruncated: false,
        detailLoaded: false
      }
    ])
  }
  const prev = list[idx]!
  const next = [...list]
  next[idx] = {
    ...prev,
    ...snap,
    title: snap.title || prev.title,
    command: snap.command || prev.command,
    shellId: snap.shellId || prev.shellId,
    cwd: snap.cwd || prev.cwd,
    outputPath: snap.outputPath || prev.outputPath,
    pid: snap.pid ?? prev.pid,
    exitCode: snap.exitCode ?? prev.exitCode,
    signal: snap.signal || prev.signal,
    path: snap.path || prev.path,
    model: snap.model || prev.model,
    startedAtMs: snap.startedAtMs > 0 ? snap.startedAtMs : prev.startedAtMs,
    endedAtMs: snap.endedAtMs ?? prev.endedAtMs,
    outputPreview: snap.outputPreview || prev.outputPreview,
    output: prev.output,
    outputBytes: prev.outputBytes,
    outputTruncated: prev.outputTruncated,
    detailLoaded: prev.detailLoaded
  }
  return sortAppBackgroundJobs(next)
}

export const upsertAppBackgroundJobDetail = (
  list: ReadonlyArray<AppBackgroundJobState>,
  detail: AppBackgroundJobState
): ReadonlyArray<AppBackgroundJobState> => {
  const idx = list.findIndex((j) => j.id === detail.id)
  if (idx === -1) {
    return sortAppBackgroundJobs([...list, detail])
  }
  const prev = list[idx]!
  const next = [...list]
  next[idx] = {
    ...prev,
    ...detail,
    title: detail.title || prev.title,
    command: detail.command || prev.command,
    cwd: detail.cwd || prev.cwd,
    outputPath: detail.outputPath || prev.outputPath,
    outputPreview: detail.outputPreview || prev.outputPreview,
    output: detail.output.length > 0 || detail.outputBytes === 0 ? detail.output : prev.output,
    detailLoaded: true
  }
  return sortAppBackgroundJobs(next)
}

export const mergeAppBackgroundJobsSync = (
  existing: ReadonlyArray<AppBackgroundJobState>,
  incoming: ReadonlyArray<AppBackgroundJobSnapshot>
): ReadonlyArray<AppBackgroundJobState> => {
  const prevById = new Map<string, AppBackgroundJobState>()
  for (const item of existing) prevById.set(item.id, item)
  const merged = incoming.map((snap) => {
    const prev = prevById.get(snap.id)
    if (!prev) {
      return {
        ...snap,
        output: "",
        outputBytes: 0,
        outputTruncated: false,
        detailLoaded: false
      }
    }
    return {
      ...prev,
      ...snap,
      title: snap.title || prev.title,
      command: snap.command || prev.command,
      shellId: snap.shellId || prev.shellId,
      cwd: snap.cwd || prev.cwd,
      outputPath: snap.outputPath || prev.outputPath,
      pid: snap.pid ?? prev.pid,
      exitCode: snap.exitCode ?? prev.exitCode,
      signal: snap.signal || prev.signal,
      outputPreview: snap.outputPreview || prev.outputPreview,
      output: prev.output,
      outputBytes: prev.outputBytes,
      outputTruncated: prev.outputTruncated,
      detailLoaded: prev.detailLoaded
    }
  })
  return sortAppBackgroundJobs(merged)
}

export const upsertAppSubagentSnapshot = (
  list: ReadonlyArray<AppSubagentState>,
  snap: AppSubagentSnapshot
): ReadonlyArray<AppSubagentState> => {
  const idx = list.findIndex((s) => s.id === snap.id)
  if (idx === -1) {
    return [
      ...list,
      {
        ...snap,
        activity: []
      }
    ].sort((a, b) => a.startedAtMs - b.startedAtMs)
  }
  const existing = list[idx]!
  const merged: AppSubagentState = {
    ...existing,
    ...snap,
    prompt: snap.prompt.length > 0 ? snap.prompt : existing.prompt,
    reply: snap.reply.length > 0 ? snap.reply : existing.reply,
    directory: snap.directory.length > 0 ? snap.directory : existing.directory,
    startedAtMs:
      existing.startedAtMs > 0 && snap.startedAtMs > 0
        ? Math.min(existing.startedAtMs, snap.startedAtMs)
        : snap.startedAtMs || existing.startedAtMs,
    toolCount: Math.max(existing.toolCount, snap.toolCount),
    activity: existing.activity
  }
  const next = [...list]
  next[idx] = merged
  return next
}

export const upsertAppSubagentDetail = (
  list: ReadonlyArray<AppSubagentState>,
  detail: AppSubagentState
): ReadonlyArray<AppSubagentState> => {
  const idx = list.findIndex((s) => s.id === detail.id)
  if (idx === -1) {
    return [...list, detail].sort((a, b) => a.startedAtMs - b.startedAtMs)
  }
  const existing = list[idx]!
  const next = [...list]
  next[idx] = {
    ...existing,
    ...detail,
    prompt: detail.prompt.length > 0 ? detail.prompt : existing.prompt,
    reply: detail.reply.length > 0 ? detail.reply : existing.reply,
    activity: detail.activity.length > 0 ? [...detail.activity] : existing.activity
  }
  return next
}

export const applyDeltaToSubagent = (
  sub: AppSubagentState,
  delta: AppSubagentActivityDelta,
  at: number
): AppSubagentState => {
  const activity = [...sub.activity]
  let reply = sub.reply
  let directory = sub.directory
  let status = sub.status
  let errorText = sub.errorText
  let currentAction = sub.currentAction
  let toolCount = sub.toolCount
  let endedAtMs = sub.endedAtMs
  let waitingPermission = sub.waitingPermission

  const promoteSubReply = () => {
    const trimmed = reply.trim()
    if (trimmed.length > 0) {
      activity.push({
        id: `${sub.id}-said-${activity.length + 1}`,
        kind: "said",
        text: trimmed,
        running: false
      })
    }
    reply = ""
  }

  switch (delta.kind) {
    case "thought": {
      if (delta.text.length === 0) return sub
      if (reply.length > 0) promoteSubReply()
      const tail = activity[activity.length - 1]
      if (tail && tail.kind === "thought" && tail.running === true) {
        activity[activity.length - 1] = {
          ...tail,
          text: `${tail.text ?? ""}${delta.text}`
        }
      } else {
        activity.push({
          id: `${sub.id}-th-${activity.length + 1}`,
          kind: "thought",
          text: delta.text,
          running: true,
          ...(at > 0 ? { startedAtMs: at } : {})
        })
      }
      currentAction = "Thinking"
      break
    }
    case "ask": {
      closeRunningThoughts(activity, at)
      if (reply.length > 0) promoteSubReply()
      const id = delta.id || `${sub.id}-cmd-${activity.length + 1}`
      activity.push({
        id,
        kind: "command",
        command: delta.command || "command",
        output: "",
        running: true,
        ...(at > 0 ? { startedAtMs: at } : {})
      })
      toolCount += 1
      currentAction = delta.command || "Working"
      break
    }
    case "command": {
      closeRunningThoughts(activity, at)
      const id = delta.id
      let matched = id.length > 0 ? activity.findIndex((it) => it.id === id) : -1
      if (matched === -1) {
        for (let i = activity.length - 1; i >= 0; i -= 1) {
          const it = activity[i]
          if (it && it.kind === "command" && it.running === true) {
            matched = i
            if (it.command === delta.command) break
          }
        }
      }
      if (matched >= 0) {
        const cur = activity[matched]!
        const dur = durationBetween(cur.startedAtMs, at)
        activity[matched] = {
          ...cur,
          command: delta.command || cur.command || "command",
          exit: delta.exit,
          timedOut: delta.timedOut,
          output: delta.output,
          running: false,
          ...(dur !== undefined ? { durationMs: dur } : {})
        }
      } else {
        activity.push({
          id: id || `${sub.id}-cmd-${activity.length + 1}`,
          kind: "command",
          command: delta.command || "command",
          exit: delta.exit,
          timedOut: delta.timedOut,
          output: delta.output,
          running: false
        })
      }
      break
    }
    case "view": {
      closeRunningThoughts(activity, at)
      if (reply.length > 0) promoteSubReply()
      activity.push({
        id: delta.id || `${sub.id}-view-${activity.length + 1}`,
        kind: "view",
        path: delta.path,
        found: delta.found,
        running: false
      })
      toolCount += 1
      break
    }
    case "reply": {
      if (delta.text.length === 0) return sub
      closeRunningThoughts(activity, at)
      reply += delta.text
      currentAction = "Responding"
      break
    }
    case "moved": {
      if (delta.directory.length > 0) directory = delta.directory
      break
    }
    case "status": {
      status = delta.status
      if (delta.status === "running") {
        endedAtMs = null
        if (!currentAction) currentAction = "Working"
      } else {
        closeRunningThoughts(activity, at)
        const interrupted = delta.status === "stopped"
        for (let i = 0; i < activity.length; i += 1) {
          const it = activity[i]
          if (it && it.running === true) {
            activity[i] = {
              ...it,
              running: false,
              ...(interrupted ? { interrupted: true } : {})
            }
          }
        }
        endedAtMs = at > 0 ? at : Date.now()
        currentAction = ""
        waitingPermission = false
        if (delta.errorText && delta.errorText.length > 0) {
          errorText = delta.errorText
        }
      }
      break
    }
  }

  return {
    ...sub,
    directory,
    status,
    errorText,
    currentAction,
    toolCount,
    endedAtMs,
    waitingPermission,
    reply,
    activity
  }
}

export const syncSubagentsOntoMessages = (
  messages: ReadonlyArray<AppMessage>,
  subagents: ReadonlyArray<AppSubagentState>,
  nowMs: number
): ReadonlyArray<AppMessage> => {
  if (subagents.length === 0 || messages.length === 0) return messages
  const byId = new Map<string, AppSubagentState>()
  for (const s of subagents) byId.set(s.id, s)

  let anyChanged = false
  const nextMessages = messages.map((msg) => {
    if (msg.role !== "assistant" || msg.activity.length === 0) return msg
    let msgChanged = false
    const nextActivity = msg.activity.map((item) => {
      if (item.kind !== "subagent" || !item.subagentId) return item
      const live = byId.get(item.subagentId)
      if (!live) return item
      const isRunning = live.status === "running"
      const endRef = live.endedAtMs ?? (isRunning ? nowMs : null)
      const dur =
        live.startedAtMs > 0 && endRef !== null && endRef >= live.startedAtMs
          ? endRef - live.startedAtMs
          : item.durationMs
      if (
        item.running === isRunning &&
        item.status === live.status &&
        item.directory === live.directory &&
        item.toolCount === live.toolCount &&
        item.currentAction === live.currentAction &&
        item.waitingPermission === live.waitingPermission &&
        item.durationMs === dur
      ) {
        return item
      }
      msgChanged = true
      return {
        ...item,
        agent: live.agent || item.agent,
        description: live.description || item.description,
        directory: live.directory || item.directory,
        status: live.status,
        running: isRunning,
        interrupted: live.status === "stopped",
        toolCount: live.toolCount,
        currentAction: live.currentAction,
        waitingPermission: live.waitingPermission,
        ...(live.startedAtMs > 0 ? { startedAtMs: live.startedAtMs } : {}),
        ...(dur !== undefined ? { durationMs: dur } : {})
      }
    })
    if (!msgChanged) return msg
    anyChanged = true
    return { ...msg, activity: nextActivity }
  })
  return anyChanged ? nextMessages : messages
}

export const closeRunningThoughts = (items: Array<ActivityItem>, at: number): void => {
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (item && item.kind === "thought" && item.running === true) {
      const durationMs = durationBetween(item.startedAtMs, at)
      items[i] = {
        ...item,
        running: false,
        ...(durationMs !== undefined ? { durationMs } : {})
      }
    }
  }
}

export const flushMessagesForStash = (
  messages: ReadonlyArray<AppMessage>
): ReadonlyArray<AppMessage> => {
  if (messages.length === 0) return messages
  const lastIdx = messages.length - 1
  const last = messages[lastIdx]
  if (!last || last.role !== "assistant") return messages
  scanByMessageId.delete(last.id)
  if (last.text === last.rawText) return messages
  const next = [...messages]
  next[lastIdx] = { ...last, text: last.rawText }
  return next
}

export const stashForegroundIfBusy = (
  model: AppModel
): Readonly<Record<string, AppThreadSnapshot>> => {
  const preserveOfflineThread = model.authState === "local_only" && model.messages.length > 0
  if (
    model.conversationId.length === 0 ||
    (!model.submitting && !model.streaming && !preserveOfflineThread)
  ) {
    return model.backgroundThreads
  }
  return {
    ...model.backgroundThreads,
    [model.conversationId]: {
      conversationId: model.conversationId,
      activeTurnId: model.activeTurnId,
      submitting: model.submitting,
      streaming: model.streaming,
      cwd: model.cwd,
      lastSyncedSeq: model.lastSyncedSeq,
      messages: flushMessagesForStash(model.messages)
    }
  }
}

export const omitBackgroundThread = (
  threads: Readonly<Record<string, AppThreadSnapshot>>,
  conversationId: string
): Readonly<Record<string, AppThreadSnapshot>> => {
  if (!(conversationId in threads)) return threads
  const next: Record<string, AppThreadSnapshot> = {}
  for (const [key, val] of Object.entries(threads)) {
    if (key !== conversationId) next[key] = val
  }
  return next
}

export type AppTurnWorkerEvent = Extract<
  AppWorkerEvent,
  {
    readonly kind:
      | "turn_started"
      | "turn_status"
      | "thought"
      | "ask"
      | "command"
      | "view"
      | "reply"
      | "subagent_spawned"
      | "ended"
  }
>

export const applyBackgroundWorkerEvent = (
  model: AppModel,
  targetConvId: string,
  event: AppTurnWorkerEvent,
  at: number
): WorkerUpdateResult => {
  let bg = model.backgroundThreads[targetConvId]
  if (event.kind === "turn_started") {
    if (bg?.streaming) return { model, commands: [] }
    const assistantSeq = model.nextSeq + 1
    const turnId = generateAppUuid()
    const baseMessages = bg ? bg.messages : []
    const nextBg: AppThreadSnapshot = {
      conversationId: targetConvId,
      activeTurnId: turnId,
      submitting: false,
      streaming: true,
      cwd: bg?.cwd ?? model.cwd,
      lastSyncedSeq: bg?.lastSyncedSeq ?? 0,
      messages: [
        ...baseMessages,
        {
          id: `msg-${assistantSeq}`,
          role: "assistant",
          text: "",
          rawText: "",
          activity: [],
          errorText: "",
          startedAtMs: at > 0 ? at : Date.now(),
          durationMs: null,
          streaming: true,
          fadeActive: false
        }
      ]
    }
    return {
      model: {
        ...model,
        nextSeq: assistantSeq,
        backgroundThreads: {
          ...model.backgroundThreads,
          [targetConvId]: nextBg
        }
      },
      commands: []
    }
  }
  if (!bg || bg.messages.length === 0) return { model, commands: [] }
  const lastIdx = bg.messages.length - 1
  const last = bg.messages[lastIdx]
  if (!last || last.role !== "assistant") {
    if (event.kind !== "ended") return { model, commands: [] }
    const appendedProv = sanitizeCapabilityProvenanceList(event.capabilityProvenance)
    if (event.text.trim().length === 0 && appendedProv === undefined) {
      return { model, commands: [] }
    }
    const appendedSeq = model.nextSeq + 1
    const isErrAppend =
      event.ending === "error" ||
      event.ending === "failed" ||
      event.ending === "usage_limit" ||
      event.ending === "auth_required"
    const resolvedModelAppend = event.stats?.model || model.selectedModel
    const appendedMsg: AppMessage = {
      id: `msg-${appendedSeq}`,
      role: "assistant",
      text: isErrAppend ? "" : event.text,
      rawText: isErrAppend ? "" : event.text,
      activity: [],
      errorText: isErrAppend ? event.text.trim() : "",
      startedAtMs: at > 0 ? at : Date.now(),
      durationMs: null,
      ...(resolvedModelAppend ? { model: resolvedModelAppend } : {}),
      ...(event.stats !== undefined
        ? { stats: { ...event.stats, model: resolvedModelAppend } }
        : {}),
      ...(appendedProv !== undefined ? { capabilityProvenance: appendedProv } : {}),
      ...(event.ending === "interrupted" || event.ending === "stopped" ? { stopped: true } : {}),
      streaming: false,
      fadeActive: false
    }
    return {
      model: {
        ...model,
        nextSeq: appendedSeq,
        backgroundThreads: {
          ...model.backgroundThreads,
          [targetConvId]: {
            ...bg,
            activeTurnId: "",
            submitting: false,
            streaming: false,
            messages: [...bg.messages, appendedMsg]
          }
        }
      },
      commands: []
    }
  }

  let nextSeq = model.nextSeq
  const activity = [...last.activity]
  let replyText = last.text
  let replyRawText = last.rawText
  let errorText = last.errorText
  const startedAtMs = last.startedAtMs > 0 ? last.startedAtMs : at
  let firstTokenAtMs = last.firstTokenAtMs
  let durationMs = last.durationMs
  let messageModel = last.model
  let messageStats = last.stats
  let statusPhase = last.statusPhase
  let statusDetail = last.statusDetail
  let streaming = last.streaming
  let submitting = bg.submitting
  let activeTurnId = bg.activeTurnId
  const commands: Array<AppStreamCommand> = []

  const promoteInterimReply = () => {
    const trimmed = replyRawText.trim()
    if (trimmed.length > 0) {
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "said",
        text: trimmed,
        running: false
      })
    }
    replyText = ""
    replyRawText = ""
  }

  switch (event.kind) {
    case "turn_status": {
      statusPhase = event.phase
      statusDetail = event.detail
      break
    }
    case "thought": {
      if (event.text.length === 0) return { model, commands: [] }
      statusPhase = undefined
      statusDetail = undefined
      if (firstTokenAtMs === undefined && at > 0) firstTokenAtMs = at
      if (model.authState === "signed_in") {
        queueAppStreamDelta(bg.conversationId, bg.activeTurnId, "thinking_delta", event.text)
      }
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      const tail = activity[activity.length - 1]
      if (tail && tail.kind === "thought" && tail.running === true) {
        activity[activity.length - 1] = {
          ...tail,
          text: `${tail.text ?? ""}${event.text}`
        }
      } else {
        nextSeq += 1
        activity.push({
          id: `act-${nextSeq}`,
          kind: "thought",
          text: event.text,
          running: true,
          ...(at > 0 ? { startedAtMs: at } : {})
        })
      }
      break
    }
    case "ask": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "command",
        command: event.command || "command",
        output: "",
        running: true,
        ...(at > 0 ? { startedAtMs: at } : {})
      })
      break
    }
    case "command": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      let matched = -1
      for (let i = activity.length - 1; i >= 0; i -= 1) {
        const item = activity[i]
        if (item && item.kind === "command" && item.running === true) {
          if (item.command === event.command || matched === -1) {
            matched = i
            if (item.command === event.command) break
          }
        }
      }
      if (matched !== -1) {
        const cur = activity[matched]!
        const itemDuration = durationBetween(cur.startedAtMs, at)
        activity[matched] = {
          ...cur,
          command: event.command || cur.command || "command",
          exit: event.exit,
          timedOut: event.timedOut,
          output: event.output,
          running: false,
          ...(itemDuration !== undefined ? { durationMs: itemDuration } : {})
        }
      } else {
        nextSeq += 1
        activity.push({
          id: `act-${nextSeq}`,
          kind: "command",
          command: event.command || "command",
          exit: event.exit,
          timedOut: event.timedOut,
          output: event.output,
          running: false
        })
      }
      break
    }
    case "view": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "view",
        path: event.path,
        found: event.found,
        running: false
      })
      break
    }
    case "subagent_spawned": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      const ticketItemId = `act-sub-t${event.ticket}`
      const isRealSession = event.id.startsWith("ses_")
      const isRunning = event.status === "running"
      let existingIdx = activity.findIndex(
        (it) =>
          it.kind === "subagent" &&
          (it.id === ticketItemId || (isRealSession && it.subagentId === event.id))
      )
      const nextItem: ActivityItem = {
        id: existingIdx >= 0 ? activity[existingIdx]!.id : ticketItemId,
        kind: "subagent",
        ...(isRealSession ? { subagentId: event.id } : {}),
        agent: event.agent,
        description: event.description,
        directory: event.directory,
        status: event.status,
        running: isRunning,
        ...(event.output.length > 0 ? { output: event.output } : {}),
        ...(at > 0
          ? {
              startedAtMs:
                existingIdx >= 0 && activity[existingIdx]!.startedAtMs
                  ? activity[existingIdx]!.startedAtMs
                  : at
            }
          : {})
      }
      if (existingIdx >= 0) {
        activity[existingIdx] = { ...activity[existingIdx]!, ...nextItem }
      } else {
        activity.push(nextItem)
      }
      break
    }
    case "reply": {
      if (event.text.length === 0) return { model, commands: [] }
      statusPhase = undefined
      statusDetail = undefined
      if (firstTokenAtMs === undefined && at > 0) firstTokenAtMs = at
      if (model.authState === "signed_in") {
        queueAppStreamDelta(bg.conversationId, bg.activeTurnId, "text_delta", event.text)
      }
      closeRunningThoughts(activity, at)
      replyRawText += event.text
      replyText = replyRawText
      break
    }
    case "ended": {
      clearAppStreamDeltaBuffer(bg.conversationId)
      closeRunningThoughts(activity, at)
      replyText = replyRawText
      streaming = false
      submitting = false
      const interrupted = event.ending === "interrupted" || event.ending === "stopped"
      for (let i = 0; i < activity.length; i += 1) {
        const item = activity[i]
        if (item && item.running === true && item.kind !== "subagent") {
          const itemDuration = durationBetween(item.startedAtMs, at)
          activity[i] = {
            ...item,
            running: false,
            ...(interrupted ? { interrupted: true } : {}),
            ...(itemDuration !== undefined ? { durationMs: itemDuration } : {})
          }
        }
      }
      const turnDuration = durationBetween(startedAtMs, at)
      if (turnDuration !== undefined) {
        durationMs = turnDuration
      }
      const fallbackTtftMs =
        firstTokenAtMs !== undefined && startedAtMs > 0 && firstTokenAtMs >= startedAtMs
          ? Math.round(firstTokenAtMs - startedAtMs)
          : 0
      const resolvedModel = event.stats?.model || messageModel || model.selectedModel
      messageModel = resolvedModel
      if (event.stats !== undefined) {
        messageStats = {
          ...event.stats,
          model: resolvedModel,
          ttftMs: event.stats.ttftMs > 0 ? event.stats.ttftMs : fallbackTtftMs
        }
      } else if (fallbackTtftMs > 0) {
        messageStats = {
          model: resolvedModel,
          ttftMs: fallbackTtftMs,
          decodeMs: Math.max(1, turnDuration ?? 1),
          outputTokens: 0,
          tokPerSec: 0
        }
      }
      writeCachedAppMsgStats(bg.conversationId, replyText, messageStats)
      const isErr =
        event.ending === "error" ||
        event.ending === "failed" ||
        event.ending === "usage_limit" ||
        event.ending === "auth_required"
      const endedNote = event.text.trim()
      if (isErr && endedNote.length > 0) {
        errorText = endedNote
      } else if (interrupted && endedNote.length > 0 && replyText.trim().length === 0) {
        errorText = endedNote
      }
      const isQuietAckBg =
        event.ending === "acknowledged" &&
        replyText.trim().length === 0 &&
        errorText.trim().length === 0 &&
        !activity.some((item) => item.kind !== "thought")
      if (isQuietAckBg) {
        activeTurnId = ""
        return {
          model: {
            ...model,
            nextSeq,
            backgroundThreads: {
              ...model.backgroundThreads,
              [targetConvId]: {
                ...bg,
                activeTurnId: "",
                submitting: false,
                streaming: false,
                messages: bg.messages.slice(0, lastIdx)
              }
            }
          },
          commands
        }
      }
      if (
        model.authState === "signed_in" &&
        bg.conversationId.length > 0 &&
        bg.activeTurnId.length > 0
      ) {
        commands.push(
          SaveAppAssistantTurn.make({
            conversationId: bg.conversationId,
            turnId: bg.activeTurnId,
            text: replyText,
            activity,
            errorText,
            ending: event.ending,
            cwd: bg.cwd,
            model: model.selectedModel
          })
        )
      }
      notifyVoiceDispatchedOutcome(bg.conversationId, {
        ending: event.ending,
        replyText,
        errorText
      })
      activeTurnId = ""
      statusPhase = undefined
      statusDetail = undefined
      break
    }
  }

  const sanitizedBgProvenance =
    event.kind === "ended"
      ? sanitizeCapabilityProvenanceList(event.capabilityProvenance)
      : undefined
  const nextMessages = [...bg.messages]
  const { statusPhase: _prevBgPhase, statusDetail: _prevBgDetail, ...lastBgBase } = last
  nextMessages[lastIdx] = {
    ...lastBgBase,
    text: replyText,
    rawText: replyRawText,
    activity,
    errorText,
    startedAtMs,
    ...(firstTokenAtMs !== undefined ? { firstTokenAtMs } : {}),
    durationMs,
    ...(messageModel !== undefined ? { model: messageModel } : {}),
    ...(messageStats !== undefined ? { stats: messageStats } : {}),
    ...(sanitizedBgProvenance !== undefined ? { capabilityProvenance: sanitizedBgProvenance } : {}),
    ...(statusPhase !== undefined ? { statusPhase } : {}),
    ...(statusDetail !== undefined ? { statusDetail } : {}),
    ...(event.kind === "ended" && (event.ending === "interrupted" || event.ending === "stopped")
      ? { stopped: true }
      : {}),
    streaming,
    fadeActive: false
  }

  const nextConversations =
    event.kind === "ended" && bg.conversationId.length > 0
      ? (() => {
          const existing = model.conversations.find((c) => c.id === bg.conversationId)
          if (!existing) return model.conversations
          return upsertConversationChronological(model.conversations, {
            ...existing,
            updatedMs: at > 0 ? at : Date.now()
          })
        })()
      : model.conversations

  return {
    model: {
      ...model,
      conversations: nextConversations,
      nextSeq,
      backgroundThreads: {
        ...model.backgroundThreads,
        [targetConvId]: {
          ...bg,
          activeTurnId,
          submitting,
          streaming,
          messages: nextMessages
        }
      }
    },
    commands
  }
}
