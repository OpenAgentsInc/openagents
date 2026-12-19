/**
 * Layer 2 — Official Google Antigravity Harness (`antigravity-acp`) & Reusable ACP-to-ChatTurnEvent Bridge
 * (Psionic Code v0.3+ ONLY — strictly behind `#capabilities/delegates`, 0 bytes in v0.2).
 *
 * Drives `agy acp` (or any ACP v1/v2 stdio agent via Phase 4 `genericAcpHarness.ts`)
 * over `@openagentsinc/effect-acp`, translating live ACP `session/update` notifications
 * into Psionic Code's canonical `ChatTurnEvent` stream (`SubagentSessionLike`), with:
 *   - Parent permission-floor mapping (`mapPermissionModeToAntigravityMode`)
 *   - Approval & elicitation bridging (`session/request_permission`, `elicitation/create`)
 *   - Workspace/worktree path confinement (`isWithinAllowedWorkspaceRoots`, `isSafeWorktreeConfinedApproval`)
 *   - Diff synthesis & tool-output noise stripping (`antigravity-acp-helpers.ts`)
 *   - Session resumption (`session/load` / `session/resume`)
 *   - Quota/usage-limit classification (`classifyProviderUsageLimit`) for fallback to `psionic-cloud`
 */
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import {
  AcpProtocolError,
  type AcpClientRequestHandlers,
  type AcpSessionUpdateEnvelope
} from "@openagentsinc/effect-acp"
import { isSafeWorktreeConfinedApproval } from "@openagentsinc/agent/delegates/worktreeConfinement.ts"
import { redactAtifContent } from "@openagentsinc/shared/atif-traces.ts"
import {
  buildElicitationResponseFromAnswer,
  encodeAcpChoiceValue,
  extractAntigravitySecurityWarning,
  isDefaultAcpModelSentinel,
  mapPermissionModeToAntigravityMode,
  normalizeAntigravityPlanUpdate,
  normalizeAntigravityToolInvocation,
  parseElicitationCreateQuestion,
  stripAntigravityToolOutputNoise,
  synthesizeUnifiedDiffFromSnapshots
} from "@openagentsinc/shared/antigravity-acp-helpers.ts"
import {
  classifyProviderUsageLimit,
  detectAntigravitySoftQuotaStop,
  parseAntigravityQuotaErrorReset,
  type ProviderUsageLimit,
  type ProviderUsageLimitProvider
} from "@openagentsinc/shared/provider-adapter-core.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import type { PriorConversationHandoffTurn } from "../capabilities/delegates.types.ts"
import { makeToolCallId } from "../contracts/ids.ts"
import {
  normalizeToolApprovalDecision,
  type AgentPermissionMode,
  type StructuredToolApprovalHandler
} from "../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import type { ChatMessage, ChatTurnEvent } from "../chat/provider.ts"
import type { PsionicParentForkSnapshot, SubagentSessionLike } from "../chat/subagent.ts"
import {
  SubagentHarnessError,
  type SubagentBillingSource,
  type SubagentHarnessAdapter,
  type SubagentHarnessAvailability,
  type SubagentHarnessDispatchInput,
  type SubagentHarnessErrorCode,
  type SubagentHarnessModelInfo
} from "../chat/subagentHarnesses.ts"
import { AcpWarmProcessPool, type AcpPoolLaunchSpec } from "./antigravityPool.ts"
import {
  ANTIGRAVITY_QUOTA_CACHE_TTL_MS,
  buildSanitizedAntigravityEnv,
  formatAntigravitySetupReport,
  probeAntigravityRuntime,
  type AntigravityProbeResult,
  type AntigravityRuntimeOptions
} from "./antigravityRuntime.ts"

export const MAX_AGY_FS_READ_BYTES = 256 * 1024 // 256 KiB
export const MAX_ACP_TERMINAL_PREVIEW_CHARS = 4_000
export const DEFAULT_AGY_PROMPT_TIMEOUT_MS = 30 * 60 * 1000
export const MAX_ACP_SYMLINK_DEPTH = 32
export const MAX_SOFT_QUOTA_BANNER_CHARS = 600
export const DEFAULT_MAX_ACP_HANDOFF_CHARS = 12_000

const SENSITIVE_DOTDIR_NAMES = [".openagents", ".gemini", ".ssh", ".aws"] as const
const JsonRecordFromString = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeJsonRecordOpt = Schema.decodeUnknownOption(JsonRecordFromString)

const ANTIGRAVITY_MODELS: ReadonlyArray<SubagentHarnessModelInfo> = [
  {
    id: "gemini-helium",
    label: "Gemini Helium",
    aliases: ["helium", "google/gemini-helium", "openagents/helium"]
  },
  {
    id: "gemini-4-neon",
    label: "Gemini 4 Neon",
    aliases: ["neon", "google/gemini-4-neon", "gemini-neon"]
  },
  {
    id: "gemini-4-carbon",
    label: "Gemini 4 Carbon",
    aliases: ["carbon", "google/gemini-4-carbon", "gemini-carbon"]
  },
  {
    id: "orchestrator",
    label: "Antigravity Orchestrator",
    aliases: ["agy-orchestrator"]
  }
]

/**
 * Canonicalizes `filePath` while inspecting EVERY non-existent / dangling segment via
 * `fs.lstatSync` + `fs.readlinkSync` against its canonicalized parent directory.
 *
 * Returns `null` fail-closed on symlink loops (`ELOOP`), depth overflow, NUL bytes,
 * or unresolvable filesystem errors.
 */
export function resolveCanonicalPathSafe(
  filePath: string,
  maxDepth: number = MAX_ACP_SYMLINK_DEPTH
): string | null {
  if (!filePath || filePath.includes("\0")) return null

  const resolveStep = (
    targetAbs: string,
    depth: number,
    visitedSymlinks: ReadonlySet<string>
  ): string | null => {
    if (depth > maxDepth) return null
    try {
      return fs.realpathSync(targetAbs)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code === "ELOOP" || code === "ENAMETOOLONG") {
        return null
      }
      const parent = path.dirname(targetAbs)
      if (parent === targetAbs) {
        return targetAbs
      }
      const base = path.basename(targetAbs)
      const canonParent = resolveStep(parent, depth, visitedSymlinks)
      if (canonParent === null) return null

      const candidate = path.join(canonParent, base)
      try {
        const stat = fs.lstatSync(candidate)
        if (stat.isSymbolicLink()) {
          if (depth >= maxDepth || visitedSymlinks.has(candidate)) {
            return null
          }
          const rawLinkTarget = fs.readlinkSync(candidate)
          if (!rawLinkTarget || rawLinkTarget.includes("\0")) {
            return null
          }
          // POSIX `path_resolution(7)`: relative symlink targets resolve against the
          // physical canonical parent directory containing the symlink.
          const resolvedLinkTarget = path.resolve(canonParent, rawLinkTarget)
          const nextVisited = new Set(visitedSymlinks)
          nextVisited.add(candidate)
          return resolveStep(resolvedLinkTarget, depth + 1, nextVisited)
        }
        try {
          return fs.realpathSync(candidate)
        } catch {
          return candidate
        }
      } catch (lstatErr) {
        const lstatCode = (lstatErr as NodeJS.ErrnoException | undefined)?.code
        if (lstatCode === "ENOENT" || lstatCode === "ENOTDIR") {
          return candidate
        }
        return null
      }
    }
  }

  return resolveStep(path.resolve(filePath), 0, new Set<string>())
}

function isSubpathOrEqual(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

function hasProtectedGitSegment(targetPath: string): boolean {
  const segments = path
    .normalize(targetPath)
    .split(path.sep)
    .filter((s) => s.length > 0)
  for (let i = 0; i < segments.length; i += 1) {
    if (segments[i] !== ".git") continue
    const next = segments[i + 1]
    if (next === "hooks" || next === "config") {
      return true
    }
    if (next === "modules" || next === "worktrees") {
      for (let j = i + 2; j < segments.length; j += 1) {
        if (segments[j] === "hooks" || segments[j] === "config") {
          return true
        }
      }
    }
  }
  return false
}

export interface WorkspaceRootConfinementOptions {
  readonly homeDir?: string | undefined
  readonly cwd?: string | undefined
}

export function isSensitiveAcpProtectedPath(
  candidatePath: string,
  allowedRoots: ReadonlyArray<string> = [],
  options?: WorkspaceRootConfinementOptions
): boolean {
  if (hasProtectedGitSegment(candidatePath)) return true

  const candidateBases: Array<string> = []
  const pushBase = (raw: string | undefined) => {
    const trimmed = raw?.trim()
    if (!trimmed) return
    candidateBases.push(path.resolve(trimmed))
    const canon = resolveCanonicalPathSafe(trimmed)
    if (canon && canon !== path.resolve(trimmed)) {
      candidateBases.push(canon)
    }
  }

  pushBase(os.homedir())
  pushBase(process.env["HOME"])
  pushBase(options?.homeDir)
  for (const root of allowedRoots) {
    pushBase(root)
  }

  for (const base of candidateBases) {
    for (const dotdir of SENSITIVE_DOTDIR_NAMES) {
      const protectedDir = path.join(base, dotdir)
      if (isSubpathOrEqual(protectedDir, candidatePath)) {
        return true
      }
    }
  }

  return false
}

export function isWithinAllowedWorkspaceRoots(
  candidatePath: string,
  allowedRoots: ReadonlyArray<string>,
  options?: WorkspaceRootConfinementOptions
): boolean {
  if (!candidatePath || candidatePath.trim().length === 0 || candidatePath.includes("\0")) {
    return false
  }
  const resolvedLexical = options?.cwd
    ? path.resolve(options.cwd, candidatePath)
    : path.resolve(candidatePath)
  if (isSensitiveAcpProtectedPath(resolvedLexical, allowedRoots, options)) {
    return false
  }

  const canonCandidate = resolveCanonicalPathSafe(resolvedLexical)
  if (canonCandidate === null) {
    return false
  }
  if (isSensitiveAcpProtectedPath(canonCandidate, allowedRoots, options)) {
    return false
  }

  for (const root of allowedRoots) {
    const canonRoot = resolveCanonicalPathSafe(root)
    if (canonRoot === null) continue
    if (isSubpathOrEqual(canonRoot, canonCandidate)) {
      return true
    }
  }
  return false
}

function asObj(val: unknown): Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {}
}

function asStr(val: unknown): string {
  return typeof val === "string" ? val : ""
}

function asNum(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined
}

function extractTextFromUpdate(update: Record<string, unknown>): string {
  if (typeof update["text"] === "string") return update["text"]
  const content = update["content"]
  if (typeof content === "string") return content
  if (typeof content === "object" && content !== null && !Array.isArray(content)) {
    const cObj = content as Record<string, unknown>
    if (typeof cObj["text"] === "string") return cObj["text"]
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part
        const pObj = asObj(part)
        return typeof pObj["text"] === "string" ? pObj["text"] : ""
      })
      .join("")
  }
  return ""
}

const GEMINI_ACP_MODE_UPDATE_LINE_RE =
  /(?:^|\r?\n)\s*\[MODE_UPDATE\]\s*[A-Za-z0-9_.:-]+[ \t]*(?=\r?\n|$)/g

export function stripAcpModeUpdateNoise(rawText: string): string {
  if (!rawText || !rawText.includes("[MODE_UPDATE]")) return rawText
  if (/^\s*\[MODE_UPDATE\]\s*[A-Za-z0-9_.:-]+\s*$/.test(rawText)) {
    return ""
  }
  return rawText.replace(GEMINI_ACP_MODE_UPDATE_LINE_RE, "")
}

const SOFT_QUOTA_ANCHORED_BANNER_RE =
  /^(?:\u26A0\uFE0F?\s*|\u2717\s*|\[(?:error|warning|quota)\]\s*|error\s*[:!-]\s*|api\s+error\s*[:!-]\s*|warning\s*[:!-]\s*)?(?:you(?:'ve|\s+have)\s+(?:hit|reached|exceeded|exhausted)\s+(?:your\b|the\b)|your\s+(?:usage|rate|session|daily|weekly|monthly|plan|pro|team|model|api|claude|codex|gemini|cursor|antigravity|token|request)\s+(?:quota|limit|limits|capacity|allowance)\b|individual\s+quota\s+reached|(?:usage|rate|session|daily|weekly|monthly|spending|credit|billing|account|plan|model|api|request|token)\s+(?:quota|limit|limits|capacity)\s+(?:reached|exceeded|exhausted|hit)|quota\s+(?:exceeded|exhausted|reached)|insufficient[_\s-]*(?:quota|credits)|resource[_\s-]*exhausted|too\s+many\s+requests|no\s+capacity\s+available|model\s+capacity\s+exhausted|service\s+overloaded|overloaded_error|http(?:\/\d(?:\.\d)?)?\s*429\b|status(?:\s*code)?\s*[:=]?\s*429\b|429\s+(?:too\s+many\s+requests|rate[\s_-]*limit|resource[\s_-]*exhausted))/iu

const SOFT_QUOTA_COOCCURRENCE_LIMIT_RE =
  /\b(?:hit\s+your\s+(?:\w+\s+)?limit|reached\s+your\s+(?:\w+\s+)?limit|limit\s+(?:reached|exceeded)|quota\s+(?:reached|exceeded|exhausted)|rate[\s_-]*limit(?:ed|\s+exceeded)?|usage[\s_-]*limit|exhausted\s+your\s+(?:quota|capacity)|out\s+of\s+(?:credits|quota|usage)|insufficient[_\s-]*(?:quota|credits)|resource[_\s-]*exhausted)\b/iu

const SOFT_QUOTA_COOCCURRENCE_RESET_RE =
  /\b(?:resets?\s+(?:in|at|after|\d)|will\s+reset|try\s+again\s+(?:in|at|later)|retry\s+(?:in|after)|please\s+wait|upgrade\s+(?:your\s+)?plan|billing\s+period)\b/iu

const SOFT_QUOTA_EXPLANATORY_PROSE_RE =
  /^(?:in\s+http\b|rate\s+limiting\s+is\b|a\s+rate\s+limit\s+is\b|to\s+(?:implement|handle|avoid|fix|configure)\s+rate\b|when\s+an?\s+(?:api|server|client|endpoint)\b|here(?:'s|\s+is|\s+are)\b|sure[,!]|certainly[,!]|let(?:'s|\s+us)\b)/i

/**
 * Inspects a zero-tool soft `end_turn` completion (`<= 600` chars) for provider
 * quota/rate-limit banners across Antigravity, Gemini CLI, Claude Code, Codex, and Cursor
 * without false-positiving on multi-tool work or normal explanatory prose.
 */
export function classifySoftEndTurnUsageLimit(
  text: string,
  options?: {
    readonly provider?: ProviderUsageLimitProvider | undefined
    readonly nowMs?: number | undefined
    readonly toolCallsCount?: number | undefined
  }
): ProviderUsageLimit | null {
  if ((options?.toolCallsCount ?? 0) > 0) return null
  const trimmed = text.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_SOFT_QUOTA_BANNER_CHARS) {
    return null
  }
  if (trimmed.includes("```")) {
    return null
  }
  const nonEmptyLines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  if (nonEmptyLines.length === 0 || nonEmptyLines.length > 8) {
    return null
  }
  if (SOFT_QUOTA_EXPLANATORY_PROSE_RE.test(trimmed)) {
    return null
  }

  const nowMs = options?.nowMs ?? Date.now()
  const hasAgySoftStop = detectAntigravitySoftQuotaStop(trimmed, nowMs) !== null
  const hasStructuredQuota = parseAntigravityQuotaErrorReset({ text: trimmed, nowMs }) !== null
  const hasAnchoredBanner = SOFT_QUOTA_ANCHORED_BANNER_RE.test(trimmed)
  const hasCooccurrence =
    SOFT_QUOTA_COOCCURRENCE_LIMIT_RE.test(trimmed) &&
    SOFT_QUOTA_COOCCURRENCE_RESET_RE.test(trimmed)

  if (!hasAgySoftStop && !hasStructuredQuota && !hasAnchoredBanner && !hasCooccurrence) {
    return null
  }

  return (
    classifyProviderUsageLimit({
      text: trimmed,
      provider: options?.provider,
      nowMs
    }) ??
    classifyProviderUsageLimit({
      text: trimmed,
      provider: options?.provider,
      ending: "usage_limit",
      nowMs
    })
  )
}

export type SubagentTurnStreamFailureKind =
  | "UsageLimitFailure"
  | "ProviderFailure"
  | "SpawnFailed"
  | "Cancelled"

export interface SubagentTurnStreamFailure {
  readonly _tag: SubagentTurnStreamFailureKind
  readonly kind: SubagentTurnStreamFailureKind
  readonly harness: string
  readonly code: SubagentHarnessErrorCode
  readonly message: string
  readonly retryable: boolean
  readonly resetsAtMs?: number | null | undefined
  readonly toolCallsCount: number
  readonly usageLimit?: ProviderUsageLimit | undefined
}

export function makeSubagentTurnStreamFailure(input: {
  readonly kind: SubagentTurnStreamFailureKind
  readonly harness: string
  readonly code: SubagentHarnessErrorCode
  readonly message: string
  readonly retryable: boolean
  readonly resetsAtMs?: number | null | undefined
  readonly toolCallsCount: number
  readonly usageLimit?: ProviderUsageLimit | undefined
}): SubagentTurnStreamFailure {
  return {
    _tag: input.kind,
    kind: input.kind,
    harness: input.harness,
    code: input.code,
    message: input.message,
    retryable: input.retryable,
    ...(input.resetsAtMs !== undefined ? { resetsAtMs: input.resetsAtMs } : {}),
    toolCallsCount: input.toolCallsCount,
    ...(input.usageLimit !== undefined ? { usageLimit: input.usageLimit } : {})
  }
}

const HANDOFF_TAG_ESCAPE_RE = /<(\/?(?:prior_)?conversation_handoff)\b/gi

export function escapeConversationHandoffTags(raw: string): string {
  if (!raw) return ""
  return raw.replace(HANDOFF_TAG_ESCAPE_RE, "&lt;$1")
}

function sanitizeHandoffText(raw: string): string {
  if (!raw) return ""
  return escapeConversationHandoffTags(redactProviderSecrets(redactAtifContent(raw))).trim()
}

function extractPathsFromToolArgs(
  rawArgs: string | Readonly<Record<string, unknown>> | undefined
): ReadonlyArray<string> {
  if (!rawArgs) return []
  let rec: Readonly<Record<string, unknown>> | null = null
  if (typeof rawArgs === "string") {
    const decoded = decodeJsonRecordOpt(rawArgs)
    rec = Option.isSome(decoded) ? decoded.value : null
  } else {
    rec = rawArgs
  }
  if (!rec) return []
  const out: Array<string> = []
  for (const key of ["path", "filePath", "file_path", "TargetFile", "Path", "target_file"]) {
    const val = rec[key]
    if (typeof val === "string" && val.trim().length > 0) {
      out.push(val.trim())
    }
  }
  return out
}

export function projectChatMessagesToHandoffTurns(
  messages: ReadonlyArray<ChatMessage>,
  maxTurns?: number
): ReadonlyArray<PriorConversationHandoffTurn> {
  const relevant = messages.filter((m) => m.role !== "system")
  const sliced =
    typeof maxTurns === "number" && Number.isFinite(maxTurns) && maxTurns > 0
      ? relevant.slice(-Math.max(1, Math.floor(maxTurns) * 2))
      : relevant
  return sliced.map((msg) => {
    const modifiedFiles = new Set<string>()
    const mappedCalls = (msg.toolCalls ?? []).map((tc) => {
      for (const p of extractPathsFromToolArgs(tc.arguments)) {
        modifiedFiles.add(p)
      }
      return {
        name: tc.name,
        args: tc.arguments
      }
    })
    return {
      role: msg.role,
      // Explicitly omit reasoningContent / thoughtSignature so private CoT never leaks across harnesses.
      content: msg.content,
      ...(msg.toolName ? { toolName: msg.toolName } : {}),
      ...(mappedCalls.length > 0 ? { toolCalls: mappedCalls } : {}),
      ...(modifiedFiles.size > 0 ? { modifiedFiles: [...modifiedFiles] } : {})
    } satisfies PriorConversationHandoffTurn
  })
}

export interface SynthesizeConversationHandoffInput {
  readonly resumeSessionId?: string | undefined
  readonly loadFailureReason?: string | undefined
  readonly fallbackHandoffContext?: string | undefined
  readonly priorTurns?: ReadonlyArray<PriorConversationHandoffTurn> | undefined
  readonly parentForkSnapshot?: PsionicParentForkSnapshot | undefined
  readonly forkTurns?: number | undefined
  readonly evidenceBriefing?: string | undefined
  readonly modifiedFiles?: ReadonlyArray<string> | undefined
  readonly maxChars?: number | undefined
}

export interface SynthesizedConversationHandoff {
  readonly envelope: string
  readonly truncated: boolean
  readonly omittedChars: number
  readonly omittedTurns: number
}

export function synthesizePriorConversationHandoff(
  input: SynthesizeConversationHandoffInput
): SynthesizedConversationHandoff {
  const maxChars = Math.max(512, input.maxChars ?? DEFAULT_MAX_ACP_HANDOFF_CHARS)
  const snapshotTurns = input.parentForkSnapshot
    ? projectChatMessagesToHandoffTurns(input.parentForkSnapshot.messages, input.forkTurns)
    : []
  const allTurns: ReadonlyArray<PriorConversationHandoffTurn> =
    input.priorTurns && input.priorTurns.length > 0
      ? input.priorTurns
      : snapshotTurns

  const goals: Array<string> = []
  const touchedFiles = new Set<string>()
  for (const f of input.modifiedFiles ?? []) {
    const clean = sanitizeHandoffText(f)
    if (clean) touchedFiles.add(clean)
  }

  for (const turn of allTurns) {
    if (turn.role === "user") {
      const cleanGoal = sanitizeHandoffText(turn.content)
      if (cleanGoal.length > 0) {
        goals.push(cleanGoal.length > 400 ? `${cleanGoal.slice(0, 400)}...` : cleanGoal)
      }
    }
    for (const f of turn.modifiedFiles ?? []) {
      const clean = sanitizeHandoffText(f)
      if (clean) touchedFiles.add(clean)
    }
    for (const tc of turn.toolCalls ?? []) {
      for (const p of extractPathsFromToolArgs(tc.args)) {
        const clean = sanitizeHandoffText(p)
        if (clean) touchedFiles.add(clean)
      }
    }
  }

  const headerSections: Array<string> = []
  if (input.resumeSessionId) {
    const cleanSid = sanitizeHandoffText(input.resumeSessionId)
    const reasonNote = input.loadFailureReason
      ? ` (${sanitizeHandoffText(input.loadFailureReason).slice(0, 180)})`
      : ""
    headerSections.push(
      `Note: Prior ACP session '${cleanSid}' could not be resumed via session/load${reasonNote}; continuing in a fresh session/new with bounded handoff context.`
    )
  }

  if (goals.length > 0) {
    const selectedGoals =
      goals.length <= 3 ? goals : [goals[0]!, ...goals.slice(-2)]
    headerSections.push(
      `User Goals:\n${selectedGoals.map((g) => `- ${g}`).join("\n")}`
    )
  }

  if (touchedFiles.size > 0) {
    headerSections.push(
      `Modified / Touched Files:\n${[...touchedFiles].slice(0, 32).map((f) => `- ${f}`).join("\n")}`
    )
  }

  const findingsParts: Array<string> = []
  if (input.fallbackHandoffContext && input.fallbackHandoffContext.trim().length > 0) {
    findingsParts.push(sanitizeHandoffText(input.fallbackHandoffContext))
  }
  if (input.evidenceBriefing && input.evidenceBriefing.trim().length > 0) {
    findingsParts.push(sanitizeHandoffText(input.evidenceBriefing))
  }

  const formattedTurnLines = allTurns
    .filter((t) => t.role !== "system")
    .map((t) => {
      const roleLabel =
        t.role === "tool" && t.toolName
          ? `tool:${sanitizeHandoffText(t.toolName)}`
          : t.role
      const cleanBody = sanitizeHandoffText(t.content)
      const perTurnCap = t.role === "tool" ? 400 : 1_200
      const bodyBounded =
        cleanBody.length > perTurnCap
          ? `${cleanBody.slice(0, perTurnCap)}... [truncated ${cleanBody.length - perTurnCap} chars]`
          : cleanBody
      const callsSummary =
        t.toolCalls && t.toolCalls.length > 0
          ? ` [tools: ${t.toolCalls.map((c) => sanitizeHandoffText(c.name)).join(", ")}]`
          : ""
      return `[${roleLabel}]${callsSummary} ${bodyBounded}`.trim()
    })
    .filter((line) => line.length > 0)

  let truncated = false
  let omittedChars = 0
  let omittedTurns = 0

  const headerText = headerSections.join("\n\n")
  const findingsRaw = findingsParts.join("\n\n")

  // Reserve space for XML wrapper + truncation notice if needed
  const wrapperBudget = 240
  const bodyBudget = Math.max(256, maxChars - wrapperBudget)

  const assembleBody = (
    findingsText: string,
    turnLines: ReadonlyArray<string>,
    truncMarker?: string
  ): string => {
    const blocks: Array<string> = []
    if (headerText.length > 0) blocks.push(headerText)
    if (findingsText.length > 0) blocks.push(`Key Findings & Context:\n${findingsText}`)
    if (truncMarker) blocks.push(truncMarker)
    if (turnLines.length > 0) {
      blocks.push(`Recent Conversation Turns:\n${turnLines.join("\n")}`)
    }
    return blocks.join("\n\n")
  }

  let keptTurns = [...formattedTurnLines]
  let keptFindings = findingsRaw
  let candidateBody = assembleBody(keptFindings, keptTurns)

  while (candidateBody.length > bodyBudget && keptTurns.length > 1) {
    const dropped = keptTurns.shift()!
    omittedTurns += 1
    omittedChars += dropped.length
    truncated = true
    const marker = `[... truncated ${omittedChars} chars across ${omittedTurns} earlier turn(s) ...]`
    candidateBody = assembleBody(keptFindings, keptTurns, marker)
  }

  if (candidateBody.length > bodyBudget && keptFindings.length > 0) {
    const excess = candidateBody.length - bodyBudget + 80
    if (excess < keptFindings.length) {
      omittedChars += excess
      keptFindings = `${keptFindings.slice(0, Math.max(80, keptFindings.length - excess))}\n[... truncated ${excess} chars of handoff context ...]`
    } else {
      omittedChars += keptFindings.length
      keptFindings = `[... truncated ${keptFindings.length} chars of handoff context ...]`
    }
    truncated = true
    const marker =
      omittedTurns > 0
        ? `[... truncated ${omittedChars} chars across ${omittedTurns} earlier turn(s) ...]`
        : undefined
    candidateBody = assembleBody(keptFindings, keptTurns, marker)
  }

  if (candidateBody.length > bodyBudget) {
    const over = candidateBody.length - bodyBudget
    omittedChars += over
    truncated = true
    const sliceLen = Math.max(64, bodyBudget - 80)
    candidateBody = `${candidateBody.slice(0, sliceLen)}\n[... truncated ${omittedChars} chars ...]`
  }

  const resumedAttr = input.resumeSessionId
    ? ` resumed_from="${sanitizeHandoffText(input.resumeSessionId).replaceAll('"', "'")}"`
    : ""
  const envelope = [
    `<prior_conversation_handoff${resumedAttr} fallback="session_new" truncated="${String(truncated)}">`,
    candidateBody,
    "</prior_conversation_handoff>"
  ].join("\n")

  return {
    envelope,
    truncated,
    omittedChars,
    omittedTurns
  }
}

export interface CaptureRequestGuardOptions {
  readonly signal?: AbortSignal | undefined
  readonly isTurnActive?: (() => boolean) | undefined
  readonly getTurnGeneration?: (() => number) | undefined
  readonly getActiveSessionId?: (() => string | undefined) | undefined
  readonly requestSessionId?: string | undefined
}

/**
 * Captures the turn generation and liveness state at the start of an ACP client callback
 * (`fs/read_text_file`, `fs/write_text_file`, `session/request_permission`, `elicitation/create`)
 * and throws fail-closed if re-checked after an `await` once the turn has aborted, ended,
 * or advanced to a new generation.
 */
export function captureRequestGuard(options: CaptureRequestGuardOptions): () => void {
  const capturedGeneration = options.getTurnGeneration?.()
  return () => {
    if (options.signal?.aborted) {
      throw new AcpProtocolError({
        code: -32800,
        errorMessage: "ACP turn aborted; late callback rejected."
      })
    }
    if (options.isTurnActive && !options.isTurnActive()) {
      throw new AcpProtocolError({
        code: -32800,
        errorMessage: "ACP turn is no longer active; late callback rejected."
      })
    }
    if (
      capturedGeneration !== undefined &&
      options.getTurnGeneration &&
      options.getTurnGeneration() !== capturedGeneration
    ) {
      throw new AcpProtocolError({
        code: -32800,
        errorMessage: "ACP turn generation changed; stale callback rejected."
      })
    }
    const activeSid = options.getActiveSessionId?.()
    if (
      activeSid &&
      options.requestSessionId &&
      options.requestSessionId.length > 0 &&
      options.requestSessionId !== activeSid
    ) {
      throw new AcpProtocolError({
        code: -32800,
        errorMessage: `ACP callback sessionId '${options.requestSessionId}' does not match active session '${activeSid}'.`
      })
    }
  }
}

export interface ConfinedAcpClientHandlersOptions {
  readonly allowedRoots: ReadonlyArray<string>
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly worktreeRoot?: string | undefined
  readonly permissionMode: AgentPermissionMode
  readonly readOnly: boolean
  readonly signal?: AbortSignal | undefined
  readonly isTurnActive?: (() => boolean) | undefined
  readonly getTurnGeneration?: (() => number) | undefined
  readonly getActiveSessionId?: (() => string | undefined) | undefined
  readonly onFileWritten?: ((canonicalPath: string) => void) | undefined
  readonly getApprovalHandler: () => StructuredToolApprovalHandler | undefined
}

/**
 * Build workspace-confined ACP client callback handlers (`fs/read_text_file`,
 * `fs/write_text_file`, `session/request_permission`, `elicitation/create`).
 * Reused by both `antigravity-acp` (Phase 3) and `genericAcpHarness` (Phase 4).
 */
export function buildConfinedAcpClientHandlers(
  options: ConfinedAcpClientHandlersOptions
): AcpClientRequestHandlers {
  const fileSnapshots = new Map<string, string>()
  const baseCwd = options.worktreeRoot ?? options.cwd ?? options.allowedRoots[0]

  const makeGuard = (params: unknown): (() => void) => {
    const obj = asObj(params)
    const reqSid = asStr(obj["sessionId"])
    return captureRequestGuard({
      signal: options.signal,
      isTurnActive: options.isTurnActive,
      getTurnGeneration: options.getTurnGeneration,
      getActiveSessionId: options.getActiveSessionId,
      requestSessionId: reqSid || undefined
    })
  }

  return {
    fsReadTextFile: (params) =>
      Effect.tryPromise({
        try: async () => {
          const assertTurnCurrent = makeGuard(params)
          assertTurnCurrent()

          const obj = asObj(params)
          const rawPath = asStr(obj["path"] ?? obj["filePath"])
          if (!rawPath) {
            throw new AcpProtocolError({
              code: -32602,
              errorMessage: "fs/read_text_file requires a non-empty path."
            })
          }
          const resolvedInput = baseCwd ? path.resolve(baseCwd, rawPath) : path.resolve(rawPath)
          if (
            !isWithinAllowedWorkspaceRoots(resolvedInput, options.allowedRoots, {
              homeDir: options.homeDir,
              cwd: baseCwd
            })
          ) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' is outside allowed workspace roots or targets a protected directory.`
            })
          }
          const canonTarget = resolveCanonicalPathSafe(resolvedInput)
          if (!canonTarget) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' could not be safely canonicalized.`
            })
          }

          const stat = await fsp.stat(canonTarget)
          assertTurnCurrent()
          if (
            !isWithinAllowedWorkspaceRoots(canonTarget, options.allowedRoots, {
              homeDir: options.homeDir,
              cwd: baseCwd
            })
          ) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' escaped allowed workspace roots during read.`
            })
          }

          if (stat.size > MAX_AGY_FS_READ_BYTES) {
            const fd = await fsp.open(
              canonTarget,
              fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
            )
            try {
              const buf = Buffer.alloc(MAX_AGY_FS_READ_BYTES)
              const { bytesRead } = await fd.read(buf, 0, MAX_AGY_FS_READ_BYTES, 0)
              assertTurnCurrent()
              return { content: buf.subarray(0, bytesRead).toString("utf8"), truncated: true }
            } finally {
              await fd.close()
            }
          }
          const fd = await fsp.open(
            canonTarget,
            fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
          )
          let content: string
          try {
            content = await fd.readFile({ encoding: "utf8" })
          } finally {
            await fd.close()
          }
          assertTurnCurrent()
          fileSnapshots.set(canonTarget, content)
          return { content }
        },
        catch: (err) =>
          err instanceof AcpProtocolError
            ? err
            : new AcpProtocolError({
                code: -32002,
                errorMessage: err instanceof Error ? err.message : String(err)
              })
      }),

    fsWriteTextFile: (params) =>
      Effect.tryPromise({
        try: async () => {
          const assertTurnCurrent = makeGuard(params)
          assertTurnCurrent()

          const obj = asObj(params)
          const rawPath = asStr(obj["path"] ?? obj["filePath"])
          const content = asStr(obj["content"])
          if (options.readOnly) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: "Subagent is running in read-only mode; fs/write_text_file is forbidden."
            })
          }
          if (!rawPath) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' is outside allowed workspace roots.`
            })
          }
          const resolvedInput = baseCwd ? path.resolve(baseCwd, rawPath) : path.resolve(rawPath)
          if (
            !isWithinAllowedWorkspaceRoots(resolvedInput, options.allowedRoots, {
              homeDir: options.homeDir,
              cwd: baseCwd
            })
          ) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' is outside allowed workspace roots or targets a protected directory.`
            })
          }
          const canonTarget = resolveCanonicalPathSafe(resolvedInput)
          if (!canonTarget) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' could not be safely canonicalized.`
            })
          }

          await fsp.mkdir(path.dirname(canonTarget), { recursive: true })
          // Post-await turn-liveness cancellation fence BEFORE touching target file
          assertTurnCurrent()

          // Post-mkdir parent/leaf re-verification (closes TOCTOU symlink swaps)
          if (
            !isWithinAllowedWorkspaceRoots(canonTarget, options.allowedRoots, {
              homeDir: options.homeDir,
              cwd: baseCwd
            })
          ) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' escaped allowed workspace roots after directory creation.`
            })
          }
          try {
            const leafStat = await fsp.lstat(canonTarget)
            if (leafStat.isSymbolicLink()) {
              throw new AcpProtocolError({
                code: -32001,
                errorMessage: `Refusing to write through symbolic link leaf '${rawPath}'.`
              })
            }
          } catch (lstatErr) {
            if (lstatErr instanceof AcpProtocolError) throw lstatErr
            const code = (lstatErr as NodeJS.ErrnoException | undefined)?.code
            if (code !== "ENOENT") {
              throw lstatErr
            }
          }

          assertTurnCurrent()
          const before = fileSnapshots.get(canonTarget) ?? ""
          const writeFlags =
            fs.constants.O_WRONLY |
            fs.constants.O_CREAT |
            fs.constants.O_TRUNC |
            (fs.constants.O_NOFOLLOW ?? 0)
          const fh = await fsp.open(canonTarget, writeFlags, 0o666)
          try {
            assertTurnCurrent()
            await fh.writeFile(content, "utf8")
          } finally {
            await fh.close()
          }
          fileSnapshots.set(canonTarget, content)
          options.onFileWritten?.(canonTarget)
          const diff = synthesizeUnifiedDiffFromSnapshots(rawPath, before, content)
          return { ok: true, ...(diff ? { diff } : {}) }
        },
        catch: (err) =>
          err instanceof AcpProtocolError
            ? err
            : new AcpProtocolError({
                code: -32002,
                errorMessage: err instanceof Error ? err.message : String(err)
              })
      }),

    requestPermission: (params) =>
      Effect.promise(async () => {
        const assertTurnCurrent = makeGuard(params)
        try {
          assertTurnCurrent()
        } catch {
          return { outcome: { outcome: "cancelled" } }
        }

        const obj = asObj(params)
        const toolCall = asObj(obj["toolCall"])
        const title = asStr(toolCall["title"] ?? obj["title"] ?? "Antigravity tool permission")
        const rawInput = asObj(toolCall["rawInput"])
        const command = asStr(rawInput["command"] ?? rawInput["CommandLine"] ?? obj["command"])
        const locations = Array.isArray(toolCall["locations"]) ? toolCall["locations"] : []
        const filePaths = locations
          .map((loc) => asStr(asObj(loc)["path"]))
          .filter((p) => p.length > 0)
        const optionsList = Array.isArray(obj["options"])
          ? obj["options"].map((o) => {
              const oo = asObj(o)
              return {
                optionId: asStr(oo["optionId"]),
                name: asStr(oo["name"]),
                kind: asStr(oo["kind"])
              }
            })
          : []

        const allowOption =
          optionsList.find((o) => o.kind.includes("allow_once")) ??
          optionsList.find((o) => o.kind.includes("allow")) ??
          optionsList[0]
        const rejectOption =
          optionsList.find((o) => o.kind.includes("reject")) ??
          optionsList.find((o) => o.kind.includes("deny")) ??
          optionsList[optionsList.length - 1]

        const secWarning = extractAntigravitySecurityWarning(obj)

        // Read-only or dontAsk floor -> auto-deny mutating permissions
        if (options.readOnly || options.permissionMode === "dontAsk") {
          return {
            outcome: rejectOption
              ? { outcome: "selected", optionId: rejectOption.optionId }
              : { outcome: "cancelled" }
          }
        }

        // Bypass mode -> auto-allow unless explicit security warning
        if (options.permissionMode === "bypassPermissions" && !secWarning && allowOption) {
          return { outcome: { outcome: "selected", optionId: allowOption.optionId } }
        }

        // Worktree-confined auto-allow under acceptEdits
        if (
          options.permissionMode === "acceptEdits" &&
          options.worktreeRoot &&
          allowOption &&
          isSafeWorktreeConfinedApproval({
            toolOrTitle: title,
            commandText: command,
            filePaths,
            worktreeRoot: options.worktreeRoot,
            hasSecurityWarning: Boolean(secWarning),
            readOnlyMode: options.readOnly
          })
        ) {
          return { outcome: { outcome: "selected", optionId: allowOption.optionId } }
        }

        const handler = options.getApprovalHandler()
        if (!handler) {
          return {
            outcome: rejectOption
              ? { outcome: "selected", optionId: rejectOption.optionId }
              : { outcome: "cancelled" }
          }
        }

        const rawDecision = await handler({
          toolName: "antigravity_tool",
          summary: title,
          rawArgs: JSON.stringify({ command, filePaths, ...(secWarning ? { securityWarning: secWarning } : {}) }),
          reason: secWarning ? `Security warning: ${secWarning}` : undefined
        })
        try {
          assertTurnCurrent()
        } catch {
          return { outcome: { outcome: "cancelled" } }
        }
        const normalized = normalizeToolApprovalDecision(rawDecision)
        if (normalized.kind === "deny") {
          return {
            outcome: rejectOption
              ? { outcome: "selected", optionId: rejectOption.optionId }
              : { outcome: "cancelled" }
          }
        }
        return {
          outcome: allowOption
            ? { outcome: "selected", optionId: allowOption.optionId }
            : { outcome: "cancelled" }
        }
      }),

    elicitationCreate: (params) =>
      Effect.promise(async () => {
        const assertTurnCurrent = makeGuard(params)
        try {
          assertTurnCurrent()
        } catch {
          return { action: "decline" }
        }
        const parsed = parseElicitationCreateQuestion(asObj(params))
        const handler = options.getApprovalHandler()
        if (!parsed || !handler) {
          return { action: "decline" }
        }
        const rawDecision = await handler({
          toolName: "antigravity_question",
          summary: parsed.message,
          rawArgs: JSON.stringify({
            fields: parsed.fields.map((f) => ({ key: f.key, label: f.label, options: f.options }))
          }),
          reason: "Antigravity subagent requested clarification."
        })
        try {
          assertTurnCurrent()
        } catch {
          return { action: "decline" }
        }
        const normalized = normalizeToolApprovalDecision(rawDecision)
        if (normalized.kind === "deny") {
          return { action: "decline" }
        }
        const answerText =
          normalized.feedback?.trim() ||
          parsed.flatOptions[0] ||
          "Proceed with best judgment."
        return buildElicitationResponseFromAnswer(parsed, {
          approved: true,
          freeText: answerText
        })
      })
  }
}

export interface AcpHandoffFallbackInfo {
  readonly resumedViaHandoffFallback: true
  readonly failedSessionId: string
  readonly newSessionId: string
  readonly loadError: string
  readonly truncated: boolean
  readonly omittedChars: number
  readonly omittedTurns: number
  readonly warning: string
}

export interface AcpPromptTurnStreamOptions {
  readonly pool: AcpWarmProcessPool
  readonly launchSpec: Omit<AcpPoolLaunchSpec, "clientHandlers">
  readonly harnessId: string
  readonly providerHint?: ProviderUsageLimitProvider | undefined
  readonly model?: string | undefined
  readonly effort?: ReasoningEffortProfile | undefined
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly worktreeRoot?: string | undefined
  readonly permissionMode: AgentPermissionMode
  readonly readOnly: boolean
  readonly resumeSessionId?: string | undefined
  readonly fallbackHandoffContext?: string | undefined
  readonly priorTurns?: ReadonlyArray<PriorConversationHandoffTurn> | undefined
  readonly parentForkSnapshot?: PsionicParentForkSnapshot | undefined
  readonly forkTurns?: number | undefined
  readonly evidenceBriefing?: string | undefined
  readonly modifiedFiles?: ReadonlyArray<string> | undefined
  readonly maxHandoffChars?: number | undefined
  readonly nowMs?: (() => number) | undefined
  readonly onSessionId?: ((sessionId: string) => void) | undefined
  readonly onQuotaError?: ((resetsAtMs: number | null, usageLimit: ProviderUsageLimit) => void) | undefined
  readonly onHandoffFallback?: ((info: AcpHandoffFallbackInfo) => void) | undefined
  readonly onTurnCompleted?:
    | ((summary: {
        readonly sessionId: string
        readonly userPrompt: string
        readonly assistantText: string
        readonly modifiedFiles: ReadonlyArray<string>
        readonly resumedViaHandoffFallback: boolean
      }) => void)
    | undefined
}

/**
 * Reusable Effect `SubagentSessionLike` backed by any ACP v1/v2 stdio subprocess.
 * Shared by Official Google Antigravity (`antigravity-acp`) and Phase 4 Generic ACP Harnesses.
 */
export function createAcpSubagentSession(
  options: AcpPromptTurnStreamOptions
): SubagentSessionLike {
  let turnGenerationSeq = 0

  return {
    streamTurn: (userPrompt, turnOptions) =>
      Stream.callback<ChatTurnEvent, { readonly message: string }>((queue) =>
        Effect.gen(function* () {
          const allowedRoots = options.worktreeRoot
            ? [options.worktreeRoot]
            : [options.cwd]

          turnGenerationSeq += 1
          const currentTurnGen = turnGenerationSeq
          let turnActive = true
          let activeSessionId: string | undefined
          let fsWriteCount = 0
          const writtenFiles = new Set<string>()

          const clientHandlers = buildConfinedAcpClientHandlers({
            allowedRoots,
            cwd: options.cwd,
            homeDir: options.homeDir,
            worktreeRoot: options.worktreeRoot,
            permissionMode: options.permissionMode,
            readOnly: options.readOnly,
            signal: turnOptions?.signal,
            isTurnActive: () => turnActive,
            getTurnGeneration: () => (turnActive ? currentTurnGen : currentTurnGen + 1),
            getActiveSessionId: () => activeSessionId,
            onFileWritten: (canonPath) => {
              fsWriteCount += 1
              writtenFiles.add(canonPath)
            },
            getApprovalHandler: () => turnOptions?.onApprovalRequest
          })

          const runFiber = Effect.gen(function* () {
            const leaseResult = yield* Effect.result(
              options.pool.acquire({
                ...options.launchSpec,
                clientHandlers
              })
            )
            if (leaseResult._tag === "Failure") {
              turnActive = false
              yield* Queue.fail(
                queue,
                makeSubagentTurnStreamFailure({
                  kind: "SpawnFailed",
                  harness: options.harnessId,
                  code: "launch_failed",
                  message: `Failed to start ${options.harnessId} ACP process: ${leaseResult.failure.message}`,
                  retryable: true,
                  toolCallsCount: 0
                })
              )
              return
            }
            const lease = leaseResult.success
            let hadError = false
            let hadQuotaError = false
            let quotaResetAtMs: number | null = null
            let finalText = ""
            let finalReasoning = ""
            let inputTokens = 0
            let outputTokens = 0
            let toolCallsCount = 0
            const seenToolIds = new Set<string>()
            const toolStartedAt = new Map<string, number>()

            const onAbort = () => {
              turnActive = false
              if (activeSessionId) {
                Effect.runFork(
                  lease.client.session
                    .cancel({ sessionId: activeSessionId })
                    .pipe(Effect.ignore)
                )
              }
            }
            if (turnOptions?.signal) {
              if (turnOptions.signal.aborted) {
                turnActive = false
                yield* lease.invalidate()
                yield* Queue.fail(
                  queue,
                  makeSubagentTurnStreamFailure({
                    kind: "Cancelled",
                    harness: options.harnessId,
                    code: "protocol_error",
                    message: "Aborted before start.",
                    retryable: false,
                    toolCallsCount: 0
                  })
                )
                return
              }
              turnOptions.signal.addEventListener("abort", onAbort, { once: true })
            }

            const unregisterUpdate = lease.client.onSessionUpdate((envelope: AcpSessionUpdateEnvelope) => {
              if (activeSessionId && envelope.sessionId && envelope.sessionId !== activeSessionId) {
                return
              }
              const update = asObj(envelope.update)
              const updateMeta = asObj(update["_meta"] ?? envelope._meta)
              const isReset = updateMeta["reset"] === true
              const isRetry = updateMeta["retry"] === true
              const kind = asStr(envelope.update.sessionUpdate)

              if (kind === "agent_thought_chunk") {
                if (isReset || (isRetry && finalText.length > 0)) {
                  finalReasoning = ""
                  finalText = ""
                  Queue.offerUnsafe(queue, {
                    _tag: "SystemOneNotice",
                    component: "round_discard",
                    summary: "ACP stream retry reset",
                    latencyMs: 0,
                    fallback: true
                  })
                }
                const text = extractTextFromUpdate(update)
                if (text.length > 0) {
                  finalReasoning += text
                  Queue.offerUnsafe(queue, { _tag: "ReasoningDelta", text })
                }
                return
              }

              if (kind === "agent_message_chunk") {
                if (isReset) {
                  finalText = ""
                  Queue.offerUnsafe(queue, {
                    _tag: "SystemOneNotice",
                    component: "round_discard",
                    summary: "ACP stream retry reset",
                    latencyMs: 0,
                    fallback: true
                  })
                }
                const rawChunk = extractTextFromUpdate(update)
                const text = stripAcpModeUpdateNoise(rawChunk)
                if (text.length > 0) {
                  finalText += text
                  Queue.offerUnsafe(queue, { _tag: "Delta", text })
                }
                return
              }

              if (kind === "tool_call") {
                const normalized = normalizeAntigravityToolInvocation({
                  rawTitle: asStr(update["title"]),
                  rawKind: asStr(update["kind"]),
                  rawInput: asObj(update["rawInput"])
                })
                const id = makeToolCallId(asStr(update["toolCallId"]) || `acp-${Date.now()}`)
                if (!seenToolIds.has(id)) {
                  seenToolIds.add(id)
                  toolCallsCount += 1
                }
                toolStartedAt.set(id, Date.now())
                for (const p of extractPathsFromToolArgs(normalized.input)) {
                  writtenFiles.add(p)
                }
                Queue.offerUnsafe(queue, {
                  _tag: "ToolCallStart",
                  id,
                  name: normalized.toolName,
                  summary: normalized.title || normalized.toolName
                })
                return
              }

              if (kind === "tool_call_update") {
                const rawId = asStr(update["toolCallId"]) || "acp-tool"
                const id = makeToolCallId(rawId)
                if (!seenToolIds.has(id)) {
                  seenToolIds.add(id)
                  toolCallsCount += 1
                }
                const status = asStr(update["status"]).toLowerCase()
                const title = asStr(update["title"]) || "tool"
                const rawOutput = stripAntigravityToolOutputNoise(extractTextFromUpdate(update))
                const preview = rawOutput.slice(0, MAX_ACP_TERMINAL_PREVIEW_CHARS)

                if (status === "completed" || status === "failed" || status === "cancelled") {
                  const started = toolStartedAt.get(id) ?? Date.now()
                  toolStartedAt.delete(id)
                  Queue.offerUnsafe(queue, {
                    _tag: "ToolCallResult",
                    id,
                    name: title,
                    summary: title,
                    preview: preview || status,
                    ok: status === "completed",
                    durationMs: Math.max(0, Date.now() - started)
                  })
                } else if (preview.length > 0) {
                  Queue.offerUnsafe(queue, {
                    _tag: "ToolCallProgress",
                    id,
                    name: title,
                    detail: preview.slice(0, 160)
                  })
                }
                return
              }

              if (kind === "plan") {
                const plan = normalizeAntigravityPlanUpdate(update)
                if (plan && plan.entries.length > 0) {
                  const active =
                    plan.entries.find((s) => s.status === "in_progress") ?? plan.entries[0]!
                  Queue.offerUnsafe(queue, {
                    _tag: "SystemOneNotice",
                    component: options.harnessId,
                    summary: active.content,
                    latencyMs: 0,
                    fallback: false
                  })
                }
                return
              }

              if (kind === "usage_update") {
                const inp = asNum(update["inputTokens"] ?? update["promptTokens"])
                const outp = asNum(update["outputTokens"] ?? update["completionTokens"])
                if (inp !== undefined) inputTokens = Math.max(inputTokens, inp)
                if (outp !== undefined) outputTokens = Math.max(outputTokens, outp)
              }
            })

            try {
              const sessionCwd = options.worktreeRoot ?? options.cwd
              let resumedViaHandoffFallback = false
              let loadFailureReason: string | undefined

              if (options.resumeSessionId) {
                const rawInit = asObj(lease.initResult.raw)
                const rawCaps = asObj(
                  rawInit["agentCapabilities"] ?? rawInit["capabilities"]
                )
                const explicitlyUnsupported =
                  rawCaps["loadSession"] === false &&
                  !lease.initResult.agentCapabilities.session.resume

                if (explicitlyUnsupported) {
                  loadFailureReason = "session/load unsupported by agent capabilities"
                } else {
                  const loadRes = yield* Effect.result(
                    lease.client.session.load({
                      sessionId: options.resumeSessionId,
                      cwd: sessionCwd
                    })
                  )
                  if (loadRes._tag === "Success") {
                    activeSessionId = options.resumeSessionId
                  } else {
                    loadFailureReason = loadRes.failure.message
                  }
                }
              }

              if (!activeSessionId) {
                const createdRes = yield* Effect.result(
                  lease.client.session.new({ cwd: sessionCwd })
                )
                if (createdRes._tag === "Failure") {
                  hadError = true
                  const newErrMsg = createdRes.failure.message
                  const newQuota = classifyProviderUsageLimit({
                    text: newErrMsg,
                    provider: options.providerHint,
                    nowMs: options.nowMs?.()
                  })
                  if (newQuota) {
                    hadQuotaError = true
                    quotaResetAtMs = newQuota.resetAtMs ?? null
                    options.onQuotaError?.(quotaResetAtMs, newQuota)
                  }
                  yield* Queue.fail(
                    queue,
                    makeSubagentTurnStreamFailure({
                      kind: newQuota ? "UsageLimitFailure" : "SpawnFailed",
                      harness: options.harnessId,
                      code: newQuota ? "quota_exhausted" : "launch_failed",
                      message: `${options.harnessId} session/new failed: ${newErrMsg}`,
                      retryable: true,
                      resetsAtMs: quotaResetAtMs,
                      toolCallsCount: 0,
                      usageLimit: newQuota ?? undefined
                    })
                  )
                  return
                }
                activeSessionId = createdRes.success.sessionId
                if (options.resumeSessionId) {
                  resumedViaHandoffFallback = true
                }
              }

              const sid = activeSessionId
              options.onSessionId?.(sid)

              let promptBlocks: ReadonlyArray<Readonly<Record<string, unknown>>> = [
                { type: "text", text: userPrompt }
              ]

              if (resumedViaHandoffFallback && options.resumeSessionId) {
                const synthesized = synthesizePriorConversationHandoff({
                  resumeSessionId: options.resumeSessionId,
                  loadFailureReason,
                  fallbackHandoffContext: options.fallbackHandoffContext,
                  priorTurns: options.priorTurns,
                  parentForkSnapshot: options.parentForkSnapshot,
                  forkTurns: options.forkTurns,
                  evidenceBriefing: options.evidenceBriefing,
                  modifiedFiles: options.modifiedFiles,
                  maxChars: options.maxHandoffChars
                })
                const warning =
                  `ACP session/load failed for '${options.resumeSessionId}'` +
                  `${loadFailureReason ? ` (${loadFailureReason})` : ""}; ` +
                  `resumed on fresh session '${sid}' with <prior_conversation_handoff> (resumedViaHandoffFallback=true, truncated=${String(synthesized.truncated)}).`
                options.onHandoffFallback?.({
                  resumedViaHandoffFallback: true,
                  failedSessionId: options.resumeSessionId,
                  newSessionId: sid,
                  loadError: loadFailureReason ?? "session/load unsupported",
                  truncated: synthesized.truncated,
                  omittedChars: synthesized.omittedChars,
                  omittedTurns: synthesized.omittedTurns,
                  warning
                })
                Queue.offerUnsafe(queue, {
                  _tag: "SystemOneNotice",
                  component: options.harnessId,
                  summary: warning,
                  latencyMs: 0,
                  fallback: true
                })
                // Keep leading `/slash` commands in their own trailing ContentBlock (`gemini --acp` slash dispatch)
                if (/^\/[a-zA-Z]/.test(userPrompt.trimStart())) {
                  promptBlocks = [
                    { type: "text", text: synthesized.envelope },
                    { type: "text", text: userPrompt }
                  ]
                } else {
                  promptBlocks = [
                    { type: "text", text: `${synthesized.envelope}\n\n${userPrompt}` }
                  ]
                }
              }

              // Enforce parent permission floor on ACP session mode
              const mappedMode = options.readOnly
                ? "plan"
                : mapPermissionModeToAntigravityMode(
                    options.permissionMode === "auto" ? "default" : options.permissionMode
                  )
              yield* Effect.result(
                lease.client.session.setMode({
                  sessionId: sid,
                  modeId: mappedMode
                })
              )

              // Apply explicit model & effort config options without sending "Default" sentinels
              if (options.model && !isDefaultAcpModelSentinel(options.model)) {
                yield* Effect.result(
                  lease.client.session.setConfigOption({
                    sessionId: sid,
                    configId: "model",
                    value: encodeAcpChoiceValue(options.model)
                  })
                )
              }
              if (
                options.effort &&
                options.effort !== "auto" &&
                options.effort !== "off"
              ) {
                yield* Effect.result(
                  lease.client.session.setConfigOption({
                    sessionId: sid,
                    configId: "thought_level",
                    value: encodeAcpChoiceValue(options.effort)
                  })
                )
              }

              const promptRes = yield* Effect.result(
                lease.client.session.prompt(
                  {
                    sessionId: sid,
                    prompt: promptBlocks
                  },
                  { timeoutMs: DEFAULT_AGY_PROMPT_TIMEOUT_MS }
                )
              )

              const effectiveToolCount = toolCallsCount + fsWriteCount

              if (promptRes._tag === "Failure") {
                hadError = true
                const errMsg = promptRes.failure.message
                const quotaLimit = classifyProviderUsageLimit({
                  text: errMsg,
                  provider: options.providerHint,
                  nowMs: options.nowMs?.()
                })
                if (quotaLimit) {
                  hadQuotaError = true
                  quotaResetAtMs = quotaLimit.resetAtMs ?? null
                  options.onQuotaError?.(quotaResetAtMs, quotaLimit)
                  yield* Queue.fail(
                    queue,
                    makeSubagentTurnStreamFailure({
                      kind: "UsageLimitFailure",
                      harness: options.harnessId,
                      code: "quota_exhausted",
                      message: `${options.harnessId} quota limit reached: ${quotaLimit.message}`,
                      retryable: true,
                      resetsAtMs: quotaResetAtMs,
                      toolCallsCount: effectiveToolCount,
                      usageLimit: quotaLimit
                    })
                  )
                  return
                }
                yield* Queue.fail(
                  queue,
                  makeSubagentTurnStreamFailure({
                    kind: "ProviderFailure",
                    harness: options.harnessId,
                    code: "protocol_error",
                    message: `${options.harnessId} prompt failed: ${errMsg}`,
                    retryable: effectiveToolCount === 0,
                    toolCallsCount: effectiveToolCount
                  })
                )
                return
              }

              // Soft `stopReason: "end_turn"` quota/rate-limit banner check (0 tool calls, <= 600 chars)
              const stopReason = promptRes.success.stopReason ?? "stop"
              if (
                effectiveToolCount === 0 &&
                (stopReason === "end_turn" || stopReason === "stop" || stopReason === "")
              ) {
                const softQuota = classifySoftEndTurnUsageLimit(finalText, {
                  provider: options.providerHint,
                  nowMs: options.nowMs?.(),
                  toolCallsCount: effectiveToolCount
                })
                if (softQuota) {
                  hadError = true
                  hadQuotaError = true
                  quotaResetAtMs = softQuota.resetAtMs ?? null
                  options.onQuotaError?.(quotaResetAtMs, softQuota)
                  yield* Queue.fail(
                    queue,
                    makeSubagentTurnStreamFailure({
                      kind: "UsageLimitFailure",
                      harness: options.harnessId,
                      code: "quota_exhausted",
                      message: `${options.harnessId} quota limit reached: ${softQuota.message}`,
                      retryable: true,
                      resetsAtMs: quotaResetAtMs,
                      toolCallsCount: 0,
                      usageLimit: softQuota
                    })
                  )
                  return
                }
              }

              options.onTurnCompleted?.({
                sessionId: sid,
                userPrompt,
                assistantText: finalText,
                modifiedFiles: [...writtenFiles],
                resumedViaHandoffFallback
              })

              const usageObj = asObj(promptRes.success.usage)
              const finalIn = asNum(usageObj["inputTokens"] ?? usageObj["promptTokens"]) ?? inputTokens
              const finalOut = asNum(usageObj["outputTokens"] ?? usageObj["completionTokens"]) ?? outputTokens

              Queue.offerUnsafe(queue, {
                _tag: "Done",
                text: finalText,
                reasoning: finalReasoning,
                ...(finalIn > 0 || finalOut > 0
                  ? {
                      usage: {
                        inputTokens: finalIn,
                        outputTokens: finalOut
                      }
                    }
                  : {}),
                finishReason: stopReason
              })
              Queue.endUnsafe(queue)
            } finally {
              turnActive = false
              unregisterUpdate()
              if (turnOptions?.signal) {
                turnOptions.signal.removeEventListener("abort", onAbort)
              }
              if (hadQuotaError) {
                yield* lease.markCooldown(quotaResetAtMs)
              } else if (hadError || turnOptions?.signal?.aborted) {
                yield* lease.invalidate()
              } else {
                yield* lease.release()
              }
            }
          }).pipe(
            Effect.catchDefect((err: unknown) =>
              Queue.fail(queue, {
                message: err instanceof Error ? err.message : String(err)
              }).pipe(Effect.asVoid)
            )
          )

          yield* Effect.forkDetach(runFiber)
        })
      )
  }
}

export interface AcpExtendedDispatchInput extends SubagentHarnessDispatchInput {
  readonly fallbackHandoffContext?: string | undefined
  readonly priorTurns?: ReadonlyArray<PriorConversationHandoffTurn> | undefined
  readonly modifiedFiles?: ReadonlyArray<string> | undefined
  readonly maxHandoffChars?: number | undefined
}

export interface AcpExtendedSessionHandle {
  readonly getResumedViaHandoffFallback?: (() => boolean) | undefined
  readonly getHandoffFallbackWarning?: (() => string | undefined) | undefined
  readonly getLastHandoffInfo?: (() => AcpHandoffFallbackInfo | undefined) | undefined
}

const MAX_REMEMBERED_ACP_SESSIONS = 64

export function rememberAcpSessionTurn(
  ledger: Map<string, Array<PriorConversationHandoffTurn>>,
  sessionId: string,
  summary: {
    readonly userPrompt: string
    readonly assistantText: string
    readonly modifiedFiles: ReadonlyArray<string>
  }
): void {
  if (!sessionId) return
  let existing = ledger.get(sessionId)
  if (!existing) {
    if (ledger.size >= MAX_REMEMBERED_ACP_SESSIONS) {
      const oldestKey = ledger.keys().next().value
      if (oldestKey !== undefined) {
        ledger.delete(oldestKey)
      }
    }
    existing = []
    ledger.set(sessionId, existing)
  }
  existing.push({
    role: "user",
    content: summary.userPrompt
  })
  existing.push({
    role: "assistant",
    content: summary.assistantText,
    ...(summary.modifiedFiles.length > 0 ? { modifiedFiles: summary.modifiedFiles } : {})
  })
  if (existing.length > 24) {
    existing.splice(0, existing.length - 24)
  }
}

export interface AntigravityHarnessAdapterOptions {
  readonly runtime?: AntigravityRuntimeOptions | undefined
  readonly pool?: AcpWarmProcessPool | undefined
  readonly acpArgs?: ReadonlyArray<string> | undefined
  readonly accountSlots?: ReadonlyArray<string> | undefined
  readonly nowMs?: (() => number) | undefined
}

export interface AntigravityHarnessController {
  readonly adapter: SubagentHarnessAdapter
  readonly pool: AcpWarmProcessPool
  readonly setupReport: () => Effect.Effect<string>
  readonly dispose: () => Effect.Effect<void>
}

export function normalizeAntigravityModelArg(requested: string | undefined): string {
  const trimmed = requested?.trim()
  if (!trimmed || trimmed.length === 0 || trimmed.toLowerCase() === "inherit") {
    return "gemini-4-neon"
  }
  const lower = trimmed.toLowerCase()
  if (lower === "helium" || lower === "google/gemini-helium" || lower === "openagents/helium") {
    return "gemini-helium"
  }
  if (lower === "neon" || lower === "google/gemini-4-neon" || lower === "openagents/neon") {
    return "gemini-4-neon"
  }
  if (lower === "carbon" || lower === "google/gemini-4-carbon" || lower === "openagents/carbon") {
    return "gemini-4-carbon"
  }
  return trimmed
}

export function createAntigravityHarnessController(
  options: AntigravityHarnessAdapterOptions = {}
): AntigravityHarnessController {
  const nowMs = options.nowMs ?? (() => Date.now())
  const pool = options.pool ?? new AcpWarmProcessPool({ nowMs })
  const configuredSlots = (options.accountSlots ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  const sessionTurnHistory = new Map<string, Array<PriorConversationHandoffTurn>>()
  let cachedProbe: { readonly probe: AntigravityProbeResult; readonly atMs: number } | undefined
  let quotaCooldownUntilMs: number | null = null

  const getEffectiveCooldownUntilMs = (): number | null => {
    const now = nowMs()
    if (configuredSlots.length > 0) {
      let earliestReset: number | null = null
      for (const slot of configuredSlots) {
        if (!pool.isSlotInCooldown(slot, now)) {
          return null
        }
        const slotUntil = pool.getSlotCooldownUntilMs(slot, now)
        if (slotUntil !== null && (earliestReset === null || slotUntil < earliestReset)) {
          earliestReset = slotUntil
        }
      }
      return earliestReset
    }
    if (quotaCooldownUntilMs !== null && now < quotaCooldownUntilMs) {
      return quotaCooldownUntilMs
    }
    return null
  }

  const getProbe = (force = false): Effect.Effect<AntigravityProbeResult> =>
    Effect.gen(function* () {
      const now = nowMs()
      if (!force && cachedProbe && now - cachedProbe.atMs < ANTIGRAVITY_QUOTA_CACHE_TTL_MS) {
        return cachedProbe.probe
      }
      const probe = yield* probeAntigravityRuntime(options.runtime)
      cachedProbe = { probe, atMs: now }
      return probe
    })

  const adapter: SubagentHarnessAdapter = {
    id: "antigravity-acp",
    displayName: "Google Antigravity (ACP)",
    billingSource: "antigravity-quota" satisfies SubagentBillingSource,

    probeAvailability: () =>
      Effect.gen(function* () {
        const probe = yield* getProbe(false)
        if (!probe.ready) {
          return {
            harness: "antigravity-acp",
            displayName: "Google Antigravity (ACP)",
            ready: false,
            billingSource: "antigravity-quota",
            models: ANTIGRAVITY_MODELS,
            statusSummary: probe.authSummary,
            unavailableReason: probe.unavailableReason
          } satisfies SubagentHarnessAvailability
        }
        const activeCooldownUntil = getEffectiveCooldownUntilMs()
        if (activeCooldownUntil !== null) {
          return {
            harness: "antigravity-acp",
            displayName: "Google Antigravity (ACP)",
            ready: false,
            billingSource: "antigravity-quota",
            models: ANTIGRAVITY_MODELS,
            statusSummary: "Quota exhausted",
            quotaRemainingFraction: 0,
            quotaResetsAtMs: activeCooldownUntil,
            unavailableReason: `Antigravity quota exhausted until ${new Date(activeCooldownUntil).toISOString()}.`
          } satisfies SubagentHarnessAvailability
        }
        return {
          harness: "antigravity-acp",
          displayName: "Google Antigravity (ACP)",
          ready: true,
          billingSource: "antigravity-quota",
          models: ANTIGRAVITY_MODELS,
          statusSummary: `Antigravity v${probe.detectedVersion} · ${probe.authSummary}`
        } satisfies SubagentHarnessAvailability
      }),

    createSession: (input: SubagentHarnessDispatchInput) =>
      Effect.gen(function* () {
        const probe = yield* getProbe(false)
        if (!probe.ready || !probe.binaryPath) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: "antigravity-acp",
              code: probe.installed && !probe.authenticated ? "auth_required" : "unavailable",
              message:
                probe.unavailableReason ??
                "Google Antigravity CLI (`agy`) is not ready. Run `/delegation setup antigravity`."
            })
          )
        }
        const activeCooldownUntil = getEffectiveCooldownUntilMs()
        if (activeCooldownUntil !== null) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: "antigravity-acp",
              code: "quota_exhausted",
              message: "Google Antigravity usage quota exhausted.",
              resetsAtMs: activeCooldownUntil
            })
          )
        }

        const extInput = input as AcpExtendedDispatchInput
        const resolvedModel = normalizeAntigravityModelArg(input.target.model)
        const resolvedEffort: ReasoningEffortProfile = input.target.effort ?? "high"
        const readOnly =
          input.subagentType === "explore" ||
          input.subagentType === "plan" ||
          input.subagentType === "past_chat"

        let latestSessionId: string | undefined
        let handoffInfo: AcpHandoffFallbackInfo | undefined
        const env = buildSanitizedAntigravityEnv(options.runtime)
        const rememberedTurns = input.resumeExternalSessionId
          ? sessionTurnHistory.get(input.resumeExternalSessionId)
          : undefined

        const session = createAcpSubagentSession({
          pool,
          launchSpec: {
            command: probe.binaryPath,
            args: options.acpArgs ?? ["acp"],
            cwd: input.worktreePath ?? input.cwd,
            env,
            authMode: options.runtime?.authMode ?? "oauth_personal",
            profileMode: options.runtime?.profileMode ?? "shared",
            ...(configuredSlots.length > 0 ? { accountSlots: configuredSlots } : {})
          },
          harnessId: "antigravity-acp",
          providerHint: "google",
          model: resolvedModel,
          effort: resolvedEffort,
          cwd: input.cwd,
          homeDir: options.runtime?.homeDir,
          worktreeRoot: input.worktreePath,
          permissionMode: input.permissionMode,
          readOnly,
          resumeSessionId: input.resumeExternalSessionId,
          fallbackHandoffContext: extInput.fallbackHandoffContext,
          priorTurns: extInput.priorTurns ?? rememberedTurns,
          parentForkSnapshot: input.parentForkSnapshot,
          forkTurns: input.forkTurns,
          evidenceBriefing: input.evidenceBriefing,
          modifiedFiles: extInput.modifiedFiles,
          maxHandoffChars: extInput.maxHandoffChars,
          nowMs,
          onSessionId: (sid) => {
            latestSessionId = sid
          },
          onQuotaError: (resetsAtMs) => {
            if (configuredSlots.length === 0) {
              quotaCooldownUntilMs = resetsAtMs ?? nowMs() + 15 * 60 * 1000
            }
          },
          onHandoffFallback: (info) => {
            handoffInfo = info
          },
          onTurnCompleted: (summary) => {
            rememberAcpSessionTurn(sessionTurnHistory, summary.sessionId, summary)
          }
        })

        const handle = {
          session,
          resolvedHarness: "antigravity-acp",
          resolvedModel,
          resolvedEffort,
          billingSource: "antigravity-quota" as const,
          getExternalSessionId: () => latestSessionId,
          getEstimatedUsd: () => 0,
          getResumedViaHandoffFallback: () => Boolean(handoffInfo?.resumedViaHandoffFallback),
          getHandoffFallbackWarning: () => handoffInfo?.warning,
          getLastHandoffInfo: () => handoffInfo
        } satisfies ReturnType<SubagentHarnessAdapter["createSession"]> extends Effect.Effect<infer H, infer _E>
          ? H & AcpExtendedSessionHandle
          : never

        return handle
      })
  }

  return {
    adapter,
    pool,
    setupReport: () => getProbe(true).pipe(Effect.map(formatAntigravitySetupReport)),
    dispose: () => pool.disposeAll()
  }
}
