/**
 * Canonical ATIF v2.0 types, constants, git branch detection, and `/export` CLI argument parser.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type {
  EngineSecurityAuditEvent,
  HostSandboxPolicy,
  SandboxNetworkPolicy
} from "@openagentsinc/agent/psionic-engine/PermissionService.ts"
import {
  ATIF_V2_SCHEMA_VERSION,
  type AtifAction,
  type AtifDocumentMeta,
  type AtifRecord,
  type AtifSession,
  type AtifStep,
  type AtifStepRecord,
  type AtifTrajectory,
  type AtifTrajectoryRecord
} from "@openagentsinc/shared/atif-v2.ts"
import type { ComponentTraceSpan, PolicyManifest } from "../../systemone/manifest.ts"
import type { DecisionAuditReceipt } from "../decisionGate.ts"
import type { ThreadGoal } from "../goalMode.ts"
import type { ChatMessage, ExecutionMode, ReasoningEffortProfile } from "../provider.ts"
import type { SubagentRecord } from "../subagent.ts"
import type { LoadedSession } from "../transcript.ts"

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

export const ATIF_SEMANTIC_EDGE_KIND_SET: ReadonlySet<string> = new Set(ATIF_SEMANTIC_EDGE_KINDS)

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

const UnknownJsonSchema = Schema.fromJsonString(Schema.Unknown)
export const decodeJsonUnknown = Schema.decodeUnknownOption(UnknownJsonSchema)

export const READ_TOOLS = new Set(["read", "read_file", "list", "list_dir", "env_info"])
export const SEARCH_TOOLS = new Set([
  "glob",
  "glob_files",
  "grep",
  "grep_search",
  "webfetch",
  "web_fetch"
])

export function formatUtcStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0")
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
}

export function sanitizeIdFragment(raw: string): string {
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

export function resolveShouldRedactSecrets(options: {
  readonly redact?: boolean | undefined
  readonly redactSecrets?: boolean | undefined
}): boolean {
  if (options.redactSecrets !== undefined) {
    return options.redactSecrets !== false
  }
  return options.redact !== false
}

export function parseToolArgumentsObject(rawArgs: string): {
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
