/**
 * Path confinement, quota-banner classification, and conversation-handoff helpers
 * for `antigravityHarnessAdapter.ts` (Psionic Code v0.3+ ONLY — `#capabilities/delegates`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { redactAtifContent } from "@openagentsinc/shared/atif-traces.ts"
import {
  classifyProviderUsageLimit,
  detectAntigravitySoftQuotaStop,
  parseAntigravityQuotaErrorReset,
  type ProviderUsageLimit,
  type ProviderUsageLimitProvider
} from "@openagentsinc/shared/provider-adapter-core.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import type { PriorConversationHandoffTurn } from "../capabilities/delegates.types.ts"
import type { ChatMessage } from "../chat/provider.ts"
import type { PsionicParentForkSnapshot } from "../chat/subagent.ts"
import type {
  SubagentHarnessErrorCode,
  SubagentHarnessModelInfo
} from "../chat/subagentHarnesses.ts"

export const MAX_AGY_FS_READ_BYTES = 256 * 1024 // 256 KiB
export const MAX_ACP_TERMINAL_PREVIEW_CHARS = 4_000
export const DEFAULT_AGY_PROMPT_TIMEOUT_MS = 30 * 60 * 1000
export const MAX_ACP_SYMLINK_DEPTH = 32
export const MAX_SOFT_QUOTA_BANNER_CHARS = 600
export const DEFAULT_MAX_ACP_HANDOFF_CHARS = 12_000

const SENSITIVE_DOTDIR_NAMES = [".openagents", ".gemini", ".ssh", ".aws"] as const
const JsonRecordFromString = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeJsonRecordOpt = Schema.decodeUnknownOption(JsonRecordFromString)

export const ANTIGRAVITY_MODELS: ReadonlyArray<SubagentHarnessModelInfo> = [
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
  { id: "orchestrator", label: "Antigravity Orchestrator", aliases: ["agy-orchestrator"] }
]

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

export function asObj(val: unknown): Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {}
}

export function asStr(val: unknown): string {
  return typeof val === "string" ? val : ""
}

export function asNum(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined
}

export function extractTextFromUpdate(update: Record<string, unknown>): string {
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
    SOFT_QUOTA_COOCCURRENCE_LIMIT_RE.test(trimmed) && SOFT_QUOTA_COOCCURRENCE_RESET_RE.test(trimmed)
  if (!hasAgySoftStop && !hasStructuredQuota && !hasAnchoredBanner && !hasCooccurrence) {
    return null
  }
  return (
    classifyProviderUsageLimit({ text: trimmed, provider: options?.provider, nowMs }) ??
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

export function extractPathsFromToolArgs(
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
      return { name: tc.name, args: tc.arguments }
    })
    return {
      role: msg.role,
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
    input.priorTurns && input.priorTurns.length > 0 ? input.priorTurns : snapshotTurns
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
    const selectedGoals = goals.length <= 3 ? goals : [goals[0]!, ...goals.slice(-2)]
    headerSections.push(`User Goals:\n${selectedGoals.map((g) => `- ${g}`).join("\n")}`)
  }
  if (touchedFiles.size > 0) {
    headerSections.push(
      `Modified / Touched Files:\n${[...touchedFiles]
        .slice(0, 32)
        .map((f) => `- ${f}`)
        .join("\n")}`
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
        t.role === "tool" && t.toolName ? `tool:${sanitizeHandoffText(t.toolName)}` : t.role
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
  return { envelope, truncated, omittedChars, omittedTurns }
}
