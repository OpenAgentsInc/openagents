import { Schema } from "effect"
import { ActivityItem, ImageAttachment } from "@openagentsinc/shared/wire.ts"
import {
  type AppUpdateApplyMode,
  type AppUpdateChannel,
  AppUpdateState,
  type AppUpdateStatus
} from "@openagentsinc/shared/app-update.ts"
import { STARTER_MAX_CLAIMS } from "@openagentsinc/shared/credits.ts"
import { isUiColorThemeId } from "@openagentsinc/ui/tokens"
import { UiColorThemeId } from "@openagentsinc/ui/contracts"
import {
  BareTeamsProjectsState,
  BareWorkspaceView
} from "../components/BareTeamsProjects.ts"
import { BareEnvironmentsState } from "../components/BareEnvironments.ts"
import { BareVoiceState } from "../components/BareVoiceScreen.ts"

export const asString = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)
export const asNumber = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback
export const asBool = (v: unknown, fallback = false): boolean => (typeof v === "boolean" ? v : fallback)

export const BareAuthState = Schema.Literals(["checking", "signed_out", "signed_in", "local_only"])
export type BareAuthState = typeof BareAuthState.Type

export const isBareInteractiveAuth = (state: BareAuthState): boolean =>
  state === "signed_in" || state === "local_only"

export const BareOAuthProvider = Schema.Literals(["GoogleOAuth", "AppleOAuth"])
export type BareOAuthProvider = typeof BareOAuthProvider.Type

export const BareSubagentStatus = Schema.Literals(["running", "completed", "failed", "stopped"])
export type BareSubagentStatus = typeof BareSubagentStatus.Type

export const BareSubagentState = Schema.Struct({
  id: Schema.String,
  parentSessionId: Schema.String,
  agent: Schema.String,
  title: Schema.String,
  description: Schema.String,
  prompt: Schema.String,
  directory: Schema.String,
  status: BareSubagentStatus,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.NullOr(Schema.Number),
  toolCount: Schema.Number,
  currentAction: Schema.String,
  waitingPermission: Schema.Boolean,
  reply: Schema.String,
  errorText: Schema.String,
  runtime: Schema.optional(Schema.String),
  costUsd: Schema.optional(Schema.Number),
  turns: Schema.optional(Schema.Number),
  worktreePath: Schema.optional(Schema.String),
  activity: Schema.Array(ActivityItem)
})
export type BareSubagentState = typeof BareSubagentState.Type

export const BareSubagentSnapshot = Schema.Struct({
  id: Schema.String,
  parentSessionId: Schema.String,
  agent: Schema.String,
  title: Schema.String,
  description: Schema.String,
  prompt: Schema.String,
  directory: Schema.String,
  status: BareSubagentStatus,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.NullOr(Schema.Number),
  toolCount: Schema.Number,
  currentAction: Schema.String,
  waitingPermission: Schema.Boolean,
  reply: Schema.String,
  errorText: Schema.String,
  runtime: Schema.optional(Schema.String),
  costUsd: Schema.optional(Schema.Number),
  turns: Schema.optional(Schema.Number),
  worktreePath: Schema.optional(Schema.String)
})
export type BareSubagentSnapshot = typeof BareSubagentSnapshot.Type

export const BareSubagentActivityDelta = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("thought"), text: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("ask"),
    id: Schema.String,
    command: Schema.String,
    filePath: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal("command"),
    id: Schema.String,
    command: Schema.String,
    exit: Schema.Number,
    timedOut: Schema.Boolean,
    output: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal("view"),
    id: Schema.String,
    path: Schema.String,
    found: Schema.Boolean
  }),
  Schema.Struct({ kind: Schema.Literal("reply"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("moved"), directory: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("status"),
    status: BareSubagentStatus,
    errorText: Schema.optional(Schema.String)
  })
])
export type BareSubagentActivityDelta = typeof BareSubagentActivityDelta.Type

export const parseBareSubagentStatus = (raw: unknown): BareSubagentStatus => {
  if (raw === "completed" || raw === "failed" || raw === "stopped") return raw
  if (raw === "error") return "failed"
  if (raw === "cancelled" || raw === "interrupted") return "stopped"
  return "running"
}

export const parseBareActivityItem = (raw: unknown, fallbackId: string): ActivityItem | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const kind = r["kind"]
  if (
    kind !== "thought" &&
    kind !== "said" &&
    kind !== "command" &&
    kind !== "view" &&
    kind !== "subagent"
  ) {
    return null
  }
  const id = asString(r["id"], fallbackId) || fallbackId
  return {
    id,
    kind,
    ...(typeof r["text"] === "string" ? { text: r["text"] } : {}),
    ...(typeof r["command"] === "string" ? { command: r["command"] } : {}),
    ...(typeof r["path"] === "string" ? { path: r["path"] } : {}),
    ...(typeof r["found"] === "boolean" ? { found: r["found"] } : {}),
    ...(typeof r["exit"] === "number" || r["exit"] === null ? { exit: r["exit"] as number | null } : {}),
    ...(typeof r["timedOut"] === "boolean" ? { timedOut: r["timedOut"] } : {}),
    ...(typeof r["output"] === "string" ? { output: r["output"] } : {}),
    ...(typeof r["running"] === "boolean" ? { running: r["running"] } : {}),
    ...(typeof r["interrupted"] === "boolean" ? { interrupted: r["interrupted"] } : {}),
    ...(typeof r["startedAtMs"] === "number" ? { startedAtMs: r["startedAtMs"] } : {}),
    ...(typeof r["durationMs"] === "number" ? { durationMs: r["durationMs"] } : {}),
    ...(typeof r["subagentId"] === "string" ? { subagentId: r["subagentId"] } : {}),
    ...(typeof r["agent"] === "string" ? { agent: r["agent"] } : {}),
    ...(typeof r["description"] === "string" ? { description: r["description"] } : {}),
    ...(typeof r["directory"] === "string" ? { directory: r["directory"] } : {}),
    ...(typeof r["status"] === "string" ? { status: r["status"] } : {}),
    ...(typeof r["toolCount"] === "number" ? { toolCount: r["toolCount"] } : {}),
    ...(typeof r["currentAction"] === "string" ? { currentAction: r["currentAction"] } : {}),
    ...(typeof r["waitingPermission"] === "boolean"
      ? { waitingPermission: r["waitingPermission"] }
      : {})
  }
}

export const parseBareSubagentSnapshot = (raw: unknown): BareSubagentSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = asString(r["id"]).trim()
  if (id.length === 0) return null
  const endedRaw = r["endedAtMs"]
  const endedAtMs =
    typeof endedRaw === "number" && Number.isFinite(endedRaw) && endedRaw > 0 ? endedRaw : null
  const title = asString(r["title"]).trim()
  const description = asString(r["description"]).trim() || title || "Subagent"
  return {
    id,
    parentSessionId: asString(r["parentSessionId"]).trim(),
    agent: asString(r["agent"], "general").trim() || "general",
    title: title || description,
    description,
    prompt: asString(r["prompt"]),
    directory: asString(r["directory"]),
    status: parseBareSubagentStatus(r["status"]),
    startedAtMs: asNumber(r["startedAtMs"], 0),
    endedAtMs,
    toolCount: Math.max(0, Math.trunc(asNumber(r["toolCount"], 0))),
    currentAction: asString(r["currentAction"]),
    waitingPermission: asBool(r["waitingPermission"]),
    reply: asString(r["reply"]),
    errorText: asString(r["errorText"]),
    ...(typeof r["runtime"] === "string" && r["runtime"].trim().length > 0
      ? { runtime: r["runtime"].trim() }
      : {}),
    ...(typeof r["costUsd"] === "number" && Number.isFinite(r["costUsd"])
      ? { costUsd: r["costUsd"] }
      : {}),
    ...(typeof r["turns"] === "number" && Number.isFinite(r["turns"])
      ? { turns: Math.max(0, Math.trunc(r["turns"])) }
      : {}),
    ...(typeof r["worktreePath"] === "string" && r["worktreePath"].trim().length > 0
      ? { worktreePath: r["worktreePath"].trim() }
      : {})
  }
}

export const parseBareSubagentDetail = (raw: unknown): BareSubagentState | null => {
  const snap = parseBareSubagentSnapshot(raw)
  if (!snap) return null
  const r = raw as Record<string, unknown>
  const rawActivity = Array.isArray(r["activity"]) ? r["activity"] : []
  const activity: Array<ActivityItem> = []
  for (let i = 0; i < rawActivity.length; i += 1) {
    const parsed = parseBareActivityItem(rawActivity[i], `${snap.id}-act-${i + 1}`)
    if (parsed) activity.push(parsed)
  }
  return { ...snap, activity }
}

export const BareBackgroundJobKind = Schema.Literals(["shell", "image", "video", "codemode"])
export type BareBackgroundJobKind = typeof BareBackgroundJobKind.Type

export const BareBackgroundJobStatus = Schema.Literals(["running", "completed", "failed", "stopped"])
export type BareBackgroundJobStatus = typeof BareBackgroundJobStatus.Type

export const BareBackgroundJobSnapshot = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  conversationId: Schema.String,
  kind: BareBackgroundJobKind,
  status: BareBackgroundJobStatus,
  title: Schema.String,
  command: Schema.String,
  shellId: Schema.String,
  cwd: Schema.String,
  outputPath: Schema.String,
  pid: Schema.NullOr(Schema.Number),
  exitCode: Schema.NullOr(Schema.Number),
  signal: Schema.String,
  path: Schema.String,
  model: Schema.String,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.NullOr(Schema.Number),
  outputPreview: Schema.String
})
export type BareBackgroundJobSnapshot = typeof BareBackgroundJobSnapshot.Type

export const BareBackgroundJobState = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  conversationId: Schema.String,
  kind: BareBackgroundJobKind,
  status: BareBackgroundJobStatus,
  title: Schema.String,
  command: Schema.String,
  shellId: Schema.String,
  cwd: Schema.String,
  outputPath: Schema.String,
  pid: Schema.NullOr(Schema.Number),
  exitCode: Schema.NullOr(Schema.Number),
  signal: Schema.String,
  path: Schema.String,
  model: Schema.String,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.NullOr(Schema.Number),
  outputPreview: Schema.String,
  output: Schema.String,
  outputBytes: Schema.Number,
  outputTruncated: Schema.Boolean,
  detailLoaded: Schema.Boolean
})
export type BareBackgroundJobState = typeof BareBackgroundJobState.Type

export const parseBareBackgroundJobKind = (raw: unknown): BareBackgroundJobKind => {
  if (raw === "image" || raw === "video" || raw === "codemode") return raw
  return "shell"
}

export const parseBareBackgroundJobStatus = (raw: unknown): BareBackgroundJobStatus => {
  if (raw === "completed" || raw === "failed" || raw === "stopped") return raw
  if (raw === "error") return "failed"
  if (raw === "cancelled" || raw === "interrupted" || raw === "killed") return "stopped"
  return "running"
}

export const parseBareBackgroundJobSnapshot = (raw: unknown): BareBackgroundJobSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = asString(r["id"]).trim()
  if (id.length === 0) return null
  const kind = parseBareBackgroundJobKind(r["kind"])
  const pidRaw = r["pid"]
  const pid = typeof pidRaw === "number" && Number.isFinite(pidRaw) ? Math.trunc(pidRaw) : null
  const exitRaw = r["exitCode"]
  const exitCode =
    typeof exitRaw === "number" && Number.isFinite(exitRaw) ? Math.trunc(exitRaw) : null
  const endedRaw = r["endedAtMs"]
  const endedAtMs =
    typeof endedRaw === "number" && Number.isFinite(endedRaw) && endedRaw > 0 ? endedRaw : null
  const command = asString(r["command"])
  const path = asString(r["path"])
  const title =
    asString(r["title"]).trim() ||
    command.trim() ||
    path.trim() ||
    (kind === "shell"
      ? "Background shell"
      : kind === "image"
        ? "Image generation"
        : kind === "video"
          ? "Video generation"
          : "Code task")
  return {
    id,
    sessionId: asString(r["sessionId"]).trim(),
    conversationId: asString(r["conversationId"]).trim(),
    kind,
    status: parseBareBackgroundJobStatus(r["status"]),
    title,
    command,
    shellId: asString(r["shellId"]).trim(),
    cwd: asString(r["cwd"]),
    outputPath: asString(r["outputPath"]),
    pid,
    exitCode,
    signal: asString(r["signal"]),
    path,
    model: asString(r["model"]),
    startedAtMs: asNumber(r["startedAtMs"], 0),
    endedAtMs,
    outputPreview: asString(r["outputPreview"])
  }
}

export const parseBareBackgroundJobDetail = (raw: unknown): BareBackgroundJobState | null => {
  const snap = parseBareBackgroundJobSnapshot(raw)
  if (!snap) return null
  const r = raw as Record<string, unknown>
  return {
    ...snap,
    output: asString(r["output"]),
    outputBytes: Math.max(0, Math.trunc(asNumber(r["outputBytes"], 0))),
    outputTruncated: asBool(r["outputTruncated"]),
    detailLoaded: true
  }
}

export const BareAutonomousWakeup = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  activity: Schema.Array(ActivityItem),
  errorText: Schema.String,
  ending: Schema.String,
  acknowledgedQuietly: Schema.optional(Schema.Boolean),
  createdMs: Schema.Number,
  durationMs: Schema.NullOr(Schema.Number)
})
export type BareAutonomousWakeup = typeof BareAutonomousWakeup.Type

export const parseBareAutonomousWakeup = (raw: unknown): BareAutonomousWakeup | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = asString(r["id"]).trim()
  if (id.length === 0) return null
  const rawActivity = Array.isArray(r["activity"]) ? r["activity"] : []
  const activity: Array<ActivityItem> = []
  for (let i = 0; i < rawActivity.length; i += 1) {
    const parsed = parseBareActivityItem(rawActivity[i], `wakeup-${id}-act-${i + 1}`)
    if (parsed) activity.push(parsed)
  }
  const durRaw = r["durationMs"]
  const durationMs =
    typeof durRaw === "number" && Number.isFinite(durRaw) && durRaw >= 0 ? durRaw : null
  const ending = asString(r["ending"], "finished")
  const acknowledgedQuietly = r["acknowledgedQuietly"] === true || ending === "acknowledged"
  return {
    id,
    text: asString(r["text"]),
    activity,
    errorText: asString(r["errorText"]),
    ending,
    ...(acknowledgedQuietly ? { acknowledgedQuietly: true } : {}),
    createdMs: asNumber(r["createdMs"], 0),
    durationMs
  }
}

export const parseBareSubagentDelta = (raw: unknown): BareSubagentActivityDelta | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  switch (r["kind"]) {
    case "thought":
      return { kind: "thought", text: asString(r["text"]) }
    case "ask":
      return {
        kind: "ask",
        id: asString(r["id"]),
        command: asString(r["command"]),
        filePath: asString(r["filePath"])
      }
    case "command":
      return {
        kind: "command",
        id: asString(r["id"]),
        command: asString(r["command"]),
        exit: asNumber(r["exit"]),
        timedOut: asBool(r["timed_out"] ?? r["timedOut"]),
        output: asString(r["output"])
      }
    case "view":
      return {
        kind: "view",
        id: asString(r["id"]),
        path: asString(r["path"]),
        found: asBool(r["found"])
      }
    case "reply":
      return { kind: "reply", text: asString(r["text"]) }
    case "moved":
      return { kind: "moved", directory: asString(r["directory"]) }
    case "status": {
      const err = asString(r["errorText"])
      return {
        kind: "status",
        status: parseBareSubagentStatus(r["status"]),
        ...(err.length > 0 ? { errorText: err } : {})
      }
    }
    default:
      return null
  }
}

export const BareTurnStats = Schema.Struct({
  model: Schema.String,
  ttftMs: Schema.Number,
  decodeMs: Schema.Number,
  outputTokens: Schema.Number,
  reasoningTokens: Schema.optional(Schema.Number),
  promptTokens: Schema.optional(Schema.Number),
  cachedTokens: Schema.optional(Schema.Number),
  tokPerSec: Schema.Number,
  dsparkActive: Schema.optional(Schema.Boolean),
  avgAccept: Schema.optional(Schema.Number)
})
export type BareTurnStats = typeof BareTurnStats.Type

export const parseBareTurnStats = (raw: unknown): BareTurnStats | undefined => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const ttftMs = Math.max(0, Math.round(asNumber(obj["ttftMs"], 0)))
  const decodeMs = Math.max(0, Math.round(asNumber(obj["decodeMs"], 0)))
  const outputTokens = Math.max(0, Math.round(asNumber(obj["outputTokens"], 0)))
  const tokPerSecRaw = asNumber(obj["tokPerSec"], 0)
  const tokPerSec =
    tokPerSecRaw > 0
      ? Math.round(tokPerSecRaw * 10) / 10
      : decodeMs > 0 && outputTokens > 0
        ? Math.round((outputTokens / (decodeMs / 1000)) * 10) / 10
        : 0
  if (ttftMs <= 0 && tokPerSec <= 0 && outputTokens <= 0) return undefined
  const reasoningTokens = Math.max(0, Math.round(asNumber(obj["reasoningTokens"], 0)))
  const promptTokens = Math.max(0, Math.round(asNumber(obj["promptTokens"], 0)))
  const cachedTokens = Math.max(0, Math.round(asNumber(obj["cachedTokens"], 0)))
  const avgAcceptRaw = asNumber(obj["avgAccept"], -1)
  return {
    model: asString(obj["model"]),
    ttftMs,
    decodeMs,
    outputTokens,
    tokPerSec,
    ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
    ...(promptTokens > 0 ? { promptTokens } : {}),
    ...(cachedTokens > 0 ? { cachedTokens } : {}),
    ...(obj["dsparkActive"] === true ? { dsparkActive: true } : {}),
    ...(avgAcceptRaw >= 0 ? { avgAccept: Math.round(avgAcceptRaw * 100) / 100 } : {})
  }
}

export const BareWorkerEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("auth"),
    state: BareAuthState,
    accountId: Schema.String,
    email: Schema.String,
    label: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal("turn_started"),
    sessionId: Schema.String,
    autonomous: Schema.Boolean,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("thought"),
    text: Schema.String,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("ask"),
    command: Schema.String,
    ticket: Schema.Number,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("command"),
    command: Schema.String,
    exit: Schema.Number,
    timedOut: Schema.Boolean,
    output: Schema.String,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("view"),
    path: Schema.String,
    found: Schema.Boolean,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("reply"),
    text: Schema.String,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("ended"),
    ending: Schema.String,
    text: Schema.String,
    stats: Schema.optional(BareTurnStats),
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("fire_loop_halted"),
    sessionId: Schema.String,
    triggerKind: Schema.String,
    reason: Schema.String,
    summary: Schema.String,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("subagent_spawned"),
    ticket: Schema.Number,
    id: Schema.String,
    parentSessionId: Schema.String,
    agent: Schema.String,
    description: Schema.String,
    prompt: Schema.String,
    directory: Schema.String,
    status: BareSubagentStatus,
    output: Schema.String,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("subagent_update"),
    subagent: BareSubagentSnapshot
  }),
  Schema.Struct({
    kind: Schema.Literal("subagent_activity"),
    subagentId: Schema.String,
    delta: BareSubagentActivityDelta
  }),
  Schema.Struct({
    kind: Schema.Literal("subagents_sync"),
    parentSessionId: Schema.String,
    subagents: Schema.Array(BareSubagentState)
  }),
  Schema.Struct({
    kind: Schema.Literal("job_update"),
    job: BareBackgroundJobSnapshot
  }),
  Schema.Struct({
    kind: Schema.Literal("jobs_sync"),
    parentSessionId: Schema.String,
    jobs: Schema.Array(BareBackgroundJobSnapshot)
  }),
  Schema.Struct({
    kind: Schema.Literal("session_wakeups_sync"),
    conversationId: Schema.String,
    sessionId: Schema.String,
    wakeups: Schema.Array(BareAutonomousWakeup),
    notify: Schema.Boolean
  }),
  Schema.Struct({
    kind: Schema.Literal("cwd"),
    cwd: Schema.String,
    recentCwds: Schema.Array(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("update"),
    state: AppUpdateState
  }),
  Schema.Struct({
    kind: Schema.Literal("appVersion"),
    version: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal("colorTheme"),
    colorTheme: UiColorThemeId
  }),
  Schema.Struct({
    kind: Schema.Literal("creditsRefresh"),
    autoClaim: Schema.Boolean
  })
])
export type BareWorkerEvent = typeof BareWorkerEvent.Type

export const parseBareWorkerEvent = (raw: unknown): BareWorkerEvent | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const convId = asString(obj["conversationId"]).trim()
  const convField = convId.length > 0 ? { conversationId: convId } : {}
  switch (obj["kind"]) {
    case "auth": {
      const rawState = asString(obj["state"], "signed_out")
      const state: BareAuthState =
        rawState === "signed_in" || rawState === "checking" || rawState === "local_only"
          ? rawState
          : "signed_out"
      return {
        kind: "auth",
        state,
        accountId: asString(obj["accountId"]),
        email: asString(obj["email"]),
        label: asString(obj["label"])
      }
    }
    case "turn_started":
      return {
        kind: "turn_started",
        sessionId: asString(obj["sessionId"]),
        autonomous: asBool(obj["autonomous"]),
        ...convField
      }
    case "thought":
      return { kind: "thought", text: asString(obj["text"]), ...convField }
    case "ask":
      return { kind: "ask", command: asString(obj["command"]), ticket: asNumber(obj["ticket"]), ...convField }
    case "command":
      return {
        kind: "command",
        command: asString(obj["command"]),
        exit: asNumber(obj["exit"]),
        timedOut: asBool(obj["timed_out"] ?? obj["timedOut"]),
        output: asString(obj["output"]),
        ...convField
      }
    case "view":
      return {
        kind: "view",
        path: asString(obj["path"]),
        found: asBool(obj["found"]),
        ...convField
      }
    case "reply":
      return { kind: "reply", text: asString(obj["text"]), ...convField }
    case "ended": {
      const stats = parseBareTurnStats(obj["stats"])
      return {
        kind: "ended",
        ending: asString(obj["ending"], "finished"),
        text: asString(obj["text"]),
        ...(stats !== undefined ? { stats } : {}),
        ...convField
      }
    }
    case "fire_loop_halted":
      return {
        kind: "fire_loop_halted",
        sessionId: asString(obj["sessionId"]),
        triggerKind: asString(obj["triggerKind"]),
        reason: asString(obj["reason"]),
        summary: asString(obj["summary"]),
        ...convField
      }
    case "subagent_spawned":
      return {
        kind: "subagent_spawned",
        ticket: asNumber(obj["ticket"]),
        id: asString(obj["id"]),
        parentSessionId: asString(obj["parentSessionId"]),
        agent: asString(obj["agent"], "general"),
        description: asString(obj["description"], "Subagent"),
        prompt: asString(obj["prompt"]),
        directory: asString(obj["directory"]),
        status: parseBareSubagentStatus(obj["status"]),
        output: asString(obj["output"]),
        ...convField
      }
    case "subagent_update": {
      const subagent = parseBareSubagentSnapshot(obj["subagent"])
      if (!subagent) return null
      return { kind: "subagent_update", subagent }
    }
    case "subagent_activity": {
      const subagentId = asString(obj["subagentId"]).trim()
      const delta = parseBareSubagentDelta(obj["delta"])
      if (subagentId.length === 0 || !delta) return null
      return { kind: "subagent_activity", subagentId, delta }
    }
    case "subagents_sync": {
      const rawList = Array.isArray(obj["subagents"]) ? obj["subagents"] : []
      const subagents: Array<BareSubagentState> = []
      for (const item of rawList) {
        const parsed = parseBareSubagentDetail(item)
        if (parsed) subagents.push(parsed)
      }
      return {
        kind: "subagents_sync",
        parentSessionId: asString(obj["parentSessionId"]),
        subagents
      }
    }
    case "job_update": {
      const job = parseBareBackgroundJobSnapshot(obj["job"])
      if (!job) return null
      return { kind: "job_update", job }
    }
    case "jobs_sync": {
      const rawList = Array.isArray(obj["jobs"]) ? obj["jobs"] : []
      const jobs: Array<BareBackgroundJobSnapshot> = []
      for (const item of rawList) {
        const parsed = parseBareBackgroundJobSnapshot(item)
        if (parsed) jobs.push(parsed)
      }
      return {
        kind: "jobs_sync",
        parentSessionId: asString(obj["parentSessionId"]),
        jobs
      }
    }
    case "session_wakeups_sync": {
      const rawList = Array.isArray(obj["wakeups"]) ? obj["wakeups"] : []
      const wakeups: Array<BareAutonomousWakeup> = []
      for (const item of rawList) {
        const parsed = parseBareAutonomousWakeup(item)
        if (parsed) wakeups.push(parsed)
      }
      return {
        kind: "session_wakeups_sync",
        conversationId: asString(obj["conversationId"]),
        sessionId: asString(obj["sessionId"]),
        wakeups,
        notify: asBool(obj["notify"])
      }
    }
    case "cwd": {
      const rawRecent = Array.isArray(obj["recentCwds"]) ? obj["recentCwds"] : []
      const recentCwds = rawRecent.filter((item): item is string => typeof item === "string")
      return {
        kind: "cwd",
        cwd: asString(obj["cwd"]),
        recentCwds
      }
    }
    case "update": {
      const rawStatus = asString(obj["status"], "idle")
      const status: AppUpdateStatus =
        rawStatus === "checking" ||
        rawStatus === "up_to_date" ||
        rawStatus === "available" ||
        rawStatus === "updating" ||
        rawStatus === "ready" ||
        rawStatus === "error"
          ? rawStatus
          : "idle"
      const rawChannel = asString(obj["channel"], "dev")
      const channel: AppUpdateChannel = rawChannel === "production" ? "production" : "dev"
      const rawMode = asString(obj["autoApplyMode"], "none")
      const autoApplyMode: AppUpdateApplyMode =
        rawMode === "rebuild" ||
        rawMode === "download" ||
        rawMode === "reload" ||
        rawMode === "external_store"
          ? rawMode
          : "none"
      return {
        kind: "update",
        state: {
          status,
          channel,
          currentVersion: asString(obj["currentVersion"]),
          currentBuild: asNumber(obj["currentBuild"], 0),
          currentCommit: asString(obj["currentCommit"]),
          latestVersion: asString(obj["latestVersion"]),
          latestBuild: asNumber(obj["latestBuild"], 0),
          latestCommit: asString(obj["latestCommit"]),
          summary: asString(obj["summary"]),
          canAutoApply: asBool(obj["canAutoApply"]),
          autoApplyMode,
          detail: asString(obj["detail"])
        }
      }
    }
    case "appVersion": {
      const version = asString(obj["version"]).trim()
      if (version.length === 0) return null
      return {
        kind: "appVersion",
        version
      }
    }
    case "colorTheme": {
      const rawTheme = asString(obj["colorTheme"]).trim()
      if (!isUiColorThemeId(rawTheme)) return null
      return {
        kind: "colorTheme",
        colorTheme: rawTheme
      }
    }
    case "creditsRefresh":
      return {
        kind: "creditsRefresh",
        autoClaim: asBool(obj["autoClaim"])
      }
    default:
      return null
  }
}

export const BareMessage = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  rawText: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  activity: Schema.Array(ActivityItem),
  errorText: Schema.String,
  startedAtMs: Schema.Number,
  firstTokenAtMs: Schema.optional(Schema.Number),
  durationMs: Schema.NullOr(Schema.Number),
  model: Schema.optional(Schema.String),
  stats: Schema.optional(BareTurnStats),
  streaming: Schema.Boolean,
  fadeActive: Schema.Boolean
})
export type BareMessage = typeof BareMessage.Type

export const BareAuthRpcAck = Schema.Struct({
  ok: Schema.Boolean,
  cancelled: Schema.optional(Schema.Boolean),
  message: Schema.optional(Schema.String),
  accountId: Schema.optional(Schema.String),
  email: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String)
})
export type BareAuthRpcAck = typeof BareAuthRpcAck.Type

export const BareConversationItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  workspace: Schema.String,
  sourceDevice: Schema.String,
  updatedMs: Schema.Number
})
export type BareConversationItem = typeof BareConversationItem.Type

export const BareConvexHydrateResult = Schema.Struct({
  accountId: Schema.String,
  conversationId: Schema.String,
  lastEventSeq: Schema.optional(Schema.Number),
  conversations: Schema.optional(Schema.Array(BareConversationItem)),
  messages: Schema.Array(BareMessage)
})
export type BareConvexHydrateResult = typeof BareConvexHydrateResult.Type

export const BareConversationLoadResult = Schema.Struct({
  accountId: Schema.String,
  conversationId: Schema.String,
  gen: Schema.Number,
  ok: Schema.Boolean,
  lastEventSeq: Schema.optional(Schema.Number),
  messages: Schema.Array(BareMessage)
})
export type BareConversationLoadResult = typeof BareConversationLoadResult.Type

export const BareConversationSyncPayload = Schema.Struct({
  accountId: Schema.String,
  conversationId: Schema.String,
  lastEventSeq: Schema.Number,
  updatedMs: Schema.Number,
  messages: Schema.Array(BareMessage),
  remoteStreaming: Schema.Boolean
})
export type BareConversationSyncPayload = typeof BareConversationSyncPayload.Type

export const BareCreditsSnapshot = Schema.Struct({
  loaded: Schema.Boolean,
  balanceUsdMicros: Schema.Number,
  starterClaimed: Schema.Boolean,
  eligibleToClaim: Schema.Boolean,
  starterClaimsUsed: Schema.Number,
  starterClaimsCap: Schema.Number,
  starterClaimsRemaining: Schema.Number,
  starterCapReached: Schema.Boolean,
  githubConnected: Schema.Boolean,
  githubLogin: Schema.NullOr(Schema.String),
  githubAlreadyClaimedByOther: Schema.Boolean,
  githubAccountTooNew: Schema.Boolean,
  githubAccountAgeDays: Schema.NullOr(Schema.Number),
  nearestExpiryMs: Schema.NullOr(Schema.Number),
  expired: Schema.Boolean
})
export type BareCreditsSnapshot = typeof BareCreditsSnapshot.Type

export const BareLiveCreditsPayload = Schema.Struct({
  balanceUsdMicros: Schema.Number,
  starterClaimed: Schema.Boolean,
  starterClaimsUsed: Schema.Number,
  starterClaimsCap: Schema.Number,
  starterClaimsRemaining: Schema.Number,
  starterCapReached: Schema.Boolean,
  nearestExpiryMs: Schema.NullOr(Schema.Number),
  expired: Schema.Boolean,
  githubLogin: Schema.NullOr(Schema.String)
})

export const EMPTY_BARE_CREDITS: BareCreditsSnapshot = {
  loaded: false,
  balanceUsdMicros: 0,
  starterClaimed: false,
  eligibleToClaim: false,
  starterClaimsUsed: 0,
  starterClaimsCap: STARTER_MAX_CLAIMS,
  starterClaimsRemaining: STARTER_MAX_CLAIMS,
  starterCapReached: false,
  githubConnected: false,
  githubLogin: null,
  githubAlreadyClaimedByOther: false,
  githubAccountTooNew: false,
  githubAccountAgeDays: null,
  nearestExpiryMs: null,
  expired: false
}

export const parseBareCreditsPayload = (raw: unknown): BareCreditsSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (rec["ok"] === false && rec["status"] === undefined && rec["balanceUsdMicros"] === undefined) {
    return null
  }
  const source =
    typeof rec["status"] === "object" && rec["status"] !== null && !Array.isArray(rec["status"])
      ? (rec["status"] as Record<string, unknown>)
      : rec
  if (typeof source["balanceUsdMicros"] !== "number") return null
  const starterGrant =
    typeof source["starterGrant"] === "object" &&
    source["starterGrant"] !== null &&
    !Array.isArray(source["starterGrant"])
      ? (source["starterGrant"] as Record<string, unknown>)
      : null
  const starterClaimsCap =
    typeof source["starterClaimsCap"] === "number" &&
    Number.isFinite(source["starterClaimsCap"]) &&
    source["starterClaimsCap"] > 0
      ? Math.trunc(source["starterClaimsCap"])
      : STARTER_MAX_CLAIMS
  const starterClaimsUsed =
    typeof source["starterClaimsUsed"] === "number" && Number.isFinite(source["starterClaimsUsed"])
      ? Math.max(0, Math.trunc(source["starterClaimsUsed"]))
      : 0
  const starterClaimsRemaining =
    typeof source["starterClaimsRemaining"] === "number" &&
    Number.isFinite(source["starterClaimsRemaining"])
      ? Math.max(0, Math.trunc(source["starterClaimsRemaining"]))
      : Math.max(0, starterClaimsCap - starterClaimsUsed)
  const starterCapReached =
    source["starterCapReached"] === true || starterClaimsUsed >= starterClaimsCap
  return {
    loaded: true,
    balanceUsdMicros: Math.max(0, Math.trunc(source["balanceUsdMicros"])),
    starterClaimed: source["starterClaimed"] === true,
    eligibleToClaim: source["eligibleToClaim"] === true && !starterCapReached,
    starterClaimsUsed,
    starterClaimsCap,
    starterClaimsRemaining,
    starterCapReached,
    githubConnected: source["githubConnected"] === true,
    githubLogin:
      typeof source["githubLogin"] === "string" && source["githubLogin"].trim().length > 0
        ? source["githubLogin"].trim()
        : null,
    githubAlreadyClaimedByOther: source["githubAlreadyClaimedByOther"] === true,
    githubAccountTooNew: source["githubAccountTooNew"] === true,
    githubAccountAgeDays:
      typeof source["githubAccountAgeDays"] === "number" &&
      Number.isFinite(source["githubAccountAgeDays"])
        ? source["githubAccountAgeDays"]
        : null,
    nearestExpiryMs:
      typeof source["nearestExpiryMs"] === "number" && Number.isFinite(source["nearestExpiryMs"])
        ? source["nearestExpiryMs"]
        : null,
    expired: starterGrant?.["expired"] === true
  }
}

export const BareErgoEndpointStatus = Schema.Struct({
  url: Schema.String,
  configured: Schema.Boolean,
  reachable: Schema.Boolean,
  model: Schema.NullOr(Schema.String),
  backend: Schema.NullOr(Schema.String),
  gpus: Schema.NullOr(Schema.Number),
  specK: Schema.NullOr(Schema.Number),
  maxCtx: Schema.NullOr(Schema.Number),
  latencyMs: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  hasApiKey: Schema.Boolean,
  checkedAtMs: Schema.Number
})
export type BareErgoEndpointStatus = typeof BareErgoEndpointStatus.Type

export const parseErgoEndpointStatus = (raw: unknown): BareErgoEndpointStatus | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r["url"] !== "string" && typeof r["configured"] !== "boolean") return null
  const strOrNull = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : null
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null
  return {
    url: asString(r["url"]).trim(),
    configured: asBool(r["configured"]),
    reachable: asBool(r["reachable"]),
    model: strOrNull(r["model"]),
    backend: strOrNull(r["backend"]),
    gpus: numOrNull(r["gpus"]),
    specK: numOrNull(r["specK"]),
    maxCtx: numOrNull(r["maxCtx"]),
    latencyMs: numOrNull(r["latencyMs"]),
    error: strOrNull(r["error"]),
    hasApiKey: asBool(r["hasApiKey"]),
    checkedAtMs: asNumber(r["checkedAtMs"], 0)
  }
}

export const BareSubqEndpointStatus = Schema.Struct({
  baseUrl: Schema.String,
  configured: Schema.Boolean,
  reachable: Schema.Boolean,
  model: Schema.String,
  latencyMs: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  checkedAtMs: Schema.Number
})
export type BareSubqEndpointStatus = typeof BareSubqEndpointStatus.Type

export const parseSubqEndpointStatus = (raw: unknown): BareSubqEndpointStatus | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r["configured"] !== "boolean" && typeof r["baseUrl"] !== "string") return null
  const strOrNull = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : null
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null
  return {
    baseUrl: asString(r["baseUrl"], "https://api.subq.ai/v1").trim() || "https://api.subq.ai/v1",
    configured: asBool(r["configured"]),
    reachable: asBool(r["reachable"]),
    model: asString(r["model"], "subq-savant-latest").trim() || "subq-savant-latest",
    latencyMs: numOrNull(r["latencyMs"]),
    error: strOrNull(r["error"]),
    checkedAtMs: asNumber(r["checkedAtMs"], 0)
  }
}

export const FIREWORKS_DEEPSEEK_WIRE_MODEL = "accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast"

export const BareFireworksEndpointStatus = Schema.Struct({
  baseUrl: Schema.String,
  configured: Schema.Boolean,
  reachable: Schema.Boolean,
  model: Schema.String,
  wireModel: Schema.String,
  maxCtx: Schema.Number,
  latencyMs: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  hasApiKey: Schema.Boolean,
  keySource: Schema.Literals(["desktop_secret", "env", "opencode_auth", "none"]),
  checkedAtMs: Schema.Number
})
export type BareFireworksEndpointStatus = typeof BareFireworksEndpointStatus.Type

export const parseFireworksEndpointStatus = (raw: unknown): BareFireworksEndpointStatus | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r["configured"] !== "boolean" && typeof r["hasApiKey"] !== "boolean") return null
  const strOrNull = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : null
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null
  const rawSource = asString(r["keySource"]).trim()
  const keySource: BareFireworksEndpointStatus["keySource"] =
    rawSource === "desktop_secret" || rawSource === "env" || rawSource === "opencode_auth"
      ? rawSource
      : "none"
  return {
    baseUrl: asString(r["baseUrl"], "https://api.fireworks.ai/inference/v1").trim(),
    configured: asBool(r["configured"]),
    reachable: asBool(r["reachable"]),
    model: asString(r["model"], "deepseek-v4p1-flash-1017-ultrafast").trim(),
    wireModel: asString(r["wireModel"], FIREWORKS_DEEPSEEK_WIRE_MODEL).trim(),
    maxCtx: asNumber(r["maxCtx"], 1_048_576),
    latencyMs: numOrNull(r["latencyMs"]),
    error: strOrNull(r["error"]),
    hasApiKey: asBool(r["hasApiKey"]),
    keySource,
    checkedAtMs: asNumber(r["checkedAtMs"], 0)
  }
}

export const BareClaudeDelegateAuthMode = Schema.Literals(["local_cli", "api_key"])
export type BareClaudeDelegateAuthMode = typeof BareClaudeDelegateAuthMode.Type

export const BareClaudeDelegatePermissionMode = Schema.Literals(["default", "acceptEdits", "plan"])
export type BareClaudeDelegatePermissionMode = typeof BareClaudeDelegatePermissionMode.Type

export const BareClaudeDelegateStatus = Schema.Struct({
  enabled: Schema.Boolean,
  configured: Schema.Boolean,
  ready: Schema.Boolean,
  binaryPath: Schema.NullOr(Schema.String),
  detectedVersion: Schema.NullOr(Schema.String),
  minMcpInitializeVersionMet: Schema.Boolean,
  authMode: BareClaudeDelegateAuthMode,
  hasApiKey: Schema.Boolean,
  hasLocalCliAuth: Schema.Boolean,
  activeRuns: Schema.Number,
  error: Schema.NullOr(Schema.String),
  checkedAtMs: Schema.Number
})
export type BareClaudeDelegateStatus = typeof BareClaudeDelegateStatus.Type

export const BareClaudeDelegatePrefsSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  binaryPath: Schema.String,
  authMode: BareClaudeDelegateAuthMode,
  model: Schema.String,
  permissionMode: BareClaudeDelegatePermissionMode,
  maxBudgetUsd: Schema.Number,
  worktreeByDefault: Schema.Boolean
})
export type BareClaudeDelegatePrefsSnapshot = typeof BareClaudeDelegatePrefsSnapshot.Type

export const parseClaudeDelegateStatus = (raw: unknown): BareClaudeDelegateStatus | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r["enabled"] !== "boolean" && typeof r["ready"] !== "boolean") return null
  const strOrNull = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : null
  const authMode: BareClaudeDelegateAuthMode =
    r["authMode"] === "api_key" ? "api_key" : "local_cli"
  return {
    enabled: asBool(r["enabled"]),
    configured: asBool(r["configured"]),
    ready: asBool(r["ready"]),
    binaryPath: strOrNull(r["binaryPath"]),
    detectedVersion: strOrNull(r["detectedVersion"]),
    minMcpInitializeVersionMet: asBool(r["minMcpInitializeVersionMet"]),
    authMode,
    hasApiKey: asBool(r["hasApiKey"]),
    hasLocalCliAuth: asBool(r["hasLocalCliAuth"]),
    activeRuns: Math.max(0, Math.trunc(asNumber(r["activeRuns"], 0))),
    error: strOrNull(r["error"]),
    checkedAtMs: asNumber(r["checkedAtMs"], 0)
  }
}

export const parseClaudeDelegatePrefs = (raw: unknown): BareClaudeDelegatePrefsSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r["claudeDelegateEnabled"] !== "boolean") return null
  const authMode: BareClaudeDelegateAuthMode =
    r["claudeDelegateAuthMode"] === "api_key" ? "api_key" : "local_cli"
  const permissionMode: BareClaudeDelegatePermissionMode =
    r["claudeDelegatePermissionMode"] === "acceptEdits" ||
    r["claudeDelegatePermissionMode"] === "plan"
      ? r["claudeDelegatePermissionMode"]
      : "default"
  const rawBudget = asNumber(r["claudeDelegateMaxBudgetUsd"], 5)
  return {
    enabled: asBool(r["claudeDelegateEnabled"]),
    binaryPath: asString(r["claudeDelegateBinaryPath"]).trim(),
    authMode,
    model: asString(r["claudeDelegateModel"]).trim(),
    permissionMode,
    maxBudgetUsd: Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : 5,
    worktreeByDefault: asBool(r["claudeDelegateWorktreeByDefault"])
  }
}

export const BareLocalModelHardware = Schema.Struct({
  probed: Schema.Boolean,
  supported: Schema.Boolean,
  verdict: Schema.String,
  reason: Schema.String,
  backend: Schema.Literals(["metal", "cuda", "none"]),
  deviceName: Schema.String,
  unifiedMemory: Schema.Boolean,
  systemRamGB: Schema.Number,
  gpuVramTotalGB: Schema.Number,
  appleFamily: Schema.Number,
  smMajor: Schema.Number,
  smMinor: Schema.Number,
  recommendedCtx: Schema.Number,
  recommendedVariantId: Schema.String,
  freeDiskBytes: Schema.Number,
  binaryAvailable: Schema.Boolean,
  probeError: Schema.NullOr(Schema.String)
})
export type BareLocalModelHardware = typeof BareLocalModelHardware.Type

export const BareLocalModelVariant = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  shortLabel: Schema.String,
  quantization: Schema.String,
  fileName: Schema.String,
  expectedBytes: Schema.Number,
  minRamGB: Schema.Number,
  minVramGB: Schema.Number,
  isCustom: Schema.Boolean,
  baseVariantId: Schema.NullOr(Schema.String),
  requiresHFToken: Schema.Boolean,
  overlayKind: Schema.NullOr(Schema.Literals(["lora", "maple"])),
  state: Schema.Literals([
    "not_installed",
    "downloading",
    "paused",
    "verifying",
    "ready",
    "error"
  ]),
  installed: Schema.Boolean,
  supportedOnHardware: Schema.Boolean,
  hardwareReason: Schema.String,
  downloadedBytes: Schema.Number,
  totalBytes: Schema.Number,
  verifyPct: Schema.Number,
  error: Schema.NullOr(Schema.String)
})
export type BareLocalModelVariant = typeof BareLocalModelVariant.Type

export const BareLocalModelDownload = Schema.Struct({
  active: Schema.Boolean,
  variantId: Schema.NullOr(Schema.String),
  phase: Schema.Literals(["idle", "downloading", "verifying", "paused"]),
  downloadedBytes: Schema.Number,
  totalBytes: Schema.Number,
  pct: Schema.Number,
  bytesPerSec: Schema.Number,
  etaSeconds: Schema.NullOr(Schema.Number),
  verifyPct: Schema.Number
})

export const BareLocalModelDspark = Schema.Struct({
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  active: Schema.optional(Schema.Boolean),
  state: Schema.optional(
    Schema.Literals(["not_installed", "downloading", "paused", "verifying", "ready", "error"])
  ),
  fileName: Schema.String,
  expectedBytes: Schema.optional(Schema.Number),
  downloadedBytes: Schema.optional(Schema.Number),
  verifyPct: Schema.optional(Schema.Number),
  sha256: Schema.optional(Schema.String),
  description: Schema.String,
  error: Schema.optional(Schema.NullOr(Schema.String))
})

export const BareLocalModelTelemetry = Schema.Struct({
  decodeTokPerSec: Schema.Number,
  promptTokens: Schema.Number,
  cachedTokens: Schema.Number,
  cacheHitRate: Schema.Number,
  completionTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  prefillMs: Schema.Number,
  decodeMs: Schema.Number,
  elapsedMs: Schema.Number,
  dsparkActive: Schema.Boolean,
  costUsd: Schema.Number,
  atMs: Schema.Number
})

export const BareLocalModelServer = Schema.Struct({
  state: Schema.Literals(["idle", "starting", "ready", "failed"]),
  port: Schema.NullOr(Schema.Number),
  baseUrl: Schema.NullOr(Schema.String),
  engine: Schema.NullOr(Schema.String),
  ctx: Schema.NullOr(Schema.Number),
  modelId: Schema.NullOr(Schema.String),
  modelFile: Schema.NullOr(Schema.String),
  loraFile: Schema.String,
  dsparkActive: Schema.optional(Schema.Boolean),
  error: Schema.NullOr(Schema.String)
})

export const BareLocalModelSnapshot = Schema.Struct({
  hardware: BareLocalModelHardware,
  activeVariantId: Schema.String,
  selectedVariantId: Schema.String,
  contextTokens: Schema.Number,
  effectiveContextTokens: Schema.Number,
  reasoningEffort: Schema.Literals(["low", "medium", "high"]),
  prewarm: Schema.Boolean,
  variants: Schema.Array(BareLocalModelVariant),
  download: BareLocalModelDownload,
  verifyPct: Schema.Number,
  dspark: BareLocalModelDspark,
  server: BareLocalModelServer,
  telemetry: Schema.optional(Schema.NullOr(BareLocalModelTelemetry)),
  logPath: Schema.String,
  modelsRootDir: Schema.String,
  hfTokenConfigured: Schema.Boolean
})
export type BareLocalModelSnapshot = typeof BareLocalModelSnapshot.Type

export const BareModelOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  contextLimit: Schema.optional(Schema.Number),
  outputLimit: Schema.optional(Schema.Number),
  local: Schema.optional(Schema.Boolean),
  ready: Schema.optional(Schema.Boolean)
})
export type BareModelOption = typeof BareModelOption.Type

export const DEFAULT_BARE_MODELS: ReadonlyArray<BareModelOption> = [
  { id: "google/gemini-4-neon", name: "Gemini 4 Neon", contextLimit: 1_000_000, outputLimit: 65_536 },
  { id: "google/gemini-4-carbon", name: "Gemini 4 Carbon", contextLimit: 1_000_000, outputLimit: 65_536 },
  { id: "google/gemini-4-hydrogen", name: "Gemini 4 Hydrogen", contextLimit: 1_000_000, outputLimit: 65_536 }
]

export const BareLoginPendingAction = Schema.Literals([
  "none",
  "google",
  "apple",
  "email",
  "verify",
  "resend"
])
export type BareLoginPendingAction = typeof BareLoginPendingAction.Type

export const BareThreadSnapshot = Schema.Struct({
  conversationId: Schema.String,
  activeTurnId: Schema.String,
  submitting: Schema.Boolean,
  streaming: Schema.Boolean,
  cwd: Schema.String,
  lastSyncedSeq: Schema.Number,
  messages: Schema.Array(BareMessage)
})
export type BareThreadSnapshot = typeof BareThreadSnapshot.Type

export const BareModel = Schema.Struct({
  authState: BareAuthState,
  authAccountId: Schema.String,
  authEmail: Schema.String,
  authLabel: Schema.String,
  loginScreen: Schema.Literals(["email", "code"]),
  loginEmail: Schema.String,
  loginSentEmail: Schema.String,
  loginCode: Schema.String,
  loginPendingAction: BareLoginPendingAction,
  loginError: Schema.NullOr(Schema.String),
  loginInfo: Schema.NullOr(Schema.String),
  credits: BareCreditsSnapshot,
  creditsClaimBusy: Schema.Boolean,
  creditsClaimError: Schema.NullOr(Schema.String),
  creditsClaimInfo: Schema.NullOr(Schema.String),
  creditsClaimDismissed: Schema.Boolean,
  creditsClaimModalOpen: Schema.Boolean,
  conversationId: Schema.String,
  activeTurnId: Schema.String,
  hydratedAccountId: Schema.String,
  lastSyncedSeq: Schema.Number,
  conversations: Schema.Array(BareConversationItem),
  conversationsLoading: Schema.Boolean,
  loadingConversationId: Schema.String,
  conversationLoadGen: Schema.Number,
  sidebarOpen: Schema.Boolean,
  recentCollapsed: Schema.Boolean,
  olderConversationsRevealed: Schema.Number,
  settingsOpen: Schema.Boolean,
  activeView: BareWorkspaceView,
  tp: BareTeamsProjectsState,
  env: BareEnvironmentsState,
  voice: BareVoiceState,
  colorTheme: UiColorThemeId,
  previewColorTheme: Schema.NullOr(UiColorThemeId),
  pinnedPreviewColorTheme: Schema.Boolean,
  selectedModel: Schema.String,
  interactiveApprovals: Schema.Boolean,
  availableModels: Schema.Array(BareModelOption),
  modelPickerOpen: Schema.Boolean,
  favoriteModels: Schema.Array(Schema.String),
  recentModels: Schema.Array(Schema.String),
  localModel: Schema.NullOr(BareLocalModelSnapshot),
  localModelActionBusy: Schema.Boolean,
  localModelError: Schema.NullOr(Schema.String),
  localModelAdvancedOpen: Schema.Boolean,
  localModelHighlight: Schema.Boolean,
  localModelHfTokenDraft: Schema.String,
  ergoStatus: Schema.NullOr(BareErgoEndpointStatus),
  ergoUrlDraft: Schema.String,
  ergoApiKeyDraft: Schema.String,
  ergoActionBusy: Schema.Boolean,
  ergoError: Schema.NullOr(Schema.String),
  subqStatus: Schema.NullOr(BareSubqEndpointStatus),
  subqApiKeyDraft: Schema.String,
  subqActionBusy: Schema.Boolean,
  subqError: Schema.NullOr(Schema.String),
  fireworksStatus: Schema.NullOr(BareFireworksEndpointStatus),
  fireworksApiKeyDraft: Schema.String,
  fireworksActionBusy: Schema.Boolean,
  fireworksError: Schema.NullOr(Schema.String),
  claudeDelegateStatus: Schema.NullOr(BareClaudeDelegateStatus),
  claudeDelegateBinaryPathDraft: Schema.String,
  claudeDelegateModelDraft: Schema.String,
  claudeDelegateMaxBudgetDraft: Schema.String,
  claudeDelegatePermissionMode: BareClaudeDelegatePermissionMode,
  claudeDelegateWorktreeByDefault: Schema.Boolean,
  claudeDelegateApiKeyDraft: Schema.String,
  claudeDelegateActionBusy: Schema.Boolean,
  claudeDelegateError: Schema.NullOr(Schema.String),
  draft: Schema.String,
  attachments: Schema.Array(ImageAttachment),
  processingImages: Schema.Boolean,
  attachmentError: Schema.NullOr(Schema.String),
  attachmentGen: Schema.Number,
  draggingImages: Schema.Boolean,
  submitting: Schema.Boolean,
  streaming: Schema.Boolean,
  cwd: Schema.String,
  recentCwds: Schema.Array(Schema.String),
  updateState: Schema.NullOr(AppUpdateState),
  appVersion: Schema.NullOr(Schema.String),
  nextSeq: Schema.Number,
  lastDeliveryAt: Schema.Number,
  flushGen: Schema.Number,
  idleTimerArmed: Schema.Boolean,
  idleFlushDueAt: Schema.Number,
  messages: Schema.Array(BareMessage),
  backgroundThreads: Schema.Record(Schema.String, BareThreadSnapshot),
  subagents: Schema.Array(BareSubagentState),
  activeSubagentId: Schema.NullOr(Schema.String),
  jobs: Schema.Array(BareBackgroundJobState),
  activeJobId: Schema.NullOr(Schema.String),
  jobsStripExpanded: Schema.NullOr(Schema.Boolean),
  jobStoppingId: Schema.NullOr(Schema.String),
  jobLoadingId: Schema.NullOr(Schema.String),
  rightPaneMode: Schema.Literals(["closed", "subagent", "jobs"]),
  rightPaneExpanded: Schema.Boolean,
  rightPaneWidthPx: Schema.Number,
  subagentsStripExpanded: Schema.NullOr(Schema.Boolean),
  subagentDraft: Schema.String,
  subagentSubmitting: Schema.Boolean,
  subagentStoppingId: Schema.NullOr(Schema.String),
  subagentClockMs: Schema.Number,
  pendingWakeups: Schema.NullOr(
    Schema.Struct({
      conversationId: Schema.String,
      wakeups: Schema.Array(BareAutonomousWakeup)
    })
  )
})
export type BareModel = typeof BareModel.Type
