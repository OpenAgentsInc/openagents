/**
 * OpenAgents OpenCode v2 Effect Engine (`web/src/opencode/OpenAgentsEngine.ts`).
 *
 * Built natively on `@opencode/sdk/effect` (`OpenCode.create`, `OpenCode.layer`,
 * `OpenCode.Service`, Effect `Stream`, `Scope`, `ManagedRuntime`) and
 * `@opencode/plugin/effect` (`openagents.provider.neon` + `openagents.convex-sync`),
 * using OpenCode's native security and permission handling directly.
 *
 * Shared by:
 *   - OpenAgents Electron Desktop (`apps/desktop/src/main/`)
 *   - OpenAgents Cloud Control Plane (`web/src/server/OpenCodeWorkerProcess.ts` -> Web + iOS)
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Plugin } from "@opencode/plugin/effect"
import { AbsolutePath, Location, OpenCode } from "@opencode/sdk/effect"
import { Agent, Form, Model, Permission, PermissionSaved, Provider, Session, SessionMessage, Shell } from "@opencode/schema"
import { Context, Deferred, Duration, Effect, Exit, Layer, Scope, Stream } from "effect"
import {
  CALL_DYNAMIC_TOOL_NAME,
  DynamicToolRegistry,
  type DynamicNamespaceRegistration
} from "./dynamicTools.ts"
import { LspWorkspaceManager } from "./lspNamespace.ts"
import {
  createConvexSyncPlugin,
  type ConvexTurnProjection
} from "./convexSyncPlugin.ts"
import {
  createNeonProviderPlugin,
  DEFAULT_NEON_MODEL_ID,
  OPENAGENTS_PROVIDER_ID,
  resolveInferenceEndpointUrl
} from "./neonProviderPlugin.ts"
import {
  createPsionicProviderPlugin,
  DEFAULT_ERGO_CONTEXT_TOKENS,
  DEFAULT_PSIONIC_MODEL_ID,
  isPsionicErgoModelId,
  PSIONIC_ERGO_MODEL_ID,
  PSIONIC_PROVIDER_ID,
  type PsionicProviderPluginOptions,
  type PsionicTurnTelemetry
} from "./psionicProviderPlugin.ts"
import {
  createSubqProviderPlugin,
  isOpaqueSubqReasoningToken,
  isSubqModelId,
  resolveSubqModelId,
  SUBQ_CONTEXT_TOKENS,
  SUBQ_PROVIDER_ID,
  type SubqProviderPluginOptions
} from "./subqProviderPlugin.ts"
import {
  createFireworksProviderPlugin,
  DEFAULT_FIREWORKS_CONTEXT_TOKENS,
  FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
  FIREWORKS_PROVIDER_ID,
  isFireworksDeepSeekUltrafastModelId,
  isFireworksModelId,
  type FireworksProviderPluginOptions
} from "./fireworksProviderPlugin.ts"
import {
  createEmptyHarnessDiagnostics,
  DEFAULT_NEON_CONTEXT_TOKENS,
  DEFAULT_PSIONIC_CONTEXT_TOKENS,
  resolveOaWorkerHarnessConfig,
  type OaHarnessDiagnostics,
  type OaWorkerHarnessConfig
} from "./oaHarnessCore.ts"
import {
  ConversationSearchIndex,
  parseOpenCodeContextToMirrorEntries,
  resolveOpenAgentsSearchDbPath,
  writeSanitizedTranscriptMirror,
  type IndexConversationInput
} from "./conversationSearch.ts"
import {
  createOaWorkerHarnessPlugin,
  type ActiveProviderAndContext,
  type FireLoopHaltEvent
} from "./oaWorkerHarnessPlugin.ts"
import {
  removeTerminalMirror,
  resolveOpenAgentsSessionsRoot,
  writeTerminalMirror
} from "./sessionArtifacts.ts"
import type { SpeculativeCompactionConfig } from "./speculativeCompaction.ts"
import { makeFireLoopMonitor, type FireLoopMonitorApi } from "./FireLoopMonitor.ts"
import type { FireLoopConfig } from "@openagentsinc/shared/hybrid-offload.ts"

export interface EngineImageAttachment {
  readonly mimeType: string
  readonly data: string
  readonly name?: string | undefined
}

export interface EngineRecallPair {
  readonly task: string
  readonly reply: string
}

export interface EngineUsageSnapshot {
  readonly sessionId: string
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly reasoningTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly costUsd: number
}

export interface EngineTurnStats {
  readonly model: string
  readonly ttftMs: number
  readonly decodeMs: number
  readonly outputTokens: number
  readonly reasoningTokens?: number | undefined
  readonly promptTokens?: number | undefined
  readonly cachedTokens?: number | undefined
  readonly tokPerSec: number
  readonly dsparkActive?: boolean | undefined
  readonly avgAccept?: number | undefined
  readonly requestRawBytes?: number | undefined
  readonly requestWireBytes?: number | undefined
  readonly compressMs?: number | undefined
}

export const DEFAULT_INFERENCE_PREWARM_COOLDOWN_MS = 60_000

export interface InferencePrewarmResult {
  readonly warmed: boolean
  readonly skippedReason?:
    | "closed"
    | "local_model"
    | "unauthenticated"
    | "cooldown"
    | "in_flight"
    | "offline"
    | undefined
  readonly status?: number | undefined
  readonly elapsedMs: number
}

export interface EngineDiagnosticsSnapshot {
  readonly cwd: string
  readonly model: string
  readonly activeConversationId: string
  readonly activeSessionId: string | null
  readonly turnActive: boolean
  readonly usage: EngineUsageSnapshot
  readonly recentTools: ReadonlyArray<{ readonly name: string; readonly command: string; readonly ok: boolean; readonly atMs: number }>
  readonly harness: OaHarnessDiagnostics
  readonly localTelemetry: PsionicTurnTelemetry | null
}

export type EngineSubagentStatus = "running" | "completed" | "failed" | "stopped"

export interface EngineSubagentActivityItem {
  readonly id: string
  readonly kind: "thought" | "said" | "command" | "view" | "subagent"
  readonly text?: string | undefined
  readonly command?: string | undefined
  readonly path?: string | undefined
  readonly found?: boolean | undefined
  readonly exit?: number | null | undefined
  readonly timedOut?: boolean | undefined
  readonly output?: string | undefined
  readonly running?: boolean | undefined
  readonly interrupted?: boolean | undefined
  readonly startedAtMs?: number | undefined
  readonly durationMs?: number | undefined
  readonly subagentId?: string | undefined
  readonly agent?: string | undefined
  readonly description?: string | undefined
  readonly directory?: string | undefined
  readonly status?: string | undefined
  readonly toolCount?: number | undefined
  readonly currentAction?: string | undefined
  readonly waitingPermission?: boolean | undefined
}

export interface EngineSubagentSnapshot {
  readonly id: string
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
}

export interface EngineSubagentDetail extends EngineSubagentSnapshot {
  readonly activity: ReadonlyArray<EngineSubagentActivityItem>
}

export type EngineBackgroundJobKind = "shell" | "image" | "video" | "codemode"
export type EngineBackgroundJobStatus = "running" | "completed" | "failed" | "stopped"

export interface EngineBackgroundJobSnapshot {
  readonly id: string
  readonly sessionId: string
  readonly conversationId: string
  readonly kind: EngineBackgroundJobKind
  readonly status: EngineBackgroundJobStatus
  readonly title: string
  readonly command: string
  readonly shellId: string
  readonly cwd: string
  readonly outputPath: string
  readonly pid: number | null
  readonly exitCode: number | null
  readonly signal: string
  readonly path: string
  readonly model: string
  readonly startedAtMs: number
  readonly endedAtMs: number | null
  readonly outputPreview: string
}

export interface EngineBackgroundJobDetail extends EngineBackgroundJobSnapshot {
  readonly output: string
  readonly outputBytes: number
  readonly outputTruncated: boolean
}

export interface EngineAutonomousWakeupTurn {
  readonly id: string
  readonly text: string
  readonly activity: ReadonlyArray<EngineSubagentActivityItem>
  readonly errorText: string
  readonly ending: "finished" | "acknowledged" | "interrupted" | "error"
  readonly acknowledgedQuietly?: boolean | undefined
  readonly createdMs: number
  readonly durationMs: number | null
}

export type EngineSubagentActivityDelta =
  | { readonly kind: "thought"; readonly text: string }
  | { readonly kind: "ask"; readonly id: string; readonly command: string; readonly filePath: string }
  | {
      readonly kind: "command"
      readonly id: string
      readonly command: string
      readonly exit: number
      readonly timed_out: boolean
      readonly output: string
    }
  | { readonly kind: "view"; readonly id: string; readonly path: string; readonly found: boolean }
  | { readonly kind: "reply"; readonly text: string }
  | { readonly kind: "moved"; readonly directory: string }
  | { readonly kind: "status"; readonly status: EngineSubagentStatus; readonly errorText?: string | undefined }

export type OpenAgentsEngineEvent =
  | { readonly kind: "ready" }
  | {
      readonly kind: "turn_started"
      readonly sessionId: string
      readonly autonomous: boolean
      readonly conversationId?: string | undefined
    }
  | { readonly kind: "thought"; readonly text: string; readonly conversationId?: string | undefined }
  | { readonly kind: "ask"; readonly command: string; readonly ticket: number; readonly conversationId?: string | undefined }
  | {
      readonly kind: "command"
      readonly command: string
      readonly exit: number
      readonly timed_out: boolean
      readonly output: string
      readonly conversationId?: string | undefined
    }
  | { readonly kind: "view"; readonly path: string; readonly found: boolean; readonly conversationId?: string | undefined }
  | { readonly kind: "reply"; readonly text: string; readonly conversationId?: string | undefined }
  | {
      readonly kind: "ended"
      readonly ending: string
      readonly text: string
      readonly stats?: EngineTurnStats | undefined
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "subagent_spawned"
      readonly ticket: number
      readonly id: string
      readonly parentSessionId: string
      readonly agent: string
      readonly description: string
      readonly prompt: string
      readonly directory: string
      readonly status: EngineSubagentStatus
      readonly output?: string | undefined
      readonly conversationId?: string | undefined
    }
  | { readonly kind: "subagent_update"; readonly subagent: EngineSubagentSnapshot }
  | {
      readonly kind: "subagent_activity"
      readonly subagentId: string
      readonly delta: EngineSubagentActivityDelta
    }
  | {
      readonly kind: "subagents_sync"
      readonly parentSessionId: string
      readonly subagents: ReadonlyArray<EngineSubagentDetail>
    }
  | {
      readonly kind: "job_update"
      readonly job: EngineBackgroundJobSnapshot
    }
  | {
      readonly kind: "jobs_sync"
      readonly parentSessionId: string
      readonly jobs: ReadonlyArray<EngineBackgroundJobSnapshot>
    }
  | {
      readonly kind: "session_wakeups_sync"
      readonly conversationId: string
      readonly sessionId: string
      readonly wakeups: ReadonlyArray<EngineAutonomousWakeupTurn>
      readonly notify?: boolean | undefined
    }
  | {
      readonly kind: "permission_asked"
      readonly id: string
      readonly sessionId: string
      readonly action: string
      readonly resources: ReadonlyArray<string>
      readonly message: string
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "permission_replied"
      readonly id: string
      readonly sessionId: string
      readonly reply: "once" | "always" | "reject"
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "question_asked"
      readonly id: string
      readonly sessionId: string
      readonly title: string
      readonly fields: ReadonlyArray<Record<string, unknown>>
      readonly conversationId?: string | undefined
    }
  | ({ readonly kind: "usage"; readonly conversationId?: string | undefined } & EngineUsageSnapshot)
  | {
      readonly kind: "fire_loop_halted"
      readonly sessionId: string
      readonly triggerKind: string
      readonly reason: string
      readonly summary: string
      readonly conversationId?: string | undefined
    }

export interface OpenAgentsEngineOptions {
  /** Initial workspace working directory. */
  readonly cwd: string
  /** OpenAgents API origin (default: `https://openagents.com`). */
  readonly apiOrigin?: string | undefined
  /** Explicit inference URL override (for local tests or loopback proxies). */
  readonly inferenceUrl?: string | undefined
  /** SQLite DB path (defaults to `~/.config/openagents/opencode.db`; pass `:memory:` for tests). */
  readonly databasePath?: string | undefined
  /** Isolated OpenCode config directory (defaults to `~/.config/openagents/opencode`). */
  readonly configDir?: string | undefined
  /** Require a non-empty auth header before running inference (default: true). */
  readonly requireAuth?: boolean | undefined
  /** Initial authorization header value (`Bearer oa_at_...` or `Nostr ...`). */
  readonly initialAuthHeader?: string | null | undefined
  /**
   * Optional async auth header refresher invoked proactively before each HTTP inference
   * step (`force: false`) and reactively once on HTTP 401 (`force: true`).
   */
  readonly refreshAuthHeader?:
    | ((opts: { readonly force: boolean }) => Promise<string | null> | string | null)
    | undefined
  /** Event sink receiving normalized OpenAgents turn/tool/streaming events. */
  readonly onEvent?: ((event: OpenAgentsEngineEvent) => void) | undefined
  /** Optional terminal turn hook for Convex persistence. */
  readonly onTurnComplete?: ((turn: ConvexTurnProjection) => Promise<void> | void) | undefined
  /** Optional streaming delta hook for Convex live sync. */
  readonly onStreamDelta?: ((delta: {
    readonly conversationId: string
    readonly sessionId: string
    readonly kind: "text" | "reasoning"
    readonly text: string
  }) => void) | undefined
  /** Optional extra OpenCode Effect plugins (e.g. MCP, custom tools, providers). */
  readonly extraPlugins?: ReadonlyArray<Plugin.Plugin> | undefined
  /** Optional local Psionic inference provider plugin configuration (opt-in). */
  readonly psionic?: PsionicProviderPluginOptions | undefined
  /** Optional SubQ Savant BYOK provider plugin configuration (opt-in). */
  readonly subq?: SubqProviderPluginOptions | undefined
  /** Optional Fireworks AI BYOK provider plugin configuration (opt-in). */
  readonly fireworks?: FireworksProviderPluginOptions | undefined
  /** Optional hillclimbed `oa-worker` harness feature flags (default: all validated mechanisms enabled). */
  readonly harness?: Partial<OaWorkerHarnessConfig> | undefined
  /** Optional FireLoop circuit-breaker configuration (`FireLoopMonitor`, enabled by default, `#14225`). */
  readonly fireLoop?: Partial<FireLoopConfig> | undefined
  /** Optional two-threshold speculative compaction configuration (`false` disables speculative compaction, #14254). */
  readonly speculativeCompaction?: SpeculativeCompactionConfig | false | undefined
  /** Optional base directory for session `tool-outputs/` spills and `terminals/` YAML mirrors (default: `~/.openagents/sessions`, #14255). */
  readonly sessionsDir?: string | undefined
  /** Optional total byte quota across `<sessionsDir>/<sessionId>/tool-outputs/` before LRU pruning (default: `50 MiB`, #14255). */
  readonly toolOutputQuotaBytes?: number | undefined
  /** Optional base directory for persistent session & personal file stores (default: `~/.openagents/stores`, #14256). */
  readonly storesDir?: string | undefined
  /** Optional personal store user scope identifier (default: `"default"`, #14256). */
  readonly personalStoreScope?: string | undefined
  /** Optional per-store SQLite live-bytes quota (default: `100 MiB`, #14256). */
  readonly storeQuotaBytes?: number | undefined
  /** Optional SQLite FTS5 conversation search DB path (default: `~/.openagents/search/conversations.db`, #14256). */
  readonly searchDbPath?: string | undefined
  /** Optional base directory for sanitized `.jsonl` project transcript mirrors (default: `~/.openagents/projects`, #14256). */
  readonly projectsDir?: string | undefined
  /** Optional base directory for Merkle + 256-bit SimHash workspace structural indexes (default: `~/.openagents/index`, #14258). */
  readonly indexDir?: string | undefined
  /** Compress outbound `/api/v1/inference` JSON requests `>= minCompressBytes` with Zstd level 3 (default: true, #14257). */
  readonly enableRequestCompression?: boolean | undefined
  /** Minimum UTF-8 payload byte threshold before compressing `/api/v1/inference` requests (default: `32 KiB`, #14257). */
  readonly minCompressBytes?: number | undefined
  /** Optional fetch implementation override for `prewarmInferenceConnection()` (#14257). */
  readonly prewarmFetchImpl?: typeof fetch | undefined
  /** Cooldown window between `prewarmInferenceConnection()` probes per endpoint (default: `60_000 ms`, #14257). */
  readonly prewarmCooldownMs?: number | undefined
  /** Automatically trigger `prewarmInferenceConnection()` when `setConversation()` switches active sessions (#14257). */
  readonly autoPrewarmOnSessionSwitch?: boolean | undefined
  /** Preserve model-lineage tagged Gemini `thought_signature`s across turns (default: true, #14253). */
  readonly preserveThoughtSignatures?: boolean | undefined
  /** Optional per-HTTP-request telemetry callback for Cloud Neon inference calls (#14263). */
  readonly onNeonTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
  /** Create untitled OpenCode sessions so OpenCode's native `SessionTitle.generate` runs on prompt #1 (#14263). */
  readonly autoTitle?: boolean | undefined
}

interface TrackedToolCall {
  readonly id: string
  readonly name: string
  readonly ticket: number
  readonly startedAtMs: number
  command: string
  filePath: string
  subagentInput?: {
    readonly agent: string
    readonly description: string
    readonly prompt: string
    readonly sessionId: string
  } | undefined
  subagentChildId?: string | undefined
}

interface TrackedSubagentState {
  id: string
  parentSessionId: string
  agent: string
  title: string
  description: string
  prompt: string
  directory: string
  status: EngineSubagentStatus
  startedAtMs: number
  endedAtMs: number | null
  toolCount: number
  currentAction: string
  waitingPermission: boolean
  reply: string
  errorText: string
  activity: Array<EngineSubagentActivityItem>
  nextActSeq: number
}

interface TrackedBackgroundJobState {
  id: string
  sessionId: string
  conversationId: string
  kind: EngineBackgroundJobKind
  status: EngineBackgroundJobStatus
  title: string
  command: string
  shellId: string
  cwd: string
  outputPath: string
  pid: number | null
  exitCode: number | null
  signal: string
  path: string
  model: string
  startedAtMs: number
  endedAtMs: number | null
  outputPreview: string
  output: string
  outputBytes: number
  outputTruncated: boolean
}

interface TrackedShellMeta {
  id: string
  status: string
  command: string
  cwd: string
  file: string
  pid: number | null
  exitCode: number | null
  signal: string
  startedAtMs: number
  endedAtMs: number | null
}

const MAX_TOOL_OUTPUT_CHARS = 32_768
const MAX_JOB_OUTPUT_BYTES = 65_536
const SUBAGENT_PROMPT_PREFIX = "You are a subagent spawned by another session.\n"
const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

const mapJobStatusToSubagentStatus = (raw: unknown): EngineSubagentStatus => {
  if (raw === "running") return "running"
  if (raw === "completed") return "completed"
  if (raw === "cancelled") return "stopped"
  if (raw === "error" || raw === "failed") return "failed"
  return "running"
}

const mapBackgroundJobKind = (raw: unknown): EngineBackgroundJobKind | null => {
  if (raw === "shell" || raw === "image" || raw === "video" || raw === "codemode") return raw
  return null
}

const mapShellStatusToBackgroundJobStatus = (
  raw: unknown,
  exitCode: number | null
): EngineBackgroundJobStatus => {
  if (raw === "running") return "running"
  if (raw === "killed") return "stopped"
  if (raw === "timeout") return "failed"
  if (raw === "exited") return exitCode !== null && exitCode !== 0 ? "failed" : "completed"
  return "running"
}

const stripAnsiEscapes = (raw: string): string => raw.replace(ANSI_ESCAPE_RE, "")

const extractJobTailPreviewLine = (raw: string): string => {
  const clean = stripAnsiEscapes(raw).replace(/\r\n?/g, "\n")
  const lines = clean.split("\n")
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!.trim()
    if (line.length > 0) {
      return line.length > 160 ? `${line.slice(0, 157)}…` : line
    }
  }
  return ""
}

const extractBackgroundOutputPathFromText = (raw: string): string => {
  const match = raw.match(/Output is streaming to:\s*(\S+)/)
  return match?.[1]?.trim() ?? ""
}

const readBoundedTailFromFile = (
  filePath: string,
  maxBytes = MAX_JOB_OUTPUT_BYTES
): { readonly output: string; readonly bytes: number; readonly truncated: boolean } | null => {
  const cleanPath = filePath.trim()
  if (cleanPath.length === 0) return null
  try {
    const stat = fs.statSync(cleanPath)
    if (!stat.isFile()) return null
    const total = stat.size
    if (total <= 0) return { output: "", bytes: 0, truncated: false }
    const start = Math.max(0, total - maxBytes)
    const length = total - start
    const fd = fs.openSync(cleanPath, "r")
    try {
      const buf = Buffer.alloc(length)
      const readBytes = fs.readSync(fd, buf, 0, length, start)
      const text = stripAnsiEscapes(buf.subarray(0, readBytes).toString("utf8"))
      return { output: text, bytes: total, truncated: start > 0 }
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return null
  }
}

const stripSubagentPromptPrefix = (raw: string): string =>
  raw.startsWith(SUBAGENT_PROMPT_PREFIX) ? raw.slice(SUBAGENT_PROMPT_PREFIX.length).trim() : raw.trim()

const extractEpochMs = (val: unknown): number | null => {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) return val
  if (typeof val === "string" && val.trim().length > 0) {
    const parsed = Date.parse(val)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  if (typeof val === "object" && val !== null) {
    const rec = val as Record<string, unknown>
    if (typeof rec["epochMillis"] === "number" && Number.isFinite(rec["epochMillis"])) {
      return rec["epochMillis"]
    }
    if (typeof (val as { toDate?: unknown }).toDate === "function") {
      try {
        const d = (val as { toDate: () => Date }).toDate()
        const t = d.getTime()
        if (Number.isFinite(t) && t > 0) return t
      } catch {
        // ignore
      }
    }
  }
  return null
}

const extractSessionIdFromText = (text: string): string => {
  const m = text.match(/sessionID:\s*(ses_[a-zA-Z0-9_-]+)/)
  return m?.[1] ?? ""
}

const extractLocationDirectory = (raw: unknown): string => {
  if (typeof raw !== "object" || raw === null) return ""
  const rec = raw as Record<string, unknown>
  if (typeof rec["directory"] === "string" && rec["directory"].trim().length > 0) {
    return rec["directory"].trim()
  }
  const nested = rec["location"]
  if (typeof nested === "object" && nested !== null) {
    const dir = (nested as Record<string, unknown>)["directory"]
    if (typeof dir === "string" && dir.trim().length > 0) return dir.trim()
  }
  return ""
}

export const parseSessionContextToSubagentTranscript = (
  items: ReadonlyArray<unknown>,
  fallbackDirectory: string
): {
  readonly prompt: string
  readonly activity: ReadonlyArray<EngineSubagentActivityItem>
  readonly reply: string
  readonly directory: string
  readonly toolCount: number
  readonly currentAction: string
  readonly errorText: string
  readonly lastIdleOutcome: "succeeded" | "failed" | "interrupted" | null
  readonly startedAtMs: number | null
  readonly endedAtMs: number | null
} => {
  let prompt = ""
  let directory = fallbackDirectory
  const activity: Array<EngineSubagentActivityItem> = []
  let reply = ""
  let toolCount = 0
  let currentAction = ""
  let errorText = ""
  let lastIdleOutcome: "succeeded" | "failed" | "interrupted" | null = null
  let startedAtMs: number | null = null
  let endedAtMs: number | null = null
  let seq = 0

  const promoteReplyIfNeeded = () => {
    const trimmed = reply.trim()
    if (trimmed.length > 0) {
      seq += 1
      activity.push({
        id: `sub-said-${seq}`,
        kind: "said",
        text: trimmed,
        running: false
      })
    }
    reply = ""
  }

  for (const raw of items) {
    if (typeof raw !== "object" || raw === null) continue
    const msg = raw as Record<string, unknown>
    const msgType = typeof msg["type"] === "string" ? msg["type"] : ""
    const timeRec =
      typeof msg["time"] === "object" && msg["time"] !== null
        ? (msg["time"] as Record<string, unknown>)
        : null
    const createdMs = extractEpochMs(timeRec?.["created"])
    if (createdMs !== null && startedAtMs === null) {
      startedAtMs = createdMs
    }

    if (msgType === "user") {
      const txt = typeof msg["text"] === "string" ? stripSubagentPromptPrefix(msg["text"]) : ""
      if (txt.length > 0 && prompt.length === 0) {
        prompt = txt
      }
      continue
    }

    if (msgType === "location-switched") {
      const dir = extractLocationDirectory(msg)
      if (dir.length > 0) directory = dir
      continue
    }

    if (msgType === "idle") {
      const outcome = msg["outcome"]
      if (outcome === "succeeded" || outcome === "failed" || outcome === "interrupted") {
        lastIdleOutcome = outcome
      }
      if (createdMs !== null) endedAtMs = createdMs
      continue
    }

    if (msgType !== "assistant") continue

    const msgErr =
      typeof msg["error"] === "object" && msg["error"] !== null
        ? (msg["error"] as Record<string, unknown>)
        : null
    if (typeof msgErr?.["message"] === "string" && msgErr["message"].trim().length > 0) {
      errorText = msgErr["message"].trim()
    }

    const parts = Array.isArray(msg["content"])
      ? msg["content"]
      : Array.isArray(msg["parts"])
        ? msg["parts"]
        : []

    for (const rawPart of parts) {
      if (typeof rawPart !== "object" || rawPart === null) continue
      const part = rawPart as Record<string, unknown>
      const pType = typeof part["type"] === "string" ? part["type"] : ""

      if (pType === "reasoning") {
        const text = typeof part["text"] === "string" ? part["text"].trim() : ""
        if (text.length === 0 || isOpaqueSubqReasoningToken(text)) continue
        promoteReplyIfNeeded()
        seq += 1
        activity.push({
          id: `sub-thought-${seq}`,
          kind: "thought",
          text,
          running: false
        })
        continue
      }

      if (pType === "tool") {
        promoteReplyIfNeeded()
        const id = typeof part["id"] === "string" && part["id"].length > 0 ? part["id"] : `sub-tool-${++seq}`
        const name = typeof part["name"] === "string" ? part["name"] : "tool"
        const state =
          typeof part["state"] === "object" && part["state"] !== null
            ? (part["state"] as Record<string, unknown>)
            : null
        const status = typeof state?.["status"] === "string" ? state["status"] : "completed"
        const input =
          typeof state?.["input"] === "object" && state["input"] !== null
            ? (state["input"] as Record<string, unknown>)
            : {}
        const formatted = formatToolCommandLabel(name, input)
        const isRunning = status === "running" || status === "streaming"
        const isFailed = status === "error"
        const output = extractToolContentText(state?.["content"])
        const meta =
          typeof state?.["metadata"] === "object" && state["metadata"] !== null
            ? (state["metadata"] as Record<string, unknown>)
            : null
        const partTime =
          typeof part["time"] === "object" && part["time"] !== null
            ? (part["time"] as Record<string, unknown>)
            : null
        const pStart = extractEpochMs(partTime?.["ran"] ?? partTime?.["created"])
        const pEnd = extractEpochMs(partTime?.["completed"])
        const durationMs =
          pStart !== null && pEnd !== null && pEnd >= pStart ? pEnd - pStart : undefined

        toolCount += 1
        if (isRunning) {
          currentAction = formatted.command
        }

        if (name === "read") {
          activity.push({
            id,
            kind: "view",
            path: formatted.filePath || "file",
            found: !isFailed,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        } else if (name === "subagent") {
          const childId =
            (typeof meta?.["sessionID"] === "string" ? meta["sessionID"] : "") ||
            extractSessionIdFromText(output)
          const subAgent = typeof input["agent"] === "string" ? input["agent"] : ""
          const subDesc = typeof input["description"] === "string" ? input["description"] : formatted.command
          activity.push({
            id,
            kind: "subagent",
            ...(childId.length > 0 ? { subagentId: childId } : {}),
            ...(subAgent.length > 0 ? { agent: subAgent } : {}),
            description: subDesc,
            status: isFailed ? "failed" : isRunning ? "running" : "completed",
            output,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        } else {
          const exitCode = isFailed
            ? 1
            : typeof meta?.["exit"] === "number"
              ? meta["exit"]
              : 0
          const timedOut = meta?.["timeout"] === true
          const errRec =
            typeof state?.["error"] === "object" && state["error"] !== null
              ? (state["error"] as Record<string, unknown>)
              : null
          const errMsg = typeof errRec?.["message"] === "string" ? errRec["message"] : ""
          activity.push({
            id,
            kind: "command",
            command: formatted.command,
            exit: isRunning ? null : exitCode,
            timedOut,
            output: output || errMsg,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        }
        continue
      }

      if (pType === "text") {
        const text = typeof part["text"] === "string" ? part["text"] : ""
        if (text.length > 0) {
          reply += text
        }
      }
    }
  }

  return {
    prompt,
    activity,
    reply: reply.trim(),
    directory,
    toolCount,
    currentAction,
    errorText,
    lastIdleOutcome,
    startedAtMs,
    endedAtMs
  }
}

/**
 * Extracts completed autonomous parent wakeup turns (triggered by synthetic `<background-result>`
 * subagent completion notifications) from an OpenCode v2 parent session context.
 * Used both to reconcile missed wakeups on hydration and to persist background chat wakeups.
 */
export const parseSessionContextToAutonomousWakeups = (
  contextMessages: ReadonlyArray<unknown>,
  skipTrailingUnfinished = false
): ReadonlyArray<EngineAutonomousWakeupTurn> => {
  const wakeups: Array<EngineAutonomousWakeupTurn> = []
  let inWakeupSegment = false
  let seq = 0
  let current: {
    id: string
    createdMs: number
    completedMs: number | null
    activity: Array<EngineSubagentActivityItem>
    reply: string
    errorText: string
    acknowledgedQuietly: boolean
  } | null = null

  const promoteReplyIfNeeded = () => {
    if (!current) return
    const trimmed = current.reply.trim()
    if (trimmed.length > 0) {
      current.acknowledgedQuietly = false
      seq += 1
      current.activity.push({
        id: `wakeup-said-${seq}`,
        kind: "said",
        text: trimmed,
        running: false
      })
      current.reply = ""
    }
  }

  const finalizeCurrent = (
    ending: "finished" | "interrupted" | "error",
    endedAtMs: number | null
  ) => {
    if (!current) return
    const text = current.reply.trim()
    const isQuietAck =
      current.acknowledgedQuietly &&
      text.length === 0 &&
      current.errorText.length === 0 &&
      ending === "finished"
    if (isQuietAck || text.length > 0 || current.activity.length > 0 || current.errorText.length > 0) {
      const effectiveEnd = endedAtMs ?? current.completedMs
      const durationMs =
        effectiveEnd !== null && effectiveEnd >= current.createdMs
          ? effectiveEnd - current.createdMs
          : null
      wakeups.push({
        id: current.id,
        text,
        activity: current.activity,
        errorText: current.errorText,
        ending: isQuietAck
          ? "acknowledged"
          : current.errorText.length > 0 && ending === "finished"
            ? "error"
            : ending,
        ...(isQuietAck ? { acknowledgedQuietly: true } : {}),
        createdMs: current.createdMs,
        durationMs
      })
    }
    current = null
    inWakeupSegment = false
  }

  for (const raw of contextMessages) {
    if (typeof raw !== "object" || raw === null) continue
    const msg = raw as Record<string, unknown>
    const msgType = typeof msg["type"] === "string" ? msg["type"] : ""
    const timeRec =
      typeof msg["time"] === "object" && msg["time"] !== null
        ? (msg["time"] as Record<string, unknown>)
        : null
    const createdMs = extractEpochMs(timeRec?.["created"]) ?? Date.now()

    if (msgType === "user") {
      if (current && current.completedMs !== null) {
        finalizeCurrent("finished", current.completedMs)
      } else {
        current = null
        inWakeupSegment = false
      }
      continue
    }

    if (msgType === "synthetic") {
      const meta =
        typeof msg["metadata"] === "object" && msg["metadata"] !== null
          ? (msg["metadata"] as Record<string, unknown>)
          : null
      const synthText = typeof msg["text"] === "string" ? msg["text"] : ""
      const isSubagentTrigger =
        meta?.["source"] === "subagent" || synthText.includes("<background-result")
      if (isSubagentTrigger) {
        if (current && current.completedMs !== null) {
          finalizeCurrent("finished", current.completedMs)
        }
        inWakeupSegment = true
      }
      continue
    }

    if (msgType === "idle") {
      if (current) {
        const outcome = msg["outcome"]
        const ending: "finished" | "interrupted" | "error" =
          outcome === "failed"
            ? "error"
            : outcome === "interrupted"
              ? "interrupted"
              : "finished"
        finalizeCurrent(ending, extractEpochMs(timeRec?.["created"]))
      } else {
        inWakeupSegment = false
      }
      continue
    }

    if (msgType !== "assistant" || !inWakeupSegment) continue

    const rawId =
      typeof msg["id"] === "string" && msg["id"].trim().length > 0
        ? msg["id"].trim()
        : `wakeup-${createdMs}-${++seq}`
    const completedMs = extractEpochMs(timeRec?.["completed"])
    if (!current) {
      current = {
        id: rawId,
        createdMs,
        completedMs,
        activity: [],
        reply: "",
        errorText: "",
        acknowledgedQuietly: false
      }
    } else if (completedMs !== null) {
      current.completedMs = completedMs
    }

    const msgErr =
      typeof msg["error"] === "object" && msg["error"] !== null
        ? (msg["error"] as Record<string, unknown>)
        : null
    if (typeof msgErr?.["message"] === "string" && msgErr["message"].trim().length > 0) {
      current.errorText = msgErr["message"].trim()
    }

    const parts = Array.isArray(msg["content"])
      ? msg["content"]
      : Array.isArray(msg["parts"])
        ? msg["parts"]
        : []

    for (const rawPart of parts) {
      if (typeof rawPart !== "object" || rawPart === null) continue
      const part = rawPart as Record<string, unknown>
      const pType = typeof part["type"] === "string" ? part["type"] : ""

      if (pType === "reasoning") {
        const text = typeof part["text"] === "string" ? part["text"].trim() : ""
        if (text.length === 0 || isOpaqueSubqReasoningToken(text)) continue
        promoteReplyIfNeeded()
        seq += 1
        current.activity.push({
          id: `wakeup-thought-${seq}`,
          kind: "thought",
          text,
          running: false
        })
        continue
      }

      if (pType === "tool") {
        promoteReplyIfNeeded()
        const id =
          typeof part["id"] === "string" && part["id"].length > 0
            ? part["id"]
            : `wakeup-tool-${++seq}`
        const name = typeof part["name"] === "string" ? part["name"] : "tool"
        const state =
          typeof part["state"] === "object" && part["state"] !== null
            ? (part["state"] as Record<string, unknown>)
            : null
        const status = typeof state?.["status"] === "string" ? state["status"] : "completed"
        const input =
          typeof state?.["input"] === "object" && state["input"] !== null
            ? (state["input"] as Record<string, unknown>)
            : {}
        const formatted = formatToolCommandLabel(name, input)
        const isRunning = status === "running" || status === "streaming"
        const isFailed = status === "error"
        const output = extractToolContentText(state?.["content"])
        const meta =
          typeof state?.["metadata"] === "object" && state["metadata"] !== null
            ? (state["metadata"] as Record<string, unknown>)
            : null
        const partTime =
          typeof part["time"] === "object" && part["time"] !== null
            ? (part["time"] as Record<string, unknown>)
            : null
        const pStart = extractEpochMs(partTime?.["ran"] ?? partTime?.["created"])
        const pEnd = extractEpochMs(partTime?.["completed"])
        const durationMs =
          pStart !== null && pEnd !== null && pEnd >= pStart ? pEnd - pStart : undefined

        if (name === "ack_notification" && !isFailed && output.trim() === "Acknowledged.") {
          current.acknowledgedQuietly = true
          continue
        }
        if (name === "read") {
          current.activity.push({
            id,
            kind: "view",
            path: formatted.filePath || "file",
            found: !isFailed,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        } else if (name === "subagent") {
          const childId =
            (typeof meta?.["sessionID"] === "string" ? meta["sessionID"].trim() : "") ||
            (typeof input["sessionID"] === "string" ? input["sessionID"].trim() : "") ||
            extractSessionIdFromText(output)
          current.activity.push({
            id,
            kind: "subagent",
            ...(childId.length > 0 ? { subagentId: childId } : {}),
            agent: typeof input["agent"] === "string" ? input["agent"].trim() : "general",
            description:
              typeof input["description"] === "string" ? input["description"].trim() : "Subagent",
            status: isFailed ? "failed" : isRunning ? "running" : "completed",
            output,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        } else {
          const exitCode = isFailed
            ? 1
            : typeof meta?.["exit"] === "number"
              ? meta["exit"]
              : 0
          const timedOut = meta?.["timeout"] === true
          const errRec =
            typeof state?.["error"] === "object" && state["error"] !== null
              ? (state["error"] as Record<string, unknown>)
              : null
          const errMsg = typeof errRec?.["message"] === "string" ? errRec["message"] : ""
          current.activity.push({
            id,
            kind: "command",
            command: formatted.command,
            exit: isRunning ? null : exitCode,
            timedOut,
            output: output || errMsg,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        }
        continue
      }

      if (pType === "text") {
        const text = typeof part["text"] === "string" ? part["text"] : ""
        if (text.length > 0) {
          current.reply += text
        }
      }
    }
  }

  if (current && !skipTrailingUnfinished && current.completedMs !== null) {
    finalizeCurrent("finished", current.completedMs)
  }

  return wakeups
}

const defaultConfigBaseDir = (): string => {
  const xdg = process.env["XDG_CONFIG_HOME"]?.trim() ?? ""
  if (xdg.length > 0) return path.join(xdg, "openagents")
  return path.join(os.homedir(), ".config", "openagents")
}

const canonicalDir = (raw: string): string => {
  const resolved = path.resolve(raw)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

const formatToolCommandLabel = (name: string, input: Record<string, unknown>): {
  readonly command: string
  readonly filePath: string
} => {
  const str = (key: string): string => {
    const val = input[key]
    return typeof val === "string" ? val.trim() : ""
  }
  if (name === "shell" || name === "bash") {
    const cmd = str("command")
    return { command: cmd || "shell", filePath: "" }
  }
  const fp = str("filePath") || str("file_path") || str("path") || str("directory")
  if (name === "read") return { command: fp ? `Read ${fp}` : "Read", filePath: fp }
  if (name === "edit") return { command: fp ? `Edit ${fp}` : "Edit", filePath: fp }
  if (name === "write") return { command: fp ? `Write ${fp}` : "Write", filePath: fp }
  if (name === "patch") return { command: fp ? `Patch ${fp}` : "Apply patch", filePath: fp }
  if (name === "glob") {
    const pat = str("pattern")
    return { command: pat ? `Glob ${pat}` : "Glob", filePath: fp }
  }
  if (name === "grep") {
    const pat = str("pattern")
    return { command: pat ? `Grep ${pat}` : "Grep", filePath: fp }
  }
  const summary = fp || str("query") || str("url") || str("description")
  return { command: summary ? `${name} ${summary}` : name, filePath: fp }
}

const extractToolContentText = (content: unknown): string => {
  if (!Array.isArray(content)) return ""
  const chunks: Array<string> = []
  for (const part of content) {
    if (typeof part !== "object" || part === null) continue
    const rec = part as Record<string, unknown>
    if (rec["type"] === "text" && typeof rec["text"] === "string") {
      chunks.push(rec["text"])
    }
  }
  const joined = chunks.join("\n")
  return joined.length > MAX_TOOL_OUTPUT_CHARS
    ? `${joined.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…(truncated)`
    : joined
}

export const parseModelRef = (
  rawModel?: string | undefined
): Model.Ref => {
  const clean = rawModel?.trim() ?? ""
  const lower = clean.toLowerCase()
  if (isSubqModelId(lower)) {
    return Model.Ref.make({
      providerID: Provider.ID.make(SUBQ_PROVIDER_ID),
      id: Model.ID.make(resolveSubqModelId(clean))
    })
  }
  if (isFireworksModelId(lower)) {
    if (isFireworksDeepSeekUltrafastModelId(lower)) {
      return Model.Ref.make({
        providerID: Provider.ID.make(FIREWORKS_PROVIDER_ID),
        id: Model.ID.make(FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID)
      })
    }
    const stripped = lower.startsWith(`${FIREWORKS_PROVIDER_ID}/`)
      ? clean.slice(FIREWORKS_PROVIDER_ID.length + 1).trim()
      : clean
    return Model.Ref.make({
      providerID: Provider.ID.make(FIREWORKS_PROVIDER_ID),
      id: Model.ID.make(stripped || FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID)
    })
  }
  if (isPsionicErgoModelId(lower) || lower === "ergo" || lower === "oa:ergo") {
    return Model.Ref.make({
      providerID: Provider.ID.make(PSIONIC_PROVIDER_ID),
      id: Model.ID.make(PSIONIC_ERGO_MODEL_ID)
    })
  }
  if (
    lower === "local" ||
    lower === "oa:local" ||
    lower === "inkling" ||
    lower === DEFAULT_PSIONIC_MODEL_ID ||
    lower.startsWith(`${DEFAULT_PSIONIC_MODEL_ID}-`) ||
    lower.startsWith(`${PSIONIC_PROVIDER_ID}/`)
  ) {
    return Model.Ref.make({
      providerID: Provider.ID.make(PSIONIC_PROVIDER_ID),
      id: Model.ID.make(DEFAULT_PSIONIC_MODEL_ID)
    })
  }
  if (
    clean.length === 0 ||
    clean === "default" ||
    clean === "auto" ||
    clean === "cloud" ||
    clean === "neon" ||
    clean === "gemini-4-neon" ||
    clean === "oa:gemini-4-neon" ||
    clean === "google/gemini-4-neon" ||
    clean === "openagents/google/gemini-4-neon"
  ) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(DEFAULT_NEON_MODEL_ID)
    })
  }
  if (clean.startsWith(`${OPENAGENTS_PROVIDER_ID}/`)) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(clean.slice(OPENAGENTS_PROVIDER_ID.length + 1))
    })
  }
  if (clean.startsWith("google/gemini-")) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(clean)
    })
  }
  if (clean.startsWith("gemini-")) {
    return Model.Ref.make({
      providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
      id: Model.ID.make(`google/${clean}`)
    })
  }
  const slash = clean.indexOf("/")
  if (slash > 0 && slash < clean.length - 1) {
    return Model.Ref.make({
      providerID: Provider.ID.make(clean.slice(0, slash)),
      id: Model.ID.make(clean.slice(slash + 1))
    })
  }
  return Model.Ref.make({
    providerID: Provider.ID.make(OPENAGENTS_PROVIDER_ID),
    id: Model.ID.make(clean)
  })
}

const normalizeBase64ForAttachment = (raw: string): string => {
  let cleaned = raw.trim()
  if (cleaned.startsWith("data:")) {
    const comma = cleaned.indexOf(",")
    if (comma >= 0) cleaned = cleaned.slice(comma + 1)
  }
  cleaned = cleaned.replace(/\s+/g, "")
  const rem = cleaned.length % 4
  if (rem > 0) cleaned += "=".repeat(4 - rem)
  return cleaned
}

/**
 * Creates a scoped Effect `Layer` providing `OpenCode.Service` preconfigured with
 * OpenAgents' Neon provider and Convex sync Effect plugins (zero custom sandbox overlays;
 * uses OpenCode's native security and permission handling).
 */
export const makeOpenAgentsOpenCodeLayer = (
  options: OpenAgentsEngineOptions & {
    readonly resolveConversationId: (sessionId: string) => string | null
    readonly getAuthHeader: () => string | null
    readonly getCwd?: ((sessionID?: string) => string) | undefined
    readonly getPinnedContext?: (() => string) | undefined
    readonly getTimezone?: (() => string) | undefined
    readonly getActiveProviderAndContext?: ((sessionID?: string) => ActiveProviderAndContext) | undefined
    readonly harnessDiagnostics?: OaHarnessDiagnostics | undefined
    readonly isManualCompactionInFlight?: ((sessionID?: string) => boolean) | undefined
    readonly onCompactionCompleted?: ((sessionID: string) => void) | undefined
    readonly onFireLoopHalt?: ((event: FireLoopHaltEvent) => void) | undefined
    readonly onSamplingRepeatBumpChange?: ((sessionID: string, active: boolean, level?: 0 | 1 | 2) => void) | undefined
    readonly registerTurnHaltReset?: ((resetFn: (sessionID: string) => void) => void) | undefined
    readonly isAutonomousTurn?: ((sessionID: string) => boolean) | undefined
    readonly onTurnAcknowledged?: ((sessionID: string) => void) | undefined
    readonly dynamicToolRegistry?: DynamicToolRegistry | undefined
    readonly onNeonTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
    readonly onStreamLoopAborted?:
      | ((info: {
          readonly sessionId?: string | undefined
          readonly reason: string
          readonly channel: "text" | "tool_json"
        }) => void)
      | undefined
    readonly onStreamPhaseChange?:
      | ((
          sessionId: string | undefined,
          phase: "no_output" | "thinking" | "tool_call" | "streaming"
        ) => void)
      | undefined
    readonly registerActiveStreamCanceller?:
      | ((sessionId: string, cancel: (() => void) | null) => void)
      | undefined
    readonly consumeLatestStepReasoningTokens?: ((sessionID: string) => number | undefined) | undefined
    readonly hasPendingSessionApproval?: ((sessionID: string) => boolean) | undefined
    readonly lspWorkspaceManager?: LspWorkspaceManager | undefined
  }
) => {
  const baseCfg = defaultConfigBaseDir()
  const defaultConfigDir = path.join(baseCfg, "opencode")
  const databasePath = options.databasePath ?? path.join(baseCfg, "opencode.db")
  const configDir =
    typeof options.configDir === "string" && options.configDir.trim().length > 0
      ? options.configDir.trim()
      : defaultConfigDir
  const isCustomConfigDir = path.resolve(configDir) !== path.resolve(defaultConfigDir)
  const effectiveSessionsDir =
    options.sessionsDir ?? (isCustomConfigDir ? path.join(configDir, "sessions") : undefined)
  const effectiveStoresDir =
    options.storesDir ?? (isCustomConfigDir ? path.join(configDir, "stores") : undefined)
  const effectiveProjectsDir =
    options.projectsDir ?? (isCustomConfigDir ? path.join(configDir, "projects") : undefined)
  const effectiveIndexDir =
    options.indexDir ?? (isCustomConfigDir ? path.join(configDir, "index") : undefined)
  const effectiveSearchDbPath =
    options.searchDbPath ??
    (isCustomConfigDir ? path.join(configDir, "agent", "conversation-search.sqlite") : undefined)
  const apiOrigin = (options.apiOrigin?.trim() || "https://openagents.com").replace(/\/+$/, "")

  fs.mkdirSync(configDir, { recursive: true })
  if (databasePath !== ":memory:") {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true })
  }

  const resolvedHarness = resolveOaWorkerHarnessConfig(options.harness)

  const neonPlugin = createNeonProviderPlugin({
    getApiOrigin: () => apiOrigin,
    ...(options.inferenceUrl !== undefined ? { getInferenceUrl: () => options.inferenceUrl ?? "" } : {}),
    getAuthHeader: options.getAuthHeader,
    ...(options.refreshAuthHeader !== undefined
      ? { refreshAuthHeader: options.refreshAuthHeader }
      : {}),
    requireAuth: options.requireAuth,
    ...(options.getPinnedContext !== undefined ? { getPinnedContext: options.getPinnedContext } : {}),
    ...(options.onNeonTelemetry !== undefined ? { onTelemetry: options.onNeonTelemetry } : {}),
    ...(options.enableRequestCompression !== undefined
      ? { enableRequestCompression: options.enableRequestCompression }
      : {}),
    ...(options.minCompressBytes !== undefined
      ? { minCompressBytes: options.minCompressBytes }
      : {}),
    ...(options.preserveThoughtSignatures !== undefined
      ? { preserveThoughtSignatures: options.preserveThoughtSignatures }
      : {}),
    enableStreamLoopGuard: resolvedHarness.enabled && resolvedHarness.streamLoopGuard,
    ...(options.onStreamLoopAborted !== undefined
      ? { onStreamLoopAborted: options.onStreamLoopAborted }
      : {}),
    ...(options.onStreamPhaseChange !== undefined
      ? { onStreamPhaseChange: options.onStreamPhaseChange }
      : {}),
    ...(options.registerActiveStreamCanceller !== undefined
      ? { registerActiveStreamCanceller: options.registerActiveStreamCanceller }
      : {}),
    includeDefaultSystemNotice: !resolvedHarness.enabled
  })

  const harnessPlugin = createOaWorkerHarnessPlugin({
    getCwd: options.getCwd ?? (() => options.cwd),
    ...(options.getPinnedContext !== undefined ? { getPinnedContext: options.getPinnedContext } : {}),
    ...(options.getTimezone !== undefined ? { getTimezone: options.getTimezone } : {}),
    ...(options.getActiveProviderAndContext !== undefined
      ? { getActiveProviderAndContext: options.getActiveProviderAndContext }
      : {}),
    config: resolvedHarness,
    ...(options.harnessDiagnostics !== undefined ? { diagnostics: options.harnessDiagnostics } : {}),
    ...(options.isManualCompactionInFlight !== undefined
      ? { isManualCompactionInFlight: options.isManualCompactionInFlight }
      : {}),
    ...(options.onCompactionCompleted !== undefined
      ? { onCompactionCompleted: options.onCompactionCompleted }
      : {}),
    ...(options.onFireLoopHalt !== undefined ? { onFireLoopHalt: options.onFireLoopHalt } : {}),
    ...(options.onSamplingRepeatBumpChange !== undefined
      ? { onSamplingRepeatBumpChange: options.onSamplingRepeatBumpChange }
      : {}),
    ...(options.registerTurnHaltReset !== undefined
      ? { registerTurnHaltReset: options.registerTurnHaltReset }
      : {}),
    ...(options.isAutonomousTurn !== undefined ? { isAutonomousTurn: options.isAutonomousTurn } : {}),
    ...(options.onTurnAcknowledged !== undefined ? { onTurnAcknowledged: options.onTurnAcknowledged } : {}),
    ...(options.dynamicToolRegistry !== undefined ? { dynamicToolRegistry: options.dynamicToolRegistry } : {}),
    ...(options.speculativeCompaction !== undefined
      ? { speculativeCompaction: options.speculativeCompaction }
      : {}),
    ...(effectiveSessionsDir !== undefined ? { sessionsDir: effectiveSessionsDir } : {}),
    ...(options.toolOutputQuotaBytes !== undefined
      ? { toolOutputQuotaBytes: options.toolOutputQuotaBytes }
      : {}),
    ...(effectiveStoresDir !== undefined ? { storesDir: effectiveStoresDir } : {}),
    ...(options.personalStoreScope !== undefined
      ? { personalStoreScope: options.personalStoreScope }
      : {}),
    ...(options.storeQuotaBytes !== undefined ? { storeQuotaBytes: options.storeQuotaBytes } : {}),
    ...(effectiveSearchDbPath !== undefined ? { searchDbPath: effectiveSearchDbPath } : {}),
    ...(effectiveProjectsDir !== undefined ? { projectsDir: effectiveProjectsDir } : {}),
    ...(effectiveIndexDir !== undefined ? { indexDir: effectiveIndexDir } : {}),
    ...(options.consumeLatestStepReasoningTokens !== undefined
      ? { consumeLatestStepReasoningTokens: options.consumeLatestStepReasoningTokens }
      : {}),
    ...(options.hasPendingSessionApproval !== undefined
      ? { hasPendingSessionApproval: options.hasPendingSessionApproval }
      : {}),
    ...(options.lspWorkspaceManager !== undefined
      ? { lspWorkspaceManager: options.lspWorkspaceManager }
      : {}),
    resolveConversationId: options.resolveConversationId
  })

  const convexPlugin = createConvexSyncPlugin({
    resolveConversationId: options.resolveConversationId,
    ...(options.onStreamDelta !== undefined ? { onStreamDelta: options.onStreamDelta } : {}),
    ...(options.onTurnComplete !== undefined ? { onTurnComplete: options.onTurnComplete } : {})
  })

  const psionicPlugins = options.psionic
    ? [createPsionicProviderPlugin(options.psionic)]
    : []
  const subqPlugins = options.subq
    ? [createSubqProviderPlugin(options.subq)]
    : []

  const fireworksPlugins = options.fireworks
    ? [createFireworksProviderPlugin(options.fireworks)]
    : []

  return OpenCode.layer({
    app: { name: "openagents", version: "1.0.0" },
    database: { path: databasePath },
    config: {
      directory: configDir,
      project: false,
      claude: false,
      content: JSON.stringify({
        model: `${OPENAGENTS_PROVIDER_ID}/${DEFAULT_NEON_MODEL_ID}`,
        ...(options.psionic !== undefined
          ? {
              // Use percentage buffer (10% of active context window) + bounded recent tail (`keep.tokens: 2048`
              // instead of OpenCode's 15,000-token default) so 32K/16K/8K local Inkling frees >= 50% of the
              // context window on compaction (landing <= 12K tokens) and never double-compacts 1–2 turns later (#14223).
              compaction: {
                buffer: "10%",
                background: false,
                keep: { tokens: 2048 }
              }
            }
          : {})
      })
    },
    instructions: { claude: false },
    fs: { filewatcher: false, fff: false },
    plugins: [
      neonPlugin,
      ...psionicPlugins,
      ...subqPlugins,
      ...fireworksPlugins,
      harnessPlugin,
      convexPlugin,
      ...(options.extraPlugins ?? [])
    ]
  })
}

export class OpenAgentsEngine {
  private readonly options: OpenAgentsEngineOptions
  private readonly apiOrigin: string
  private readonly databasePath: string
  private readonly configDir: string
  private readonly effectiveSessionsDir: string | undefined
  private readonly effectiveProjectsDir: string | undefined
  private readonly effectiveSearchDbPath: string | undefined
  private readonly requireAuth: boolean

  private cwd: string
  private selectedModel: string = DEFAULT_NEON_MODEL_ID
  private lastRequestedModel: string = DEFAULT_NEON_MODEL_ID
  private authHeader: string | null
  private pinnedContext = ""
  private timezoneOverride = ""

  private hostScope: Scope.Closeable | null = null
  private opencode: OpenCode.Interface | null = null
  private bootPromise: Promise<OpenCode.Interface> | null = null
  private closed = false

  private activeConversationId = ""
  private activeSessionId: Session.ID | null = null
  private nextTicket = 1

  private readonly managedSessions = new Set<string>()
  private readonly activeSessions = new Set<string>()
  private readonly autonomousSessions = new Set<string>()
  private readonly acknowledgedSessions = new Set<string>()
  private readonly activeTurnDoneBySession = new Map<
    string,
    { readonly promise: Promise<void>; readonly resolve: () => void }
  >()
  private readonly convToSession = new Map<string, Session.ID>()
  private readonly sessionToConv = new Map<string, string>()
  private readonly sessionCwd = new Map<string, string>()
  private readonly sessionModel = new Map<string, string>()
  private readonly seededRecallConversations = new Set<string>()
  private readonly trackedToolsBySession = new Map<string, Map<string, TrackedToolCall>>()
  private readonly subagents = new Map<string, TrackedSubagentState>()
  private readonly subagentTrackedTools = new Map<string, Map<string, TrackedToolCall>>()
  private readonly backgroundJobs = new Map<string, TrackedBackgroundJobState>()
  private readonly shellInfoById = new Map<string, TrackedShellMeta>()
  private readonly recentTools: Array<{ readonly name: string; readonly command: string; readonly ok: boolean; readonly atMs: number }> = []
  private readonly harnessDiagnostics: OaHarnessDiagnostics = createEmptyHarnessDiagnostics()
  private readonly dynamicToolRegistry = new DynamicToolRegistry()
  private readonly lspWorkspaceManager = new LspWorkspaceManager()
  private readonly manualCompactionSessions = new Set<string>()
  private readonly manualCompactionWaiters = new Map<string, () => void>()
  private readonly fireLoopMonitor: FireLoopMonitorApi
  private readonly fireLoopHaltedSessions = new Set<string>()
  private readonly fireLoopHaltReasonBySession = new Map<string, string>()
  private readonly fireLoopHaltSummaryBySession = new Map<string, string>()
  private readonly fireLoopReplyEmittedSessions = new Set<string>()
  private readonly emptyOutputStreakBySession = new Map<string, { sig: string; count: number }>()
  private readonly samplingRepeatBumpLevelBySession = new Map<string, 1 | 2>()
  private readonly activeStreamPhaseBySession = new Map<
    string,
    "no_output" | "thinking" | "tool_call" | "streaming"
  >()
  private readonly activeStreamCancellerBySession = new Map<string, () => void>()
  private readonly preemptedSteerSessions = new Set<string>()
  private readonly latestStepReasoningTokensBySession = new Map<string, number>()
  private readonly pendingApprovalSessions = new Set<string>()
  private harnessTurnHaltResetter: ((sessionID: string) => void) | null = null
  private localTelemetry: PsionicTurnTelemetry | null = null
  private readonly lastPrewarmAtByEndpoint = new Map<string, number>()
  private readonly inFlightPrewarmByEndpoint = new Map<string, Promise<InferencePrewarmResult>>()
  private readonly turnPerfBySession = new Map<
    string,
    {
      startPerfMs: number
      firstDeltaPerfMs: number | null
      lastDeltaPerfMs: number | null
      deltaChunks: number
      llmCalls: number
      firstTtftMs: number
      sumDecodeMs: number
      sumOutputTokens: number
      sumReasoningTokens: number
      promptTokens: number
      cachedTokens: number
      dsparkActive: boolean
      avgAccept?: number | undefined
      sumRequestRawBytes: number
      sumRequestWireBytes: number
      sumCompressMs: number
      model: string
      usageOutputTokens: number
      usageReasoningTokens: number
      usagePromptTokens: number
      usageCachedTokens: number
    }
  >()
  private usage: EngineUsageSnapshot = {
    sessionId: "",
    model: DEFAULT_NEON_MODEL_ID,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0
  }

  constructor(options: OpenAgentsEngineOptions) {
    this.options = options
    const baseCfg = defaultConfigBaseDir()
    const defaultConfigDir = path.join(baseCfg, "opencode")
    this.cwd = options.cwd.trim().length > 0 ? canonicalDir(options.cwd) : process.cwd()
    this.apiOrigin = (options.apiOrigin?.trim() || "https://openagents.com").replace(/\/+$/, "")
    this.databasePath = options.databasePath ?? path.join(baseCfg, "opencode.db")
    this.configDir =
      typeof options.configDir === "string" && options.configDir.trim().length > 0
        ? options.configDir.trim()
        : defaultConfigDir
    const isCustomConfigDir = path.resolve(this.configDir) !== path.resolve(defaultConfigDir)
    this.effectiveSessionsDir =
      options.sessionsDir ?? (isCustomConfigDir ? path.join(this.configDir, "sessions") : undefined)
    this.effectiveProjectsDir =
      options.projectsDir ?? (isCustomConfigDir ? path.join(this.configDir, "projects") : undefined)
    this.effectiveSearchDbPath =
      options.searchDbPath ??
      (isCustomConfigDir
        ? path.join(this.configDir, "agent", "conversation-search.sqlite")
        : undefined)
    this.requireAuth = options.requireAuth !== false
    this.authHeader = options.initialAuthHeader?.trim() || null
    this.fireLoopMonitor = makeFireLoopMonitor(options.fireLoop)
  }

  getCwd(): string {
    return this.cwd
  }

  getModel(): string {
    return this.selectedModel
  }

  setModel(model: string): void {
    const clean = model.trim()
    if (clean.length > 0) {
      this.selectedModel = clean
      this.lastRequestedModel = clean
      this.usage = { ...this.usage, model: clean }
    }
  }

  getDynamicToolRegistry(): DynamicToolRegistry {
    return this.dynamicToolRegistry
  }

  async connectDynamicNamespace(registration: DynamicNamespaceRegistration): Promise<void> {
    await this.dynamicToolRegistry.connectNamespace(registration)
  }

  async disconnectDynamicNamespace(namespace: string): Promise<boolean> {
    return this.dynamicToolRegistry.disconnectNamespace(namespace)
  }

  /**
   * Reconciles Convex-synced cloud conversations into the local SQLite FTS5 search index
   * (`source: 'cloud'`), skipping unchanged `content_fingerprint` rows (#14256).
   */
  syncCloudConversationsToSearchIndex(
    conversations: ReadonlyArray<Omit<IndexConversationInput, "source">>
  ): { readonly total: number; readonly reindexedCount: number } {
    const dbPath = resolveOpenAgentsSearchDbPath(this.effectiveSearchDbPath)
    const idx = new ConversationSearchIndex(dbPath)
    try {
      return idx.upsertBatch(
        conversations.map((c) => ({
          ...c,
          source: "cloud" as const
        }))
      )
    } finally {
      idx.close()
    }
  }

  getDiagnostics(): EngineDiagnosticsSnapshot {
    return {
      cwd: this.cwd,
      model: this.selectedModel,
      activeConversationId: this.activeConversationId,
      activeSessionId: this.activeSessionId,
      turnActive: this.activeSessionId
        ? this.activeSessions.has(this.activeSessionId)
        : this.activeSessions.size > 0,
      usage: this.usage,
      recentTools: [...this.recentTools],
      harness: { ...this.harnessDiagnostics },
      localTelemetry: this.localTelemetry
    }
  }

  getLocalTelemetry(): PsionicTurnTelemetry | null {
    return this.localTelemetry
  }

  getHarnessDiagnostics(): OaHarnessDiagnostics {
    return { ...this.harnessDiagnostics }
  }

  isTurnActive(conversationId?: string): boolean {
    if (conversationId !== undefined) {
      const clean = conversationId.trim()
      if (clean.length === 0) return false
      const sid = this.convToSession.get(clean)
      return sid !== undefined && this.activeSessions.has(sid)
    }
    return this.activeSessions.size > 0
  }

  setAuthHeader(header: string | null): void {
    const clean = header?.trim() ?? ""
    this.authHeader = clean.length > 0 ? clean : null
  }

  setAccessToken(token: string | null): void {
    const clean = token?.trim() ?? ""
    this.authHeader = clean.length > 0 ? `Bearer ${clean}` : null
  }

  setPinnedContext(pinned: string): void {
    this.pinnedContext = pinned
  }

  setTimezone(timezone: string): void {
    this.timezoneOverride = timezone.trim()
  }

  setCwd(nextCwd: string): boolean {
    if (this.activeSessionId && this.activeSessions.has(this.activeSessionId)) return false
    const trimmed = nextCwd.trim()
    if (trimmed.length === 0) return false
    const canonical = canonicalDir(trimmed)
    try {
      if (!fs.statSync(canonical).isDirectory()) return false
    } catch {
      return false
    }
    if (canonical === this.cwd) return true
    this.cwd = canonical
    if (this.activeConversationId.length === 0) {
      this.activeSessionId = null
    }
    return true
  }

  setConversation(conversationId: string): void {
    const clean = conversationId.trim()
    this.activeConversationId = clean
    this.activeSessionId = clean.length > 0 ? (this.convToSession.get(clean) ?? null) : null
    if (clean.length === 0) {
      this.emit({ kind: "subagents_sync", parentSessionId: "", subagents: [] })
    }
    if (this.options.autoPrewarmOnSessionSwitch === true) {
      void this.prewarmInferenceConnection().catch(() => undefined)
    }
  }

  /**
   * Proactively establishes TLS/HTTP2 & keep-alive pooling to `/api/v1/inference` ahead of `req#1`
   * without sending billable inference tokens or throwing when offline/signed out (#14257).
   */
  async prewarmInferenceConnection(opts?: {
    readonly force?: boolean | undefined
    readonly timeoutMs?: number | undefined
  }): Promise<InferencePrewarmResult> {
    if (this.closed) {
      return { warmed: false, skippedReason: "closed", elapsedMs: 0 }
    }
    const active = this.resolveActiveProviderAndContext(this.activeSessionId ?? undefined)
    if (active.providerID !== OPENAGENTS_PROVIDER_ID) {
      return { warmed: false, skippedReason: "local_model", elapsedMs: 0 }
    }
    let authHeader = this.authHeader?.trim() ?? ""
    if (authHeader.length === 0 && this.options.refreshAuthHeader) {
      const refreshed = await Promise.resolve(this.options.refreshAuthHeader({ force: false })).catch(
        () => null
      )
      if (typeof refreshed === "string" && refreshed.trim().length > 0) {
        authHeader = refreshed.trim()
        this.setAuthHeader(authHeader)
      }
    }
    if (this.requireAuth && authHeader.length === 0) {
      return { warmed: false, skippedReason: "unauthenticated", elapsedMs: 0 }
    }

    const endpointUrl = resolveInferenceEndpointUrl(this.apiOrigin, this.options.inferenceUrl)
    const inFlight = this.inFlightPrewarmByEndpoint.get(endpointUrl)
    if (inFlight) {
      return inFlight
    }

    const cooldownMs = Math.max(
      0,
      Math.floor(this.options.prewarmCooldownMs ?? DEFAULT_INFERENCE_PREWARM_COOLDOWN_MS)
    )
    const now = Date.now()
    const lastAt = this.lastPrewarmAtByEndpoint.get(endpointUrl)
    if (!opts?.force && lastAt !== undefined && now - lastAt < cooldownMs) {
      return { warmed: false, skippedReason: "cooldown", elapsedMs: 0 }
    }

    const fetchFn = this.options.prewarmFetchImpl ?? globalThis.fetch
    const timeoutMs = Math.max(250, Math.min(15_000, Math.floor(opts?.timeoutMs ?? 5_000)))
    const t0 = performance.now()

    const run = (async (): Promise<InferencePrewarmResult> => {
      try {
        const headers: Record<string, string> = {
          "x-openagents-client": "opencode-v2-effect",
          "x-openagents-prewarm": "1"
        }
        if (authHeader.length > 0) {
          headers["authorization"] = authHeader
        }
        const resp = await fetchFn(endpointUrl, {
          method: "OPTIONS",
          headers,
          signal: AbortSignal.timeout(timeoutMs)
        })
        await resp.body?.cancel().catch(() => undefined)
        const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
        this.lastPrewarmAtByEndpoint.set(endpointUrl, Date.now())
        return {
          warmed: true,
          status: resp.status,
          elapsedMs
        }
      } catch {
        const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
        return {
          warmed: false,
          skippedReason: "offline",
          elapsedMs
        }
      } finally {
        this.inFlightPrewarmByEndpoint.delete(endpointUrl)
      }
    })()

    this.inFlightPrewarmByEndpoint.set(endpointUrl, run)
    return run
  }

  private emit(event: OpenAgentsEngineEvent): void {
    if (event.kind === "permission_asked" || event.kind === "question_asked") {
      if (event.sessionId) this.pendingApprovalSessions.add(event.sessionId)
    } else if (event.kind === "permission_replied" || event.kind === "ended") {
      const sid = "sessionId" in event && typeof event.sessionId === "string" ? event.sessionId : this.activeSessionId
      if (sid) this.pendingApprovalSessions.delete(String(sid))
    }
    this.options.onEvent?.(event)
  }

  /** Effect-native start using `@opencode/sdk/effect` `OpenCode.create` inside an owned `Scope`. */
  readonly startEffect: Effect.Effect<OpenCode.Interface, Error> = Effect.tryPromise({
    try: () => this.start(),
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause)))
  })

  async start(): Promise<OpenCode.Interface> {
    if (this.closed) throw new Error("OpenAgentsEngine is closed.")
    if (this.opencode) return this.opencode
    if (this.bootPromise) return this.bootPromise

    this.bootPromise = Effect.runPromise(this.bootEffect())
    try {
      const oc = await this.bootPromise
      this.opencode = oc
      this.emit({ kind: "ready" })
      return oc
    } catch (err) {
      this.bootPromise = null
      throw err
    }
  }

  private resolveActiveProviderAndContext(sessionID?: string): ActiveProviderAndContext {
    const rawModel =
      (sessionID ? this.sessionModel.get(sessionID) : undefined) ??
      (this.lastRequestedModel || this.selectedModel)
    const ref = parseModelRef(rawModel)
    if (ref.providerID === FIREWORKS_PROVIDER_ID) {
      return {
        providerID: FIREWORKS_PROVIDER_ID,
        contextTokens: DEFAULT_FIREWORKS_CONTEXT_TOKENS
      }
    }
    if (ref.providerID === PSIONIC_PROVIDER_ID) {
      if (isPsionicErgoModelId(String(ref.id))) {
        const rawErgo = this.options.psionic?.getErgoContextLimit?.()
        const contextTokens =
          typeof rawErgo === "number" && Number.isFinite(rawErgo) && rawErgo >= 4096
            ? Math.floor(rawErgo)
            : DEFAULT_ERGO_CONTEXT_TOKENS
        return {
          providerID: PSIONIC_PROVIDER_ID,
          contextTokens
        }
      }
      const rawLimit = this.options.psionic?.getContextLimit()
      const contextTokens =
        typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit > 0
          ? Math.max(1024, Math.floor(rawLimit))
          : (this.options.harness?.contextWindowTokens ?? DEFAULT_PSIONIC_CONTEXT_TOKENS)
      return {
        providerID: PSIONIC_PROVIDER_ID,
        contextTokens
      }
    }
    if (ref.providerID === SUBQ_PROVIDER_ID) {
      return {
        providerID: SUBQ_PROVIDER_ID,
        contextTokens: SUBQ_CONTEXT_TOKENS
      }
    }
    return {
      providerID: String(ref.providerID),
      contextTokens: this.options.harness?.contextWindowTokens ?? DEFAULT_NEON_CONTEXT_TOKENS
    }
  }

  private bootEffect(): Effect.Effect<OpenCode.Interface, Error> {
    const self = this
    return Effect.gen(function* () {
      const scope = yield* Scope.make()
      self.hostScope = scope

      const psionicOptions: PsionicProviderPluginOptions | undefined = self.options.psionic
        ? {
            ...self.options.psionic,
            shouldBumpSampling: (sessionID) => {
              const harnessLevel = sessionID ? (self.samplingRepeatBumpLevelBySession.get(sessionID) ?? 0) : 0
              const ext = self.options.psionic?.shouldBumpSampling?.(sessionID)
              const extLevel = ext === 2 ? 2 : ext === true || ext === 1 ? 1 : 0
              return Math.max(harnessLevel, extLevel) as 0 | 1 | 2
            },
            onTelemetry: (telemetry) => {
              self.localTelemetry = telemetry
              self.recordHttpTurnTelemetry(telemetry)
              self.options.psionic?.onTelemetry?.(telemetry)
            }
          }
        : undefined

      const subqOptions: SubqProviderPluginOptions | undefined = self.options.subq
        ? {
            ...self.options.subq,
            onTelemetry: (telemetry) => {
              self.recordHttpTurnTelemetry(telemetry)
              self.options.subq?.onTelemetry?.(telemetry)
            }
          }
        : undefined

      const fireworksOptions: FireworksProviderPluginOptions | undefined = self.options.fireworks
        ? {
            ...self.options.fireworks,
            onTelemetry: (telemetry) => {
              self.recordHttpTurnTelemetry(telemetry)
              self.options.fireworks?.onTelemetry?.(telemetry)
            }
          }
        : undefined

      const layer = makeOpenAgentsOpenCodeLayer({
        ...self.options,
        ...(psionicOptions !== undefined ? { psionic: psionicOptions } : {}),
        ...(subqOptions !== undefined ? { subq: subqOptions } : {}),
        ...(fireworksOptions !== undefined ? { fireworks: fireworksOptions } : {}),
        onNeonTelemetry: (telemetry) => {
          self.recordHttpTurnTelemetry(telemetry)
          self.options.onNeonTelemetry?.(telemetry)
        },
        onStreamLoopAborted: () => {
          self.harnessDiagnostics.streamLoopsAborted += 1
        },
        onStreamPhaseChange: (sessionId, phase) => {
          if (sessionId) {
            self.activeStreamPhaseBySession.set(sessionId, phase)
          }
        },
        registerActiveStreamCanceller: (sessionId, cancel) => {
          if (!sessionId) return
          if (cancel) {
            self.activeStreamCancellerBySession.set(sessionId, cancel)
          } else {
            self.activeStreamCancellerBySession.delete(sessionId)
            self.activeStreamPhaseBySession.delete(sessionId)
          }
        },
        consumeLatestStepReasoningTokens: (sessionID) => {
          const val = self.latestStepReasoningTokensBySession.get(sessionID)
          if (val !== undefined) {
            self.latestStepReasoningTokensBySession.delete(sessionID)
          }
          return val
        },
        apiOrigin: self.apiOrigin,
        databasePath: self.databasePath,
        configDir: self.configDir,
        requireAuth: self.requireAuth,
        resolveConversationId: (sessionId) => self.sessionToConv.get(sessionId) ?? null,
        getAuthHeader: () => self.authHeader,
        ...(self.options.refreshAuthHeader !== undefined
          ? {
              refreshAuthHeader: async (opts: { readonly force: boolean }) => {
                const header = await Promise.resolve(self.options.refreshAuthHeader!(opts))
                if (typeof header === "string" && header.trim().length > 0) {
                  self.setAuthHeader(header)
                }
                return header
              }
            }
          : {}),
        getCwd: (sessionID) => (sessionID ? (self.sessionCwd.get(sessionID) ?? self.cwd) : self.cwd),
        getPinnedContext: () => self.pinnedContext,
        getTimezone: () => self.timezoneOverride,
        getActiveProviderAndContext: (sessionID) => self.resolveActiveProviderAndContext(sessionID),
        harnessDiagnostics: self.harnessDiagnostics,
        isManualCompactionInFlight: (sessionID) => !!sessionID && self.manualCompactionSessions.has(sessionID),
        onCompactionCompleted: (sessionID) => {
          const waiter = self.manualCompactionWaiters.get(sessionID)
          if (waiter) {
            self.manualCompactionWaiters.delete(sessionID)
            waiter()
          }
        },
        onFireLoopHalt: (halt) => {
          self.triggerFireLoopHalt(halt.sessionId, halt.triggerKind, halt.reason, halt.summary)
        },
        onSamplingRepeatBumpChange: (sessionID, active, level) => {
          if (!sessionID) return
          if (active) {
            self.samplingRepeatBumpLevelBySession.set(sessionID, level === 2 ? 2 : 1)
          } else {
            self.samplingRepeatBumpLevelBySession.delete(sessionID)
          }
        },
        registerTurnHaltReset: (resetFn) => {
          self.harnessTurnHaltResetter = resetFn
        },
        isAutonomousTurn: (sessionID) => !!sessionID && self.autonomousSessions.has(sessionID),
        hasPendingSessionApproval: (sessionID) =>
          !!sessionID && self.pendingApprovalSessions.has(String(sessionID)),
        onTurnAcknowledged: (sessionID) => {
          if (sessionID) {
            self.acknowledgedSessions.add(sessionID)
          }
        },
        dynamicToolRegistry: self.dynamicToolRegistry,
        lspWorkspaceManager: self.lspWorkspaceManager
      })

      const services = yield* Layer.buildWithScope(layer, scope).pipe(
        Effect.mapError((err) => (err instanceof Error ? err : new Error(String(err))))
      )
      const oc = Context.get(services, OpenCode.Service)

      yield* self.waitForProviderReady(oc)

      // Subscribe to OpenCode's Effect Stream of live server events in the host Scope,
      // and wait for the initial `server.connected` handshake before accepting prompts.
      const streamConnected = yield* Deferred.make<void>()
      yield* oc.events.subscribe().pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            const ev = event as { readonly type: string; readonly data: unknown }
            if (ev.type === "server.connected") {
              yield* Deferred.succeed(streamConnected, undefined)
              return
            }
            self.handleOpenCodeEvent(ev)
          })
        ),
        Effect.ignore,
        Effect.forkIn(scope)
      )
      yield* Deferred.await(streamConnected).pipe(
        Effect.timeoutOption(Duration.seconds(5))
      )

      return oc
    }).pipe(
      Effect.onError(() =>
        Effect.suspend(() => {
          const scope = self.hostScope
          self.hostScope = null
          return scope ? Scope.close(scope, Exit.void).pipe(Effect.ignore) : Effect.void
        })
      )
    )
  }

  private waitForProviderReady(oc: OpenCode.Interface): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline && !self.closed) {
        const ready = yield* oc.model.list().pipe(
          Effect.map((res) => {
            const models = Array.isArray(res.data) ? res.data : []
            const hasNeon = models.some((m) => m.providerID === OPENAGENTS_PROVIDER_ID)
            const hasPsionic =
              !self.options.psionic || models.some((m) => m.providerID === PSIONIC_PROVIDER_ID)
            const hasSubq =
              !self.options.subq || models.some((m) => m.providerID === SUBQ_PROVIDER_ID)
            const hasFireworks =
              !self.options.fireworks || models.some((m) => m.providerID === FIREWORKS_PROVIDER_ID)
            return hasNeon && hasPsionic && hasSubq && hasFireworks
          }),
          Effect.catch(() => Effect.succeed(false))
        )
        if (ready) return
        yield* Effect.sleep(Duration.millis(40))
      }
    })
  }

  private resolveConversationForSession(sessionID: string): string {
    if (sessionID.length > 0) {
      const mapped = this.sessionToConv.get(sessionID)
      if (mapped !== undefined) return mapped
      if (sessionID === this.activeSessionId) return this.activeConversationId
      return ""
    }
    return this.activeConversationId
  }

  private getTrackedTools(sessionID: string): Map<string, TrackedToolCall> {
    const key = sessionID.length > 0 ? sessionID : "__default__"
    let map = this.trackedToolsBySession.get(key)
    if (!map) {
      map = new Map<string, TrackedToolCall>()
      this.trackedToolsBySession.set(key, map)
    }
    return map
  }

  private emitFireLoopSummaryReplyOnce(
    sessionID: string,
    convField: { readonly conversationId?: string }
  ): void {
    const cleanSid = sessionID.trim()
    if (!cleanSid || !this.fireLoopHaltedSessions.has(cleanSid)) return
    if (this.fireLoopReplyEmittedSessions.has(cleanSid)) return
    const summary = this.fireLoopHaltSummaryBySession.get(cleanSid) ?? ""
    if (summary.length === 0) return
    this.fireLoopReplyEmittedSessions.add(cleanSid)
    this.emit({
      kind: "reply",
      text: summary,
      ...convField
    })
  }

  private triggerFireLoopHalt(
    sessionID: string,
    triggerKind: string,
    reason: string,
    summary: string
  ): void {
    const cleanSid = sessionID.trim()
    if (!cleanSid || this.fireLoopHaltedSessions.has(cleanSid)) return
    this.fireLoopHaltedSessions.add(cleanSid)
    this.fireLoopHaltReasonBySession.set(cleanSid, reason)
    this.fireLoopHaltSummaryBySession.set(cleanSid, summary)
    const convId = this.resolveConversationForSession(cleanSid)
    const convField = convId ? { conversationId: convId } : {}
    this.emit({
      kind: "fire_loop_halted",
      sessionId: cleanSid,
      triggerKind,
      reason,
      summary,
      ...convField
    })
    if (this.opencode) {
      const oc = this.opencode
      // Defer `sessions.interrupt` past the current turn so `execute.before`'s `Tool.Error`
      // settles with the real halt reason before OpenCode aborts the session, and emit the
      // summary `reply` right before `ended` so trailing `command` failures never bury it.
      const runInterrupt = () => {
        void Effect.runPromise(
          oc.sessions.interrupt({ sessionID: Session.ID.make(cleanSid), resume: false }).pipe(Effect.ignore)
        )
      }
      if (typeof setImmediate === "function") {
        setImmediate(runInterrupt)
      } else {
        queueMicrotask(runInterrupt)
      }
    } else {
      this.emitFireLoopSummaryReplyOnce(cleanSid, convField)
    }
  }

  private evaluateEngineFireLoopToolOutcome(
    sessionID: string,
    toolName: string,
    toolArgs: string,
    output: string,
    failed: boolean,
    exitCode: number,
    nowMs: number
  ): void {
    if (!sessionID || this.fireLoopHaltedSessions.has(sessionID)) return
    if (this.options.fireLoop?.enabled === false) return

    // Catch repeated identical empty-output commands even if harness loop breaker is disabled
    const cleanOut = output.trim()
    const isEmptyShell =
      !failed &&
      (toolName === "shell" || toolName === "bash") &&
      (cleanOut === "" || cleanOut === "(no output)")
    if (isEmptyShell) {
      const sig = `${toolName}::${toolArgs.replace(/\s+/g, " ").trim()}`
      const prev = this.emptyOutputStreakBySession.get(sessionID)
      const count = prev && prev.sig === sig ? prev.count + 1 : 1
      this.emptyOutputStreakBySession.set(sessionID, { sig, count })
      if (count >= 4) {
        this.harnessDiagnostics.fireLoopHalts += 1
        this.triggerFireLoopHalt(
          sessionID,
          "empty_output_loop",
          `Shell command "${toolArgs.slice(0, 80)}" returned empty output ${count} consecutive times.`,
          `[FireLoop] Stopped this turn automatically after "${toolArgs.slice(0, 80)}" returned empty output ${count} consecutive times without progress. How would you like to proceed?`
        )
        return
      }
    } else {
      this.emptyOutputStreakBySession.delete(sessionID)
    }

    const verdict = this.fireLoopMonitor.recordEventSync(sessionID, {
      kind: "tool_result",
      toolName,
      toolArgs,
      output,
      failed,
      exitCode,
      createdAtMs: nowMs
    })
    if (verdict.shouldHalt) {
      this.harnessDiagnostics.fireLoopHalts += 1
      const summary = [
        `[FireLoop] Stopped this turn automatically (${verdict.triggerKind ?? "loop"}).`,
        `- ${verdict.summary}`,
        ...(verdict.rootCause ? [`- Root cause: ${verdict.rootCause}`] : []),
        ...(verdict.suggestedNextStep ? [`- Next step: ${verdict.suggestedNextStep}`] : [])
      ].join("\n")
      this.triggerFireLoopHalt(
        sessionID,
        verdict.triggerKind ?? "fire_loop",
        verdict.rootCause || verdict.summary,
        summary
      )
    }
  }

  private beginActiveTurn(sessionId: string, autonomous = false): void {
    this.managedSessions.add(sessionId)
    this.activeSessions.add(sessionId)
    if (autonomous) {
      this.autonomousSessions.add(sessionId)
    } else {
      this.autonomousSessions.delete(sessionId)
    }
    this.acknowledgedSessions.delete(sessionId)
    const activeModel =
      this.sessionModel.get(sessionId) ?? (this.lastRequestedModel || this.selectedModel)
    this.turnPerfBySession.set(sessionId, {
      startPerfMs: performance.now(),
      firstDeltaPerfMs: null,
      lastDeltaPerfMs: null,
      deltaChunks: 0,
      llmCalls: 0,
      firstTtftMs: 0,
      sumDecodeMs: 0,
      sumOutputTokens: 0,
      sumReasoningTokens: 0,
      promptTokens: 0,
      cachedTokens: 0,
      dsparkActive: false,
      sumRequestRawBytes: 0,
      sumRequestWireBytes: 0,
      sumCompressMs: 0,
      model: activeModel,
      usageOutputTokens: 0,
      usageReasoningTokens: 0,
      usagePromptTokens: 0,
      usageCachedTokens: 0
    })
    this.fireLoopMonitor.resetRunSync(sessionId)
    this.fireLoopHaltedSessions.delete(sessionId)
    this.fireLoopHaltReasonBySession.delete(sessionId)
    this.fireLoopHaltSummaryBySession.delete(sessionId)
    this.fireLoopReplyEmittedSessions.delete(sessionId)
    this.emptyOutputStreakBySession.delete(sessionId)
    const prev = this.activeTurnDoneBySession.get(sessionId)
    if (prev) {
      prev.resolve()
    }
    let resolveFn: () => void = () => {}
    const promise = new Promise<void>((resolve) => {
      resolveFn = resolve
    })
    this.activeTurnDoneBySession.set(sessionId, { promise, resolve: resolveFn })
  }

  private recordHttpTurnTelemetry(telemetry: PsionicTurnTelemetry): void {
    const sid = telemetry.sessionId || this.activeSessionId || ""
    if (!sid) return
    const acc = this.turnPerfBySession.get(sid)
    if (!acc) return
    if (acc.llmCalls === 0) {
      acc.firstTtftMs = Math.max(0, Math.round(telemetry.prefillMs))
    }
    acc.llmCalls += 1
    acc.sumDecodeMs += Math.max(1, Math.round(telemetry.decodeMs))
    acc.sumOutputTokens += Math.max(0, Math.round(telemetry.completionTokens))
    acc.sumReasoningTokens += Math.max(0, Math.round(telemetry.reasoningTokens))
    if (telemetry.reasoningTokens > 0) {
      this.latestStepReasoningTokensBySession.set(sid, Math.round(telemetry.reasoningTokens))
    }
    if (telemetry.promptTokens > 0) acc.promptTokens = telemetry.promptTokens
    if (telemetry.cachedTokens > 0) acc.cachedTokens = telemetry.cachedTokens
    if (telemetry.dsparkActive) acc.dsparkActive = true
    if (telemetry.avgAccept !== undefined) acc.avgAccept = telemetry.avgAccept
    if (telemetry.requestRawBytes !== undefined && telemetry.requestRawBytes > 0) {
      acc.sumRequestRawBytes += Math.round(telemetry.requestRawBytes)
      acc.sumRequestWireBytes += Math.round(
        telemetry.requestWireBytes ?? telemetry.requestRawBytes
      )
      acc.sumCompressMs += Math.max(0, telemetry.compressMs ?? 0)
    }
    if (telemetry.modelId && telemetry.modelId.trim().length > 0) {
      acc.model = telemetry.modelId.trim()
    }
  }

  private recordTurnDeltaTiming(sessionId: string): void {
    const sid = sessionId || this.activeSessionId || ""
    if (!sid) return
    const acc = this.turnPerfBySession.get(sid)
    if (!acc) return
    const now = performance.now()
    if (acc.firstDeltaPerfMs === null) acc.firstDeltaPerfMs = now
    acc.lastDeltaPerfMs = now
    acc.deltaChunks += 1
  }

  private finalizeTurnStats(sessionId: string): EngineTurnStats | undefined {
    const sid = sessionId || this.activeSessionId || ""
    if (!sid) return undefined
    const acc = this.turnPerfBySession.get(sid)
    this.turnPerfBySession.delete(sid)
    if (!acc) return undefined

    const model = this.sessionModel.get(sid) ?? acc.model ?? this.selectedModel
    if (acc.llmCalls > 0) {
      const outputTokens =
        acc.sumOutputTokens > 0
          ? acc.sumOutputTokens
          : acc.usageOutputTokens + acc.usageReasoningTokens > 0
            ? acc.usageOutputTokens + acc.usageReasoningTokens
            : acc.deltaChunks
      const ttftMs =
        acc.firstTtftMs > 0
          ? acc.firstTtftMs
          : acc.firstDeltaPerfMs !== null
            ? Math.max(0, Math.round(acc.firstDeltaPerfMs - acc.startPerfMs))
            : 0
      const decodeMs = Math.max(1, Math.round(acc.sumDecodeMs))
      if (outputTokens <= 0 && ttftMs <= 0) return undefined
      const tokPerSec =
        outputTokens > 0
          ? acc.llmCalls === 1 && outputTokens > 1 && decodeMs >= 5
            ? Math.round(((outputTokens - 1) / (decodeMs / 1000)) * 10) / 10
            : Math.round((outputTokens / (decodeMs / 1000)) * 10) / 10
          : 0
      const promptTokens = acc.promptTokens > 0 ? acc.promptTokens : acc.usagePromptTokens
      const cachedTokens = acc.cachedTokens > 0 ? acc.cachedTokens : acc.usageCachedTokens
      const reasoningTokens =
        acc.sumReasoningTokens > 0 ? acc.sumReasoningTokens : acc.usageReasoningTokens
      return {
        model,
        ttftMs,
        decodeMs,
        outputTokens,
        tokPerSec,
        ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
        ...(promptTokens > 0 ? { promptTokens } : {}),
        ...(cachedTokens > 0 ? { cachedTokens } : {}),
        ...(acc.dsparkActive ? { dsparkActive: true } : {}),
        ...(acc.avgAccept !== undefined ? { avgAccept: acc.avgAccept } : {}),
        ...(acc.sumRequestRawBytes > 0
          ? {
              requestRawBytes: acc.sumRequestRawBytes,
              requestWireBytes: acc.sumRequestWireBytes,
              compressMs: Math.round(acc.sumCompressMs * 100) / 100
            }
          : {})
      }
    }

    if (acc.firstDeltaPerfMs !== null) {
      const now = performance.now()
      const ttftMs = Math.max(0, Math.round(acc.firstDeltaPerfMs - acc.startPerfMs))
      const rawDecode = Math.max(0, (acc.lastDeltaPerfMs ?? now) - acc.firstDeltaPerfMs)
      const decodeMs = Math.max(1, Math.round(rawDecode > 0 ? rawDecode : now - acc.startPerfMs))
      const outputTokens =
        acc.usageOutputTokens + acc.usageReasoningTokens > 0
          ? acc.usageOutputTokens + acc.usageReasoningTokens
          : acc.deltaChunks
      const tokPerSec =
        outputTokens > 1 && rawDecode >= 5
          ? Math.round(((outputTokens - 1) / (rawDecode / 1000)) * 10) / 10
          : outputTokens > 0
            ? Math.round((outputTokens / (decodeMs / 1000)) * 10) / 10
            : 0
      return {
        model,
        ttftMs,
        decodeMs,
        outputTokens,
        tokPerSec,
        ...(acc.usageReasoningTokens > 0 ? { reasoningTokens: acc.usageReasoningTokens } : {}),
        ...(acc.usagePromptTokens > 0 ? { promptTokens: acc.usagePromptTokens } : {}),
        ...(acc.usageCachedTokens > 0 ? { cachedTokens: acc.usageCachedTokens } : {})
      }
    }

    return undefined
  }

  private markTurnInactive(sessionId: string): void {
    if (sessionId.length > 0) {
      this.activeSessions.delete(sessionId)
      this.autonomousSessions.delete(sessionId)
      this.acknowledgedSessions.delete(sessionId)
      this.trackedToolsBySession.delete(sessionId)
      this.fireLoopHaltedSessions.delete(sessionId)
      this.fireLoopHaltReasonBySession.delete(sessionId)
      this.fireLoopHaltSummaryBySession.delete(sessionId)
      this.fireLoopReplyEmittedSessions.delete(sessionId)
      this.emptyOutputStreakBySession.delete(sessionId)
      this.harnessTurnHaltResetter?.(sessionId)
    }
  }

  private resolveTurnDone(sessionId: string): void {
    if (sessionId.length > 0) {
      const entry = this.activeTurnDoneBySession.get(sessionId)
      if (entry) {
        this.activeTurnDoneBySession.delete(sessionId)
        entry.resolve()
      }
    }
  }

  private finishActiveTurn(sessionId?: string): void {
    if (sessionId !== undefined && sessionId.length > 0) {
      this.markTurnInactive(sessionId)
      this.resolveTurnDone(sessionId)
      return
    }
    this.activeSessions.clear()
    this.trackedToolsBySession.clear()
    const entries = Array.from(this.activeTurnDoneBySession.values())
    this.activeTurnDoneBySession.clear()
    for (const entry of entries) {
      entry.resolve()
    }
  }

  private snapshotSubagent(sub: TrackedSubagentState): EngineSubagentSnapshot {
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

  private detailSubagent(sub: TrackedSubagentState): EngineSubagentDetail {
    return {
      ...this.snapshotSubagent(sub),
      activity: [...sub.activity]
    }
  }

  private belongsToActiveSession(parentSessionId: string): boolean {
    if (!this.activeSessionId) return true
    if (parentSessionId === this.activeSessionId) return true
    let cursor = parentSessionId
    const seen = new Set<string>()
    while (cursor.length > 0 && !seen.has(cursor)) {
      seen.add(cursor)
      const parentSub = this.subagents.get(cursor)
      if (!parentSub) break
      if (parentSub.parentSessionId === this.activeSessionId) return true
      cursor = parentSub.parentSessionId
    }
    return false
  }

  private upsertSubagent(
    id: string,
    patch: Partial<{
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
  ): TrackedSubagentState {
    const existing = this.subagents.get(id)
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
        existing.startedAtMs = existing.startedAtMs > 0 ? Math.min(existing.startedAtMs, patch.startedAtMs) : patch.startedAtMs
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
      parentSessionId: patch.parentSessionId || (this.activeSessionId ?? ""),
      agent: patch.agent || "general",
      title: patch.title || patch.description || "Subagent",
      description: patch.description || patch.title || "Subagent",
      prompt: patch.prompt || "",
      directory: patch.directory || this.cwd,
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
    this.subagents.set(id, created)
    return created
  }

  private emitSubagentUpdateIfActive(sub: TrackedSubagentState): void {
    if (this.belongsToActiveSession(sub.parentSessionId)) {
      this.emit({ kind: "subagent_update", subagent: this.snapshotSubagent(sub) })
    }
  }

  private emitSubagentActivityIfActive(sub: TrackedSubagentState, delta: EngineSubagentActivityDelta): void {
    if (this.belongsToActiveSession(sub.parentSessionId)) {
      this.emit({ kind: "subagent_activity", subagentId: sub.id, delta })
    }
  }

  private closeSubagentRunningThoughts(sub: TrackedSubagentState, nowMs: number): void {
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

  private promoteSubagentInterimReply(sub: TrackedSubagentState): void {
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

  private handleSubagentEvent(
    sub: TrackedSubagentState,
    eventType: string,
    data: Record<string, unknown>
  ): void {
    const now = Date.now()
    let toolMap = this.subagentTrackedTools.get(sub.id)
    if (!toolMap) {
      toolMap = new Map<string, TrackedToolCall>()
      this.subagentTrackedTools.set(sub.id, toolMap)
    }

    switch (eventType) {
      case "session.execution.started": {
        sub.status = "running"
        sub.endedAtMs = null
        sub.waitingPermission = false
        if (!sub.currentAction) sub.currentAction = "Working…"
        this.emitSubagentActivityIfActive(sub, { kind: "status", status: "running" })
        this.emitSubagentUpdateIfActive(sub)
        break
      }

      case "session.moved": {
        const dir = extractLocationDirectory(data)
        if (dir.length > 0 && dir !== sub.directory) {
          sub.directory = dir
          this.emitSubagentActivityIfActive(sub, { kind: "moved", directory: dir })
          this.emitSubagentUpdateIfActive(sub)
        }
        break
      }

      case "session.renamed": {
        const title = typeof data["title"] === "string" ? data["title"].trim() : ""
        if (title.length > 0) {
          sub.title = title
          if (sub.description === "Subagent") sub.description = title
          this.emitSubagentUpdateIfActive(sub)
        }
        break
      }

      case "session.reasoning.delta": {
        const delta = typeof data["delta"] === "string" ? data["delta"] : ""
        if (delta.length === 0 || isOpaqueSubqReasoningToken(delta)) break
        if (sub.reply.length > 0) this.promoteSubagentInterimReply(sub)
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
        this.emitSubagentActivityIfActive(sub, { kind: "thought", text: delta })
        if (actionChanged) this.emitSubagentUpdateIfActive(sub)
        break
      }

      case "session.text.delta": {
        const delta = typeof data["delta"] === "string" ? data["delta"] : ""
        if (delta.length === 0) break
        this.closeSubagentRunningThoughts(sub, now)
        sub.reply += delta
        const actionChanged = sub.currentAction !== "Responding…"
        sub.currentAction = "Responding…"
        this.emitSubagentActivityIfActive(sub, { kind: "reply", text: delta })
        if (actionChanged) this.emitSubagentUpdateIfActive(sub)
        break
      }

      case "session.tool.input.started": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const name = typeof data["name"] === "string" ? data["name"] : "tool"
        if (id.length > 0) {
          toolMap.set(id, {
            id,
            name,
            ticket: this.nextTicket++,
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
          ticket: this.nextTicket++,
          startedAtMs: now,
          command: "tool",
          filePath: ""
        }
        const formatted = formatToolCommandLabel(tracked.name, input)
        tracked.command = formatted.command
        tracked.filePath = formatted.filePath
        if (id.length > 0) toolMap.set(id, tracked)

        this.closeSubagentRunningThoughts(sub, now)
        if (sub.reply.length > 0) this.promoteSubagentInterimReply(sub)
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
          this.emitSubagentActivityIfActive(sub, {
            kind: "ask",
            id: tracked.id,
            command: tracked.command,
            filePath: tracked.filePath
          })
        }
        this.emitSubagentUpdateIfActive(sub)
        break
      }

      case "session.tool.success": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const tracked = toolMap.get(id)
        toolMap.delete(id)
        const name = tracked?.name ?? "tool"
        const output = extractToolContentText(data["content"])
        this.closeSubagentRunningThoughts(sub, now)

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
          this.emitSubagentActivityIfActive(sub, {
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
          this.emitSubagentActivityIfActive(sub, {
            kind: "command",
            id: id || tracked?.id || `sub-cmd-${sub.nextActSeq}`,
            command: cmd,
            exit: exitCode,
            timed_out: timedOut,
            output
          })
        }
        this.emitSubagentUpdateIfActive(sub)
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
          this.fireLoopHaltedSessions.has(sub.id) && isGenericInterrupt
            ? this.fireLoopHaltSummaryBySession.get(sub.id) ||
              this.fireLoopHaltReasonBySession.get(sub.id) ||
              ""
            : ""
        const errMsg = fireLoopErr.length > 0 ? fireLoopErr : rawErrMsg
        const contentOut = extractToolContentText(data["content"])
        this.closeSubagentRunningThoughts(sub, now)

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
          this.emitSubagentActivityIfActive(sub, {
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
          this.emitSubagentActivityIfActive(sub, {
            kind: "command",
            id: id || tracked?.id || `sub-cmd-${sub.nextActSeq}`,
            command: cmd,
            exit: 1,
            timed_out: false,
            output: out
          })
        }
        this.emitSubagentUpdateIfActive(sub)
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
        this.emitSubagentUpdateIfActive(sub)
        if (id.length > 0) {
          this.emit({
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
        this.emitSubagentUpdateIfActive(sub)
        if (requestID.length > 0) {
          this.emit({
            kind: "permission_replied",
            id: requestID,
            sessionId: sub.id,
            reply
          })
        }
        break
      }

      case "session.execution.succeeded": {
        this.closeSubagentRunningThoughts(sub, now)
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
        this.emitSubagentActivityIfActive(sub, { kind: "status", status: "completed" })
        this.emitSubagentUpdateIfActive(sub)
        if (this.opencode) {
          void Effect.runPromise(
            this.persistSessionTranscriptMirrorEffect(this.opencode, Session.ID.make(sub.id), sub.parentSessionId)
          ).catch(() => undefined)
        }
        break
      }

      case "session.execution.interrupted": {
        this.closeSubagentRunningThoughts(sub, now)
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
        this.emitSubagentActivityIfActive(sub, { kind: "status", status: "stopped" })
        this.emitSubagentUpdateIfActive(sub)
        break
      }

      case "session.execution.failed": {
        this.closeSubagentRunningThoughts(sub, now)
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
        this.emitSubagentActivityIfActive(sub, { kind: "status", status: "failed", errorText: errMsg })
        this.emitSubagentUpdateIfActive(sub)
        break
      }

      default:
        break
    }
  }

  private handleOpenCodeEvent(event: { readonly type: string; readonly data: unknown }): void {
    const data =
      typeof event.data === "object" && event.data !== null
        ? (event.data as Record<string, unknown>)
        : null
    if (!data) return

    // 1. Track background jobs (subagents + background shells/media/codemode) globally before parent-session filtering.
    if (event.type === "experimental.job.updated") {
      const info =
        typeof data["info"] === "object" && data["info"] !== null
          ? (data["info"] as Record<string, unknown>)
          : null
      if (info && info["kind"] === "subagent") {
        const parentSessionId = typeof info["sessionID"] === "string" ? info["sessionID"] : ""
        const childSessionId =
          typeof info["childSessionID"] === "string" && info["childSessionID"].length > 0
            ? info["childSessionID"]
            : typeof info["id"] === "string"
              ? info["id"]
              : ""
        const knownParent =
          parentSessionId.length > 0 &&
          (this.managedSessions.has(parentSessionId) || this.belongsToActiveSession(parentSessionId))
        if (childSessionId.length > 0 && knownParent) {
          const timeRec =
            typeof info["time"] === "object" && info["time"] !== null
              ? (info["time"] as Record<string, unknown>)
              : null
          const startedAtMs = extractEpochMs(timeRec?.["started"]) ?? Date.now()
          const endedAtMs = extractEpochMs(timeRec?.["completed"])
          const status = mapJobStatusToSubagentStatus(info["status"])
          const description =
            typeof info["description"] === "string" && info["description"].trim().length > 0
              ? info["description"].trim()
              : typeof info["title"] === "string"
                ? info["title"].trim()
                : ""
          const agent = typeof info["agent"] === "string" ? info["agent"].trim() : ""
          const sub = this.upsertSubagent(childSessionId, {
            parentSessionId,
            ...(agent.length > 0 ? { agent } : {}),
            ...(description.length > 0 ? { title: description, description } : {}),
            status,
            startedAtMs,
            endedAtMs,
            ...(status !== "running" ? { currentAction: "", waitingPermission: false } : {})
          })
          this.emitSubagentUpdateIfActive(sub)
        }
      } else if (info) {
        const jobKind = mapBackgroundJobKind(info["kind"])
        if (jobKind !== null) {
          const job = this.upsertBackgroundJobFromInfo(info, jobKind)
          if (job !== null) {
            this.emitBackgroundJobUpdate(job)
            if (job.kind === "shell" && job.shellId.length > 0) {
              void this.refreshShellJobMetadataAndTail(job.id).catch(() => undefined)
            }
          }
        }
      }
      return
    }

    // 1b. Track OpenCode shell lifecycle events so background shell jobs get live PID, cwd, log path, and exit codes.
    if (event.type === "shell.created") {
      const info =
        typeof data["info"] === "object" && data["info"] !== null
          ? (data["info"] as Record<string, unknown>)
          : null
      if (info) {
        this.recordShellInfo(info)
      }
      return
    }
    if (event.type === "shell.exited") {
      const shellId = typeof data["id"] === "string" ? data["id"].trim() : ""
      if (shellId.length > 0) {
        const exitCode = typeof data["exit"] === "number" && Number.isFinite(data["exit"]) ? data["exit"] : null
        const rawStatus = typeof data["status"] === "string" ? data["status"] : "exited"
        const now = Date.now()
        const meta = this.shellInfoById.get(shellId)
        if (meta) {
          meta.status = rawStatus
          meta.exitCode = exitCode
          meta.endedAtMs = now
        }
        const matched = this.findBackgroundJobByShellId(shellId)
        if (matched) {
          matched.exitCode = exitCode
          if (matched.status === "running") {
            matched.status = mapShellStatusToBackgroundJobStatus(rawStatus, exitCode)
          }
          if (matched.endedAtMs === null) matched.endedAtMs = now
          this.emitBackgroundJobUpdate(matched)
          void this.refreshShellJobMetadataAndTail(matched.id).catch(() => undefined)
        }
      }
      return
    }
    if (event.type === "shell.deleted") {
      const shellId = typeof data["id"] === "string" ? data["id"].trim() : ""
      if (shellId.length > 0) {
        const matched = this.findBackgroundJobByShellId(shellId)
        const sid = matched?.sessionId || (this.activeSessionId ?? "")
        if (sid.length > 0) {
          removeTerminalMirror(sid, shellId, this.options.sessionsDir)
        }
        this.shellInfoById.delete(shellId)
      }
      return
    }

    if (event.type === "form.created") {
      const formRec =
        typeof data["form"] === "object" && data["form"] !== null
          ? (data["form"] as Record<string, unknown>)
          : null
      if (formRec) {
        const formId = typeof formRec["id"] === "string" ? formRec["id"].trim() : ""
        const formSid = typeof formRec["sessionID"] === "string" ? formRec["sessionID"].trim() : ""
        const title = typeof formRec["title"] === "string" ? formRec["title"] : "Questions"
        const fields = Array.isArray(formRec["fields"])
          ? formRec["fields"].filter(
              (f): f is Record<string, unknown> => typeof f === "object" && f !== null
            )
          : []
        if (formId.length > 0 && (this.managedSessions.has(formSid) || formSid === this.activeSessionId)) {
          const convIdForForm = this.resolveConversationForSession(formSid)
          this.emit({
            kind: "question_asked",
            id: formId,
            sessionId: formSid,
            title,
            fields,
            ...(convIdForForm ? { conversationId: convIdForForm } : {})
          })
        }
      }
      return
    }

    const sessionID = typeof data["sessionID"] === "string" ? data["sessionID"] : ""

    // 2. Register child sessions as soon as OpenCode creates them.
    if (event.type === "session.created") {
      const parentID = typeof data["parentID"] === "string" ? data["parentID"] : ""
      const knownParent =
        parentID.length > 0 &&
        (this.managedSessions.has(parentID) || this.belongsToActiveSession(parentID))
      if (sessionID.length > 0 && knownParent) {
        const title = typeof data["title"] === "string" ? data["title"].trim() : ""
        const agent = typeof data["agent"] === "string" ? data["agent"].trim() : ""
        const directory = extractLocationDirectory(data)
        // Match any pending parent `subagent` tool call so the child immediately gets its full prompt.
        let matchedPrompt = ""
        const parentTools = this.getTrackedTools(parentID)
        for (const tracked of parentTools.values()) {
          if (
            tracked.name === "subagent" &&
            tracked.subagentInput &&
            !tracked.subagentChildId &&
            (tracked.subagentInput.description === title || tracked.subagentInput.sessionId === sessionID)
          ) {
            tracked.subagentChildId = sessionID
            matchedPrompt = tracked.subagentInput.prompt
            break
          }
        }
        const sub = this.upsertSubagent(sessionID, {
          parentSessionId: parentID,
          ...(agent.length > 0 ? { agent } : {}),
          ...(title.length > 0 ? { title, description: title } : {}),
          ...(matchedPrompt.length > 0 ? { prompt: matchedPrompt } : {}),
          ...(directory.length > 0 ? { directory } : {}),
          status: "running",
          startedAtMs: Date.now()
        })
        this.emitSubagentUpdateIfActive(sub)
      }
      return
    }

    // 3. Route child subagent events to the child tracker before parent-session filtering.
    if (sessionID.length > 0) {
      const childSub = this.subagents.get(sessionID)
      if (childSub) {
        this.handleSubagentEvent(childSub, event.type, data)
        return
      }
    }

    // 4. Filter unrelated sessions, but still capture terminal wakeups for known background parent sessions.
    if (sessionID.length > 0 && !this.managedSessions.has(sessionID) && sessionID !== this.activeSessionId) {
      if (
        event.type === "session.execution.succeeded" ||
        event.type === "session.execution.failed" ||
        event.type === "session.execution.interrupted"
      ) {
        const bgConvId = this.sessionToConv.get(sessionID) ?? ""
        void this.syncBackgroundParentWakeups(sessionID, bgConvId, true).catch(() => undefined)
      }
      return
    }

    const convId = this.resolveConversationForSession(sessionID)
    const convField = convId.length > 0 ? { conversationId: convId } : {}
    const trackedTools = this.getTrackedTools(sessionID)

    const ensureActiveTurnStarted = () => {
      const targetSid = sessionID || (this.activeSessionId ?? "")
      if (targetSid.length > 0 && !this.activeSessions.has(targetSid)) {
        this.beginActiveTurn(targetSid, true)
        this.emit({
          kind: "turn_started",
          sessionId: targetSid,
          autonomous: true,
          ...convField
        })
      }
    }

    switch (event.type) {
      case "session.execution.started": {
        ensureActiveTurnStarted()
        break
      }

      case "session.reasoning.delta": {
        const delta = typeof data["delta"] === "string" ? data["delta"] : ""
        if (delta.length > 0 && !isOpaqueSubqReasoningToken(delta)) {
          ensureActiveTurnStarted()
          this.recordTurnDeltaTiming(sessionID)
          this.emit({ kind: "thought", text: delta, ...convField })
        }
        break
      }

      case "session.text.delta": {
        const delta = typeof data["delta"] === "string" ? data["delta"] : ""
        if (delta.length > 0) {
          ensureActiveTurnStarted()
          if (delta.trim().length > 0) {
            this.acknowledgedSessions.delete(sessionID)
          }
          this.recordTurnDeltaTiming(sessionID)
          this.emit({ kind: "reply", text: delta, ...convField })
        }
        break
      }

      case "session.tool.input.started": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const name = typeof data["name"] === "string" ? data["name"] : "tool"
        if (id.length > 0) {
          trackedTools.set(id, {
            id,
            name,
            ticket: this.nextTicket++,
            startedAtMs: Date.now(),
            command: name,
            filePath: ""
          })
        }
        break
      }

      case "session.tool.called": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const rawInput =
          typeof data["input"] === "object" && data["input"] !== null
            ? (data["input"] as Record<string, unknown>)
            : {}
        let tracked = trackedTools.get(id) ?? {
          id,
          name: "tool",
          ticket: this.nextTicket++,
          startedAtMs: Date.now(),
          command: "tool",
          filePath: ""
        }
        let input = rawInput
        if (tracked.name === CALL_DYNAMIC_TOOL_NAME) {
          const dynToolName =
            typeof rawInput["toolName"] === "string" ? rawInput["toolName"].trim() : ""
          const dynNs =
            typeof rawInput["namespace"] === "string" ? rawInput["namespace"].trim() : ""
          const dynArgs =
            typeof rawInput["arguments"] === "object" && rawInput["arguments"] !== null
              ? (rawInput["arguments"] as Record<string, unknown>)
              : rawInput
          if (dynToolName === "subagent") {
            tracked = { ...tracked, name: "subagent" }
            input = dynArgs
          } else if (dynToolName.length > 0) {
            const innerFormatted = formatToolCommandLabel(dynToolName, dynArgs)
            tracked.command = dynNs ? `${dynNs}.${innerFormatted.command}` : innerFormatted.command
            tracked.filePath = innerFormatted.filePath
          }
        }
        if (tracked.name !== CALL_DYNAMIC_TOOL_NAME) {
          const formatted = formatToolCommandLabel(tracked.name, input)
          tracked.command = formatted.command
          tracked.filePath = formatted.filePath
        }
        if (tracked.name === "subagent") {
          const agent = typeof input["agent"] === "string" ? input["agent"].trim() : "general"
          const description =
            typeof input["description"] === "string" && input["description"].trim().length > 0
              ? input["description"].trim()
              : "Subagent"
          const prompt = typeof input["prompt"] === "string" ? input["prompt"] : ""
          const existingChildId = typeof input["sessionID"] === "string" ? input["sessionID"].trim() : ""
          const parentSid = sessionID || (this.activeSessionId ?? "")
          tracked.subagentInput = { agent, description, prompt, sessionId: existingChildId }
          if (existingChildId.length > 0) tracked.subagentChildId = existingChildId
          if (id.length > 0) trackedTools.set(id, tracked)
          const subId = existingChildId || `pending:${id || tracked.ticket}`
          if (existingChildId.length > 0) {
            const existingSub = this.upsertSubagent(existingChildId, {
              parentSessionId: parentSid,
              agent,
              description,
              title: description,
              ...(prompt.length > 0 ? { prompt } : {}),
              status: "running"
            })
            this.emitSubagentUpdateIfActive(existingSub)
          }
          this.emit({
            kind: "subagent_spawned",
            ticket: tracked.ticket,
            id: subId,
            parentSessionId: parentSid,
            agent,
            description,
            prompt,
            directory: this.sessionCwd.get(parentSid) ?? this.cwd,
            status: "running",
            ...convField
          })
          break
        }
        if (id.length > 0) trackedTools.set(id, tracked)
        if (
          tracked.name !== "read" &&
          !(tracked.name === "ack_notification" && this.autonomousSessions.has(sessionID))
        ) {
          this.emit({ kind: "ask", command: tracked.command, ticket: tracked.ticket, ...convField })
        }
        break
      }

      case "session.tool.progress": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const tracked = trackedTools.get(id)
        if (tracked && tracked.name === "subagent") {
          const prog =
            typeof data["progress"] === "object" && data["progress"] !== null
              ? (data["progress"] as Record<string, unknown>)
              : typeof data["metadata"] === "object" && data["metadata"] !== null
                ? (data["metadata"] as Record<string, unknown>)
                : data
          const childId = typeof prog["sessionID"] === "string" ? prog["sessionID"].trim() : ""
          if (childId.length > 0) {
            const parentSid = sessionID || (this.activeSessionId ?? "")
            tracked.subagentChildId = childId
            const sub = this.upsertSubagent(childId, {
              parentSessionId: parentSid,
              agent: tracked.subagentInput?.agent || "general",
              description: tracked.subagentInput?.description || "Subagent",
              title: tracked.subagentInput?.description || "Subagent",
              prompt: tracked.subagentInput?.prompt || "",
              status: "running"
            })
            this.emit({
              kind: "subagent_spawned",
              ticket: tracked.ticket,
              id: childId,
              parentSessionId: sub.parentSessionId,
              agent: sub.agent,
              description: sub.description,
              prompt: sub.prompt,
              directory: sub.directory,
              status: sub.status,
              ...convField
            })
            this.emitSubagentUpdateIfActive(sub)
          }
        }
        break
      }

      case "session.tool.success": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const tracked = trackedTools.get(id)
        trackedTools.delete(id)
        const name = tracked?.name ?? "tool"
        const output = extractToolContentText(data["content"])
        const now = Date.now()
        this.recentTools.unshift({
          name,
          command: tracked?.command || tracked?.filePath || name,
          ok: true,
          atMs: now
        })
        if (this.recentTools.length > 24) this.recentTools.length = 24
        if (name === "ack_notification" && output.trim() === "Acknowledged.") {
          this.acknowledgedSessions.add(sessionID)
          break
        }
        if (name === "read") {
          this.emit({ kind: "view", path: tracked?.filePath || "file", found: true, ...convField })
        } else if (name === "subagent") {
          const meta =
            typeof data["metadata"] === "object" && data["metadata"] !== null
              ? (data["metadata"] as Record<string, unknown>)
              : null
          const childId =
            (typeof meta?.["sessionID"] === "string" ? meta["sessionID"].trim() : "") ||
            tracked?.subagentChildId ||
            extractSessionIdFromText(output)
          const agent = tracked?.subagentInput?.agent || "general"
          const description = tracked?.subagentInput?.description || "Subagent"
          const prompt = tracked?.subagentInput?.prompt || ""
          const parentSid = sessionID || (this.activeSessionId ?? "")
          if (childId.length > 0) {
            const sub = this.upsertSubagent(childId, {
              parentSessionId: parentSid,
              agent,
              description,
              title: description,
              prompt,
              status: "running"
            })
            this.emit({
              kind: "subagent_spawned",
              ticket: tracked?.ticket ?? this.nextTicket++,
              id: childId,
              parentSessionId: sub.parentSessionId,
              agent: sub.agent,
              description: sub.description,
              prompt: sub.prompt,
              directory: sub.directory,
              status: sub.status,
              output,
              ...convField
            })
            this.emitSubagentUpdateIfActive(sub)
          } else {
            this.emit({
              kind: "command",
              command: tracked?.command || name,
              exit: 0,
              timed_out: false,
              output,
              ...convField
            })
          }
        } else {
          const meta =
            typeof data["metadata"] === "object" && data["metadata"] !== null
              ? (data["metadata"] as Record<string, unknown>)
              : null
          const exitCode = typeof meta?.["exit"] === "number" ? meta["exit"] : 0
          const timedOut = meta?.["timeout"] === true
          if (
            (name === "shell" || name === "bash") &&
            meta?.["status"] === "running" &&
            typeof meta?.["shellID"] === "string" &&
            meta["shellID"].trim().length > 0
          ) {
            const shellId = meta["shellID"].trim()
            const pid = typeof meta["pid"] === "number" && Number.isFinite(meta["pid"]) ? meta["pid"] : null
            const outputPath = extractBackgroundOutputPathFromText(output)
            const bgJob = this.upsertBackgroundJob(shellId, {
              sessionId: sessionID || (this.activeSessionId ?? ""),
              conversationId: convId || this.activeConversationId,
              kind: "shell",
              status: "running",
              title: tracked?.command || "Background shell",
              command: tracked?.command || "",
              shellId,
              cwd: this.sessionCwd.get(sessionID) ?? this.cwd,
              ...(outputPath.length > 0 ? { outputPath } : {}),
              ...(pid !== null ? { pid } : {}),
              startedAtMs: tracked?.startedAtMs ?? now,
              endedAtMs: null
            })
            this.emitBackgroundJobUpdate(bgJob)
            void this.refreshShellJobMetadataAndTail(bgJob.id).catch(() => undefined)
          }
          this.emit({
            kind: "command",
            command: tracked?.command || name,
            exit: exitCode,
            timed_out: timedOut,
            output,
            ...convField
          })
        }
        {
          const meta =
            typeof data["metadata"] === "object" && data["metadata"] !== null
              ? (data["metadata"] as Record<string, unknown>)
              : null
          const exitCode = typeof meta?.["exit"] === "number" ? meta["exit"] : 0
          const timedOut = meta?.["timeout"] === true
          this.evaluateEngineFireLoopToolOutcome(
            sessionID,
            name,
            tracked?.command || tracked?.filePath || "",
            output,
            exitCode !== 0 || timedOut,
            timedOut ? -1 : exitCode,
            now
          )
        }
        break
      }

      case "session.tool.failed": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const tracked = trackedTools.get(id)
        trackedTools.delete(id)
        const name = tracked?.name ?? "tool"
        const errObj =
          typeof data["error"] === "object" && data["error"] !== null
            ? (data["error"] as Record<string, unknown>)
            : null
        const rawErrMsg = typeof errObj?.["message"] === "string" ? errObj["message"] : "Tool failed."
        const isGenericInterrupt =
          errObj?.["type"] === "aborted" || /tool execution interrupted/i.test(rawErrMsg)
        const fireLoopErr =
          this.fireLoopHaltedSessions.has(sessionID) && isGenericInterrupt
            ? this.fireLoopHaltSummaryBySession.get(sessionID) ||
              this.fireLoopHaltReasonBySession.get(sessionID) ||
              ""
            : ""
        const errMsg = fireLoopErr.length > 0 ? fireLoopErr : rawErrMsg
        const contentOut = extractToolContentText(data["content"])
        const now = Date.now()
        this.recentTools.unshift({
          name,
          command: tracked?.command || tracked?.filePath || name,
          ok: false,
          atMs: now
        })
        if (this.recentTools.length > 24) this.recentTools.length = 24
        if (name === "read") {
          this.emit({ kind: "view", path: tracked?.filePath || "file", found: false, ...convField })
        } else if (name === "subagent") {
          const parentSid = sessionID || (this.activeSessionId ?? "")
          const childId = tracked?.subagentChildId || `pending:${id || tracked?.ticket || 0}`
          this.emit({
            kind: "subagent_spawned",
            ticket: tracked?.ticket ?? this.nextTicket++,
            id: childId,
            parentSessionId: parentSid,
            agent: tracked?.subagentInput?.agent || "general",
            description: tracked?.subagentInput?.description || "Subagent",
            prompt: tracked?.subagentInput?.prompt || "",
            directory: this.sessionCwd.get(parentSid) ?? this.cwd,
            status: "failed",
            output: contentOut || errMsg,
            ...convField
          })
        } else {
          this.emit({
            kind: "command",
            command: tracked?.command || name,
            exit: 1,
            timed_out: false,
            output: contentOut || errMsg,
            ...convField
          })
        }
        this.evaluateEngineFireLoopToolOutcome(
          sessionID,
          name,
          tracked?.command || tracked?.filePath || "",
          contentOut || errMsg,
          true,
          1,
          now
        )
        break
      }

      case "permission.asked": {
        const id = typeof data["id"] === "string" ? data["id"] : ""
        const action = typeof data["action"] === "string" ? data["action"] : "tool"
        const resources = Array.isArray(data["resources"])
          ? data["resources"].filter((r): r is string => typeof r === "string")
          : []
        const message = typeof data["message"] === "string" ? data["message"] : ""
        if (id.length > 0) {
          this.emit({
            kind: "permission_asked",
            id,
            sessionId: sessionID || (this.activeSessionId ?? ""),
            action,
            resources,
            message,
            ...convField
          })
        }
        break
      }

      case "permission.replied": {
        const requestID = typeof data["requestID"] === "string" ? data["requestID"] : ""
        const rawReply = data["reply"]
        const reply = rawReply === "always" || rawReply === "reject" ? rawReply : "once"
        if (requestID.length > 0) {
          this.emit({
            kind: "permission_replied",
            id: requestID,
            sessionId: sessionID || (this.activeSessionId ?? ""),
            reply,
            ...convField
          })
        }
        break
      }

      case "session.usage.updated":
      case "session.usage.recorded": {
        const tokens =
          typeof data["tokens"] === "object" && data["tokens"] !== null
            ? (data["tokens"] as Record<string, unknown>)
            : null
        const cache =
          tokens && typeof tokens["cache"] === "object" && tokens["cache"] !== null
            ? (tokens["cache"] as Record<string, unknown>)
            : null
        const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0)
        const input = num(tokens?.["input"])
        const output = num(tokens?.["output"])
        const reasoning = num(tokens?.["reasoning"])
        const cacheRead = num(cache?.["read"])
        const cacheWrite = num(cache?.["write"])
        const cost = num(data["cost"])
        const usageModel = (sessionID ? this.sessionModel.get(sessionID) : undefined) ?? this.selectedModel
        const nextSessionId = sessionID || (this.activeSessionId ?? "")
        const sameSession =
          this.usage.sessionId === "" ||
          nextSessionId === "" ||
          this.usage.sessionId === nextSessionId
        const baseInput = sameSession ? this.usage.inputTokens : 0
        const baseOutput = sameSession ? this.usage.outputTokens : 0
        const baseReasoning = sameSession ? this.usage.reasoningTokens : 0
        const baseCacheRead = sameSession ? this.usage.cacheReadTokens : 0
        const baseCacheWrite = sameSession ? this.usage.cacheWriteTokens : 0
        const baseCost = sameSession ? this.usage.costUsd : 0
        if (event.type === "session.usage.recorded") {
          if (reasoning > 0 && nextSessionId) {
            this.latestStepReasoningTokensBySession.set(nextSessionId, reasoning)
          }
          const turnAcc = this.turnPerfBySession.get(nextSessionId)
          if (turnAcc) {
            turnAcc.usageOutputTokens += output
            turnAcc.usageReasoningTokens += reasoning
            if (input > 0) turnAcc.usagePromptTokens = input
            if (cacheRead > 0) turnAcc.usageCachedTokens = cacheRead
          }
          this.usage = {
            sessionId: nextSessionId,
            model: usageModel,
            inputTokens: baseInput + input,
            outputTokens: baseOutput + output,
            reasoningTokens: baseReasoning + reasoning,
            cacheReadTokens: baseCacheRead + cacheRead,
            cacheWriteTokens: baseCacheWrite + cacheWrite,
            costUsd: baseCost + cost
          }
        } else {
          this.usage = {
            sessionId: nextSessionId,
            model: usageModel,
            inputTokens: Math.max(baseInput, input),
            outputTokens: Math.max(baseOutput, output),
            reasoningTokens: Math.max(baseReasoning, reasoning),
            cacheReadTokens: Math.max(baseCacheRead, cacheRead),
            cacheWriteTokens: Math.max(baseCacheWrite, cacheWrite),
            costUsd: Math.max(baseCost, cost)
          }
        }
        this.emit({ kind: "usage", ...this.usage, ...convField })
        break
      }

      case "session.execution.succeeded": {
        this.emitFireLoopSummaryReplyOnce(sessionID, convField)
        const wasQuietAck = this.acknowledgedSessions.has(sessionID)
        const stats = this.finalizeTurnStats(sessionID)
        this.markTurnInactive(sessionID)
        if (!wasQuietAck && this.opencode && sessionID) {
          void Effect.runPromise(
            this.persistSessionTranscriptMirrorEffect(this.opencode, Session.ID.make(sessionID))
          ).catch(() => undefined)
        }
        this.emit({
          kind: "ended",
          ending: wasQuietAck ? "acknowledged" : "finished",
          text: "",
          ...(stats !== undefined ? { stats } : {}),
          ...convField
        })
        this.resolveTurnDone(sessionID)
        break
      }

      case "session.execution.interrupted": {
        if (this.preemptedSteerSessions.delete(sessionID)) {
          break
        }
        const haltSummary = this.fireLoopHaltSummaryBySession.get(sessionID) ?? ""
        this.emitFireLoopSummaryReplyOnce(sessionID, convField)
        const stats = this.finalizeTurnStats(sessionID)
        this.markTurnInactive(sessionID)
        this.emit({
          kind: "ended",
          ending: "interrupted",
          text: haltSummary,
          ...(stats !== undefined ? { stats } : {}),
          ...convField
        })
        this.resolveTurnDone(sessionID)
        break
      }

      case "session.execution.failed": {
        const errObj =
          typeof data["error"] === "object" && data["error"] !== null
            ? (data["error"] as Record<string, unknown>)
            : null
        const rawErrMsg =
          typeof errObj?.["message"] === "string" ? errObj["message"] : ""
        if (
          rawErrMsg.includes("steer_preempted_idle_sample") ||
          this.preemptedSteerSessions.delete(sessionID)
        ) {
          break
        }
        const activeRef = parseModelRef(
          (sessionID ? this.sessionModel.get(sessionID) : undefined) ??
            (this.lastRequestedModel || this.selectedModel)
        )
        const providerLabel =
          activeRef.providerID === SUBQ_PROVIDER_ID
            ? "SubQ Savant"
            : activeRef.providerID === FIREWORKS_PROVIDER_ID
              ? "Fireworks AI"
              : activeRef.providerID === PSIONIC_PROVIDER_ID
                ? isPsionicErgoModelId(String(activeRef.id))
                  ? "Psionic Ergo 1.1T"
                  : "Psionic Local"
                : `${activeRef.providerID}/${activeRef.id}`
        const message =
          typeof errObj?.["message"] === "string" && errObj["message"].trim().length > 0
            ? errObj["message"].trim()
            : `${providerLabel} request failed.`
        this.emitFireLoopSummaryReplyOnce(sessionID, convField)
        const stats = this.finalizeTurnStats(sessionID)
        this.markTurnInactive(sessionID)
        this.emit({
          kind: "ended",
          ending: "error",
          text: message,
          ...(stats !== undefined ? { stats } : {}),
          ...convField
        })
        this.resolveTurnDone(sessionID)
        break
      }

      default:
        break
    }
  }

  private ensureSessionEffect(
    oc: OpenCode.Interface,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
      readonly agent?: string | undefined
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
    }
  ): Effect.Effect<Session.ID, unknown> {
    const self = this
    return Effect.gen(function* () {
      const explicitConvId = opts?.conversationId?.trim() ?? ""
      const convId = explicitConvId.length > 0 ? explicitConvId : self.activeConversationId

      let sessionId: Session.ID | null =
        convId.length > 0
          ? (self.convToSession.get(convId) ?? null)
          : self.activeSessionId && !self.sessionToConv.has(self.activeSessionId)
            ? self.activeSessionId
            : null

      if (!sessionId && convId.length > 0) {
        const listed = yield* oc.sessions
          .list({ directory: AbsolutePath.make(self.cwd), limit: 50 })
          .pipe(Effect.catch(() => Effect.succeed(null)))
        const sessions = listed && Array.isArray(listed.data) ? listed.data : []
        const matched = sessions.find((item) => {
          const meta = item.metadata as Record<string, unknown> | undefined
          return meta?.["openagentsConversationId"] === convId
        })
        if (matched && typeof matched.id === "string") {
          sessionId = Session.ID.make(matched.id)
          self.convToSession.set(convId, sessionId)
          self.sessionToConv.set(sessionId, convId)
        }
      }

      const requestedModel = opts?.model ?? self.selectedModel
      const modelRef = parseModelRef(requestedModel)
      const requestedAgent = opts?.agent?.trim() ?? ""

      if (!sessionId) {
        const autoTitle = self.options.autoTitle === true
        const created = yield* oc.sessions.create({
          location: Location.Ref.make({ directory: AbsolutePath.make(self.cwd) }),
          ...(!autoTitle
            ? { title: convId ? `OpenAgents ${convId.slice(0, 12)}` : "OpenAgents" }
            : {}),
          ...(convId ? { metadata: { openagentsConversationId: convId } } : {}),
          ...(requestedAgent.length > 0 ? { agent: Agent.ID.make(requestedAgent) } : {}),
          model: modelRef
        })
        sessionId = created.id
        if (convId.length > 0) {
          self.convToSession.set(convId, sessionId)
          self.sessionToConv.set(sessionId, convId)
        }
      }

      self.managedSessions.add(sessionId)
      self.sessionCwd.set(sessionId, self.cwd)
      self.sessionModel.set(sessionId, requestedModel)
      if (self.activeConversationId === "" || self.activeConversationId === convId) {
        if (convId.length > 0) {
          self.activeConversationId = convId
        }
        self.activeSessionId = sessionId
      }

      if (requestedAgent.length > 0) {
        yield* oc.sessions
          .switchAgent({
            sessionID: sessionId,
            agent: Agent.ID.make(requestedAgent)
          })
          .pipe(Effect.ignore)
      }

      yield* oc.sessions.switchModel({
        sessionID: sessionId,
        model: modelRef
      })

      const recall = opts?.recall ?? []
      if (recall.length > 0 && (!convId || !self.seededRecallConversations.has(convId))) {
        const existingCtx = yield* oc.sessions
          .context({ sessionID: sessionId })
          .pipe(Effect.catch(() => Effect.succeed([])))
        const hasUserTurns = Array.isArray(existingCtx)
          ? existingCtx.some((m) => (m as { type?: string }).type === "user")
          : false
        if (!hasUserTurns) {
          const transcriptLines: Array<string> = [
            "Prior conversation history synced from OpenAgents Cloud:"
          ]
          for (const pair of recall) {
            if (pair.task.trim().length > 0) {
              transcriptLines.push(`User: ${pair.task.trim()}`)
            }
            if (pair.reply.trim().length > 0) {
              transcriptLines.push(`Assistant: ${pair.reply.trim()}`)
            }
          }
          yield* oc.sessions.synthetic({
            sessionID: sessionId,
            text: transcriptLines.join("\n\n"),
            resume: false
          })
        }
        if (convId) self.seededRecallConversations.add(convId)
      }

      return sessionId
    })
  }

  sendPromptEffect(
    prompt: string,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
      readonly agent?: string | undefined
      readonly attachments?: ReadonlyArray<EngineImageAttachment> | undefined
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
      readonly delivery?: "steer" | "queue" | undefined
    }
  ): Effect.Effect<void> {
    const self = this
    const targetConvId = opts?.conversationId?.trim() || self.activeConversationId
    const convField = targetConvId.length > 0 ? { conversationId: targetConvId } : {}
    let boundSessionId: Session.ID | null = null
    return Effect.gen(function* () {
      const requestedModel = opts?.model ?? self.selectedModel
      const targetRef = parseModelRef(requestedModel)
      if (
        self.requireAuth &&
        !self.authHeader &&
        targetRef.providerID !== PSIONIC_PROVIDER_ID &&
        targetRef.providerID !== SUBQ_PROVIDER_ID &&
        targetRef.providerID !== FIREWORKS_PROVIDER_ID
      ) {
        self.emit({
          kind: "ended",
          ending: "auth_required",
          text: "Sign in to OpenAgents to send messages.",
          ...convField
        })
        return
      }
      self.lastRequestedModel = requestedModel

      const oc = yield* self.startEffect
      const sessionID = yield* self.ensureSessionEffect(oc, {
        conversationId: targetConvId || undefined,
        model: opts?.model,
        agent: opts?.agent,
        recall: opts?.recall
      })
      boundSessionId = sessionID

      const files = (opts?.attachments ?? [])
        .filter((att) => att.data.trim().length > 0 && att.mimeType.trim().length > 0)
        .slice(0, 4)
        .map((att, idx) => {
          const mime = att.mimeType.trim().toLowerCase()
          const b64 = normalizeBase64ForAttachment(att.data)
          return {
            uri: `data:${mime};base64,${b64}`,
            source: { type: "inline" as const },
            name: att.name?.trim() || `image-${idx + 1}.png`
          }
        })

      self.beginActiveTurn(sessionID)
      yield* oc.sessions.prompt({
        sessionID,
        text: prompt,
        delivery: opts?.delivery ?? "steer",
        ...(files.length > 0 ? { files } : {})
      })
    }).pipe(
      Effect.catch((err) =>
        Effect.sync(() => {
          if (boundSessionId) {
            self.markTurnInactive(boundSessionId)
          }
          self.emit({
            kind: "ended",
            ending: "error",
            text: err instanceof Error ? err.message : String(err),
            ...convField
          })
          if (boundSessionId) {
            self.resolveTurnDone(boundSessionId)
          }
        })
      )
    )
  }

  async sendPrompt(
    prompt: string,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
      readonly agent?: string | undefined
      readonly attachments?: ReadonlyArray<EngineImageAttachment> | undefined
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
      readonly delivery?: "steer" | "queue" | undefined
    }
  ): Promise<void> {
    await Effect.runPromise(this.sendPromptEffect(prompt, opts))
  }

  steerEffect(text: string): Effect.Effect<void, unknown> {
    const self = this
    return Effect.gen(function* () {
      if (!self.opencode || !self.activeSessionId) return
      const sidStr = String(self.activeSessionId)
      self.autonomousSessions.delete(sidStr)
      self.acknowledgedSessions.delete(sidStr)
      const phase = self.activeStreamPhaseBySession.get(sidStr)
      const canceller = self.activeStreamCancellerBySession.get(sidStr)
      if (canceller && (phase === "no_output" || phase === "thinking")) {
        self.preemptedSteerSessions.add(sidStr)
        self.harnessDiagnostics.steerPreemptions += 1
        self.activeStreamCancellerBySession.delete(sidStr)
        self.activeStreamPhaseBySession.delete(sidStr)
        try {
          canceller()
        } catch {
          // ignore stream abort errors
        }
        yield* self.opencode.sessions
          .wait({ sessionID: self.activeSessionId })
          .pipe(Effect.timeoutOption(Duration.millis(500)), Effect.ignore)
        self.preemptedSteerSessions.delete(sidStr)
      }
      yield* self.opencode.sessions.prompt({
        sessionID: self.activeSessionId,
        text,
        delivery: "steer"
      })
    })
  }

  async steer(text: string): Promise<void> {
    await Effect.runPromise(this.steerEffect(text))
  }

  interruptEffect(conversationId?: string): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      if (!self.opencode) return
      const clean = conversationId?.trim() ?? ""
      const target =
        clean.length > 0 ? (self.convToSession.get(clean) ?? null) : self.activeSessionId
      if (!target) return
      yield* self.opencode.sessions
        .interrupt({ sessionID: target, resume: false })
        .pipe(Effect.ignore)
    })
  }

  async interrupt(conversationId?: string): Promise<void> {
    await Effect.runPromise(this.interruptEffect(conversationId))
  }

  interruptAllEffect(): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      if (!self.opencode) return
      const targets = new Set<string>(self.activeSessions)
      if (self.activeSessionId) {
        targets.add(self.activeSessionId)
      }
      for (const sid of targets) {
        yield* self.opencode.sessions
          .interrupt({ sessionID: Session.ID.make(sid), resume: false })
          .pipe(Effect.ignore)
      }
    })
  }

  async interruptAll(): Promise<void> {
    await Effect.runPromise(this.interruptAllEffect())
  }

  async replyPermission(
    requestId: string,
    decision: "once" | "always" | "reject",
    sessionId?: string,
    message?: string
  ): Promise<boolean> {
    if (!this.opencode) return false
    const targetSession = sessionId?.trim()
      ? Session.ID.make(sessionId.trim())
      : this.activeSessionId
    if (!targetSession || !requestId.trim()) return false
    try {
      await Effect.runPromise(
        this.opencode.permission.reply({
          sessionID: targetSession,
          requestID: Permission.ID.make(requestId.trim()),
          decision,
          ...(message ? { message } : {})
        })
      )
      return true
    } catch {
      return false
    }
  }

  async replyQuestion(
    formId: string,
    answer: Record<string, string | ReadonlyArray<string>>,
    sessionId?: string
  ): Promise<boolean> {
    if (!this.opencode) return false
    const targetSession = sessionId?.trim()
      ? Session.ID.make(sessionId.trim())
      : this.activeSessionId
    if (!targetSession || !formId.trim()) return false
    try {
      await Effect.runPromise(
        this.opencode.sessions.form.reply({
          sessionID: targetSession,
          formID: Form.ID.make(formId.trim()),
          answer: answer as Form.Answer
        })
      )
      this.pendingApprovalSessions.delete(String(targetSession))
      return true
    } catch {
      return false
    }
  }

  getConfigFilePath(): string {
    const file = path.join(this.configDir, "opencode.json")
    try {
      fs.mkdirSync(this.configDir, { recursive: true })
      if (!fs.existsSync(file)) {
        const ref = parseModelRef(this.selectedModel)
        fs.writeFileSync(
          file,
          `${JSON.stringify(
            {
              model: `${ref.providerID}/${ref.id}`,
              mcp: {}
            },
            null,
            2
          )}\n`,
          "utf8"
        )
      }
    } catch {
      // ignore create failure
    }
    return file
  }

  async compactSession(): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const oc = await this.start().catch(() => null)
    if (!oc || !this.activeSessionId) {
      return { ok: false, error: "No active session to compact." }
    }
    const sid = this.activeSessionId
    this.manualCompactionSessions.add(sid)
    const hookDone = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.manualCompactionWaiters.delete(sid)
        resolve()
      }, 2_500)
      this.manualCompactionWaiters.set(sid, () => {
        clearTimeout(timer)
        resolve()
      })
    })
    try {
      await Effect.runPromise(oc.sessions.compact({ sessionID: sid }))
      await hookDone
      await Effect.runPromise(oc.sessions.wait({ sessionID: sid }).pipe(Effect.ignore))
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      this.manualCompactionWaiters.delete(sid)
      this.manualCompactionSessions.delete(sid)
    }
  }

  async forkSession(): Promise<{ readonly ok: boolean; readonly sessionId?: string; readonly error?: string }> {
    const oc = await this.start().catch(() => null)
    if (!oc || !this.activeSessionId) {
      return { ok: false, error: "No active session to fork." }
    }
    try {
      const parentModel = this.sessionModel.get(this.activeSessionId)
      const forked = await Effect.runPromise(oc.sessions.fork({ sessionID: this.activeSessionId }))
      this.activeSessionId = forked.id
      this.managedSessions.add(forked.id)
      this.sessionCwd.set(forked.id, this.cwd)
      if (parentModel) {
        this.sessionModel.set(forked.id, parentModel)
      }
      if (this.activeConversationId) {
        this.convToSession.set(this.activeConversationId, forked.id)
        this.sessionToConv.set(forked.id, this.activeConversationId)
      }
      return { ok: true, sessionId: forked.id }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async revertLastTurn(includeFiles = true): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const oc = await this.start().catch(() => null)
    if (!oc || !this.activeSessionId) {
      return { ok: false, error: "No active session to revert." }
    }
    if (this.activeSessions.has(this.activeSessionId)) {
      return { ok: false, error: "Cannot revert while a turn is running." }
    }
    try {
      const ctx = await Effect.runPromise(oc.sessions.context({ sessionID: this.activeSessionId }))
      const items = Array.isArray(ctx) ? ctx : []
      let lastUserId = ""
      for (let i = items.length - 1; i >= 0; i--) {
        const entry = items[i] as Record<string, unknown> | undefined
        if (entry?.["type"] === "user" && typeof entry["id"] === "string") {
          lastUserId = entry["id"]
          break
        }
      }
      if (!lastUserId) {
        return { ok: false, error: "No user turn found to revert." }
      }
      await Effect.runPromise(
        oc.sessions.revert.stage({
          sessionID: this.activeSessionId,
          messageID: SessionMessage.ID.make(lastUserId),
          files: includeFiles
        })
      )
      await Effect.runPromise(oc.sessions.revert.commit({ sessionID: this.activeSessionId }))
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async exportSessionMarkdown(): Promise<{ readonly ok: boolean; readonly markdown: string; readonly error?: string }> {
    const oc = await this.start().catch(() => null)
    if (!oc || !this.activeSessionId) {
      return { ok: false, markdown: "", error: "No active session to export." }
    }
    try {
      const ctx = await Effect.runPromise(oc.sessions.context({ sessionID: this.activeSessionId }))
      const items = Array.isArray(ctx) ? ctx : []
      const lines: Array<string> = [
        `# OpenAgents Session Transcript`,
        ``,
        `- **Session ID:** \`${this.activeSessionId}\``,
        `- **Model:** \`${this.selectedModel}\``,
        `- **Workspace:** \`${this.cwd}\``,
        `- **Exported:** ${new Date().toISOString()}`,
        ``
      ]
      for (const raw of items) {
        if (typeof raw !== "object" || raw === null) continue
        const msg = raw as Record<string, unknown>
        const role = msg["type"] === "user" ? "User" : msg["type"] === "assistant" ? "Assistant" : ""
        if (!role) continue
        const parts = Array.isArray(msg["parts"]) ? msg["parts"] : []
        const texts: Array<string> = []
        for (const p of parts) {
          if (typeof p !== "object" || p === null) continue
          const rec = p as Record<string, unknown>
          if (typeof rec["text"] === "string" && rec["text"].trim()) {
            texts.push(rec["text"].trim())
          }
        }
        if (texts.length === 0 && typeof msg["text"] === "string" && msg["text"].trim()) {
          texts.push(msg["text"].trim())
        }
        if (texts.length > 0) {
          lines.push(`## ${role}`, ``, texts.join("\n\n"), ``)
        }
      }
      return { ok: true, markdown: lines.join("\n") }
    } catch (err) {
      return { ok: false, markdown: "", error: err instanceof Error ? err.message : String(err) }
    }
  }

  async listSavedPermissions(): Promise<
    ReadonlyArray<{ readonly id: string; readonly action: string; readonly resource: string }>
  > {
    const oc = await this.start().catch(() => null)
    if (!oc) return []
    try {
      const list = await Effect.runPromise(oc.permission.saved.list())
      return (Array.isArray(list) ? list : []).map((item) => {
        const rec = item as unknown as Record<string, unknown>
        return {
          id: String(rec["id"] ?? ""),
          action: String(rec["action"] ?? ""),
          resource: String(rec["resource"] ?? "")
        }
      })
    } catch {
      return []
    }
  }

  async removeSavedPermission(id: string): Promise<boolean> {
    const oc = await this.start().catch(() => null)
    if (!oc || !id.trim()) return false
    try {
      await Effect.runPromise(
        oc.permission.saved.remove({ id: PermissionSaved.ID.make(id.trim()) })
      )
      return true
    } catch {
      return false
    }
  }

  async listMcpServers(): Promise<
    ReadonlyArray<{ readonly name: string; readonly status: string; readonly error: string }>
  > {
    const oc = await this.start().catch(() => null)
    if (!oc) return []
    try {
      const res = await Effect.runPromise(
        oc.mcp.list({ location: { directory: this.cwd } })
      )
      const data = Array.isArray(res?.data) ? res.data : []
      return data.map((entry) => {
        const rec = entry as unknown as Record<string, unknown>
        const st = rec["status"]
        const statusStr =
          typeof st === "string"
            ? st
            : typeof st === "object" && st !== null && "type" in st
              ? String((st as Record<string, unknown>)["type"] ?? "unknown")
              : "unknown"
        const errStr =
          typeof st === "object" && st !== null && "error" in st
            ? String((st as Record<string, unknown>)["error"] ?? "")
            : ""
        return {
          name: String(rec["name"] ?? ""),
          status: statusStr,
          error: errStr
        }
      })
    } catch {
      return []
    }
  }

  async toggleMcpServer(name: string, connect: boolean): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const oc = await this.start().catch(() => null)
    if (!oc || !name.trim()) return { ok: false, error: "MCP server name required." }
    try {
      const input = { server: name.trim(), location: { directory: this.cwd } }
      await Effect.runPromise(connect ? oc.mcp.connect(input) : oc.mcp.disconnect(input))
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /**
   * Ephemeral `/btw` side-question in an isolated session (never pollutes the active coding thread).
   */
  async askSideQuestion(
    question: string
  ): Promise<{ readonly ok: boolean; readonly answer: string; readonly error?: string }> {
    const clean = question.trim()
    if (!clean) return { ok: false, answer: "", error: "Question is empty." }
    const targetRef = parseModelRef(this.selectedModel)
    if (
      this.requireAuth &&
      !this.authHeader &&
      targetRef.providerID !== PSIONIC_PROVIDER_ID &&
      targetRef.providerID !== SUBQ_PROVIDER_ID &&
      targetRef.providerID !== FIREWORKS_PROVIDER_ID
    ) {
      return { ok: false, answer: "", error: "Sign in to OpenAgents to ask side questions." }
    }
    const oc = await this.start().catch((err) => {
      throw err
    })
    try {
      const created = await Effect.runPromise(
        oc.sessions.create({
          location: Location.Ref.make({ directory: AbsolutePath.make(this.cwd) }),
          title: `BTW: ${clean.slice(0, 40)}`,
          model: targetRef
        })
      )
      this.sessionCwd.set(created.id, this.cwd)
      this.sessionModel.set(created.id, this.selectedModel)
      await Effect.runPromise(
        oc.sessions.prompt({
          sessionID: created.id,
          text: `Answer concisely as a quick side-note without modifying files unless explicitly asked:\n\n${clean}`,
          delivery: "steer"
        })
      )
      await Effect.runPromise(oc.sessions.wait({ sessionID: created.id }))
      const ctx = await Effect.runPromise(oc.sessions.context({ sessionID: created.id }))
      const items = Array.isArray(ctx) ? ctx : []
      let answer = ""
      for (let i = items.length - 1; i >= 0; i--) {
        const entry = items[i] as Record<string, unknown> | undefined
        if (entry?.["type"] === "assistant") {
          const parts = Array.isArray(entry["content"])
            ? entry["content"]
            : Array.isArray(entry["parts"])
              ? entry["parts"]
              : []
          const chunks: Array<string> = []
          for (const p of parts) {
            if (
              typeof p === "object" &&
              p !== null &&
              typeof (p as Record<string, unknown>)["text"] === "string" &&
              ((p as Record<string, unknown>)["type"] === undefined ||
                (p as Record<string, unknown>)["type"] === "text")
            ) {
              chunks.push(String((p as Record<string, unknown>)["text"]))
            }
          }
          answer = chunks.join("").trim()
          if (answer) break
        }
      }
      return { ok: true, answer: answer || "(No response returned.)" }
    } catch (err) {
      return {
        ok: false,
        answer: "",
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  private persistSessionTranscriptMirrorEffect(
    oc: OpenCode.Interface,
    sid: Session.ID,
    knownParentSessionId?: string
  ): Effect.Effect<void, never> {
    const self = this
    return Effect.gen(function* () {
      const items = yield* oc.sessions
        .context({ sessionID: sid })
        .pipe(Effect.catch(() => Effect.succeed([])))
      const contextList = Array.isArray(items) ? items : []
      if (contextList.length === 0) return
      const entries = parseOpenCodeContextToMirrorEntries(contextList)
      if (entries.length === 0) return

      const sidStr = String(sid)
      const parentSid = knownParentSessionId?.trim() || ""
      const convId =
        self.sessionToConv.get(sidStr) ||
        (parentSid ? self.sessionToConv.get(parentSid) : undefined) ||
        sidStr
      const wsRoot = self.sessionCwd.get(sidStr) ?? self.cwd

      const mirror = writeSanitizedTranscriptMirror({
        workspaceRoot: wsRoot,
        conversationId: convId,
        ...(parentSid ? { subagentId: sidStr } : {}),
        entries,
        projectsRoot: self.effectiveProjectsDir
      })

      if (!parentSid) {
        const firstUserText = entries.find((e) => e.role === "user")?.text?.slice(0, 96) ?? ""
        const title = firstUserText || convId
        const dbPath = resolveOpenAgentsSearchDbPath(self.effectiveSearchDbPath)
        const searchIdx = new ConversationSearchIndex(dbPath)
        try {
          searchIdx.upsertConversation({
            id: convId,
            source: "local",
            workspaceRoot: wsRoot,
            title,
            body: mirror.bodyText,
            transcriptPath: mirror.transcriptPath,
            updatedAt: Date.now()
          })
        } finally {
          searchIdx.close()
        }
      }
    }).pipe(Effect.catch(() => Effect.void))
  }

  waitForIdleEffect(conversationId?: string): Effect.Effect<void, unknown> {
    const self = this
    return Effect.gen(function* () {
      if (!self.opencode) return
      const clean = conversationId?.trim() ?? ""
      const targets: Array<Session.ID> = []
      if (clean.length > 0) {
        const sid = self.convToSession.get(clean)
        if (sid) targets.push(sid)
      } else if (self.activeSessionId) {
        targets.push(self.activeSessionId)
      } else {
        for (const sid of self.activeSessions) {
          targets.push(Session.ID.make(sid))
        }
      }
      for (const sid of targets) {
        yield* self.opencode.sessions.wait({ sessionID: sid })
        const pending = self.activeTurnDoneBySession.get(sid)?.promise
        if (pending) {
          yield* Effect.promise(() => pending).pipe(
            Effect.timeoutOption(Duration.seconds(10))
          )
        }
        yield* self.persistSessionTranscriptMirrorEffect(self.opencode, sid)
      }
    })
  }

  async waitForIdle(conversationId?: string): Promise<void> {
    await Effect.runPromise(this.waitForIdleEffect(conversationId))
  }

  /**
   * Event-driven settle barrier across a parent session AND all spawned child subagent sessions
   * (plus subsequent `<background-result kind="subagent">` parent wakeup turns), using reactive
   * `oc.sessions.wait` with zero polling loops (#14263, #14266).
   */
  async waitForIdleTree(conversationId?: string): Promise<void> {
    const oc = await this.start()
    for (let round = 0; round < 16; round += 1) {
      await this.waitForIdle(conversationId)
      const parentSid =
        (conversationId?.trim() ? this.convToSession.get(conversationId.trim()) : undefined) ??
        this.activeSessionId
      if (!parentSid) break
      const runningChildren: Array<Session.ID> = []
      for (const sub of this.subagents.values()) {
        if (sub.parentSessionId === parentSid && sub.status === "running") {
          runningChildren.push(Session.ID.make(sub.id))
        }
      }
      if (runningChildren.length === 0 && !this.activeSessions.has(parentSid)) {
        // Yield one microtask turn so any just-completed child's synthetic `<background-result>`
        // wakeup can enqueue on `parentSid` before we inspect `activeSessions` a final time.
        await Effect.runPromise(oc.sessions.wait({ sessionID: parentSid }))
        if (!this.activeSessions.has(parentSid)) {
          const newlyRunning = [...this.subagents.values()].some(
            (sub) => sub.parentSessionId === parentSid && sub.status === "running"
          )
          if (!newlyRunning) break
        }
      }
      for (const childId of runningChildren) {
        await Effect.runPromise(oc.sessions.wait({ sessionID: childId }).pipe(Effect.ignore))
      }
    }
  }

  async getSessionContext(sessionId?: Session.ID): Promise<ReadonlyArray<unknown>> {
    const oc = await this.start()
    const target = sessionId ?? this.activeSessionId
    if (!target) return []
    const res = await Effect.runPromise(oc.sessions.context({ sessionID: target }))
    return Array.isArray(res) ? res : []
  }

  private async resolveParentSessionId(
    oc: OpenCode.Interface,
    conversationId?: string,
    knownChildIds?: ReadonlyArray<string>
  ): Promise<Session.ID | null> {
    const convId = conversationId?.trim() || this.activeConversationId
    if (convId.length > 0) {
      const mapped = this.convToSession.get(convId)
      if (mapped) {
        if (convId === this.activeConversationId) this.activeSessionId = mapped
        return mapped
      }
      const listed = await Effect.runPromise(
        oc.sessions
          .list({ directory: AbsolutePath.make(this.cwd), limit: 50 })
          .pipe(Effect.catch(() => Effect.succeed(null)))
      )
      const sessions = listed && Array.isArray(listed.data) ? listed.data : []
      let matched = sessions.find((item) => {
        const meta = item.metadata as Record<string, unknown> | undefined
        return meta?.["openagentsConversationId"] === convId
      })
      if (!matched) {
        const allListed = await Effect.runPromise(
          oc.sessions
            .list({ limit: 100 })
            .pipe(Effect.catch(() => Effect.succeed(null)))
        )
        const allSessions = allListed && Array.isArray(allListed.data) ? allListed.data : []
        matched = allSessions.find((item) => {
          const meta = item.metadata as Record<string, unknown> | undefined
          return meta?.["openagentsConversationId"] === convId
        })
      }
      if (matched && typeof matched.id === "string") {
        const sid = Session.ID.make(matched.id)
        this.managedSessions.add(sid)
        this.convToSession.set(convId, sid)
        this.sessionToConv.set(sid, convId)
        if (convId === this.activeConversationId) this.activeSessionId = sid
        return sid
      }
    }

    if (
      this.activeSessionId &&
      (convId.length === 0 ||
        this.sessionToConv.get(this.activeSessionId) === convId ||
        !this.sessionToConv.has(this.activeSessionId))
    ) {
      return this.activeSessionId
    }

    // Fallback for sessions created before `openagentsConversationId` metadata was attached:
    // if the conversation references any known child subagent session ID, recover its parentID directly.
    if (knownChildIds && knownChildIds.length > 0) {
      for (const rawId of knownChildIds) {
        const cid = rawId.trim()
        if (!cid.startsWith("ses_")) continue
        const info = await Effect.runPromise(
          oc.sessions
            .get({ sessionID: Session.ID.make(cid) })
            .pipe(Effect.catch(() => Effect.succeed(null)))
        )
        if (info && typeof info.parentID === "string" && info.parentID.length > 0) {
          const parentSid = Session.ID.make(info.parentID)
          this.managedSessions.add(parentSid)
          if (convId.length > 0) {
            this.convToSession.set(convId, parentSid)
            this.sessionToConv.set(parentSid, convId)
          }
          if (!convId || convId === this.activeConversationId) {
            this.activeSessionId = parentSid
          }
          return parentSid
        }
      }
    }

    return null
  }

  async getSubagentDetail(childSessionId: string): Promise<EngineSubagentDetail | null> {
    const cleanId = childSessionId.trim()
    if (!cleanId.startsWith("ses_")) return null
    const oc = await this.start().catch(() => null)
    if (!oc) {
      const cached = this.subagents.get(cleanId)
      return cached ? this.detailSubagent(cached) : null
    }
    try {
      const sid = Session.ID.make(cleanId)
      const [info, ctx, activeMap] = await Promise.all([
        Effect.runPromise(oc.sessions.get({ sessionID: sid }).pipe(Effect.catch(() => Effect.succeed(null)))),
        Effect.runPromise(oc.sessions.context({ sessionID: sid }).pipe(Effect.catch(() => Effect.succeed([])))),
        Effect.runPromise(oc.sessions.active().pipe(Effect.catch(() => Effect.succeed({} as Record<string, unknown>))))
      ])
      if (!info) {
        const cached = this.subagents.get(cleanId)
        return cached ? this.detailSubagent(cached) : null
      }

      const infoRec = info as unknown as Record<string, unknown>
      const parentId =
        typeof infoRec["parentID"] === "string"
          ? infoRec["parentID"]
          : (this.activeSessionId ?? "")
      const jobs = parentId.length > 0
        ? await Effect.runPromise(
            oc.experimental.job
              .list({ sessionID: Session.ID.make(parentId), kind: "subagent" })
              .pipe(Effect.catch(() => Effect.succeed([])))
          )
        : []
      const matchedJob = (Array.isArray(jobs) ? jobs : []).find((j) => {
        const rec = j as unknown as Record<string, unknown>
        return rec["childSessionID"] === cleanId || rec["id"] === cleanId
      }) as Record<string, unknown> | undefined

      const baseDir = extractLocationDirectory(infoRec) || this.cwd
      const parsed = parseSessionContextToSubagentTranscript(Array.isArray(ctx) ? ctx : [], baseDir)
      const isRunningActive = Boolean(
        activeMap && typeof activeMap === "object" && cleanId in activeMap
      )
      const jobStatus = matchedJob ? mapJobStatusToSubagentStatus(matchedJob["status"]) : null
      const status: EngineSubagentStatus =
        isRunningActive || jobStatus === "running"
          ? "running"
          : jobStatus === "stopped" || parsed.lastIdleOutcome === "interrupted"
            ? "stopped"
            : jobStatus === "failed" || parsed.lastIdleOutcome === "failed" || parsed.errorText.length > 0
              ? "failed"
              : "completed"

      const timeRec =
        typeof infoRec["time"] === "object" && infoRec["time"] !== null
          ? (infoRec["time"] as Record<string, unknown>)
          : null
      const startedAtMs =
        parsed.startedAtMs ??
        extractEpochMs(timeRec?.["created"]) ??
        Date.now()
      const endedAtMs =
        status === "running"
          ? null
          : parsed.endedAtMs ?? extractEpochMs(timeRec?.["updated"]) ?? null
      const title =
        (typeof infoRec["title"] === "string" && infoRec["title"].trim().length > 0
          ? infoRec["title"].trim()
          : "") ||
        (typeof matchedJob?.["description"] === "string" ? String(matchedJob["description"]).trim() : "") ||
        "Subagent"
      const agent =
        (typeof infoRec["agent"] === "string" && infoRec["agent"].trim().length > 0
          ? infoRec["agent"].trim()
          : "") ||
        (typeof matchedJob?.["agent"] === "string" ? String(matchedJob["agent"]).trim() : "") ||
        "general"

      const sub = this.upsertSubagent(cleanId, {
        parentSessionId: parentId,
        agent,
        title,
        description: title,
        prompt: parsed.prompt,
        directory: parsed.directory,
        status,
        startedAtMs,
        endedAtMs,
        toolCount: parsed.toolCount,
        currentAction: status === "running" ? parsed.currentAction || "Working…" : "",
        reply: parsed.reply,
        errorText: parsed.errorText
      })
      sub.activity = [...parsed.activity]
      sub.nextActSeq = Math.max(sub.nextActSeq, parsed.activity.length)
      return this.detailSubagent(sub)
    } catch {
      const cached = this.subagents.get(cleanId)
      return cached ? this.detailSubagent(cached) : null
    }
  }

  async hydrateSubagentsForConversation(
    conversationId?: string,
    knownChildIds?: ReadonlyArray<string>
  ): Promise<ReadonlyArray<EngineSubagentDetail>> {
    const oc = await this.start().catch(() => null)
    if (!oc) return []
    const parentSid = await this.resolveParentSessionId(oc, conversationId, knownChildIds)
    if (!parentSid) {
      if (knownChildIds && knownChildIds.length > 0) {
        const directDetails: Array<EngineSubagentDetail> = []
        for (const id of knownChildIds) {
          const detail = await this.getSubagentDetail(id)
          if (detail) directDetails.push(detail)
        }
        if (directDetails.length > 0) {
          this.emit({
            kind: "subagents_sync",
            parentSessionId: directDetails[0]!.parentSessionId,
            subagents: directDetails
          })
          return directDetails
        }
      }
      this.emit({ kind: "subagents_sync", parentSessionId: "", subagents: [] })
      return []
    }

    const [listed, jobs, parentCtx] = await Promise.all([
      Effect.runPromise(
        oc.sessions
          .list({ parentID: parentSid, limit: 50 })
          .pipe(Effect.catch(() => Effect.succeed(null)))
      ),
      Effect.runPromise(
        oc.experimental.job
          .list({ sessionID: parentSid, kind: "subagent" })
          .pipe(Effect.catch(() => Effect.succeed([])))
      ),
      Effect.runPromise(
        oc.sessions
          .context({ sessionID: parentSid })
          .pipe(Effect.catch(() => Effect.succeed([])))
      )
    ])

    const childIds = new Set<string>()
    const listedSessions = listed && Array.isArray(listed.data) ? listed.data : []
    for (const s of listedSessions) {
      if (typeof s.id === "string" && s.id.length > 0) childIds.add(s.id)
    }
    for (const j of Array.isArray(jobs) ? jobs : []) {
      const rec = j as unknown as Record<string, unknown>
      const cid =
        typeof rec["childSessionID"] === "string" && rec["childSessionID"].length > 0
          ? rec["childSessionID"]
          : typeof rec["id"] === "string"
            ? rec["id"]
            : ""
      if (cid.length > 0) childIds.add(cid)
    }
    if (knownChildIds) {
      for (const cid of knownChildIds) {
        if (cid.trim().startsWith("ses_")) childIds.add(cid.trim())
      }
    }

    const details: Array<EngineSubagentDetail> = []
    for (const cid of childIds) {
      const detail = await this.getSubagentDetail(cid)
      if (detail) details.push(detail)
    }
    details.sort((a, b) => a.startedAtMs - b.startedAtMs)

    this.emit({
      kind: "subagents_sync",
      parentSessionId: parentSid,
      subagents: details
    })

    const wakeups = parseSessionContextToAutonomousWakeups(
      Array.isArray(parentCtx) ? parentCtx : [],
      this.activeSessions.has(parentSid)
    )
    if (wakeups.length > 0) {
      const resolvedConvId =
        conversationId?.trim() ||
        this.sessionToConv.get(parentSid) ||
        this.activeConversationId
      this.emit({
        kind: "session_wakeups_sync",
        conversationId: resolvedConvId,
        sessionId: parentSid,
        wakeups,
        notify: false
      })
    }

    return details
  }

  private async syncBackgroundParentWakeups(
    parentSessionId: string,
    knownConversationId: string,
    notify: boolean
  ): Promise<void> {
    const oc = this.opencode
    if (!oc || !parentSessionId.startsWith("ses_")) return
    const sid = Session.ID.make(parentSessionId)
    const info = await Effect.runPromise(
      oc.sessions.get({ sessionID: sid }).pipe(Effect.catch(() => Effect.succeed(null)))
    )
    if (!info) return
    const infoRec = info as unknown as Record<string, unknown>
    // Skip child subagent sessions; only parent sessions produce chat wakeup messages.
    if (typeof infoRec["parentID"] === "string" && infoRec["parentID"].length > 0) return

    const meta =
      typeof infoRec["metadata"] === "object" && infoRec["metadata"] !== null
        ? (infoRec["metadata"] as Record<string, unknown>)
        : null
    const resolvedConvId =
      knownConversationId.trim() ||
      (typeof meta?.["openagentsConversationId"] === "string"
        ? meta["openagentsConversationId"].trim()
        : "") ||
      this.sessionToConv.get(parentSessionId) ||
      ""
    if (resolvedConvId.length === 0) return
    this.sessionToConv.set(parentSessionId, resolvedConvId)
    if (!this.convToSession.has(resolvedConvId)) {
      this.convToSession.set(resolvedConvId, sid)
    }

    const parentCtx = await Effect.runPromise(
      oc.sessions.context({ sessionID: sid }).pipe(Effect.catch(() => Effect.succeed([])))
    )
    const wakeups = parseSessionContextToAutonomousWakeups(
      Array.isArray(parentCtx) ? parentCtx : [],
      false
    )
    if (wakeups.length === 0) return
    this.emit({
      kind: "session_wakeups_sync",
      conversationId: resolvedConvId,
      sessionId: parentSessionId,
      wakeups,
      notify
    })
  }

  async listSubagents(): Promise<ReadonlyArray<EngineSubagentDetail>> {
    return this.hydrateSubagentsForConversation(this.activeConversationId)
  }

  async stopSubagent(
    childSessionId: string
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const cleanId = childSessionId.trim()
    if (!cleanId.startsWith("ses_")) {
      return { ok: false, error: "Invalid subagent session ID." }
    }
    const oc = await this.start().catch(() => null)
    if (!oc) return { ok: false, error: "Engine not started." }
    try {
      await Effect.runPromise(
        oc.experimental.job.cancel({ id: cleanId }).pipe(Effect.ignore)
      )
      await Effect.runPromise(
        oc.sessions
          .interrupt({ sessionID: Session.ID.make(cleanId), resume: false })
          .pipe(Effect.ignore)
      )
      const existing = this.subagents.get(cleanId)
      if (existing) {
        existing.status = "stopped"
        existing.endedAtMs = Date.now()
        existing.currentAction = ""
        existing.waitingPermission = false
        this.emitSubagentActivityIfActive(existing, { kind: "status", status: "stopped" })
        this.emitSubagentUpdateIfActive(existing)
      }
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async sendSubagentMessage(
    childSessionId: string,
    text: string
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const cleanId = childSessionId.trim()
    const cleanText = text.trim()
    if (!cleanId.startsWith("ses_") || cleanText.length === 0) {
      return { ok: false, error: "Subagent session ID and message are required." }
    }
    const oc = await this.start().catch(() => null)
    if (!oc) return { ok: false, error: "Engine not started." }
    try {
      await Effect.runPromise(
        oc.sessions.prompt({
          sessionID: Session.ID.make(cleanId),
          text: cleanText,
          delivery: "steer"
        })
      )
      const existing = this.subagents.get(cleanId)
      if (existing) {
        existing.status = "running"
        existing.endedAtMs = null
        existing.currentAction = "Working…"
        this.emitSubagentActivityIfActive(existing, { kind: "status", status: "running" })
        this.emitSubagentUpdateIfActive(existing)
      }
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  private snapshotBackgroundJob(job: TrackedBackgroundJobState): EngineBackgroundJobSnapshot {
    return {
      id: job.id,
      sessionId: job.sessionId,
      conversationId: job.conversationId,
      kind: job.kind,
      status: job.status,
      title: job.title,
      command: job.command,
      shellId: job.shellId,
      cwd: job.cwd,
      outputPath: job.outputPath,
      pid: job.pid,
      exitCode: job.exitCode,
      signal: job.signal,
      path: job.path,
      model: job.model,
      startedAtMs: job.startedAtMs,
      endedAtMs: job.endedAtMs,
      outputPreview: job.outputPreview
    }
  }

  private detailBackgroundJob(job: TrackedBackgroundJobState): EngineBackgroundJobDetail {
    return {
      ...this.snapshotBackgroundJob(job),
      output: job.output,
      outputBytes: job.outputBytes,
      outputTruncated: job.outputTruncated
    }
  }

  private findBackgroundJobByShellId(shellId: string): TrackedBackgroundJobState | null {
    const direct = this.backgroundJobs.get(shellId)
    if (direct && (direct.shellId === shellId || direct.id === shellId)) return direct
    for (const job of this.backgroundJobs.values()) {
      if (job.shellId === shellId) return job
    }
    return null
  }

  private recordShellInfo(info: Record<string, unknown>): void {
    const id = typeof info["id"] === "string" ? info["id"].trim() : ""
    if (id.length === 0) return
    const timeRec =
      typeof info["time"] === "object" && info["time"] !== null
        ? (info["time"] as Record<string, unknown>)
        : null
    const startedAtMs = extractEpochMs(timeRec?.["started"]) ?? Date.now()
    const endedAtMs = extractEpochMs(timeRec?.["completed"])
    const exitCode = typeof info["exit"] === "number" && Number.isFinite(info["exit"]) ? info["exit"] : null
    const pid = typeof info["pid"] === "number" && Number.isFinite(info["pid"]) ? info["pid"] : null
    const meta: TrackedShellMeta = {
      id,
      status: typeof info["status"] === "string" ? info["status"] : "running",
      command: typeof info["command"] === "string" ? info["command"].trim() : "",
      cwd: typeof info["cwd"] === "string" ? info["cwd"].trim() : "",
      file: typeof info["file"] === "string" ? info["file"].trim() : "",
      pid,
      exitCode,
      signal: typeof info["signal"] === "string" ? info["signal"].trim() : "",
      startedAtMs,
      endedAtMs
    }
    this.shellInfoById.set(id, meta)
    const matched = this.findBackgroundJobByShellId(id)
    if (matched) {
      if (meta.command.length > 0 && matched.command.length === 0) matched.command = meta.command
      if (meta.command.length > 0 && matched.title.length === 0) matched.title = meta.command
      if (meta.cwd.length > 0) matched.cwd = meta.cwd
      if (meta.file.length > 0) matched.outputPath = meta.file
      if (meta.pid !== null) matched.pid = meta.pid
      if (meta.exitCode !== null) matched.exitCode = meta.exitCode
      if (meta.signal.length > 0) matched.signal = meta.signal
      if (meta.endedAtMs !== null && matched.endedAtMs === null) matched.endedAtMs = meta.endedAtMs
      this.emitBackgroundJobUpdate(matched)
    }
  }

  private upsertBackgroundJob(
    id: string,
    patch: {
      readonly sessionId?: string | undefined
      readonly conversationId?: string | undefined
      readonly kind: EngineBackgroundJobKind
      readonly status: EngineBackgroundJobStatus
      readonly title?: string | undefined
      readonly command?: string | undefined
      readonly shellId?: string | undefined
      readonly cwd?: string | undefined
      readonly outputPath?: string | undefined
      readonly pid?: number | null | undefined
      readonly exitCode?: number | null | undefined
      readonly signal?: string | undefined
      readonly path?: string | undefined
      readonly model?: string | undefined
      readonly startedAtMs?: number | undefined
      readonly endedAtMs?: number | null | undefined
      readonly outputPreview?: string | undefined
      readonly output?: string | undefined
      readonly outputBytes?: number | undefined
      readonly outputTruncated?: boolean | undefined
    }
  ): TrackedBackgroundJobState {
    const existing = this.backgroundJobs.get(id)
    const shellMeta =
      patch.shellId && patch.shellId.length > 0
        ? this.shellInfoById.get(patch.shellId)
        : this.shellInfoById.get(id)
    const sessionId = patch.sessionId || existing?.sessionId || ""
    const conversationId =
      patch.conversationId ||
      (sessionId.length > 0 ? this.sessionToConv.get(sessionId) ?? "" : "") ||
      existing?.conversationId ||
      ""
    if (existing) {
      if (sessionId.length > 0) existing.sessionId = sessionId
      if (conversationId.length > 0) existing.conversationId = conversationId
      existing.kind = patch.kind
      existing.status = patch.status
      if (patch.title && patch.title.length > 0) existing.title = patch.title
      if (patch.command && patch.command.length > 0) existing.command = patch.command
      if (patch.shellId && patch.shellId.length > 0) existing.shellId = patch.shellId
      if (patch.cwd && patch.cwd.length > 0) existing.cwd = patch.cwd
      else if (shellMeta?.cwd && existing.cwd.length === 0) existing.cwd = shellMeta.cwd
      if (patch.outputPath && patch.outputPath.length > 0) existing.outputPath = patch.outputPath
      else if (shellMeta?.file && existing.outputPath.length === 0) existing.outputPath = shellMeta.file
      if (patch.pid !== undefined) existing.pid = patch.pid
      else if (shellMeta?.pid !== undefined && shellMeta.pid !== null && existing.pid === null) {
        existing.pid = shellMeta.pid
      }
      if (patch.exitCode !== undefined) existing.exitCode = patch.exitCode
      else if (shellMeta?.exitCode !== undefined && shellMeta.exitCode !== null && existing.exitCode === null) {
        existing.exitCode = shellMeta.exitCode
      }
      if (patch.signal !== undefined && patch.signal.length > 0) existing.signal = patch.signal
      else if (shellMeta?.signal && existing.signal.length === 0) existing.signal = shellMeta.signal
      if (patch.path !== undefined && patch.path.length > 0) existing.path = patch.path
      if (patch.model !== undefined && patch.model.length > 0) existing.model = patch.model
      if (patch.startedAtMs !== undefined && patch.startedAtMs > 0) {
        existing.startedAtMs = existing.startedAtMs > 0 ? Math.min(existing.startedAtMs, patch.startedAtMs) : patch.startedAtMs
      }
      if (patch.endedAtMs !== undefined) existing.endedAtMs = patch.endedAtMs
      if (patch.outputPreview !== undefined) existing.outputPreview = patch.outputPreview
      if (patch.output !== undefined) existing.output = patch.output
      if (patch.outputBytes !== undefined) existing.outputBytes = patch.outputBytes
      if (patch.outputTruncated !== undefined) existing.outputTruncated = patch.outputTruncated
      return existing
    }
    const command = patch.command || shellMeta?.command || ""
    const title =
      patch.title ||
      command ||
      patch.path ||
      (patch.kind === "shell"
        ? "Background shell"
        : patch.kind === "image"
          ? "Image generation"
          : patch.kind === "video"
            ? "Video generation"
            : "Code task")
    const created: TrackedBackgroundJobState = {
      id,
      sessionId,
      conversationId,
      kind: patch.kind,
      status: patch.status,
      title,
      command,
      shellId: patch.shellId || (patch.kind === "shell" && id.startsWith("sh_") ? id : ""),
      cwd: patch.cwd || shellMeta?.cwd || (sessionId ? this.sessionCwd.get(sessionId) ?? this.cwd : this.cwd),
      outputPath: patch.outputPath || shellMeta?.file || "",
      pid: patch.pid ?? shellMeta?.pid ?? null,
      exitCode: patch.exitCode ?? shellMeta?.exitCode ?? null,
      signal: patch.signal || shellMeta?.signal || "",
      path: patch.path || "",
      model: patch.model || "",
      startedAtMs: patch.startedAtMs ?? shellMeta?.startedAtMs ?? Date.now(),
      endedAtMs: patch.endedAtMs ?? shellMeta?.endedAtMs ?? null,
      outputPreview: patch.outputPreview ?? "",
      output: patch.output ?? "",
      outputBytes: patch.outputBytes ?? 0,
      outputTruncated: patch.outputTruncated ?? false
    }
    this.backgroundJobs.set(id, created)
    return created
  }

  private upsertBackgroundJobFromInfo(
    info: Record<string, unknown>,
    kind: EngineBackgroundJobKind
  ): TrackedBackgroundJobState | null {
    const id = typeof info["id"] === "string" ? info["id"].trim() : ""
    const sessionId = typeof info["sessionID"] === "string" ? info["sessionID"].trim() : ""
    if (id.length === 0) return null
    const knownParent =
      this.backgroundJobs.has(id) ||
      (sessionId.length > 0 &&
        (this.managedSessions.has(sessionId) ||
          this.belongsToActiveSession(sessionId) ||
          this.subagents.has(sessionId)))
    const status = mapJobStatusToSubagentStatus(info["status"])
    if (!knownParent && status !== "running") return null

    const timeRec =
      typeof info["time"] === "object" && info["time"] !== null
        ? (info["time"] as Record<string, unknown>)
        : null
    const startedAtMs = extractEpochMs(timeRec?.["started"]) ?? Date.now()
    const endedAtMs = extractEpochMs(timeRec?.["completed"])
    const rawTitle = typeof info["title"] === "string" ? info["title"].trim() : ""
    const rawCommand = typeof info["command"] === "string" ? info["command"].trim() : ""
    const shellId =
      kind === "shell"
        ? (typeof info["shellID"] === "string" && info["shellID"].trim().length > 0
            ? info["shellID"].trim()
            : id.startsWith("sh_")
              ? id
              : "")
        : ""
    const assetPath = typeof info["path"] === "string" ? info["path"].trim() : ""
    const model = typeof info["model"] === "string" ? info["model"].trim() : ""
    const subParent = sessionId.length > 0 ? this.subagents.get(sessionId) : undefined
    const effectiveSessionId = subParent?.parentSessionId || sessionId
    const convId =
      (effectiveSessionId.length > 0 ? this.sessionToConv.get(effectiveSessionId) ?? "" : "") ||
      (this.belongsToActiveSession(effectiveSessionId) ? this.activeConversationId : "")

    return this.upsertBackgroundJob(id, {
      sessionId: effectiveSessionId,
      conversationId: convId,
      kind,
      status,
      title: rawTitle || rawCommand || assetPath || undefined,
      command: rawCommand || undefined,
      shellId: shellId || undefined,
      path: assetPath || undefined,
      model: model || undefined,
      startedAtMs,
      endedAtMs
    })
  }

  private syncBackgroundShellTerminalMirror(job: TrackedBackgroundJobState): void {
    if (job.kind !== "shell") return
    const targetSessionId = job.sessionId || (this.activeSessionId ?? "")
    const targetShellId = job.shellId || job.id
    if (!targetSessionId || !targetShellId) return
    let scrollback = job.output
    if (!scrollback && job.outputPath.length > 0) {
      scrollback = readBoundedTailFromFile(job.outputPath, 32_000)?.output ?? ""
    }
    try {
      writeTerminalMirror({
        sessionId: targetSessionId,
        shellId: targetShellId,
        pid: job.pid,
        cwd: job.cwd || this.cwd,
        active: job.status === "running",
        lastCommand: job.command || job.title,
        lastExitCode: job.exitCode,
        startedAt: job.startedAtMs,
        scrollback,
        sessionsRoot: resolveOpenAgentsSessionsRoot(this.effectiveSessionsDir)
      })
    } catch {
      // Terminal mirror I/O must never disrupt background job tracking.
    }
  }

  private emitBackgroundJobUpdate(job: TrackedBackgroundJobState): void {
    this.syncBackgroundShellTerminalMirror(job)
    this.emit({ kind: "job_update", job: this.snapshotBackgroundJob(job) })
  }

  private async fetchShellMetaAndTail(
    oc: OpenCode.Interface,
    job: TrackedBackgroundJobState
  ): Promise<void> {
    if (job.kind !== "shell" || !job.shellId.startsWith("sh_")) return
    const sid = Shell.ID.make(job.shellId)
    const dir = (job.cwd || this.sessionCwd.get(job.sessionId) || this.cwd).trim()
    const loc = dir.length > 0 ? { directory: dir } : undefined

    const shellRes = await Effect.runPromise(
      oc.shell
        .get({ id: sid, ...(loc ? { location: loc } : {}) })
        .pipe(
          Effect.catch(() =>
            loc
              ? oc.shell.get({ id: sid }).pipe(Effect.catch(() => Effect.succeed(null)))
              : Effect.succeed(null)
          )
        )
    )
    if (shellRes && shellRes.data) {
      const s = shellRes.data
      if (s.command && job.command.length === 0) job.command = s.command
      if (s.command && job.title.length === 0) job.title = s.command
      if (s.cwd) job.cwd = s.cwd
      if (s.file) job.outputPath = s.file
      if (typeof s.pid === "number") job.pid = s.pid
      if (typeof s.exit === "number") job.exitCode = s.exit
      if (typeof s.signal === "string") job.signal = s.signal
      if (typeof s.time?.completed === "number" && job.endedAtMs === null) {
        job.endedAtMs = s.time.completed
      }
      if (s.status !== "running" && job.status === "running") {
        job.status = mapShellStatusToBackgroundJobStatus(s.status, job.exitCode)
      }
    }

    const firstOut = await Effect.runPromise(
      oc.shell
        .output({ id: sid, cursor: 0, limit: MAX_JOB_OUTPUT_BYTES, ...(loc ? { location: loc } : {}) })
        .pipe(
          Effect.catch(() =>
            loc
              ? oc.shell
                  .output({ id: sid, cursor: 0, limit: MAX_JOB_OUTPUT_BYTES })
                  .pipe(Effect.catch(() => Effect.succeed(null)))
              : Effect.succeed(null)
          )
        )
    )

    if (firstOut && firstOut.data) {
      let outData = firstOut.data
      if (outData.size > MAX_JOB_OUTPUT_BYTES) {
        const tailCursor = Math.max(0, outData.size - MAX_JOB_OUTPUT_BYTES)
        const tailOut = await Effect.runPromise(
          oc.shell
            .output({
              id: sid,
              cursor: tailCursor,
              limit: MAX_JOB_OUTPUT_BYTES,
              ...(loc ? { location: loc } : {})
            })
            .pipe(Effect.catch(() => Effect.succeed(null)))
        )
        if (tailOut && tailOut.data) {
          outData = tailOut.data
        }
      }
      const cleanOutput = stripAnsiEscapes(outData.output)
      job.output = cleanOutput
      job.outputBytes = outData.size
      job.outputTruncated = outData.size > MAX_JOB_OUTPUT_BYTES || outData.truncated
      const preview = extractJobTailPreviewLine(cleanOutput)
      if (preview.length > 0) job.outputPreview = preview
      this.syncBackgroundShellTerminalMirror(job)
      return
    }

    // Fallback to OpenCode's persisted shell output file on disk (survives app restarts).
    if (job.outputPath.length > 0) {
      const fromFile = readBoundedTailFromFile(job.outputPath, MAX_JOB_OUTPUT_BYTES)
      if (fromFile !== null) {
        job.output = fromFile.output
        job.outputBytes = fromFile.bytes
        job.outputTruncated = fromFile.truncated
        const preview = extractJobTailPreviewLine(fromFile.output)
        if (preview.length > 0) job.outputPreview = preview
      }
    }
    this.syncBackgroundShellTerminalMirror(job)
  }

  private async refreshShellJobMetadataAndTail(jobId: string): Promise<void> {
    const job = this.backgroundJobs.get(jobId)
    const oc = this.opencode
    if (!job || !oc) return
    const prevPreview = job.outputPreview
    const prevPid = job.pid
    const prevExit = job.exitCode
    const prevStatus = job.status
    await this.fetchShellMetaAndTail(oc, job)
    if (
      job.outputPreview !== prevPreview ||
      job.pid !== prevPid ||
      job.exitCode !== prevExit ||
      job.status !== prevStatus
    ) {
      this.emitBackgroundJobUpdate(job)
    }
  }

  async hydrateJobsForConversation(
    conversationId?: string
  ): Promise<ReadonlyArray<EngineBackgroundJobSnapshot>> {
    const oc = await this.start().catch(() => null)
    if (!oc) {
      const cached = [...this.backgroundJobs.values()].map((j) => this.snapshotBackgroundJob(j))
      this.emit({ kind: "jobs_sync", parentSessionId: "", jobs: cached })
      return cached
    }
    const parentSid = await this.resolveParentSessionId(oc, conversationId)
    const sessionDir = (parentSid ? this.sessionCwd.get(parentSid) : undefined) || this.cwd

    const [sessionJobs, runningJobs, listedShells] = await Promise.all([
      parentSid
        ? Effect.runPromise(
            oc.experimental.job
              .list({ sessionID: parentSid, descendants: true })
              .pipe(Effect.catch(() => Effect.succeed([])))
          )
        : Promise.resolve([]),
      Effect.runPromise(
        oc.experimental.job
          .list({ status: "running" })
          .pipe(Effect.catch(() => Effect.succeed([])))
      ),
      Effect.runPromise(
        oc.shell
          .list(sessionDir ? { location: { directory: sessionDir } } : undefined)
          .pipe(Effect.catch(() => Effect.succeed(null)))
      )
    ])

    if (listedShells && Array.isArray(listedShells.data)) {
      for (const sh of listedShells.data) {
        this.recordShellInfo(sh as unknown as Record<string, unknown>)
      }
    }

    const includedIds = new Set<string>()
    const ingestList = (rawList: ReadonlyArray<unknown>): void => {
      for (const raw of rawList) {
        const info = raw as unknown as Record<string, unknown>
        const kind = mapBackgroundJobKind(info["kind"])
        if (kind === null) continue
        const tracked = this.upsertBackgroundJobFromInfo(info, kind)
        if (tracked) includedIds.add(tracked.id)
      }
    }
    ingestList(Array.isArray(sessionJobs) ? sessionJobs : [])
    ingestList(Array.isArray(runningJobs) ? runningJobs : [])

    // Also include any in-memory tracked jobs for this session or still running.
    for (const job of this.backgroundJobs.values()) {
      if (job.status === "running" || (parentSid && job.sessionId === parentSid)) {
        includedIds.add(job.id)
      }
    }

    const jobs: Array<TrackedBackgroundJobState> = []
    for (const id of includedIds) {
      const job = this.backgroundJobs.get(id)
      if (!job) continue
      if (job.kind === "shell" && (job.status === "running" || job.outputPreview.length === 0)) {
        await this.fetchShellMetaAndTail(oc, job).catch(() => undefined)
      }
      jobs.push(job)
    }

    jobs.sort((a, b) => {
      if (a.status === "running" && b.status !== "running") return -1
      if (a.status !== "running" && b.status === "running") return 1
      return b.startedAtMs - a.startedAtMs
    })

    const snapshots = jobs.map((j) => this.snapshotBackgroundJob(j))
    this.emit({
      kind: "jobs_sync",
      parentSessionId: parentSid ?? "",
      jobs: snapshots
    })
    return snapshots
  }

  async listJobs(): Promise<ReadonlyArray<EngineBackgroundJobSnapshot>> {
    return this.hydrateJobsForConversation(this.activeConversationId)
  }

  async getJobDetail(jobId: string): Promise<EngineBackgroundJobDetail | null> {
    const cleanId = jobId.trim()
    if (cleanId.length === 0) return null
    const oc = await this.start().catch(() => null)
    let job = this.backgroundJobs.get(cleanId) ?? null
    if (!job && oc) {
      const allJobs = await Effect.runPromise(
        oc.experimental.job.list().pipe(Effect.catch(() => Effect.succeed([])))
      )
      for (const raw of Array.isArray(allJobs) ? allJobs : []) {
        const info = raw as unknown as Record<string, unknown>
        if (info["id"] !== cleanId) continue
        const kind = mapBackgroundJobKind(info["kind"])
        if (kind !== null) {
          job = this.upsertBackgroundJobFromInfo(info, kind)
        }
      }
    }
    if (!job) return null
    if (oc) {
      await this.fetchShellMetaAndTail(oc, job).catch(() => undefined)
    } else if (job.kind === "shell" && job.outputPath.length > 0) {
      const fromFile = readBoundedTailFromFile(job.outputPath, MAX_JOB_OUTPUT_BYTES)
      if (fromFile !== null) {
        job.output = fromFile.output
        job.outputBytes = fromFile.bytes
        job.outputTruncated = fromFile.truncated
        const preview = extractJobTailPreviewLine(fromFile.output)
        if (preview.length > 0) job.outputPreview = preview
      }
    }
    return this.detailBackgroundJob(job)
  }

  async stopJob(jobId: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const cleanId = jobId.trim()
    if (cleanId.length === 0) {
      return { ok: false, error: "Background job ID is required." }
    }
    const oc = await this.start().catch(() => null)
    if (!oc) return { ok: false, error: "Engine not started." }
    try {
      await Effect.runPromise(
        oc.experimental.job.cancel({ id: cleanId }).pipe(Effect.ignore)
      )
      const existing = this.backgroundJobs.get(cleanId)
      if (existing) {
        existing.status = "stopped"
        existing.endedAtMs = Date.now()
        await this.fetchShellMetaAndTail(oc, existing).catch(() => undefined)
        this.emitBackgroundJobUpdate(existing)
      }
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  getClient(): OpenCode.Interface | null {
    return this.opencode
  }

  getActiveLspServiceCount(): number {
    return this.lspWorkspaceManager.getActiveServiceCount()
  }

  getActiveLspProcessCount(): number {
    return this.lspWorkspaceManager.getActiveProcessCount()
  }

  closeEffect(): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      self.closed = true
      self.finishActiveTurn()
      self.lspWorkspaceManager.dispose()
      self.opencode = null
      self.bootPromise = null
      const scope = self.hostScope
      self.hostScope = null
      if (scope) {
        yield* Scope.close(scope, Exit.void).pipe(Effect.ignore)
      }
    })
  }

  async close(): Promise<void> {
    await Effect.runPromise(this.closeEffect())
  }
}
