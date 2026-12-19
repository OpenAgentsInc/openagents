/**
 * Layer 2 — Canonical Harbor ATIF v2.0 (`ATIF-v2.0`) trajectory exporter,
 * stream converter, lossless v1->v2 upgrader, and `/resume` importer for Psionic Code.
 *
 * Built on `@openagentsinc/shared/atif-v2.ts` and `@openagentsinc/shared/atif-traces.ts`:
 * - Exports valid `ATIF-v2.0` consolidated JSONL trajectories (`.atif.jsonl`, default),
 *   crash-safe `ATIF-v2.0` event streams (`.atif-e.jsonl`, `--events`), Markdown (`.md`),
 *   or explicit legacy v1 downgrade (`--atif-v1`).
 * - Redacts secrets deterministically via `redactAtifContent` by default, records
 *   `Trajectory.modified_fields`, truncates >16 KiB inline tool outputs with `urn:sha256:`
 *   `BlobReference` digests via `buildConsolidatedTrajectoriesDocument`, and runs
 *   fail-closed `parseAndValidateAtif` validation before writing a single byte.
 * - Emits delegated child runs as flat sibling `TrajectoryRecord`s linked via
 *   `parent_trajectory_id`, `parent_reason: "subagent"`, `parent_step_id`,
 *   `parent_action_id`, `ancestor_trajectory_ids`, and `Action.canonical.subagent`.
 * - Stamps typed `Action.canonical` (28 Harbor canonical action variants) and
 *   `Action.executor` (`"client" | "environment" | "provider" | "external"`) on every tool call.
 * - Embeds System One (`decision_receipts`, `policy_manifest_digest`, `policy_manifest`,
 *   `component_spans`) under `extensions["com.openagents.systemone"]` and Psionic Code
 *   metadata (`goal`, `persistent`, `execution_mode`) under `extensions["com.openagents.psionic-code"]`.
 */
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  deriveDurableSpanId,
  deriveDurableTraceId,
  redactToolDefinitionsForTelemetry
} from "@openagentsinc/agent/psionic-engine/DurableTelemetry.ts"
import {
  computeSecurityAuditEventDigest,
  HOST_SANDBOX_AUDITED_OFF_EVENT,
  type EngineSecurityAuditEvent,
  type HostSandboxPolicy,
  type SandboxNetworkPolicy
} from "@openagentsinc/agent/psionic-engine/PermissionService.ts"
import {
  parseAndValidateAtif,
  redactAtifContent,
  type ParsedAtifTrace
} from "@openagentsinc/shared/atif-traces.ts"
import {
  ATIF_EXT_HARBOR_V1,
  ATIF_EXT_OPENAGENTS_TRACE,
  ATIF_EXT_PSIONIC_CODE,
  ATIF_EXT_SYSTEMONE,
  ATIF_V2_SCHEMA_VERSION,
  buildConsolidatedTrajectoriesDocument,
  detectAtifFormat,
  downgradeV2RecordsToV1Document,
  inferActionExecutor,
  inferCanonicalAction,
  serializeAtifRecordsToJsonl,
  upgradeAnyAtifToV2Jsonl,
  type AtifAction,
  type AtifContentPart,
  type AtifDocumentMeta,
  type AtifEnvironmentDefinition,
  type AtifEventRecord,
  type AtifExtensionRecord,
  type AtifExtensions,
  type AtifFieldModification,
  type AtifMetaRecord,
  type AtifOutputContentPart,
  type AtifRecord,
  type AtifSession,
  type AtifSessionRecord,
  type AtifStep,
  type AtifStepRecord,
  type AtifTrajectory,
  type AtifTrajectoryPatch,
  type AtifTrajectoryRecord
} from "@openagentsinc/shared/atif-v2.ts"
import { makeSessionId, makeToolCallId } from "../contracts/ids.ts"
import type { ComponentTraceSpan, PolicyManifest } from "../systemone/manifest.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import type { DecisionAuditReceipt } from "./decisionGate.ts"
import type { ThreadGoal } from "./goalMode.ts"
import type { ChatMessage, ExecutionMode, ReasoningEffortProfile } from "./provider.ts"
import type { SubagentRecord } from "./subagent.ts"
import {
  exportConversationMarkdown,
  type LoadedSession,
  type RestoredSessionTurn,
  type RestoredToolCall
} from "./transcript.ts"

export const ATIF_SCHEMA_VERSION = ATIF_V2_SCHEMA_VERSION
export const ATIF_AGENT_NAME = "psionic-code" as const
export const ATIF_SUBAGENT_NAME = "psionic-code-subagent" as const
export const ATIF_RAW_ARGS_KEY = "__atif_raw_args__" as const
export const ATIF_SEMANTIC_EDGES_SCHEMA = "semantic-edges-v1" as const
export const ATIF_EXT_OPENAGENTS_SECURITY = "com.openagents.security" as const
export const ATIF_SECURITY_EVENTS_SCHEMA = "security-events-v1" as const

export interface AtifSecurityEvent {
  readonly event: EngineSecurityAuditEvent["event"]
  readonly recorded_at: string
  readonly session_id: string
  readonly actor: EngineSecurityAuditEvent["actor"]
  readonly reason: string
  readonly host_sandbox_policy?: HostSandboxPolicy | undefined
  readonly sandbox_network_policy?: SandboxNetworkPolicy | undefined
  readonly binary_name?: EngineSecurityAuditEvent["binaryName"] | undefined
  readonly binary_realpath?: string | undefined
  readonly binary_sha256?: string | undefined
  readonly prev_digest?: `urn:sha256:${string}` | undefined
  readonly digest: `urn:sha256:${string}`
}

export const ATIF_SEMANTIC_EDGE_KINDS = [
  "continuation",
  "compaction",
  "subagent_call",
  "subagent_return",
  "subagent_cancel",
  "retry_of",
  "compaction_of",
  "handoff_from",
  "subagent_spawn"
] as const

export type AtifSemanticEdgeKind = (typeof ATIF_SEMANTIC_EDGE_KINDS)[number]

const ATIF_SEMANTIC_EDGE_KIND_SET: ReadonlySet<string> = new Set(ATIF_SEMANTIC_EDGE_KINDS)

export interface AtifSemanticEdge {
  readonly kind: AtifSemanticEdgeKind
  readonly fromTrajectoryId?: string | undefined
  readonly fromStepId?: number | undefined
  readonly fromActionId?: string | undefined
  readonly toTrajectoryId?: string | undefined
  readonly toStepId?: number | undefined
  readonly toActionId?: string | undefined
  readonly reason?: string | undefined
}

export interface AtifStepSemanticMetadata {
  readonly parentStepId?: number | undefined
  readonly semanticEdge?: AtifSemanticEdgeKind | undefined
  readonly targetTrajectoryId?: string | undefined
  readonly targetStepId?: number | undefined
  readonly reason?: string | undefined
}

export interface AtifActionWithRawArgs extends AtifAction {
  readonly raw_arguments?: string | undefined
  readonly rawArgumentsJson?: string | undefined
}

export interface ImportedAtifSession extends LoadedSession {
  readonly rawArgumentsByActionId: Readonly<Record<string, string>>
  readonly semanticEdges: ReadonlyArray<AtifSemanticEdge>
  readonly stepSemanticMetadata: Readonly<Record<number, AtifStepSemanticMetadata>>
}

export type ExportFormat = "atif" | "jsonl" | "events" | "atif-v1" | "markdown"

export interface ParsedExportArgs {
  readonly format?: ExportFormat | undefined
  readonly outputPath?: string | undefined
  readonly redact: boolean
  readonly allSubagents: boolean
  readonly force: boolean
  readonly error?: string | undefined
}

export interface AtifV2DocumentBundle {
  readonly schema_version: typeof ATIF_SCHEMA_VERSION
  readonly session_id: string
  readonly trajectory_id: string
  readonly meta: AtifDocumentMeta
  readonly session?: AtifSession | undefined
  readonly trajectory: AtifTrajectory
  readonly trajectories: ReadonlyArray<AtifTrajectoryRecord>
  readonly steps: ReadonlyArray<AtifStep>
  readonly all_steps: ReadonlyArray<AtifStepRecord>
  readonly records: ReadonlyArray<AtifRecord>
  readonly canonical_jsonl: string
  readonly raw_arguments_by_action_id: Readonly<Record<string, string>>
  readonly semantic_edges: ReadonlyArray<AtifSemanticEdge>
  readonly security_events: ReadonlyArray<AtifSecurityEvent>
}

export type AtifDocument = AtifV2DocumentBundle

export interface BuildAtifDocumentOptions {
  readonly sessionId: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly executionMode?: ExecutionMode | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly totalInputTokens?: number | undefined
  readonly totalOutputTokens?: number | undefined
  readonly startedAt?: string | undefined
  readonly exportedAt?: Date | undefined
  readonly state?: "ended" | "interrupted" | undefined
  readonly subagents?: ReadonlyArray<SubagentRecord> | undefined
  readonly goal?: ThreadGoal | undefined
  readonly persistentMode?: boolean | undefined
  readonly decisionReceipts?: ReadonlyArray<DecisionAuditReceipt> | undefined
  readonly policyManifest?: PolicyManifest | undefined
  readonly componentSpans?: ReadonlyArray<ComponentTraceSpan> | undefined
  readonly replayLabels?: Readonly<Record<string, boolean>> | undefined
  readonly gitBranch?: string | undefined
  readonly redact?: boolean | undefined
  readonly redactSecrets?: boolean | undefined
  readonly semanticEdges?: ReadonlyArray<AtifSemanticEdge> | undefined
  readonly stepSemanticMetadata?: Readonly<Record<number, AtifStepSemanticMetadata>> | undefined
  readonly hostSandboxPolicy?: HostSandboxPolicy | undefined
  readonly hostSandboxOffReason?: string | undefined
  readonly sandboxNetworkPolicy?: SandboxNetworkPolicy | undefined
  readonly securityEvents?: ReadonlyArray<EngineSecurityAuditEvent | AtifSecurityEvent> | undefined
  /** Optional active tool descriptors exported into `com.openagents.trace` with auth/secret fields scrubbed (`#14926`). */
  readonly toolDefinitions?: ReadonlyArray<unknown> | undefined
}

export interface ExportSessionOptions extends BuildAtifDocumentOptions {
  readonly format?: ExportFormat | undefined
  readonly outputPath?: string | undefined
  readonly homeDir?: string | undefined
  readonly force?: boolean | undefined
  readonly allowEmpty?: boolean | undefined
}

export interface ExportedSessionResult {
  readonly filePath: string
  readonly format: ExportFormat
  readonly bytes: number
  readonly stepCount: number
  readonly subagentCount: number
  readonly redacted: boolean
  readonly schemaVersion?: string | undefined
  readonly artifactSha256?: string | undefined
  readonly stepsDigest?: string | undefined
}

export interface UpgradeAtifResult {
  readonly scanned: number
  readonly upgraded: number
  readonly alreadyV2: number
  readonly outputPaths: ReadonlyArray<string>
}

const UnknownJsonSchema = Schema.fromJsonString(Schema.Unknown)
const decodeJsonUnknown = Schema.decodeUnknownOption(UnknownJsonSchema)

const READ_TOOLS = new Set(["read", "read_file", "list", "list_dir", "env_info"])
const SEARCH_TOOLS = new Set(["glob", "glob_files", "grep", "grep_search", "webfetch", "web_fetch"])

function formatUtcStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0")
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
}

function sanitizeIdFragment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, "").slice(-16)
  return cleaned.length > 0 ? cleaned : "session"
}

export function resolveExportsDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "exports")
}

export function detectGitBranch(cwd: string): string | undefined {
  try {
    let dir = path.resolve(cwd)
    for (let depth = 0; depth < 8; depth += 1) {
      const gitPath = path.join(dir, ".git")
      if (fs.existsSync(gitPath)) {
        const stat = fs.statSync(gitPath)
        let headFile: string | undefined
        if (stat.isDirectory()) {
          headFile = path.join(gitPath, "HEAD")
        } else if (stat.isFile()) {
          const pointer = fs.readFileSync(gitPath, "utf8").trim()
          const match = /^gitdir:\s*(.+)$/.exec(pointer)
          if (match?.[1]) {
            const resolved = path.resolve(dir, match[1].trim())
            headFile = path.join(resolved, "HEAD")
          }
        }
        if (headFile && fs.existsSync(headFile)) {
          const head = fs.readFileSync(headFile, "utf8").trim()
          const refPrefix = "ref: refs/heads/"
          if (head.startsWith(refPrefix)) {
            const branch = head.slice(refPrefix.length).trim()
            return branch.length > 0 ? branch : undefined
          }
          if (/^[0-9a-f]{7,40}$/i.test(head)) {
            return head.slice(0, 10)
          }
        }
        return undefined
      }
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  } catch {
    // Ignore git detection failures
  }
  return undefined
}

function parseFormatToken(token: string): ExportFormat | undefined {
  const lower = token.trim().toLowerCase()
  if (lower === "atif" || lower === "atif-v2" || lower === "v2") return "atif"
  if (lower === "jsonl" || lower === "atif-jsonl" || lower === "log") return "jsonl"
  if (lower === "events" || lower === "atif-e" || lower === "stream") return "events"
  if (lower === "atif-v1" || lower === "v1" || lower === "json" || lower === "atif-json") {
    return "atif-v1"
  }
  if (lower === "md" || lower === "markdown") return "markdown"
  return undefined
}

export function inferExportFormatFromPath(outputPath: string | undefined): ExportFormat {
  if (!outputPath) return "atif"
  const lower = outputPath.trim().toLowerCase()
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown"
  if (lower.endsWith(".atif-e.jsonl")) return "events"
  if (lower.endsWith(".atif.jsonl") || lower.endsWith(".jsonl")) return "jsonl"
  return "atif"
}

function tokenizeArgs(raw: string): Array<string> {
  const tokens: Array<string> = []
  let current = ""
  let quote: '"' | "'" | null = null
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (quote !== null) {
      if (ch === quote) {
        quote = null
      } else if (ch === "\\" && quote === '"' && i + 1 < raw.length) {
        i += 1
        current += raw[i]!
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

export function parseExportArgs(rawArgs: string): ParsedExportArgs {
  const tokens = tokenizeArgs(rawArgs.trim())
  let format: ExportFormat | undefined
  let outputPath: string | undefined
  let redact = true
  let allSubagents = false
  let force = false

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    if (token === "--atif" || token === "--atif-v2") {
      format = "atif"
      continue
    }
    if (token === "--jsonl" || token === "--atif-jsonl") {
      format = "jsonl"
      continue
    }
    if (token === "--events" || token === "--atif-e") {
      format = "events"
      continue
    }
    if (token === "--atif-v1" || token === "--json") {
      format = "atif-v1"
      continue
    }
    if (token === "--md" || token === "--markdown") {
      format = "markdown"
      continue
    }
    if (token === "--no-redact" || token === "--raw") {
      redact = false
      continue
    }
    if (token === "--redact") {
      redact = true
      continue
    }
    if (token === "--all") {
      allSubagents = true
      continue
    }
    if (token === "--force" || token === "-y") {
      force = true
      continue
    }
    if (token === "--format" || token === "-f") {
      const next = tokens[i + 1]
      if (!next) {
        return {
          redact,
          allSubagents,
          force,
          error: "Missing value for --format. Expected: atif, jsonl, events, atif-v1, or md."
        }
      }
      const parsedFmt = parseFormatToken(next)
      if (!parsedFmt) {
        return {
          redact,
          allSubagents,
          force,
          error: `Unknown export format "${next}". Expected: atif, jsonl, events, atif-v1, or md.`
        }
      }
      format = parsedFmt
      i += 1
      continue
    }
    if (token === "--output" || token === "-o") {
      const next = tokens[i + 1]
      if (!next) {
        return {
          redact,
          allSubagents,
          force,
          error: `Missing file path for ${token}.`
        }
      }
      outputPath = next
      i += 1
      continue
    }
    if (token.startsWith("-")) {
      return {
        redact,
        allSubagents,
        force,
        error: `Unknown /export flag "${token}". Usage: /export [path] [--atif|--jsonl|--events|--md] [--no-redact] [--all] [--force]`
      }
    }
    if (!outputPath) {
      outputPath = token
    } else {
      return {
        redact,
        allSubagents,
        force,
        error: `Unexpected extra argument "${token}". Usage: /export [path] [--atif|--jsonl|--events|--md] [--no-redact] [--all] [--force]`
      }
    }
  }

  return { format, outputPath, redact, allSubagents, force }
}

function resolveShouldRedactSecrets(options: {
  readonly redact?: boolean | undefined
  readonly redactSecrets?: boolean | undefined
}): boolean {
  if (options.redactSecrets !== undefined) {
    return options.redactSecrets !== false
  }
  return options.redact !== false
}

function parseToolArgumentsObject(rawArgs: string): {
  readonly parsedArgs: Record<string, unknown>
  readonly embeddedRawArgs?: string | undefined
} {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) return { parsedArgs: {} }
  const decoded = decodeJsonUnknown(trimmed)
  if (Option.isSome(decoded)) {
    const val = decoded.value
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>
      if (typeof rec[ATIF_RAW_ARGS_KEY] === "string") {
        const { [ATIF_RAW_ARGS_KEY]: embedded, ...rest } = rec
        return { parsedArgs: rest, embeddedRawArgs: embedded }
      }
      return { parsedArgs: rec }
    }
    return { parsedArgs: { value: val } }
  }
  return { parsedArgs: { raw: rawArgs } }
}

function isSemanticEdgeKind(val: unknown): val is AtifSemanticEdgeKind {
  return typeof val === "string" && ATIF_SEMANTIC_EDGE_KIND_SET.has(val)
}

function parseSemanticEdgeObject(raw: unknown): AtifSemanticEdge | undefined {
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

function dedupeSemanticEdges(edges: ReadonlyArray<AtifSemanticEdge>): ReadonlyArray<AtifSemanticEdge> {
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

function scrubSemanticEdge(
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

function isCompactionSummaryContent(content: string): boolean {
  const trimmed = content.trimStart()
  return (
    trimmed.startsWith("Compacted session summary:") ||
    trimmed.startsWith("Compacted mid-turn context:") ||
    trimmed.startsWith("<compaction_summary>") ||
    trimmed.startsWith("[Compacted conversation summary]")
  )
}

function isGoalOrPersistentContinuationContent(content: string): boolean {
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

function toEngineSecurityEventInput(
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

function isToolErrorContent(content: string): boolean {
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

function redactValueDeepCounting(value: unknown, counter: { count: number }): unknown {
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

function matchSubagentForToolCall(
  args: Record<string, unknown>,
  content: string,
  subagents: ReadonlyArray<SubagentRecord>,
  matchedIds: Set<string>
): SubagentRecord | undefined {
  for (const record of subagents) {
    if (content.includes(record.id)) {
      matchedIds.add(record.id)
      return record
    }
  }
  const desc = typeof args["description"] === "string" ? args["description"].trim() : ""
  const prompt = typeof args["prompt"] === "string" ? args["prompt"].trim() : ""
  for (const record of subagents) {
    if (matchedIds.has(record.id)) continue
    if (desc.length > 0 && record.description === desc) {
      matchedIds.add(record.id)
      return record
    }
    if (prompt.length > 0 && record.prompt === prompt) {
      matchedIds.add(record.id)
      return record
    }
  }
  return undefined
}

function buildHostEnvironment(
  cwd: string,
  gitBranch?: string,
  sandboxPolicy?: {
    readonly hostSandboxPolicy?: HostSandboxPolicy | undefined
    readonly sandboxNetworkPolicy?: SandboxNetworkPolicy | undefined
  }
): AtifEnvironmentDefinition {
  const hasSandboxPolicy =
    sandboxPolicy?.hostSandboxPolicy !== undefined ||
    sandboxPolicy?.sandboxNetworkPolicy !== undefined
  const effectiveHostPolicy = sandboxPolicy?.hostSandboxPolicy ?? "enforced"
  return {
    name: "host",
    os: process.platform,
    arch: process.arch,
    cwd,
    ...(hasSandboxPolicy
      ? {
          sandbox: {
            type: effectiveHostPolicy === "audited_off" ? "audited_off" : "host_shell",
            filesystem_restricted: effectiveHostPolicy !== "audited_off",
            network_restricted: sandboxPolicy?.sandboxNetworkPolicy === "isolated",
            extensions: {
              [ATIF_EXT_PSIONIC_CODE]: {
                host_sandbox_policy: effectiveHostPolicy,
                ...(sandboxPolicy?.sandboxNetworkPolicy
                  ? { sandbox_network_policy: sandboxPolicy.sandboxNetworkPolicy }
                  : {})
              }
            }
          }
        }
      : {}),
    ...(gitBranch
      ? {
          vcs: {
            system: "git",
            branch: gitBranch
          }
        }
      : {})
  }
}

function buildContentParts(
  text: string,
  reasoning?: string | undefined,
  actionIds?: ReadonlyArray<string> | undefined
): ReadonlyArray<AtifContentPart> {
  const parts: Array<AtifContentPart> = []
  if (reasoning && reasoning.trim().length > 0) {
    parts.push({ type: "reasoning", reasoning: { text: reasoning } })
  }
  if (text.length > 0) {
    parts.push({ type: "text", text })
  }
  if (actionIds && actionIds.length > 0) {
    for (const actionId of actionIds) {
      parts.push({ type: "action", action_id: actionId })
    }
  }
  return parts
}

function buildModifiedFieldsForRedactions(
  redactionCount: number
): Record<string, AtifFieldModification> | undefined {
  if (redactionCount <= 0) return undefined
  return {
    trajectory: {
      redactions: [
        {
          strategy: "masked",
          reason: "secret",
          code: "openagents.secret_scrubber",
          count: redactionCount
        }
      ]
    }
  }
}

function buildBundleFromConsolidatedRecords(params: {
  readonly sessionId: string
  readonly rootTrajectoryId: string
  readonly records: ReadonlyArray<AtifRecord>
}): AtifV2DocumentBundle {
  const metaRec = params.records.find((r): r is AtifMetaRecord => r.type === "meta")
  const sessionRec = params.records.find((r): r is AtifSessionRecord => r.type === "session")
  const trajectories = params.records.filter(
    (r): r is AtifTrajectoryRecord => r.type === "trajectory"
  )
  const allSteps = params.records.filter((r): r is AtifStepRecord => r.type === "step")
  const rootTrajRec =
    trajectories.find((t) => t.trajectory_id === params.rootTrajectoryId) ??
    trajectories.find((t) => !t.trajectory.parent_trajectory_id) ??
    trajectories[0]

  const rootSteps = allSteps
    .filter((s) => s.trajectory_id === (rootTrajRec?.trajectory_id ?? params.rootTrajectoryId))
    .map((s) => s.step)

  const canonicalJsonl = serializeAtifRecordsToJsonl(params.records)
  return {
    schema_version: ATIF_SCHEMA_VERSION,
    session_id: params.sessionId,
    trajectory_id: rootTrajRec?.trajectory_id ?? params.rootTrajectoryId,
    meta: metaRec?.meta ?? {
      schema_version: ATIF_SCHEMA_VERSION,
      document_type: "trajectories"
    },
    ...(sessionRec ? { session: sessionRec.session } : {}),
    trajectory: rootTrajRec?.trajectory ?? { status: "completed" },
    trajectories,
    steps: rootSteps,
    all_steps: allSteps,
    records: params.records,
    canonical_jsonl: canonicalJsonl,
    raw_arguments_by_action_id: extractAtifRawArgumentsMap(params.records),
    semantic_edges: extractAtifSemanticEdges(params.records),
    security_events: extractAtifSecurityEvents(params.records)
  }
}

export interface SubagentBuildOptions {
  readonly cwd: string
  readonly sessionId?: string | undefined
  readonly parentTrajectoryId?: string | undefined
  readonly parentActionId?: string | undefined
  readonly provider?: string | undefined
  readonly exportedAt?: Date | undefined
  readonly gitBranch?: string | undefined
  readonly redact?: boolean | undefined
  readonly redactSecrets?: boolean | undefined
}

export function buildSubagentTrajectoryUnit(
  record: SubagentRecord,
  options: SubagentBuildOptions
): {
  readonly sessionId?: string | undefined
  readonly trajectoryId: string
  readonly trajectory: AtifTrajectoryPatch
  readonly steps: ReadonlyArray<AtifStep>
} {
  const exportedAt = options.exportedAt ?? new Date()
  const createdAt = new Date(record.startTime).toISOString()
  const endedAt = record.endTime !== undefined ? new Date(record.endTime).toISOString() : undefined
  const status: AtifTrajectoryPatch["status"] =
    record.status === "completed"
      ? "completed"
      : record.status === "failed"
        ? "failed"
        : "cancelled"
  const state: "ended" | "interrupted" = record.status === "completed" ? "ended" : "interrupted"
  const redact = resolveShouldRedactSecrets(options)
  const redactionCounter = { count: 0 }
  const scrubString = (s: string): string =>
    redact ? (redactValueDeepCounting(s, redactionCounter) as string) : s

  const steps: Array<AtifStep> = []
  let nextStepId = 1
  let pendingReasoning = ""
  let callsTotal = 0
  let failedCalls = 0
  let readsTotal = 0
  let searchCallsTotal = 0
  let largestToolResultChars = 0

  const stepExt = {
    [ATIF_EXT_PSIONIC_CODE]: {
      subagent_type: record.subagentType,
      subagent_id: record.id
    }
  }

  for (const entry of record.entries) {
    if (entry.kind === "prompt") {
      steps.push({
        step_id: nextStepId,
        source: "user",
        start_time: createdAt,
        content: [{ type: "text", text: scrubString(entry.text) }],
        extensions: stepExt
      })
      nextStepId += 1
      continue
    }
    if (entry.kind === "thinking") {
      pendingReasoning =
        pendingReasoning.length > 0 ? `${pendingReasoning}\n${entry.text}` : entry.text
      continue
    }
    if (entry.kind === "tool") {
      callsTotal += 1
      const isError = entry.status === "error"
      if (isError) failedCalls += 1
      if (READ_TOOLS.has(entry.name)) readsTotal += 1
      if (SEARCH_TOOLS.has(entry.name)) searchCallsTotal += 1
      if (entry.preview.length > largestToolResultChars) {
        largestToolResultChars = entry.preview.length
      }
      const scrubbedSummary = scrubString(entry.summary)
      const scrubbedPreview = scrubString(entry.preview)
      const callArgs = { summary: scrubbedSummary }
      const canonical = inferCanonicalAction({
        name: entry.name,
        arguments: callArgs,
        outputText: entry.status !== "running" ? scrubbedPreview : undefined,
        errored: isError,
        cwd: options.cwd
      })
      const action: AtifAction = {
        action_id: entry.id,
        type: "tool",
        name: entry.name,
        arguments: callArgs,
        executor: inferActionExecutor(entry.name),
        environment_name: "host",
        ...(isError ? { errored: true } : {}),
        ...(canonical ? { canonical } : {}),
        ...(entry.durationMs !== undefined
          ? { extensions: { [ATIF_EXT_PSIONIC_CODE]: { duration_ms: entry.durationMs } } }
          : {}),
        ...(entry.status !== "running"
          ? {
              output: [{ type: "text", text: scrubbedPreview } satisfies AtifOutputContentPart]
            }
          : {})
      }
      const content = buildContentParts(
        "",
        pendingReasoning.trim().length > 0 ? scrubString(pendingReasoning.trim()) : undefined,
        [action.action_id]
      )
      steps.push({
        step_id: nextStepId,
        source: "agent",
        model: { name: record.model },
        stop_reason: "tools",
        content,
        actions: [action],
        extensions: stepExt
      })
      pendingReasoning = ""
      nextStepId += 1
      continue
    }
    if (entry.kind === "reply") {
      const content = buildContentParts(
        scrubString(entry.text),
        pendingReasoning.trim().length > 0 ? scrubString(pendingReasoning.trim()) : undefined
      )
      steps.push({
        step_id: nextStepId,
        source: "agent",
        ...(endedAt !== undefined ? { start_time: endedAt, end_time: endedAt } : {}),
        model: { name: record.model },
        stop_reason: "completed",
        ...(content.length > 0 ? { content } : {}),
        extensions: stepExt
      })
      pendingReasoning = ""
      nextStepId += 1
      continue
    }
    if (entry.kind === "error") {
      const errText = scrubString(entry.text)
      const content = buildContentParts(
        `Error: ${errText}`,
        pendingReasoning.trim().length > 0 ? scrubString(pendingReasoning.trim()) : undefined
      )
      steps.push({
        step_id: nextStepId,
        source: "agent",
        ...(endedAt !== undefined ? { start_time: endedAt, end_time: endedAt } : {}),
        model: { name: record.model },
        stop_reason: "errored",
        error: { message: errText },
        content,
        extensions: {
          [ATIF_EXT_PSIONIC_CODE]: {
            ...stepExt[ATIF_EXT_PSIONIC_CODE],
            error: true
          }
        }
      })
      pendingReasoning = ""
      nextStepId += 1
    }
  }

  if (steps.length === 0) {
    steps.push({
      step_id: 1,
      source: "user",
      start_time: createdAt,
      content: [{ type: "text", text: scrubString(record.prompt) }],
      extensions: stepExt
    })
  }

  const completionTokens = Math.max(0, Math.floor(record.tokenCount))
  if (completionTokens > 0) {
    for (let idx = steps.length - 1; idx >= 0; idx -= 1) {
      if (steps[idx]!.source === "agent") {
        steps[idx] = {
          ...steps[idx]!,
          metrics: {
            ...(steps[idx]!.metrics ?? {}),
            input_tokens: 0,
            output_tokens: completionTokens
          }
        }
        break
      }
    }
  }

  const wallSeconds =
    Math.max(0, (record.endTime ?? exportedAt.getTime()) - record.startTime) / 1000
  const modFields = buildModifiedFieldsForRedactions(redactionCounter.count)

  const trajectory: AtifTrajectoryPatch = {
    ...(options.parentTrajectoryId
      ? {
          parent_trajectory_id: options.parentTrajectoryId,
          parent_reason: "subagent",
          ...(options.parentActionId ? { parent_action_id: options.parentActionId } : {})
        }
      : {}),
    title: scrubString(record.description || record.prompt.slice(0, 120)),
    status,
    agent: {
      name: ATIF_SUBAGENT_NAME,
      version: PSIONIC_CODE_VERSION,
      role: record.subagentType,
      model: {
        name: record.model,
        ...(options.provider ? { provider: options.provider } : {}),
        ...(record.reasoningEffort ? { reasoning_effort: record.reasoningEffort } : {})
      },
      extensions: {
        [ATIF_EXT_PSIONIC_CODE]: {
          door: ATIF_AGENT_NAME,
          subagent_type: record.subagentType,
          ...(record.harness ? { harness: record.harness } : {}),
          ...(record.billingSource ? { billing_source: record.billingSource } : {})
        }
      }
    },
    environments: [buildHostEnvironment(options.cwd, options.gitBranch)],
    final_metrics: {
      total_steps: steps.length,
      total_input_tokens: 0,
      total_output_tokens: completionTokens,
      ...(record.estimatedUsd !== undefined
        ? {
            total_cost_usd: Number(record.estimatedUsd.toFixed(6)),
            cost_source: "estimated"
          }
        : {}),
      extensions: {
        [ATIF_EXT_PSIONIC_CODE]: {
          door: ATIF_AGENT_NAME,
          calls_total: callsTotal,
          tool_calls_total: callsTotal,
          tool_calls_failed: failedCalls,
          reads_total: readsTotal,
          search_calls_total: searchCallsTotal,
          largest_tool_result_chars: largestToolResultChars,
          wall_seconds: Number(wallSeconds.toFixed(3))
        }
      }
    },
    ...(modFields ? { modified_fields: modFields } : {}),
    extensions: {
      [ATIF_EXT_OPENAGENTS_TRACE]: {
        exporter: ATIF_AGENT_NAME,
        exported_at: exportedAt.toISOString(),
        source_harness: "openagents",
        cwd: options.cwd,
        ...(options.gitBranch ? { git_branch: options.gitBranch } : {}),
        directive: scrubString(record.prompt),
        started_at: createdAt,
        ...(endedAt ? { ended_at: endedAt } : {}),
        state
      },
      [ATIF_EXT_PSIONIC_CODE]: {
        subagent_type: record.subagentType,
        subagent_id: record.id,
        description: scrubString(record.description),
        status: record.status
      }
    }
  }

  return {
    sessionId: options.sessionId ?? record.id,
    trajectoryId: record.id,
    trajectory,
    steps
  }
}

export function buildSubagentAtifDocument(
  record: SubagentRecord,
  options: {
    readonly cwd: string
    readonly provider?: string | undefined
    readonly exportedAt?: Date | undefined
    readonly gitBranch?: string | undefined
    readonly redact?: boolean | undefined
  }
): AtifV2DocumentBundle {
  const exportedAt = options.exportedAt ?? new Date()
  const unit = buildSubagentTrajectoryUnit(record, {
    cwd: options.cwd,
    sessionId: record.id,
    provider: options.provider,
    exportedAt,
    gitBranch: options.gitBranch,
    redact: options.redact
  })
  const records = buildConsolidatedTrajectoriesDocument({
    trajectories: [unit],
    sessions: [
      {
        sessionId: record.id,
        session: {
          title: unit.trajectory.title
        }
      }
    ],
    createTime: exportedAt.toISOString()
  })
  return buildBundleFromConsolidatedRecords({
    sessionId: record.id,
    rootTrajectoryId: record.id,
    records
  })
}

export function buildAtifDocument(options: BuildAtifDocumentOptions): AtifV2DocumentBundle {
  const exportedAt = options.exportedAt ?? new Date()
  const createdAt = options.startedAt ?? exportedAt.toISOString()
  const gitBranch = options.gitBranch ?? detectGitBranch(options.cwd)
  const subagents = options.subagents ?? []
  const matchedSubagentIds = new Set<string>()
  const subagentParentActionIds = new Map<string, string>()
  const subagentParentStepIds = new Map<string, number>()

  const redact = resolveShouldRedactSecrets(options)
  const redactionCounter = { count: 0 }
  const scrubString = (s: string): string =>
    redact ? (redactValueDeepCounting(s, redactionCounter) as string) : s
  const scrubUnknown = <T>(val: T): T =>
    redact ? (redactValueDeepCounting(val, redactionCounter) as T) : val

  const steps: Array<AtifStep> = []
  const inferredSemanticEdges: Array<AtifSemanticEdge> = []
  const explicitStepMeta = options.stepSemanticMetadata ?? {}

  const buildStepExtensions = (
    stepId: number,
    inferredMeta?: AtifStepSemanticMetadata,
    rawArgsByActionId?: Readonly<Record<string, string>>
  ): AtifExtensions | undefined => {
    const callerMeta = explicitStepMeta[stepId]
    const mergedMeta: AtifStepSemanticMetadata | undefined =
      callerMeta || inferredMeta
        ? {
            ...(inferredMeta ?? {}),
            ...(callerMeta ?? {})
          }
        : undefined

    const psionicStepExt: Record<string, unknown> = {}
    if (mergedMeta) {
      if (mergedMeta.parentStepId !== undefined) {
        psionicStepExt["parentStepId"] = Math.floor(mergedMeta.parentStepId)
        psionicStepExt["parent_step_id"] = Math.floor(mergedMeta.parentStepId)
      }
      if (mergedMeta.semanticEdge !== undefined) {
        psionicStepExt["semanticEdge"] = mergedMeta.semanticEdge
        psionicStepExt["semantic_edge"] = mergedMeta.semanticEdge
      }
      if (mergedMeta.targetTrajectoryId !== undefined) {
        const scrubbedTarget = scrubString(mergedMeta.targetTrajectoryId)
        psionicStepExt["targetTrajectoryId"] = scrubbedTarget
        psionicStepExt["target_trajectory_id"] = scrubbedTarget
      }
      if (mergedMeta.targetStepId !== undefined) {
        psionicStepExt["targetStepId"] = Math.floor(mergedMeta.targetStepId)
        psionicStepExt["target_step_id"] = Math.floor(mergedMeta.targetStepId)
      }
      if (mergedMeta.reason !== undefined) {
        psionicStepExt["reason"] = scrubString(mergedMeta.reason)
      }

      if (mergedMeta.semanticEdge !== undefined) {
        inferredSemanticEdges.push({
          kind: mergedMeta.semanticEdge,
          fromTrajectoryId: options.sessionId,
          ...(mergedMeta.parentStepId !== undefined
            ? { fromStepId: Math.floor(mergedMeta.parentStepId) }
            : {}),
          toTrajectoryId: mergedMeta.targetTrajectoryId
            ? scrubString(mergedMeta.targetTrajectoryId)
            : options.sessionId,
          toStepId:
            mergedMeta.targetStepId !== undefined ? Math.floor(mergedMeta.targetStepId) : stepId,
          ...(mergedMeta.reason ? { reason: scrubString(mergedMeta.reason) } : {})
        })
      }
    }

    const v1StepExtra: Record<string, unknown> = {}
    if (rawArgsByActionId && Object.keys(rawArgsByActionId).length > 0) {
      v1StepExtra[ATIF_RAW_ARGS_KEY] = rawArgsByActionId
    }
    if (Object.keys(psionicStepExt).length > 0) {
      v1StepExtra["semantic_step_metadata"] = psionicStepExt
    }

    const extensions: AtifExtensions = {
      ...(Object.keys(psionicStepExt).length > 0 ? { [ATIF_EXT_PSIONIC_CODE]: psionicStepExt } : {}),
      ...(Object.keys(v1StepExtra).length > 0
        ? { [ATIF_EXT_HARBOR_V1]: { extra: v1StepExtra } }
        : {})
    }
    return Object.keys(extensions).length > 0 ? extensions : undefined
  }

  let nextStepId = 1
  let directive = ""
  let callsTotal = 0
  let failedCalls = 0
  let readsTotal = 0
  let searchCallsTotal = 0
  let largestToolResultChars = 0

  const history = options.history
  for (let i = 0; i < history.length; i += 1) {
    const msg = history[i]!
    if (msg.role === "system") {
      if (msg.content.trim().length === 0) continue
      const inferredMeta: AtifStepSemanticMetadata | undefined =
        isCompactionSummaryContent(msg.content)
          ? {
              ...(nextStepId > 1 ? { parentStepId: nextStepId - 1 } : {}),
              semanticEdge: "compaction"
            }
          : undefined
      const stepExtensions = buildStepExtensions(nextStepId, inferredMeta)
      steps.push({
        step_id: nextStepId,
        source: "system",
        start_time: createdAt,
        content: [{ type: "text", text: scrubString(msg.content) }],
        ...(stepExtensions ? { extensions: stepExtensions } : {})
      })
      nextStepId += 1
      continue
    }

    if (msg.role === "user") {
      const scrubbed = scrubString(msg.content)
      if (directive.length === 0 && scrubbed.trim().length > 0 && !isCompactionSummaryContent(msg.content)) {
        directive = scrubbed.trim()
      }
      const inferredMeta: AtifStepSemanticMetadata | undefined =
        isCompactionSummaryContent(msg.content)
          ? {
              ...(nextStepId > 1 ? { parentStepId: nextStepId - 1 } : {}),
              semanticEdge: "compaction"
            }
          : nextStepId > 1 && isGoalOrPersistentContinuationContent(msg.content)
            ? {
                parentStepId: nextStepId - 1,
                semanticEdge: "continuation"
              }
            : undefined
      const stepExtensions = buildStepExtensions(nextStepId, inferredMeta)
      steps.push({
        step_id: nextStepId,
        source: "user",
        ...(nextStepId === 1 ? { start_time: createdAt } : {}),
        content: [{ type: "text", text: scrubbed }],
        ...(stepExtensions ? { extensions: stepExtensions } : {})
      })
      nextStepId += 1
      continue
    }

    if (msg.role === "assistant") {
      interface PendingAction {
        readonly id: string
        readonly name: string
        readonly args: Record<string, unknown>
        readonly rawArgs: string
        resultContent?: string | undefined
        isError?: boolean | undefined
        matchedSubagent?: SubagentRecord | undefined
      }
      const pendingActions: Array<PendingAction> = []
      const expectedByCallId = new Map<string, PendingAction>()

      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const call of msg.toolCalls) {
          const { parsedArgs: rawParsed, embeddedRawArgs } = parseToolArgumentsObject(call.arguments)
          const parsedArgs = scrubUnknown(rawParsed)
          const verbatimWireArgs =
            embeddedRawArgs !== undefined ? embeddedRawArgs : call.arguments
          const scrubbedRawArgs = scrubString(verbatimWireArgs)
          const pending: PendingAction = {
            id: call.id,
            name: call.name,
            args: parsedArgs,
            rawArgs: scrubbedRawArgs
          }
          pendingActions.push(pending)
          expectedByCallId.set(call.id, pending)
          callsTotal += 1
          if (READ_TOOLS.has(call.name)) readsTotal += 1
          if (SEARCH_TOOLS.has(call.name)) searchCallsTotal += 1
        }

        // Consume immediately following `role: "tool"` messages belonging to this assistant turn.
        while (i + 1 < history.length && history[i + 1]!.role === "tool") {
          const toolMsg = history[i + 1]!
          const callId = toolMsg.toolCallId ?? ""
          if (expectedByCallId.size > 0 && callId.length > 0 && !expectedByCallId.has(callId)) {
            break
          }
          i += 1
          const rawContent = toolMsg.content
          if (rawContent.length > largestToolResultChars) {
            largestToolResultChars = rawContent.length
          }
          const isError = isToolErrorContent(rawContent)
          if (isError) failedCalls += 1

          const targetPending =
            expectedByCallId.get(callId) ??
            pendingActions.find((pa) => pa.resultContent === undefined)
          const scrubbedContent = scrubString(rawContent)

          if (targetPending) {
            targetPending.resultContent = scrubbedContent
            targetPending.isError = isError
            if (targetPending.name === "agent" && subagents.length > 0) {
              const sub = matchSubagentForToolCall(
                targetPending.args,
                rawContent,
                subagents,
                matchedSubagentIds
              )
              if (sub) {
                targetPending.matchedSubagent = sub
                subagentParentActionIds.set(sub.id, targetPending.id)
                subagentParentStepIds.set(sub.id, nextStepId)
              }
            }
          }
        }
      }

      const stepRawArgsByActionId: Record<string, string> = {}
      const actions: Array<AtifAction> = pendingActions.map((pa) => {
        const hasResult = pa.resultContent !== undefined
        const isErr = pa.isError === true
        stepRawArgsByActionId[pa.id] = pa.rawArgs
        const canonical = inferCanonicalAction({
          name: pa.name,
          arguments: pa.args,
          outputText: pa.resultContent,
          errored: isErr,
          cwd: options.cwd,
          ...(pa.matchedSubagent
            ? {
                subagent: {
                  trajectory_id: pa.matchedSubagent.id,
                  agent_name: pa.matchedSubagent.subagentType,
                  prompt: scrubString(pa.matchedSubagent.prompt)
                }
              }
            : {})
        })
        const actionWithRaw: AtifActionWithRawArgs = {
          action_id: pa.id,
          type: "tool",
          name: pa.name,
          arguments: pa.args,
          raw_arguments: pa.rawArgs,
          rawArgumentsJson: pa.rawArgs,
          executor: inferActionExecutor(pa.name),
          environment_name: "host",
          ...(isErr ? { errored: true } : {}),
          ...(canonical ? { canonical } : {}),
          extensions: {
            [ATIF_EXT_PSIONIC_CODE]: {
              raw_arguments: pa.rawArgs,
              rawArgumentsJson: pa.rawArgs,
              [ATIF_RAW_ARGS_KEY]: pa.rawArgs
            }
          },
          ...(hasResult && pa.resultContent !== undefined
            ? {
                output: [{ type: "text", text: pa.resultContent } satisfies AtifOutputContentPart]
              }
            : {})
        }
        return actionWithRaw
      })

      const contentParts = buildContentParts(
        scrubString(msg.content),
        msg.reasoningContent && msg.reasoningContent.trim().length > 0
          ? scrubString(msg.reasoningContent)
          : undefined,
        actions.map((a) => a.action_id)
      )

      const stepExtensions = buildStepExtensions(
        nextStepId,
        undefined,
        stepRawArgsByActionId
      )

      const step: AtifStep = {
        step_id: nextStepId,
        source: "agent",
        model: { name: options.model },
        stop_reason: actions.length > 0 ? "tools" : "completed",
        ...(contentParts.length > 0 ? { content: contentParts } : {}),
        ...(actions.length > 0 ? { actions } : {}),
        ...(stepExtensions ? { extensions: stepExtensions } : {})
      }
      steps.push(step)
      nextStepId += 1
      continue
    }

    if (msg.role === "tool") {
      // Orphan tool result (e.g., after compaction) — preserve as a single-action agent step.
      const isError = isToolErrorContent(msg.content)
      if (isError) failedCalls += 1
      if (msg.content.length > largestToolResultChars) {
        largestToolResultChars = msg.content.length
      }
      const toolName = msg.toolName ?? "tool"
      const callId = msg.toolCallId ?? `orphan-${nextStepId}`
      const scrubbedContent = scrubString(msg.content)
      const stepExtensions = buildStepExtensions(nextStepId)
      steps.push({
        step_id: nextStepId,
        source: "agent",
        model: { name: options.model },
        stop_reason: "tools",
        content: [{ type: "action", action_id: callId }],
        actions: [
          {
            action_id: callId,
            type: "tool",
            name: toolName,
            arguments: {},
            executor: inferActionExecutor(toolName),
            environment_name: "host",
            ...(isError ? { errored: true } : {}),
            output: [{ type: "text", text: scrubbedContent }]
          }
        ],
        ...(stepExtensions ? { extensions: stepExtensions } : {})
      })
      nextStepId += 1
    }
  }

  const totalInputTokens = Math.max(0, Math.floor(options.totalInputTokens ?? 0))
  const totalOutputTokens = Math.max(0, Math.floor(options.totalOutputTokens ?? 0))

  // Stamp end_time and aggregate token totals on the final agent step when per-step metrics
  // were not individually recorded so consolidated Trajectory.final_metrics rolls up cleanly.
  if (steps.length > 0) {
    const lastIdx = steps.length - 1
    steps[lastIdx] = {
      ...steps[lastIdx]!,
      end_time: exportedAt.toISOString()
    }
    if (totalInputTokens > 0 || totalOutputTokens > 0) {
      for (let idx = steps.length - 1; idx >= 0; idx -= 1) {
        if (steps[idx]!.source === "agent") {
          steps[idx] = {
            ...steps[idx]!,
            metrics: {
              input_tokens: totalInputTokens,
              output_tokens: totalOutputTokens
            }
          }
          break
        }
      }
    }
  }

  const startedMs = Date.parse(createdAt)
  const wallSeconds = Number.isFinite(startedMs)
    ? Math.max(0, (exportedAt.getTime() - startedMs) / 1000)
    : 0
  const state = options.state ?? "ended"
  const status: AtifTrajectoryPatch["status"] = state === "interrupted" ? "cancelled" : "completed"

  const subagentUnits = subagents.map((record) =>
    buildSubagentTrajectoryUnit(record, {
      cwd: options.cwd,
      sessionId: options.sessionId,
      parentTrajectoryId: options.sessionId,
      parentActionId: subagentParentActionIds.get(record.id),
      provider: options.provider,
      exportedAt,
      gitBranch,
      redact
    })
  )

  for (let subIdx = 0; subIdx < subagents.length; subIdx += 1) {
    const sub = subagents[subIdx]!
    const unit = subagentUnits[subIdx]!
    const parentStepId = subagentParentStepIds.get(sub.id)
    const parentActionId = subagentParentActionIds.get(sub.id)
    inferredSemanticEdges.push({
      kind: "subagent_call",
      fromTrajectoryId: options.sessionId,
      ...(parentStepId !== undefined ? { fromStepId: parentStepId } : {}),
      ...(parentActionId ? { fromActionId: parentActionId } : {}),
      toTrajectoryId: sub.id,
      toStepId: 1
    })
    const terminalEdgeKind: AtifSemanticEdgeKind =
      sub.status === "stopped" || sub.status === "running"
        ? "subagent_cancel"
        : "subagent_return"
    inferredSemanticEdges.push({
      kind: terminalEdgeKind,
      fromTrajectoryId: sub.id,
      fromStepId: Math.max(1, unit.steps.length),
      toTrajectoryId: options.sessionId,
      ...(parentStepId !== undefined ? { toStepId: parentStepId } : {}),
      ...(parentActionId ? { toActionId: parentActionId } : {})
    })
  }

  const callerEdges = (options.semanticEdges ?? []).map((edge) =>
    scrubSemanticEdge(edge, scrubString)
  )
  const allSemanticEdges = dedupeSemanticEdges([...inferredSemanticEdges, ...callerEdges])

  const systemOneExt: Record<string, unknown> = {
    ...(options.decisionReceipts && options.decisionReceipts.length > 0
      ? { decision_receipts: scrubUnknown(options.decisionReceipts) }
      : {}),
    ...(options.policyManifest
      ? {
          policy_manifest_digest: options.policyManifest.manifestDigest,
          policy_manifest: scrubUnknown(options.policyManifest)
        }
      : {}),
    ...(options.componentSpans && options.componentSpans.length > 0
      ? { component_spans: scrubUnknown(options.componentSpans) }
      : {}),
    ...(options.replayLabels ? { replay_labels: options.replayLabels } : {})
  }

  const normalizedSecurityEvents: Array<AtifSecurityEvent> = []
  let prevSecDigest: `urn:sha256:${string}` | undefined
  for (const rawEv of options.securityEvents ?? []) {
    const normalized = toEngineSecurityEventInput(
      rawEv,
      options.sessionId,
      prevSecDigest,
      scrubString
    )
    normalizedSecurityEvents.push(normalized)
    prevSecDigest = normalized.digest
  }
  if (
    options.hostSandboxPolicy === "audited_off" &&
    !normalizedSecurityEvents.some((ev) => ev.event === HOST_SANDBOX_AUDITED_OFF_EVENT)
  ) {
    const synthesized = stampAtifHostSandboxAuditedOffEvent({
      sessionId: scrubString(options.sessionId),
      recordedAt: createdAt,
      actor: "policy",
      reason: options.hostSandboxOffReason ? scrubString(options.hostSandboxOffReason) : undefined,
      sandboxNetworkPolicy: options.sandboxNetworkPolicy,
      prevDigest: prevSecDigest
    })
    normalizedSecurityEvents.push(synthesized)
    prevSecDigest = synthesized.digest
  }

  const securityChainDigest: `urn:sha256:${string}` | undefined =
    normalizedSecurityEvents.length > 0
      ? `urn:sha256:${crypto
          .createHash("sha256")
          .update(JSON.stringify(normalizedSecurityEvents.map((e) => e.digest)))
          .digest("hex")}`
      : undefined

  const securityExtObj: Record<string, unknown> | undefined =
    normalizedSecurityEvents.length > 0 ||
    options.hostSandboxPolicy !== undefined ||
    options.sandboxNetworkPolicy !== undefined
      ? {
          schema: ATIF_SECURITY_EVENTS_SCHEMA,
          host_sandbox_policy: options.hostSandboxPolicy ?? "enforced",
          ...(options.sandboxNetworkPolicy
            ? { sandbox_network_policy: options.sandboxNetworkPolicy }
            : {}),
          ...(securityChainDigest ? { chain_digest: securityChainDigest } : {}),
          events: normalizedSecurityEvents
        }
      : undefined

  const psionicExt: Record<string, unknown> = {
    ...(options.persistentMode ? { persistent: true } : {}),
    ...(options.executionMode ? { execution_mode: options.executionMode } : {}),
    ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
    ...(options.hostSandboxPolicy ? { host_sandbox_policy: options.hostSandboxPolicy } : {}),
    ...(options.sandboxNetworkPolicy
      ? { sandbox_network_policy: options.sandboxNetworkPolicy }
      : {}),
    ...(normalizedSecurityEvents.length > 0
      ? {
          security_events_schema: ATIF_SECURITY_EVENTS_SCHEMA,
          ...(securityChainDigest ? { security_events_chain_digest: securityChainDigest } : {}),
          security_events: normalizedSecurityEvents
        }
      : {}),
    ...(allSemanticEdges.length > 0
      ? {
          semantic_edges_schema: ATIF_SEMANTIC_EDGES_SCHEMA,
          semantic_edges: allSemanticEdges
        }
      : {}),
    ...(options.goal
      ? {
          goal: scrubUnknown({
            id: options.goal.goalId,
            objective: options.goal.objective,
            status: options.goal.status,
            continuations: options.goal.continuationTurns,
            tokens_used: options.goal.tokensUsed,
            time_used_seconds: options.goal.timeUsedSeconds,
            ...(options.goal.tokenBudget !== undefined
              ? { token_budget: options.goal.tokenBudget }
              : {})
          })
        }
      : {})
  }

  const modFields = buildModifiedFieldsForRedactions(redactionCounter.count)

  const rootTrajectoryPatch: AtifTrajectoryPatch = {
    ...(directive.length > 0 ? { title: directive.slice(0, 140) } : {}),
    status,
    agent: {
      name: ATIF_AGENT_NAME,
      version: PSIONIC_CODE_VERSION,
      model: {
        name: options.model,
        provider: options.provider,
        ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {})
      },
      extensions: {
        [ATIF_EXT_PSIONIC_CODE]: {
          door: ATIF_AGENT_NAME,
          provider: options.provider,
          ...(options.executionMode ? { execution_mode: options.executionMode } : {}),
          ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {})
        }
      }
    },
    environments: [
      buildHostEnvironment(options.cwd, gitBranch, {
        hostSandboxPolicy: options.hostSandboxPolicy,
        sandboxNetworkPolicy: options.sandboxNetworkPolicy
      })
    ],
    final_metrics: {
      total_steps: steps.length,
      total_input_tokens: totalInputTokens,
      total_output_tokens: totalOutputTokens,
      extensions: {
        [ATIF_EXT_PSIONIC_CODE]: {
          door: ATIF_AGENT_NAME,
          calls_total: callsTotal,
          tool_calls_total: callsTotal,
          tool_calls_failed: failedCalls,
          reads_total: readsTotal,
          search_calls_total: searchCallsTotal,
          largest_tool_result_chars: largestToolResultChars,
          subagents_total: subagents.length,
          wall_seconds: Number(wallSeconds.toFixed(3))
        }
      }
    },
    ...(modFields ? { modified_fields: modFields } : {}),
    extensions: {
      [ATIF_EXT_OPENAGENTS_TRACE]: {
        exporter: ATIF_AGENT_NAME,
        exported_at: exportedAt.toISOString(),
        source_harness: "openagents",
        durable_trace_id: deriveDurableTraceId(options.sessionId),
        durable_root_span_id: deriveDurableSpanId(options.sessionId, "trajectory"),
        cwd: options.cwd,
        ...(gitBranch ? { git_branch: gitBranch } : {}),
        directive,
        started_at: createdAt,
        ended_at: exportedAt.toISOString(),
        state,
        ...(options.toolDefinitions && options.toolDefinitions.length > 0
          ? { tool_definitions: redactToolDefinitionsForTelemetry(options.toolDefinitions) }
          : {})
      },
      ...(Object.keys(psionicExt).length > 0 ? { [ATIF_EXT_PSIONIC_CODE]: psionicExt } : {}),
      ...(securityExtObj ? { [ATIF_EXT_OPENAGENTS_SECURITY]: securityExtObj } : {}),
      ...(Object.keys(systemOneExt).length > 0 ? { [ATIF_EXT_SYSTEMONE]: systemOneExt } : {})
    }
  }

  const securityExtensionRecords: ReadonlyArray<AtifExtensionRecord> =
    securityExtObj !== undefined
      ? [
          {
            type: "extension",
            session_id: options.sessionId,
            trajectory_id: options.sessionId,
            extension: {
              namespace: ATIF_EXT_OPENAGENTS_SECURITY,
              data: securityExtObj
            }
          }
        ]
      : []

  const records = buildConsolidatedTrajectoriesDocument({
    trajectories: [
      {
        sessionId: options.sessionId,
        trajectoryId: options.sessionId,
        trajectory: rootTrajectoryPatch,
        steps
      },
      ...subagentUnits
    ],
    sessions: [
      {
        sessionId: options.sessionId,
        session: {
          ...(directive.length > 0 ? { title: directive.slice(0, 140) } : {})
        }
      }
    ],
    ...(securityExtensionRecords.length > 0 ? { extensions: securityExtensionRecords } : {}),
    createTime: exportedAt.toISOString()
  })

  return buildBundleFromConsolidatedRecords({
    sessionId: options.sessionId,
    rootTrajectoryId: options.sessionId,
    records
  })
}

export function buildAtifEventStreamJsonl(bundle: AtifV2DocumentBundle): string {
  const createTime = bundle.meta.create_time ?? new Date().toISOString()
  const lines: Array<string> = [
    JSON.stringify({
      type: "meta",
      meta: {
        schema_version: ATIF_SCHEMA_VERSION,
        document_type: "events",
        create_time: createTime
      }
    } satisfies AtifMetaRecord)
  ]

  let seq = 0
  const nextId = (): string => {
    seq += 1
    return `ev-${seq}`
  }

  for (const trajRec of bundle.trajectories) {
    const traj = trajRec.trajectory
    lines.push(
      JSON.stringify({
        type: "event",
        ...(trajRec.session_id ? { session_id: trajRec.session_id } : {}),
        trajectory_id: trajRec.trajectory_id,
        event: {
          event_id: nextId(),
          seq,
          timestamp: traj.start_time ?? createTime,
          trajectory: {
            ...(traj.parent_trajectory_id
              ? { parent_trajectory_id: traj.parent_trajectory_id }
              : {}),
            ...(traj.parent_reason ? { parent_reason: traj.parent_reason } : {}),
            ...(traj.parent_action_id ? { parent_action_id: traj.parent_action_id } : {}),
            ...(traj.title ? { title: traj.title } : {}),
            status: "running",
            ...(traj.agent ? { agent: traj.agent } : {}),
            ...(traj.environments ? { environments: traj.environments } : {}),
            ...(traj.modified_fields ? { modified_fields: traj.modified_fields } : {}),
            ...(traj.extensions ? { extensions: traj.extensions } : {})
          }
        }
      } satisfies AtifEventRecord)
    )

    const trajSteps = bundle.all_steps.filter((s) => s.trajectory_id === trajRec.trajectory_id)
    for (const stepRec of trajSteps) {
      const st = stepRec.step
      lines.push(
        JSON.stringify({
          type: "event",
          ...(trajRec.session_id ? { session_id: trajRec.session_id } : {}),
          trajectory_id: trajRec.trajectory_id,
          event: {
            event_id: nextId(),
            seq,
            timestamp: st.start_time ?? st.end_time ?? createTime,
            step: {
              source: st.source,
              ...(st.model ? { model: st.model } : {}),
              ...(st.content ? { content: st.content } : {}),
              ...(st.actions ? { actions: st.actions } : {}),
              ...(st.stop_reason ? { stop_reason: st.stop_reason } : {}),
              ...(st.metrics ? { metrics: st.metrics } : {}),
              ...(st.extensions ? { extensions: st.extensions } : {})
            }
          }
        } satisfies AtifEventRecord)
      )
    }

    lines.push(
      JSON.stringify({
        type: "event",
        ...(trajRec.session_id ? { session_id: trajRec.session_id } : {}),
        trajectory_id: trajRec.trajectory_id,
        event: {
          event_id: nextId(),
          seq,
          timestamp: traj.end_time ?? createTime,
          trajectory: {
            status: traj.status ?? "completed",
            ...(traj.final_metrics ? { final_metrics: traj.final_metrics } : {})
          }
        }
      } satisfies AtifEventRecord)
    )
  }

  for (const rec of bundle.records) {
    if (rec.type === "extension") {
      lines.push(JSON.stringify(rec))
    }
  }

  return `${lines.join("\n")}\n`
}

function expandHomePath(rawPath: string, homeDir: string): string {
  if (rawPath === "~") return homeDir
  if (rawPath.startsWith("~/")) return path.join(homeDir, rawPath.slice(2))
  return rawPath
}

function resolveDefaultExportPath(options: {
  readonly sessionId: string
  readonly format: ExportFormat
  readonly homeDir: string
  readonly exportedAt: Date
}): string {
  const dir = resolveExportsDir(options.homeDir)
  const ext =
    options.format === "events"
      ? ".atif-e.jsonl"
      : options.format === "markdown"
        ? ".md"
        : options.format === "atif-v1"
          ? ".atif.json"
          : ".atif.jsonl"
  const stem = `psionic-code-${formatUtcStamp(options.exportedAt)}-${sanitizeIdFragment(options.sessionId)}`
  for (let n = 1; n < 100; n += 1) {
    const candidate = path.join(dir, n === 1 ? `${stem}${ext}` : `${stem}-${n}${ext}`)
    if (!fs.existsSync(candidate)) {
      return candidate
    }
  }
  return path.join(dir, `${stem}-${Date.now()}${ext}`)
}

function writeOwnerOnlyFile(filePath: string, content: string, force: boolean): number {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const flag = force ? "w" : "wx"
  try {
    fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600, flag })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "EEXIST") {
      throw new Error(
        `Export file already exists: ${filePath}. Existing files are preserved (pass --force to overwrite).`
      )
    }
    throw error
  }
  return Buffer.byteLength(content, "utf8")
}

export function validateAndSerializeAtif(
  bundle: AtifV2DocumentBundle,
  options: { readonly format: Exclude<ExportFormat, "markdown">; readonly redact: boolean }
): { readonly content: string; readonly parsed: ParsedAtifTrace; readonly schemaVersion: string } {
  const validated = parseAndValidateAtif(bundle.canonical_jsonl, {
    source: "openagents",
    externalSessionId: bundle.session_id,
    skipSecretScan: !options.redact
  })
  if (!validated.ok) {
    throw new Error(`The trajectory is not valid ATIF (${validated.code}): ${validated.message}`)
  }

  if (options.format === "events") {
    const eventsJsonl = buildAtifEventStreamJsonl(bundle)
    const eventValidated = parseAndValidateAtif(eventsJsonl, {
      source: "openagents",
      externalSessionId: bundle.session_id,
      skipSecretScan: !options.redact
    })
    if (!eventValidated.ok) {
      throw new Error(
        `The ATIF event stream is not valid (${eventValidated.code}): ${eventValidated.message}`
      )
    }
    return {
      content: eventsJsonl,
      parsed: eventValidated.parsed,
      schemaVersion: ATIF_SCHEMA_VERSION
    }
  }

  if (options.format === "atif-v1") {
    const v1Doc = downgradeV2RecordsToV1Document(bundle.records)
    const v1Pretty = `${JSON.stringify(v1Doc, null, 2)}\n`
    return {
      content: v1Pretty,
      parsed: validated.parsed,
      schemaVersion: "ATIF-v1.8"
    }
  }

  return {
    content: validated.parsed.canonicalAtifJsonl,
    parsed: validated.parsed,
    schemaVersion: ATIF_SCHEMA_VERSION
  }
}

export function exportSession(options: ExportSessionOptions): ExportedSessionResult {
  const exportedAt = options.exportedAt ?? new Date()
  const homeDir = options.homeDir ?? os.homedir()
  const redact = resolveShouldRedactSecrets(options)
  const force = options.force === true
  const format = options.format ?? inferExportFormatFromPath(options.outputPath)

  const hasMessages = options.history.some((m) => m.role !== "system")
  if (!hasMessages && options.allowEmpty !== true) {
    throw new Error("This session has no messages to export yet.")
  }

  const explicitTarget = options.outputPath?.trim()
  const filePath =
    explicitTarget && explicitTarget.length > 0
      ? path.resolve(options.cwd, expandHomePath(explicitTarget, homeDir))
      : resolveDefaultExportPath({
          sessionId: options.sessionId,
          format,
          homeDir,
          exportedAt
        })

  if (format === "markdown") {
    const mdHistory = redact
      ? options.history.map((msg) => ({
          ...msg,
          content: redactAtifContent(msg.content),
          ...(msg.reasoningContent !== undefined
            ? { reasoningContent: redactAtifContent(msg.reasoningContent) }
            : {}),
          ...(msg.toolCalls !== undefined
            ? {
                toolCalls: msg.toolCalls.map((tc) => ({
                  ...tc,
                  arguments: redactAtifContent(tc.arguments)
                }))
              }
            : {})
        }))
      : options.history

    const mdSubagents =
      options.subagents && redact
        ? options.subagents.map((sub) => ({
            ...sub,
            description: redactAtifContent(sub.description)
          }))
        : options.subagents

    if (!force && explicitTarget && fs.existsSync(filePath)) {
      throw new Error(
        `Export file already exists: ${filePath}. Existing files are preserved (pass --force to overwrite).`
      )
    }
    const md = exportConversationMarkdown({
      sessionId: options.sessionId,
      cwd: options.cwd,
      model: options.model,
      provider: options.provider,
      history: mdHistory,
      outputPath: filePath,
      homeDir,
      exportedAt,
      startedAt: options.startedAt,
      state: options.state,
      totalInputTokens: options.totalInputTokens,
      totalOutputTokens: options.totalOutputTokens,
      subagents: mdSubagents
    })
    return {
      filePath: md.filePath,
      format: "markdown",
      bytes: md.bytes,
      stepCount: options.history.length,
      subagentCount: options.subagents?.length ?? 0,
      redacted: redact
    }
  }

  const bundle = buildAtifDocument({ ...options, exportedAt, redact })
  const { content, parsed, schemaVersion } = validateAndSerializeAtif(bundle, { format, redact })
  const bytes = writeOwnerOnlyFile(filePath, content, force)
  return {
    filePath,
    format,
    bytes,
    stepCount: bundle.steps.length,
    subagentCount: Math.max(0, bundle.trajectories.length - 1),
    redacted: redact,
    schemaVersion,
    artifactSha256: parsed.artifactSha256,
    stepsDigest: parsed.stepsDigest
  }
}

export function exportSubagentAtif(options: {
  readonly record: SubagentRecord
  readonly cwd: string
  readonly provider?: string | undefined
  readonly format?: Exclude<ExportFormat, "markdown"> | undefined
  readonly outputPath?: string | undefined
  readonly homeDir?: string | undefined
  readonly redact?: boolean | undefined
  readonly redactSecrets?: boolean | undefined
  readonly force?: boolean | undefined
  readonly exportedAt?: Date | undefined
}): ExportedSessionResult {
  const exportedAt = options.exportedAt ?? new Date()
  const homeDir = options.homeDir ?? os.homedir()
  const redact = resolveShouldRedactSecrets(options)
  const force = options.force === true
  const inferred = inferExportFormatFromPath(options.outputPath)
  const format: Exclude<ExportFormat, "markdown"> =
    options.format ?? (inferred === "markdown" ? "atif" : inferred)

  const bundle = buildSubagentAtifDocument(options.record, {
    cwd: options.cwd,
    provider: options.provider,
    exportedAt,
    gitBranch: detectGitBranch(options.cwd),
    redact
  })
  const { content, parsed, schemaVersion } = validateAndSerializeAtif(bundle, { format, redact })

  const explicitTarget = options.outputPath?.trim()
  const filePath =
    explicitTarget && explicitTarget.length > 0
      ? path.resolve(options.cwd, expandHomePath(explicitTarget, homeDir))
      : resolveDefaultExportPath({
          sessionId: options.record.id,
          format,
          homeDir,
          exportedAt
        })

  const bytes = writeOwnerOnlyFile(filePath, content, force)
  return {
    filePath,
    format,
    bytes,
    stepCount: bundle.steps.length,
    subagentCount: 0,
    redacted: redact,
    schemaVersion,
    artifactSha256: parsed.artifactSha256,
    stepsDigest: parsed.stepsDigest
  }
}

/**
 * Losslessly upgrade a non-2.0 ATIF file or directory (`.atif.json`, legacy `.atif.jsonl`,
 * or `.atif-e.jsonl`) to canonical `ATIF-v2.0` `.atif.jsonl`.
 */
export function upgradeAtifPathToV2(
  targetPath: string,
  options: { readonly inPlace?: boolean | undefined; readonly force?: boolean | undefined } = {}
): UpgradeAtifResult {
  const inPlace = options.inPlace !== false
  const force = options.force !== false
  const resolved = path.resolve(targetPath)
  if (!fs.existsSync(resolved)) {
    throw new Error(`ATIF upgrade target does not exist: ${resolved}`)
  }

  const stat = fs.statSync(resolved)
  const candidates: Array<string> = []
  if (stat.isFile()) {
    candidates.push(resolved)
  } else if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const lower = entry.name.toLowerCase()
      if (
        lower.endsWith(".atif.jsonl") ||
        lower.endsWith(".atif-e.jsonl") ||
        lower.endsWith(".atif.json")
      ) {
        candidates.push(path.join(resolved, entry.name))
      }
    }
    candidates.sort()
  }

  let upgraded = 0
  let alreadyV2 = 0
  const outputPaths: Array<string> = []

  for (const file of candidates) {
    const raw = fs.readFileSync(file, "utf8")
    const detected = detectAtifFormat(raw)
    if (detected === "unknown") continue
    if (detected === "v2_trajectories" && file.toLowerCase().endsWith(".atif.jsonl")) {
      const checkRes = upgradeAnyAtifToV2Jsonl(raw)
      const normalizedRaw = raw.endsWith("\n") ? raw : `${raw}\n`
      if (checkRes.ok && checkRes.jsonl !== normalizedRaw) {
        fs.writeFileSync(file, checkRes.jsonl, "utf8")
        upgraded += 1
        outputPaths.push(file)
        continue
      }
      alreadyV2 += 1
      outputPaths.push(file)
      continue
    }

    const res = upgradeAnyAtifToV2Jsonl(raw)
    if (!res.ok) {
      throw new Error(`Cannot upgrade ${file}: ${res.message}`)
    }
    const validated = parseAndValidateAtif(res.jsonl, { skipSecretScan: true })
    if (!validated.ok) {
      throw new Error(`Upgraded ATIF failed validation for ${file}: ${validated.message}`)
    }

    let outFile = file
    if (file.toLowerCase().endsWith(".atif.json")) {
      outFile = `${file.slice(0, -".atif.json".length)}.atif.jsonl`
    } else if (file.toLowerCase().endsWith(".atif-e.jsonl")) {
      outFile = `${file.slice(0, -".atif-e.jsonl".length)}.atif.jsonl`
    } else if (file.toLowerCase().endsWith(".json")) {
      outFile = `${file.slice(0, -".json".length)}.atif.jsonl`
    }

    writeOwnerOnlyFile(outFile, validated.parsed.canonicalAtifJsonl, force || outFile === file)
    if (inPlace && outFile !== file && fs.existsSync(file)) {
      fs.unlinkSync(file)
    }
    upgraded += 1
    outputPaths.push(outFile)
  }

  return {
    scanned: candidates.length,
    upgraded,
    alreadyV2,
    outputPaths
  }
}

export function resolveAtifFilePath(
  selector: string | undefined,
  cwd: string = process.cwd(),
  homeDir: string = os.homedir()
): string | undefined {
  const trimmed = selector?.trim()
  if (!trimmed) return undefined
  const lower = trimmed.toLowerCase()
  const looksLikeAtif =
    lower.endsWith(".atif.jsonl") ||
    lower.endsWith(".atif-e.jsonl") ||
    lower.endsWith(".atif.json") ||
    lower.endsWith(".json")
  if (!looksLikeAtif) return undefined
  const candidate = path.resolve(cwd, expandHomePath(trimmed, homeDir))
  try {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate
    }
  } catch {
    // Ignore stat errors
  }
  return undefined
}

function extractPartsText(parts: ReadonlyArray<AtifContentPart> | undefined): string {
  if (!parts) return ""
  const chunks: Array<string> = []
  for (const part of parts) {
    if ((part.type === "text" || part.type === undefined) && typeof part.text === "string" && part.text.length > 0) {
      chunks.push(part.text)
    }
  }
  return chunks.join("\n")
}

function extractPartsReasoning(parts: ReadonlyArray<AtifContentPart> | undefined): string {
  if (!parts) return ""
  const chunks: Array<string> = []
  for (const part of parts) {
    if (part.type === "reasoning" && part.reasoning?.text && part.reasoning.text.length > 0) {
      chunks.push(part.reasoning.text)
    }
  }
  return chunks.join("\n")
}

function extractActionOutputText(output: ReadonlyArray<AtifOutputContentPart> | undefined): string {
  if (!output) return ""
  const chunks: Array<string> = []
  for (const part of output) {
    if ((part.type === "text" || part.type === undefined) && typeof part.text === "string") {
      chunks.push(part.text)
    } else if (part.data !== undefined) {
      chunks.push(JSON.stringify(part.data))
    }
  }
  return chunks.join("\n")
}

/**
 * Import an `.atif.jsonl`, `.atif-e.jsonl`, or legacy `.atif.json` trajectory file
 * into a `LoadedSession` for inspection or continuation. Never reruns historical tool calls.
 */
export function importAtifFile(filePath: string): ImportedAtifSession {
  const raw = fs.readFileSync(filePath, "utf8")
  const validated = parseAndValidateAtif(raw, { skipSecretScan: true })
  if (!validated.ok) {
    throw new Error(`Invalid ATIF trajectory (${validated.code}): ${validated.message}`)
  }
  const parsed = validated.parsed

  const trajectories = parsed.records.filter(
    (r): r is AtifTrajectoryRecord => r.type === "trajectory"
  )
  const rootTrajectory =
    trajectories.find((t) => !t.trajectory.parent_trajectory_id) ?? trajectories[0]
  const rootTrajectoryId = rootTrajectory?.trajectory_id

  const history: Array<ChatMessage> = []
  const restoredTurns: Array<RestoredSessionTurn> = []
  let turnIndex = 0
  let currentPrompt = ""
  let currentReasoning = ""
  let currentTools: Array<RestoredToolCall> = []
  let currentReply = ""

  const flushTurn = (): void => {
    if (
      currentPrompt.length === 0 &&
      currentReply.length === 0 &&
      currentTools.length === 0 &&
      currentReasoning.length === 0
    ) {
      return
    }
    restoredTurns.push({
      turn: Math.max(1, turnIndex),
      prompt: currentPrompt,
      reasoning: currentReasoning,
      tools: currentTools,
      reply: currentReply
    })
    currentPrompt = ""
    currentReasoning = ""
    currentTools = []
    currentReply = ""
  }

  for (const rec of parsed.records) {
    if (rec.type !== "step") continue
    if (rootTrajectoryId && rec.trajectory_id !== rootTrajectoryId) continue
    const step = rec.step

    const message = extractPartsText(step.content)
    const reasoning = extractPartsReasoning(step.content)

    if (step.source === "user") {
      flushTurn()
      turnIndex += 1
      currentPrompt = message
      history.push({ role: "user", content: message })
      continue
    }

    if (step.source === "system") {
      if (message.trim().length > 0) {
        history.push({ role: "system", content: message })
      }
      continue
    }

    if (step.source === "agent") {
      if (reasoning.length > 0) {
        currentReasoning =
          currentReasoning.length > 0 ? `${currentReasoning}\n${reasoning}` : reasoning
      }
      if (message.length > 0) {
        currentReply = currentReply.length > 0 ? `${currentReply}\n${message}` : message
      }

      const actions = (step.actions ?? []).filter((a) => a.type !== "internal")
      const toolCalls: Array<{
        readonly id: string
        readonly name: string
        readonly arguments: string
      }> = []
      for (const action of actions) {
        const callId = action.action_id || `call-${toolCalls.length + 1}`
        const fnName = action.name || "tool"
        const rawArgsStr = extractActionRawArguments(action, step)
        const argsStr = rawArgsStr ?? JSON.stringify(action.arguments ?? {})
        toolCalls.push({ id: callId, name: fnName, arguments: argsStr })
      }

      history.push({
        role: "assistant",
        content: message,
        ...(reasoning.length > 0 ? { reasoningContent: reasoning } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {})
      })

      for (const action of actions) {
        if (!action.output || action.output.length === 0) continue
        const callId = action.action_id || ""
        const fnName = action.name ?? "tool"
        const resContent = extractActionOutputText(action.output)
        const isError = action.errored === true || Boolean(action.error)
        const extDuration = action.extensions?.[ATIF_EXT_PSIONIC_CODE]?.["duration_ms"]
        const durationMs =
          typeof extDuration === "number" && Number.isFinite(extDuration)
            ? extDuration
            : typeof action.metrics?.duration_ms === "number" &&
                Number.isFinite(action.metrics.duration_ms)
              ? action.metrics.duration_ms
              : 0
        const matchingCall = toolCalls.find((tc) => tc.id === callId)
        history.push({
          role: "tool",
          content: resContent,
          ...(callId.length > 0 ? { toolCallId: callId } : {}),
          toolName: matchingCall?.name ?? fnName
        })
        currentTools.push({
          id: makeToolCallId(callId || `tool-${currentTools.length + 1}`),
          name: matchingCall?.name ?? fnName,
          summary: matchingCall?.arguments.slice(0, 80) ?? "",
          ok: !isError,
          preview: resContent.slice(0, 120),
          durationMs
        })
      }
    }
  }
  flushTurn()

  const nowIso = new Date().toISOString()
  return {
    summary: {
      sessionId: makeSessionId(
        parsed.externalSessionId.trim().length > 0 ? parsed.externalSessionId : "atif-session"
      ),
      filePath,
      cwd: parsed.cwd ?? process.cwd(),
      provider: parsed.sourceHarness,
      model: parsed.modelNames[0] ?? "unknown",
      startedAt: parsed.startedAt ?? nowIso,
      updatedAt: parsed.endedAt ?? parsed.startedAt ?? nowIso,
      turns: restoredTurns.length,
      firstPrompt: parsed.title,
      totalTokens: parsed.promptTokens + parsed.completionTokens
    },
    history,
    restoredTurns,
    totalInputTokens: parsed.promptTokens,
    totalOutputTokens: parsed.completionTokens,
    rawArgumentsByActionId: extractAtifRawArgumentsMap(parsed.records),
    semanticEdges: extractAtifSemanticEdges(parsed.records),
    stepSemanticMetadata: extractAtifStepSemanticMetadata(parsed.records, rootTrajectoryId)
  }
}

export function copyPathToClipboard(text: string): boolean {
  if (process.env["VITEST"] || process.env["CI"] || process.env["PSIONIC_NO_CLIPBOARD"] === "1") {
    return false
  }
  const candidates: ReadonlyArray<readonly [string, ReadonlyArray<string>]> =
    process.platform === "darwin"
      ? [["pbcopy", []]]
      : process.platform === "win32"
        ? [["clip", []]]
        : [
            ["wl-copy", []],
            ["xclip", ["-selection", "clipboard"]],
            ["xsel", ["--clipboard", "--input"]]
          ]

  for (const [cmd, args] of candidates) {
    try {
      const res = spawnSync(cmd, args, {
        input: text,
        encoding: "utf8",
        timeout: 1_500,
        stdio: ["pipe", "ignore", "ignore"]
      })
      if (res.status === 0) return true
    } catch {
      // Try next clipboard utility
    }
  }
  return false
}

export function formatExportNotice(
  exported: ExportedSessionResult,
  options: { readonly copied?: boolean | undefined; readonly subagentLabel?: string | undefined } = {}
): string {
  const schemaVer = exported.schemaVersion ?? ATIF_SCHEMA_VERSION
  const label =
    exported.format === "markdown"
      ? "Markdown"
      : exported.format === "events"
        ? `${schemaVer} Event Stream`
        : exported.format === "atif-v1"
          ? "ATIF-v1.8 JSON"
          : `${schemaVer} JSONL`
  const details: Array<string> = [
    `${exported.stepCount} ${exported.stepCount === 1 ? "step" : "steps"}`,
    `${exported.bytes.toLocaleString("en-US")} bytes`
  ]
  if (exported.subagentCount > 0) {
    details.push(
      `${exported.subagentCount} ${exported.subagentCount === 1 ? "subagent" : "subagents"}`
    )
  }
  if (exported.stepsDigest) {
    details.push(`digest ${exported.stepsDigest.slice(0, 12)}`)
  }
  if (!exported.redacted) {
    details.push("unredacted")
  }
  const targetPrefix = options.subagentLabel ? `subagent ${options.subagentLabel} ` : ""
  const clipSuffix = options.copied ? " (path copied to clipboard)" : ""
  return `Exported ${targetPrefix}${label} (${details.join(" · ")}) to ${exported.filePath}${clipSuffix}`
}
