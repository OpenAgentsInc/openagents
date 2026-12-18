import { Schema } from "effect"
import { ComposerTBenchTaskOption } from "@openagentsinc/shared/composer.ts"
import {
  ActivityItem,
  ContextChipRecord,
  FileAttachmentRef,
  ImageAttachment
} from "@openagentsinc/shared/wire.ts"
import {
  type AppUpdateApplyMode,
  type AppUpdateChannel,
  AppUpdateState,
  type AppUpdateStatus
} from "@openagentsinc/shared/app-update.ts"
import { STARTER_MAX_CLAIMS } from "@openagentsinc/shared/credits.ts"
import { isUiColorThemeId } from "@openagentsinc/ui/tokens"
import { UiColorThemeId } from "@openagentsinc/ui/contracts"
import { AppPendingQuestion } from "./questionSchemas.ts"
import {
  AppTeamsProjectsState,
  AppWorkspaceView
} from "./teamsProjectsState.ts"
import { AppEnvironmentsState } from "./environmentsState.ts"
import { AppVoiceState } from "../services/AppVoiceRuntime.ts"
import { AppLocalModelSnapshot } from "./localModelSchemas.ts"
import { AppSwarmUiState } from "./swarmSchemas.ts"
import { COMMAND_PALETTE_MODEL_SCHEMA_FIELDS } from "./commandPaletteSchemas.ts"

export * from "./localModelSchemas.ts"
export * from "./swarmSchemas.ts"
export * from "./questionSchemas.ts"
export * from "./chatInfoSchemas.ts"
import {
  AppChatInfoDiffFile,
  AppChatInfoPreview,
  AppMcpConnectorInfo
} from "./chatInfoSchemas.ts"

export const asString = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)
export const asNumber = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback
export const asBool = (v: unknown, fallback = false): boolean => (typeof v === "boolean" ? v : fallback)

export const AppAuthState = Schema.Literals(["checking", "signed_out", "signed_in", "local_only"])
export type AppAuthState = typeof AppAuthState.Type

export const isAppInteractiveAuth = (state: AppAuthState): boolean =>
  state === "signed_in" || state === "local_only"

export const AppOAuthProvider = Schema.Literals(["GoogleOAuth", "AppleOAuth"])
export type AppOAuthProvider = typeof AppOAuthProvider.Type

export const AppSubagentStatus = Schema.Literals(["running", "completed", "failed", "stopped"])
export type AppSubagentStatus = typeof AppSubagentStatus.Type

export const AppSubagentState = Schema.Struct({
  id: Schema.String,
  parentSessionId: Schema.String,
  agent: Schema.String,
  title: Schema.String,
  description: Schema.String,
  prompt: Schema.String,
  directory: Schema.String,
  status: AppSubagentStatus,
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
export type AppSubagentState = typeof AppSubagentState.Type

export const AppSubagentSnapshot = Schema.Struct({
  id: Schema.String,
  parentSessionId: Schema.String,
  agent: Schema.String,
  title: Schema.String,
  description: Schema.String,
  prompt: Schema.String,
  directory: Schema.String,
  status: AppSubagentStatus,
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
export type AppSubagentSnapshot = typeof AppSubagentSnapshot.Type

export const AppSubagentActivityDelta = Schema.Union([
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
    status: AppSubagentStatus,
    errorText: Schema.optional(Schema.String)
  })
])
export type AppSubagentActivityDelta = typeof AppSubagentActivityDelta.Type

export const parseAppSubagentStatus = (raw: unknown): AppSubagentStatus => {
  if (raw === "completed" || raw === "failed" || raw === "stopped") return raw
  if (raw === "error") return "failed"
  if (raw === "cancelled" || raw === "interrupted") return "stopped"
  return "running"
}

export const parseAppActivityItem = (raw: unknown, fallbackId: string): ActivityItem | null => {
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

export const parseAppSubagentSnapshot = (raw: unknown): AppSubagentSnapshot | null => {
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
    status: parseAppSubagentStatus(r["status"]),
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

export const parseAppSubagentDetail = (raw: unknown): AppSubagentState | null => {
  const snap = parseAppSubagentSnapshot(raw)
  if (!snap) return null
  const r = raw as Record<string, unknown>
  const rawActivity = Array.isArray(r["activity"]) ? r["activity"] : []
  const activity: Array<ActivityItem> = []
  for (let i = 0; i < rawActivity.length; i += 1) {
    const parsed = parseAppActivityItem(rawActivity[i], `${snap.id}-act-${i + 1}`)
    if (parsed) activity.push(parsed)
  }
  return { ...snap, activity }
}

export const AppBackgroundJobKind = Schema.Literals(["shell", "image", "video", "codemode"])
export type AppBackgroundJobKind = typeof AppBackgroundJobKind.Type

export const AppBackgroundJobStatus = Schema.Literals(["running", "completed", "failed", "stopped"])
export type AppBackgroundJobStatus = typeof AppBackgroundJobStatus.Type

export const AppBackgroundJobSnapshot = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  conversationId: Schema.String,
  kind: AppBackgroundJobKind,
  status: AppBackgroundJobStatus,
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
export type AppBackgroundJobSnapshot = typeof AppBackgroundJobSnapshot.Type

export const AppBackgroundJobState = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  conversationId: Schema.String,
  kind: AppBackgroundJobKind,
  status: AppBackgroundJobStatus,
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
export type AppBackgroundJobState = typeof AppBackgroundJobState.Type

export const parseAppBackgroundJobKind = (raw: unknown): AppBackgroundJobKind => {
  if (raw === "image" || raw === "video" || raw === "codemode") return raw
  return "shell"
}

export const parseAppBackgroundJobStatus = (raw: unknown): AppBackgroundJobStatus => {
  if (raw === "completed" || raw === "failed" || raw === "stopped") return raw
  if (raw === "error") return "failed"
  if (raw === "cancelled" || raw === "interrupted" || raw === "killed") return "stopped"
  return "running"
}

export const parseAppBackgroundJobSnapshot = (raw: unknown): AppBackgroundJobSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = asString(r["id"]).trim()
  if (id.length === 0) return null
  const kind = parseAppBackgroundJobKind(r["kind"])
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
    status: parseAppBackgroundJobStatus(r["status"]),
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

export const parseAppBackgroundJobDetail = (raw: unknown): AppBackgroundJobState | null => {
  const snap = parseAppBackgroundJobSnapshot(raw)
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

export const AppAutonomousWakeup = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  activity: Schema.Array(ActivityItem),
  errorText: Schema.String,
  ending: Schema.String,
  acknowledgedQuietly: Schema.optional(Schema.Boolean),
  createdMs: Schema.Number,
  durationMs: Schema.NullOr(Schema.Number)
})
export type AppAutonomousWakeup = typeof AppAutonomousWakeup.Type

export const parseAppAutonomousWakeup = (raw: unknown): AppAutonomousWakeup | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = asString(r["id"]).trim()
  if (id.length === 0) return null
  const rawActivity = Array.isArray(r["activity"]) ? r["activity"] : []
  const activity: Array<ActivityItem> = []
  for (let i = 0; i < rawActivity.length; i += 1) {
    const parsed = parseAppActivityItem(rawActivity[i], `wakeup-${id}-act-${i + 1}`)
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

export const parseAppSubagentDelta = (raw: unknown): AppSubagentActivityDelta | null => {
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
        status: parseAppSubagentStatus(r["status"]),
        ...(err.length > 0 ? { errorText: err } : {})
      }
    }
    default:
      return null
  }
}

export const AppFastPathStats = Schema.Struct({
  ruleId: Schema.String,
  tier: Schema.Literals(["reflex_canned", "lookup_template", "micro_classified"]),
  lookupProvider: Schema.optional(Schema.String),
  elapsedMs: Schema.Number,
  prewarmTriggered: Schema.Boolean
})
export type AppFastPathStats = typeof AppFastPathStats.Type

export const AppTurnStats = Schema.Struct({
  model: Schema.String,
  ttftMs: Schema.Number,
  decodeMs: Schema.Number,
  outputTokens: Schema.Number,
  reasoningTokens: Schema.optional(Schema.Number),
  promptTokens: Schema.optional(Schema.Number),
  cachedTokens: Schema.optional(Schema.Number),
  tokPerSec: Schema.Number,
  dsparkActive: Schema.optional(Schema.Boolean),
  avgAccept: Schema.optional(Schema.Number),
  draftK: Schema.optional(Schema.Number),
  visionTokens: Schema.optional(Schema.Number),
  fastPath: Schema.optional(AppFastPathStats)
})
export type AppTurnStats = typeof AppTurnStats.Type

export const parseAppTurnStats = (raw: unknown): AppTurnStats | undefined => {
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
  const draftK = Math.max(0, Math.round(asNumber(obj["draftK"], 0)))
  const visionTokens = Math.max(0, Math.round(asNumber(obj["visionTokens"], 0)))
  const rawFp = obj["fastPath"]
  let fastPath: AppFastPathStats | undefined
  if (typeof rawFp === "object" && rawFp !== null && !Array.isArray(rawFp)) {
    const fpObj = rawFp as Record<string, unknown>
    const tier = fpObj["tier"]
    const ruleId = asString(fpObj["ruleId"])
    if (
      ruleId.length > 0 &&
      (tier === "reflex_canned" || tier === "lookup_template" || tier === "micro_classified")
    ) {
      const lookupProvider = asString(fpObj["lookupProvider"])
      fastPath = {
        ruleId,
        tier,
        ...(lookupProvider.length > 0 ? { lookupProvider } : {}),
        elapsedMs: Math.max(0, asNumber(fpObj["elapsedMs"], ttftMs)),
        prewarmTriggered: fpObj["prewarmTriggered"] === true
      }
    }
  }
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
    ...(avgAcceptRaw >= 0 ? { avgAccept: Math.round(avgAcceptRaw * 100) / 100 } : {}),
    ...(draftK > 0 ? { draftK } : {}),
    ...(visionTokens > 0 ? { visionTokens } : {}),
    ...(fastPath ? { fastPath } : {})
  }
}

export const AppWorkerEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("auth"),
    state: AppAuthState,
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
    kind: Schema.Literal("turn_status"),
    phase: Schema.String,
    detail: Schema.optional(Schema.String),
    sessionId: Schema.optional(Schema.String),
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
    stats: Schema.optional(AppTurnStats),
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
    status: AppSubagentStatus,
    output: Schema.String,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("subagent_update"),
    subagent: AppSubagentSnapshot
  }),
  Schema.Struct({
    kind: Schema.Literal("subagent_activity"),
    subagentId: Schema.String,
    delta: AppSubagentActivityDelta
  }),
  Schema.Struct({
    kind: Schema.Literal("subagents_sync"),
    parentSessionId: Schema.String,
    subagents: Schema.Array(AppSubagentState)
  }),
  Schema.Struct({
    kind: Schema.Literal("job_update"),
    job: AppBackgroundJobSnapshot
  }),
  Schema.Struct({
    kind: Schema.Literal("jobs_sync"),
    parentSessionId: Schema.String,
    jobs: Schema.Array(AppBackgroundJobSnapshot)
  }),
  Schema.Struct({
    kind: Schema.Literal("session_wakeups_sync"),
    conversationId: Schema.String,
    sessionId: Schema.String,
    wakeups: Schema.Array(AppAutonomousWakeup),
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
    kind: Schema.Literal("creditsRefresh")
  }),
  Schema.Struct({
    kind: Schema.Literal("programmatic_prompt"),
    conversationId: Schema.String,
    text: Schema.String,
    model: Schema.String,
    title: Schema.String,
    focusConversation: Schema.Boolean
  }),
  Schema.Struct({
    kind: Schema.Literal("programmatic_ui_sync"),
    selectedModel: Schema.optional(Schema.String),
    conversationId: Schema.optional(Schema.String)
  })
])
export type AppWorkerEvent = typeof AppWorkerEvent.Type

export const parseAppWorkerEvent = (raw: unknown): AppWorkerEvent | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const convId = asString(obj["conversationId"]).trim()
  const convField = convId.length > 0 ? { conversationId: convId } : {}
  switch (obj["kind"]) {
    case "auth": {
      const rawState = asString(obj["state"], "signed_out")
      const state: AppAuthState =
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
    case "turn_status": {
      const phase = asString(obj["phase"]).trim()
      if (phase.length === 0) return null
      const detail = asString(obj["detail"]).trim()
      const sessionId = asString(obj["sessionId"]).trim()
      return {
        kind: "turn_status",
        phase,
        ...(detail.length > 0 ? { detail } : {}),
        ...(sessionId.length > 0 ? { sessionId } : {}),
        ...convField
      }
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
      const stats = parseAppTurnStats(obj["stats"])
      return {
        kind: "ended",
        ending: asString(obj["ending"], "finished"),
        text: asString(obj["text"]),
        ...(stats !== undefined ? { stats } : {}),
        ...convField
      }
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
        status: parseAppSubagentStatus(obj["status"]),
        output: asString(obj["output"]),
        ...convField
      }
    case "subagent_update": {
      const subagent = parseAppSubagentSnapshot(obj["subagent"])
      if (!subagent) return null
      return { kind: "subagent_update", subagent }
    }
    case "subagent_activity": {
      const subagentId = asString(obj["subagentId"]).trim()
      const delta = parseAppSubagentDelta(obj["delta"])
      if (subagentId.length === 0 || !delta) return null
      return { kind: "subagent_activity", subagentId, delta }
    }
    case "subagents_sync": {
      const rawList = Array.isArray(obj["subagents"]) ? obj["subagents"] : []
      const subagents: Array<AppSubagentState> = []
      for (const item of rawList) {
        const parsed = parseAppSubagentDetail(item)
        if (parsed) subagents.push(parsed)
      }
      return {
        kind: "subagents_sync",
        parentSessionId: asString(obj["parentSessionId"]),
        subagents
      }
    }
    case "job_update": {
      const job = parseAppBackgroundJobSnapshot(obj["job"])
      if (!job) return null
      return { kind: "job_update", job }
    }
    case "jobs_sync": {
      const rawList = Array.isArray(obj["jobs"]) ? obj["jobs"] : []
      const jobs: Array<AppBackgroundJobSnapshot> = []
      for (const item of rawList) {
        const parsed = parseAppBackgroundJobSnapshot(item)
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
      const wakeups: Array<AppAutonomousWakeup> = []
      for (const item of rawList) {
        const parsed = parseAppAutonomousWakeup(item)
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
      return { kind: "creditsRefresh" }
    case "programmatic_prompt": {
      const text = asString(obj["text"]).trim()
      if (convId.length === 0 || text.length === 0) return null
      return {
        kind: "programmatic_prompt",
        conversationId: convId,
        text,
        model: asString(obj["model"], "agent-q/agent-q"),
        title: asString(obj["title"], text.slice(0, 60)),
        focusConversation: asBool(obj["focusConversation"])
      }
    }
    case "programmatic_ui_sync": {
      const selectedModel = asString(obj["selectedModel"]).trim()
      return {
        kind: "programmatic_ui_sync",
        ...(selectedModel.length > 0 ? { selectedModel } : {}),
        ...convField
      }
    }
    default:
      return null
  }
}

export const AppMessage = Schema.Struct({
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
  stats: Schema.optional(AppTurnStats),
  statusPhase: Schema.optional(Schema.String),
  statusDetail: Schema.optional(Schema.String),
  /** The turn was stopped before it finished. The thread says so under the reply. */
  stopped: Schema.optional(Schema.Boolean),
  streaming: Schema.Boolean,
  fadeActive: Schema.Boolean
})
export type AppMessage = typeof AppMessage.Type

export const AppAuthRpcAck = Schema.Struct({
  ok: Schema.Boolean,
  cancelled: Schema.optional(Schema.Boolean),
  message: Schema.optional(Schema.String),
  accountId: Schema.optional(Schema.String),
  email: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String)
})
export type AppAuthRpcAck = typeof AppAuthRpcAck.Type

export const AppConversationItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  workspace: Schema.String,
  sourceDevice: Schema.String,
  updatedMs: Schema.Number,
  pinned: Schema.optional(Schema.Boolean),
  projectId: Schema.optional(Schema.String)
})
export type AppConversationItem = typeof AppConversationItem.Type

export const AppConvexHydrateResult = Schema.Struct({
  accountId: Schema.String,
  conversationId: Schema.String,
  lastEventSeq: Schema.optional(Schema.Number),
  conversations: Schema.optional(Schema.Array(AppConversationItem)),
  messages: Schema.Array(AppMessage)
})
export type AppConvexHydrateResult = typeof AppConvexHydrateResult.Type

export const AppConversationLoadResult = Schema.Struct({
  accountId: Schema.String,
  conversationId: Schema.String,
  gen: Schema.Number,
  ok: Schema.Boolean,
  lastEventSeq: Schema.optional(Schema.Number),
  messages: Schema.Array(AppMessage)
})
export type AppConversationLoadResult = typeof AppConversationLoadResult.Type

export const AppConversationSyncPayload = Schema.Struct({
  accountId: Schema.String,
  conversationId: Schema.String,
  lastEventSeq: Schema.Number,
  updatedMs: Schema.Number,
  messages: Schema.Array(AppMessage),
  remoteStreaming: Schema.Boolean
})
export type AppConversationSyncPayload = typeof AppConversationSyncPayload.Type

export const AppCreditsSnapshot = Schema.Struct({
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
  expired: Schema.Boolean,
  heliumCreditsUsdMicros: Schema.optional(Schema.Number),
  heliumCreditsExpiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  heliumCreditsClaimed: Schema.optional(Schema.Boolean),
  heliumCreditsEligible: Schema.optional(Schema.Boolean)
})
export type AppCreditsSnapshot = typeof AppCreditsSnapshot.Type

export const AppLiveCreditsPayload = Schema.Struct({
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

export const EMPTY_APP_CREDITS: AppCreditsSnapshot = {
  loaded: false,
  balanceUsdMicros: 0,
  starterClaimed: false,
  eligibleToClaim: false,
  starterClaimsUsed: 0,
  starterClaimsCap: STARTER_MAX_CLAIMS,
  starterClaimsRemaining: 0,
  starterCapReached: true,
  githubConnected: false,
  githubLogin: null,
  githubAlreadyClaimedByOther: false,
  githubAccountTooNew: false,
  githubAccountAgeDays: null,
  nearestExpiryMs: null,
  expired: false,
  heliumCreditsUsdMicros: 0,
  heliumCreditsExpiresAtMs: null,
  heliumCreditsClaimed: false,
  heliumCreditsEligible: false
}

export const parseAppCreditsPayload = (raw: unknown): AppCreditsSnapshot | null => {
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
  const starterCapReached = true
  return {
    loaded: true,
    balanceUsdMicros: Math.max(0, Math.trunc(source["balanceUsdMicros"])),
    starterClaimed: source["starterClaimed"] === true,
    eligibleToClaim: false,
    starterClaimsUsed,
    starterClaimsCap,
    starterClaimsRemaining: 0,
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
    expired: starterGrant?.["expired"] === true,
    heliumCreditsUsdMicros:
      typeof source["heliumCreditsUsdMicros"] === "number" &&
      Number.isFinite(source["heliumCreditsUsdMicros"])
        ? Math.max(0, Math.trunc(source["heliumCreditsUsdMicros"]))
        : 0,
    heliumCreditsExpiresAtMs:
      typeof source["heliumCreditsExpiresAtMs"] === "number" &&
      Number.isFinite(source["heliumCreditsExpiresAtMs"])
        ? source["heliumCreditsExpiresAtMs"]
        : null,
    heliumCreditsClaimed: source["heliumCreditsClaimed"] === true,
    heliumCreditsEligible: source["heliumCreditsEligible"] === true
  }
}

export const AppErgoEndpointStatus = Schema.Struct({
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
export type AppErgoEndpointStatus = typeof AppErgoEndpointStatus.Type

export const parseErgoEndpointStatus = (raw: unknown): AppErgoEndpointStatus | null => {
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

export const AppSubqEndpointStatus = Schema.Struct({
  baseUrl: Schema.String,
  configured: Schema.Boolean,
  reachable: Schema.Boolean,
  model: Schema.String,
  latencyMs: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  checkedAtMs: Schema.Number
})
export type AppSubqEndpointStatus = typeof AppSubqEndpointStatus.Type

export const parseSubqEndpointStatus = (raw: unknown): AppSubqEndpointStatus | null => {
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

export const AppFireworksEndpointStatus = Schema.Struct({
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
export type AppFireworksEndpointStatus = typeof AppFireworksEndpointStatus.Type

export const parseFireworksEndpointStatus = (raw: unknown): AppFireworksEndpointStatus | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r["configured"] !== "boolean" && typeof r["hasApiKey"] !== "boolean") return null
  const strOrNull = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : null
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null
  const rawSource = asString(r["keySource"]).trim()
  const keySource: AppFireworksEndpointStatus["keySource"] =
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

export const AppClaudeDelegateAuthMode = Schema.Literals(["local_cli", "api_key"])
export type AppClaudeDelegateAuthMode = typeof AppClaudeDelegateAuthMode.Type

export const AppClaudeDelegatePermissionMode = Schema.Literals(["default", "acceptEdits", "plan"])
export type AppClaudeDelegatePermissionMode = typeof AppClaudeDelegatePermissionMode.Type

export const AppClaudeDelegateStatus = Schema.Struct({
  enabled: Schema.Boolean,
  configured: Schema.Boolean,
  ready: Schema.Boolean,
  binaryPath: Schema.NullOr(Schema.String),
  detectedVersion: Schema.NullOr(Schema.String),
  minMcpInitializeVersionMet: Schema.Boolean,
  authMode: AppClaudeDelegateAuthMode,
  hasApiKey: Schema.Boolean,
  hasLocalCliAuth: Schema.Boolean,
  activeRuns: Schema.Number,
  error: Schema.NullOr(Schema.String),
  checkedAtMs: Schema.Number
})
export type AppClaudeDelegateStatus = typeof AppClaudeDelegateStatus.Type

export const AppClaudeDelegatePrefsSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  binaryPath: Schema.String,
  authMode: AppClaudeDelegateAuthMode,
  model: Schema.String,
  permissionMode: AppClaudeDelegatePermissionMode,
  maxBudgetUsd: Schema.Number,
  worktreeByDefault: Schema.Boolean
})
export type AppClaudeDelegatePrefsSnapshot = typeof AppClaudeDelegatePrefsSnapshot.Type

export const parseClaudeDelegateStatus = (raw: unknown): AppClaudeDelegateStatus | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r["enabled"] !== "boolean" && typeof r["ready"] !== "boolean") return null
  const strOrNull = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : null
  const authMode: AppClaudeDelegateAuthMode =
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

export const parseClaudeDelegatePrefs = (raw: unknown): AppClaudeDelegatePrefsSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r["claudeDelegateEnabled"] !== "boolean") return null
  const authMode: AppClaudeDelegateAuthMode =
    r["claudeDelegateAuthMode"] === "api_key" ? "api_key" : "local_cli"
  const permissionMode: AppClaudeDelegatePermissionMode =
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

export const AppModelOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  contextLimit: Schema.optional(Schema.Number),
  outputLimit: Schema.optional(Schema.Number),
  local: Schema.optional(Schema.Boolean),
  ready: Schema.optional(Schema.Boolean)
})
export type AppModelOption = typeof AppModelOption.Type

export const DEFAULT_APP_MODELS: ReadonlyArray<AppModelOption> = [
  { id: "agent-q/agent-q", name: "Agent Q", contextLimit: 262_144, outputLimit: 32_768, local: true, ready: true },
  { id: "google/gemini-4-helium", name: "Gemini 4 Helium", contextLimit: 1_000_000, outputLimit: 65_536 },
  { id: "google/gemini-4-neon", name: "Gemini 4 Neon", contextLimit: 1_000_000, outputLimit: 65_536 },
  { id: "google/gemini-4-carbon", name: "Gemini 4 Carbon", contextLimit: 1_000_000, outputLimit: 65_536 },
  { id: "google/gemini-4-hydrogen", name: "Gemini 4 Hydrogen", contextLimit: 1_000_000, outputLimit: 65_536 },
  { id: "openagents/pq4a-confidential", name: "PQ4A", contextLimit: 1_048_576, outputLimit: 16_384 }
]

export const AppLoginPendingAction = Schema.Literals([
  "none",
  "google",
  "apple",
  "email",
  "verify",
  "resend"
])
export type AppLoginPendingAction = typeof AppLoginPendingAction.Type

export const AppThreadSnapshot = Schema.Struct({
  conversationId: Schema.String,
  activeTurnId: Schema.String,
  submitting: Schema.Boolean,
  streaming: Schema.Boolean,
  cwd: Schema.String,
  lastSyncedSeq: Schema.Number,
  messages: Schema.Array(AppMessage)
})
export type AppThreadSnapshot = typeof AppThreadSnapshot.Type

export const AppQueuedFollowUp = Schema.Struct({
  id: Schema.String,
  conversationId: Schema.String,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
  chips: Schema.optional(Schema.Array(ContextChipRecord)),
  createdAtMs: Schema.Number
})
export type AppQueuedFollowUp = typeof AppQueuedFollowUp.Type

import { AppLocalDictationState, INITIAL_LOCAL_DICTATION_STATE } from "./dictationSchemas.ts"
export { AppLocalDictationState, INITIAL_LOCAL_DICTATION_STATE }

export const AppModel = Schema.Struct({
  authState: AppAuthState,
  authAccountId: Schema.String,
  authEmail: Schema.String,
  authLabel: Schema.String,
  loginScreen: Schema.Literals(["email", "code"]),
  loginEmail: Schema.String,
  loginSentEmail: Schema.String,
  loginCode: Schema.String,
  loginPendingAction: AppLoginPendingAction,
  loginError: Schema.NullOr(Schema.String),
  loginInfo: Schema.NullOr(Schema.String),
  credits: AppCreditsSnapshot,
  creditsBusy: Schema.Boolean,
  creditsError: Schema.NullOr(Schema.String),
  creditsInfo: Schema.NullOr(Schema.String),
  conversationId: Schema.String,
  activeTurnId: Schema.String,
  hydratedAccountId: Schema.String,
  lastSyncedSeq: Schema.Number,
  conversations: Schema.Array(AppConversationItem),
  conversationsLoading: Schema.Boolean,
  loadingConversationId: Schema.String,
  conversationLoadGen: Schema.Number,
  sidebarOpen: Schema.Boolean,
  sidebarSearchOpen: Schema.Boolean,
  sidebarSearchQuery: Schema.String,
  ...COMMAND_PALETTE_MODEL_SCHEMA_FIELDS,
  expandedProjectIds: Schema.Array(Schema.String),
  renamingConversationId: Schema.NullOr(Schema.String),
  renameConversationDraft: Schema.String,
  /** Focus mode: both sidebars and the header actions are hidden. */
  focusMode: Schema.Boolean,
  preFocusSidebarOpen: Schema.Boolean,
  chatInfoOpen: Schema.Boolean,
  chatInfoConnectorsOpen: Schema.Boolean,
  chatInfoFilesExpanded: Schema.Boolean,
  chatInfoGitBranch: Schema.NullOr(Schema.String),
  chatInfoDiffFiles: Schema.Array(AppChatInfoDiffFile),
  chatInfoPreview: Schema.NullOr(AppChatInfoPreview),
  recentCollapsed: Schema.Boolean,
  olderConversationsRevealed: Schema.Number,
  settingsOpen: Schema.Boolean,
  recoveryModalOpen: Schema.Boolean,
  activeView: AppWorkspaceView,
  tp: AppTeamsProjectsState,
  env: AppEnvironmentsState,
  voice: AppVoiceState,
  dictation: AppLocalDictationState,
  colorTheme: UiColorThemeId,
  selectedModel: Schema.String,
  sessionModelExplicitlyChanged: Schema.Boolean,
  interactiveApprovals: Schema.Boolean,
  /** The settings `Advanced` folds that are open, by id. */
  settingsAdvancedOpen: Schema.Array(Schema.String),
  availableModels: Schema.Array(AppModelOption),
  modelPickerOpen: Schema.Boolean,
  favoriteModels: Schema.Array(Schema.String),
  recentModels: Schema.Array(Schema.String),
  localModel: Schema.NullOr(AppLocalModelSnapshot),
  localSetupRequested: Schema.Boolean,
  localModelActionBusy: Schema.Boolean,
  localModelError: Schema.NullOr(Schema.String),
  localModelHighlight: Schema.Boolean,
  localModelHfTokenDraft: Schema.String,
  localModelPiratefaceKeyDraft: Schema.String,
  ergoStatus: Schema.NullOr(AppErgoEndpointStatus),
  ergoUrlDraft: Schema.String,
  ergoApiKeyDraft: Schema.String,
  ergoActionBusy: Schema.Boolean,
  ergoError: Schema.NullOr(Schema.String),
  subqStatus: Schema.NullOr(AppSubqEndpointStatus),
  subqApiKeyDraft: Schema.String,
  subqActionBusy: Schema.Boolean,
  subqError: Schema.NullOr(Schema.String),
  fireworksStatus: Schema.NullOr(AppFireworksEndpointStatus),
  fireworksApiKeyDraft: Schema.String,
  fireworksActionBusy: Schema.Boolean,
  fireworksError: Schema.NullOr(Schema.String),
  claudeDelegateStatus: Schema.NullOr(AppClaudeDelegateStatus),
  claudeDelegateBinaryPathDraft: Schema.String,
  claudeDelegateModelDraft: Schema.String,
  claudeDelegateMaxBudgetDraft: Schema.String,
  claudeDelegatePermissionMode: AppClaudeDelegatePermissionMode,
  claudeDelegateWorktreeByDefault: Schema.Boolean,
  claudeDelegateApiKeyDraft: Schema.String,
  claudeDelegateActionBusy: Schema.Boolean,
  claudeDelegateError: Schema.NullOr(Schema.String),
  tbenchTasks: Schema.Array(ComposerTBenchTaskOption),
  mcpConnectors: Schema.Array(AppMcpConnectorInfo),
  mcpActionBusy: Schema.Boolean,
  mcpActionError: Schema.NullOr(Schema.String),
  swarm: AppSwarmUiState,
  draft: Schema.String,
  attachments: Schema.Array(ImageAttachment),
  processingImages: Schema.Boolean,
  attachmentError: Schema.NullOr(Schema.String),
  attachmentGen: Schema.Number,
  draggingImages: Schema.Boolean,
  submitting: Schema.Boolean,
  streaming: Schema.Boolean,
  composerDispatchMode: Schema.Literals(["steer", "queue"]),
  queuedFollowUps: Schema.Array(AppQueuedFollowUp),
  cwd: Schema.String,
  recentCwds: Schema.Array(Schema.String),
  updateState: Schema.NullOr(AppUpdateState),
  appVersion: Schema.NullOr(Schema.String),
  nextSeq: Schema.Number,
  lastDeliveryAt: Schema.Number,
  flushGen: Schema.Number,
  idleTimerArmed: Schema.Boolean,
  idleFlushDueAt: Schema.Number,
  messages: Schema.Array(AppMessage),
  backgroundThreads: Schema.Record(Schema.String, AppThreadSnapshot),
  subagents: Schema.Array(AppSubagentState),
  activeSubagentId: Schema.NullOr(Schema.String),
  jobs: Schema.Array(AppBackgroundJobState),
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
      wakeups: Schema.Array(AppAutonomousWakeup)
    })
  ),
  pendingQuestions: Schema.Array(AppPendingQuestion),
  questionSubmittingId: Schema.NullOr(Schema.String),
  questionErrors: Schema.Record(Schema.String, Schema.String),
  toastNotice: Schema.NullOr(Schema.String),
  toastGen: Schema.Number
})
export type AppModel = typeof AppModel.Type

export const parseTBenchTaskOptionsArray = (raw: unknown): ReadonlyArray<ComposerTBenchTaskOption> => {
  if (!Array.isArray(raw)) return []
  const out: Array<ComposerTBenchTaskOption> = []
  for (const item of raw) {
    const decoded = Schema.decodeUnknownOption(ComposerTBenchTaskOption)(item)
    if (decoded._tag === "Some") out.push(decoded.value)
  }
  return out
}
