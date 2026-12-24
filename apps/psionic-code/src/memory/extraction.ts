/**
 * Layer 2 — Turn-End Memory Extraction & Fail-Closed Secret Scanner (#14769).
 *
 * Extracts typed memory facts (`user`, `feedback`, `project`, `reference`) with
 * freshness metadata (`extractedAt`, `sourceSessionId`, `turnNumber`, `confidence`),
 * rejects credential/secret patterns before any write, enforces strict write
 * confinement to `memoryDir`, and schedules non-blockingly via `TaskRuntime`.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import {
  detectSecretInMemoryText,
  sanitizeMemoryKey,
  type MemoryScope
} from "@openagentsinc/agent/verifiedMemory.ts"
import type { PsionicMemoryStore } from "../chat/memoryStore.ts"
import {
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  requestNonStreamingChatTurn,
  type ChatEndpoint,
  type ChatMessage,
  type ProviderRetryOptions
} from "../chat/provider.ts"
import type { AgentId } from "../contracts/ids.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import type { TaskRuntime, TaskState } from "../runtime/taskRuntime.ts"
import {
  normalizeFrontmatterString,
  parseYamlFrontmatter,
  safeRealpathSync
} from "../skills/discovery.ts"
import {
  buildLocalLlmMemoryExtractionMessages,
  createTimedAbortSignal,
  postLocalPsionicChatCompletionText
} from "./localLlmTransport.ts"

export { buildLocalLlmMemoryExtractionMessages, postLocalPsionicChatCompletionText }

export const MemoryFactType = Schema.Literals(["user", "feedback", "project", "reference"])
export type MemoryFactType = typeof MemoryFactType.Type

export const MEMORY_METADATA_FILENAME = "extraction-meta.json"

export interface SecretScanMatch {
  readonly category: string
  readonly matchedPreview: string
}

export interface SecretScanResult {
  readonly ok: boolean
  readonly hasSecret: boolean
  readonly matches: ReadonlyArray<SecretScanMatch>
  readonly reason?: string | undefined
}

export interface MemoryFactMetadataRecord {
  readonly type: MemoryFactType
  readonly scope: MemoryScope
  readonly key: string
  readonly extractedAt: string
  readonly sourceSessionId: string
  readonly turnNumber: number
  readonly confidence: number
  readonly expiresAt?: string | undefined
}

export interface ExtractedMemoryFact extends MemoryFactMetadataRecord {
  readonly value: string
}

export interface ExplicitMemoryFactInput {
  readonly type: MemoryFactType
  readonly scope?: MemoryScope | undefined
  readonly key?: string | undefined
  readonly value: string
  readonly confidence?: number | undefined
  readonly expiresAt?: string | undefined
}

export interface TurnSummaryForExtraction {
  readonly userPrompt: string
  readonly assistantResponse: string
  readonly sessionId: string
  readonly turnNumber: number
  readonly editedFiles?: ReadonlyArray<string> | undefined
  readonly toolNames?: ReadonlyArray<string> | undefined
  readonly hadToolError?: boolean | undefined
  readonly explicitFacts?: ReadonlyArray<ExplicitMemoryFactInput> | undefined
  readonly nowMs?: number | undefined
}

export interface ExtractTurnMemoriesOptions {
  readonly memoryStore: PsionicMemoryStore
  readonly memoryDir?: string | undefined
  readonly minConfidence?: number | undefined
  readonly maxFactsPerTurn?: number | undefined
  readonly persist?: boolean | undefined
  readonly writeMetadataFile?: boolean | undefined
}

export interface RejectedSecretFact {
  readonly key: string
  readonly type: MemoryFactType
  readonly reason: string
}

export interface TurnMemoryExtractionResult {
  readonly persisted: ReadonlyArray<ExtractedMemoryFact>
  readonly rejectedSecrets: ReadonlyArray<RejectedSecretFact>
  readonly skippedCount: number
}

const BENIGN_SECRET_PLACEHOLDERS = new Set([
  "redacted",
  "<redacted>",
  "[redacted]",
  "placeholder",
  "changeme",
  "example",
  "undefined",
  "null",
  "none",
  "true",
  "false",
  "empty",
  "required",
  "optional"
])

interface SecretPatternRule {
  readonly category: string
  readonly regex: RegExp
  readonly valueGroup?: number | undefined
}

const SECRET_SCAN_RULES: ReadonlyArray<SecretPatternRule> = [
  {
    category: "OpenAI/API key (sk-...)",
    regex: /\bsk-(?:live-|test-|proj-|ant-)?[A-Za-z0-9_-]{16,}\b/
  },
  {
    category: "Secret key (sk_live_/sk_test_)",
    regex: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/
  },
  {
    category: "OpenAgents API token (oa_...)",
    regex: /\boa_(?:live|test|at|agent|rt|sk)_[A-Za-z0-9._-]{10,}\b/
  },
  {
    category: "GitHub token",
    regex: /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}\b/
  },
  {
    category: "GitHub fine-grained token",
    regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/
  },
  {
    category: "AWS access key ID",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/
  },
  {
    category: "AWS secret access key",
    regex:
      /(?:aws_secret_access_key|awsSecretAccessKey|aws\s+secret(?:\s+access)?\s+key)\s*(?:=|:|\bis\b)\s*["']?([A-Za-z0-9/+=]{20,})["']?/i,
    valueGroup: 1
  },
  {
    category: "PEM private key",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/
  },
  {
    category: "Bearer token",
    regex: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/i
  },
  {
    category: "JWT token",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/
  },
  {
    category: "Slack token",
    regex: /\bxox[bpaors]-[A-Za-z0-9-]{12,}\b/
  },
  {
    category: "Nostr private key",
    regex: /\bnsec1[02-9ac-hj-np-z]{20,}\b/
  },
  {
    category: "Credential/password assignment",
    regex:
      /(?:^|[\s,;{("'])(?:password|passwd|pwd|db_password|admin_password|root_password|api_key|apikey|secret_key|client_secret|access_token|auth_token|private_key)\s*(?:=|:|\bis\b)\s*["']?([^\s"',;}{)]{6,})["']?/i,
    valueGroup: 1
  }
]

function redactPreview(raw: string): string {
  const clean = raw.trim()
  if (clean.length <= 6) return "***"
  return `${clean.slice(0, 4)}…[${clean.length} chars]`
}

function isBenignPlaceholder(rawValue: string): boolean {
  const trimmed = rawValue.trim().replace(/^["']|["']$/g, "")
  const lower = trimmed.toLowerCase()
  if (BENIGN_SECRET_PLACEHOLDERS.has(lower)) return true
  if (/^\*+$/.test(trimmed) || /^x+$/i.test(trimmed)) return true
  if (lower.startsWith("process.env.") || lower.startsWith("$") || lower.startsWith("${")) {
    return true
  }
  if (trimmed.startsWith("<") && trimmed.endsWith(">")) return true
  return false
}

/**
 * Fail-closed secret scanner rejecting API keys, OpenAgents/GitHub/AWS/Slack/Nostr tokens,
 * PEM private keys, Bearer headers, JWTs, and password/secret assignments before any write.
 */
export function scanForSecretPatterns(text: string): SecretScanResult {
  if (!text || text.trim().length === 0) {
    return { ok: true, hasSecret: false, matches: [] }
  }

  const matches: Array<SecretScanMatch> = []
  const seenCategories = new Set<string>()

  for (const rule of SECRET_SCAN_RULES) {
    const m = rule.regex.exec(text)
    if (!m) continue
    if (rule.valueGroup !== undefined) {
      const captured = m[rule.valueGroup] ?? ""
      if (isBenignPlaceholder(captured)) continue
    }
    if (!seenCategories.has(rule.category)) {
      seenCategories.add(rule.category)
      matches.push({
        category: rule.category,
        matchedPreview: redactPreview(m[0])
      })
    }
  }

  const upstreamLabel = detectSecretInMemoryText(text)
  if (upstreamLabel && !seenCategories.has(upstreamLabel)) {
    seenCategories.add(upstreamLabel)
    matches.push({
      category: upstreamLabel,
      matchedPreview: "***"
    })
  }

  if (matches.length === 0) {
    return { ok: true, hasSecret: false, matches: [] }
  }

  return {
    ok: false,
    hasSecret: true,
    matches,
    reason: `Blocked secret pattern (${matches.map((m) => m.category).join(", ")})`
  }
}

/**
 * Resolves a filename strictly confined inside `memoryDir`, rejecting path traversal,
 * absolute escapes, NUL bytes, and symlinks pointing outside `memoryDir`.
 */
export function resolveConfinedMemoryFilePath(memoryDir: string, relativeName: string): string {
  const cleanName = relativeName.trim()
  if (
    cleanName.length === 0 ||
    cleanName.includes("\0") ||
    path.isAbsolute(cleanName) ||
    cleanName.includes("/") ||
    cleanName.includes("\\") ||
    cleanName === "." ||
    cleanName === ".." ||
    cleanName.includes("..")
  ) {
    throw new Error(`Refusing memory write outside memoryDir: invalid filename '${relativeName}'`)
  }
  const absDir = path.resolve(memoryDir)
  fs.mkdirSync(absDir, { recursive: true, mode: 0o700 })
  const realDir = safeRealpathSync(absDir)
  const candidate = path.resolve(realDir, cleanName)
  if (!candidate.startsWith(`${realDir}${path.sep}`)) {
    throw new Error(`Refusing memory write outside memoryDir: '${candidate}' escapes '${realDir}'`)
  }
  if (fs.existsSync(candidate)) {
    const lstat = fs.lstatSync(candidate)
    if (lstat.isSymbolicLink()) {
      const realTarget = safeRealpathSync(candidate)
      if (!realTarget.startsWith(`${realDir}${path.sep}`)) {
        throw new Error(`Refusing memory write through symlink escaping memoryDir: '${candidate}'`)
      }
    }
  }
  return candidate
}

export function makeMetadataRecordKey(scope: MemoryScope, key: string): string {
  return `${scope}:${key}`
}

export function readMemoryMetadataMap(memoryDir: string): Record<string, MemoryFactMetadataRecord> {
  const absDir = path.resolve(memoryDir)
  const filePath = path.join(absDir, MEMORY_METADATA_FILENAME)
  if (!fs.existsSync(filePath)) return {}
  try {
    const realDir = safeRealpathSync(absDir)
    const realFile = safeRealpathSync(filePath)
    if (!realFile.startsWith(`${realDir}${path.sep}`)) return {}
    const raw = fs.readFileSync(realFile, "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
    const out: Record<string, MemoryFactMetadataRecord> = {}
    for (const [k, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof val !== "object" || val === null || Array.isArray(val)) continue
      const rec = val as Record<string, unknown>
      const type = rec["type"]
      const scope = rec["scope"]
      if (
        (type === "user" || type === "feedback" || type === "project" || type === "reference") &&
        (scope === "user" || scope === "project" || scope === "session") &&
        typeof rec["key"] === "string" &&
        typeof rec["extractedAt"] === "string" &&
        typeof rec["sourceSessionId"] === "string" &&
        typeof rec["turnNumber"] === "number" &&
        typeof rec["confidence"] === "number"
      ) {
        out[k] = {
          type,
          scope,
          key: rec["key"],
          extractedAt: rec["extractedAt"],
          sourceSessionId: rec["sourceSessionId"],
          turnNumber: rec["turnNumber"],
          confidence: rec["confidence"],
          ...(typeof rec["expiresAt"] === "string" ? { expiresAt: rec["expiresAt"] } : {})
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

export function writeMemoryMetadataMap(
  memoryDir: string,
  records: Readonly<Record<string, MemoryFactMetadataRecord>>
): string {
  const targetPath = resolveConfinedMemoryFilePath(memoryDir, MEMORY_METADATA_FILENAME)
  const tmpName = `.${MEMORY_METADATA_FILENAME}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  const tmpPath = resolveConfinedMemoryFilePath(memoryDir, tmpName)
  const payload = `${JSON.stringify(records, null, 2)}\n`
  fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 })
  fs.renameSync(tmpPath, targetPath)
  return targetPath
}

function defaultScopeForType(type: MemoryFactType): MemoryScope {
  return type === "user" || type === "feedback" ? "user" : "project"
}

function buildFactKey(type: MemoryFactType, value: string, explicitKey?: string): string {
  if (explicitKey && explicitKey.trim().length > 0) {
    const sanitized = sanitizeMemoryKey(explicitKey)
    if (sanitized.length > 0) return sanitized
  }
  const tokens = value
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, (url) => {
      try {
        const parsed = new URL(url)
        return `${parsed.hostname} ${parsed.pathname}`
      } catch {
        return url
      }
    })
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length >= 2)
    .slice(0, 6)
  const slug =
    tokens.length > 0
      ? tokens.join("_")
      : crypto.createHash("sha256").update(value).digest("hex").slice(0, 10)
  return sanitizeMemoryKey(`${type}_${slug}`) || `${type}_fact`
}

interface CandidateExtraction {
  readonly type: MemoryFactType
  readonly scope: MemoryScope
  readonly key: string
  readonly value: string
  readonly confidence: number
  readonly sourceClause: string
  readonly expiresAt?: string | undefined
}

function isStructuredHandoffPrompt(text: string): boolean {
  const head = text.trimStart().slice(0, 120)
  return (
    /^#\s*zeratul\.(?:handoff|micro_context)\.v\d+/i.test(head) ||
    /^<zeratul_(?:handoff|micro_context)\b/i.test(head)
  )
}

function stripCodeAndCommentNoise(text: string): string {
  // Remove fenced code blocks completely so embedded code/comments are never scraped as user rules.
  const withoutFences = text.replace(/```[\s\S]*?```/g, "\n")
  const out: Array<string> = []
  let inEmbeddedFileSlice = false
  for (const rawLine of withoutFences.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0) {
      inEmbeddedFileSlice = false
      continue
    }
    if (/^##\s+(?:Top Ranked Files|Crafted Evidence Spans|Layer-0 Quarantined)/i.test(line)) {
      inEmbeddedFileSlice = true
      continue
    }
    if (/^###\s+\S+\.[a-z0-9]{1,8}\b/i.test(line)) {
      inEmbeddedFileSlice = true
      continue
    }
    if (inEmbeddedFileSlice) continue
    // Skip JSDoc / C-style / JS / shell comments and obvious source code statements.
    if (
      /^(?:\*|\/*\*|\*\/|\/\/|import\s+|export\s+|const\s+|let\s+|var\s+|function\s+|return\s+|interface\s+|type\s+|class\s+|async\s+function\b)/.test(
        line
      )
    ) {
      continue
    }
    out.push(line)
  }
  return out.join("\n")
}

function splitPromptClauses(text: string): ReadonlyArray<string> {
  // Split on newlines or sentence boundaries while preserving URLs like https://example.com/a.b
  const cleaned = stripCodeAndCommentNoise(text)
  const lines = cleaned
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  const clauses: Array<string> = []
  for (const line of lines) {
    const parts = line
      .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
    clauses.push(...parts)
  }
  return clauses
}

function cleanFactValue(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, 280)
}

function extractHeuristicCandidates(summary: TurnSummaryForExtraction): Array<CandidateExtraction> {
  const candidates: Array<CandidateExtraction> = []
  const userText = summary.userPrompt.trim()
  if (userText.length === 0 || userText.startsWith("/") || isStructuredHandoffPrompt(userText)) {
    return candidates
  }

  const clauses = splitPromptClauses(userText)
  for (const clause of clauses) {
    if (clause.length < 10) continue

    // 1. Reference facts (URLs, external trackers, dashboards, docs channels)
    const hasUrl = /https?:\/\/[^\s)>\]]+/i.test(clause)
    const hasReferenceCue =
      /\b(docs?|documentation|dashboard|grafana|sentry|linear|jira|runbook|wiki|channel\s+#[a-z0-9_-]+|tracked\s+in|reference|portal)\b/i.test(
        clause
      )
    if (
      hasUrl ||
      (hasReferenceCue && /(?:#[a-z0-9_-]+|\b(?:ENG|LIN|JIRA|OPS)-\d+\b)/i.test(clause))
    ) {
      const value = cleanFactValue(clause)
      candidates.push({
        type: "reference",
        scope: "project",
        key: buildFactKey("reference", value),
        value,
        confidence: hasUrl ? 0.88 : 0.78,
        sourceClause: clause
      })
      continue
    }

    // 2. Feedback facts (standing rules, corrections, workflow preferences)
    // Skip ephemeral per-turn response-format preambles and one-off eval/benchmark
    // restrictions (e.g. "Do not run tools", "Do not edit files", "Reply with code only")
    // so one-off prompts never pollute persistent global user memory.
    const isEphemeralTurnConstraint =
      /^(?:reply|respond|answer)\s+(?:with\b|directly\b|briefly\b|concisely\b|in\s+\d+)/i.test(
        clause
      ) ||
      /\b(?:do not|don't|never)\s+(?:run\s+(?:any\s+)?tools?|use\s+(?:any\s+)?tools?|call\s+(?:any\s+)?tools?|edit\s+(?:any\s+)?files?|write\s+(?:any\s+)?files?|modify\s+(?:any\s+)?files?|read\s+(?:the\s+)?files?\s+yourself|run\s+(?:any\s+)?commands?)\b/i.test(
        clause
      ) ||
      /\b(?:without\s+(?:running|using|calling)\s+(?:any\s+)?tools?|code\s+only|official\s+verifier\s+tests?)\b/i.test(
        clause
      )
    if (
      !isEphemeralTurnConstraint &&
      /\b(?:always|never|don't|do not|please don't|stop\s+\w+ing|from now on|remember to|make sure to|avoid\s+\w+ing)\b/i.test(
        clause
      )
    ) {
      const value = cleanFactValue(clause)
      candidates.push({
        type: "feedback",
        scope: "user",
        key: buildFactKey("feedback", value),
        value,
        confidence: 0.85,
        sourceClause: clause
      })
      continue
    }

    // 3. User profile / preference facts
    if (
      /\b(?:i am a|i'm a|my role is|i prefer|my preferred|call me|i work on|i usually use)\b/i.test(
        clause
      )
    ) {
      const value = cleanFactValue(clause)
      candidates.push({
        type: "user",
        scope: "user",
        key: buildFactKey("user", value),
        value,
        confidence: 0.82,
        sourceClause: clause
      })
      continue
    }

    // 4. Project facts (conventions, decisions, architecture, schedules/freezes)
    if (
      /\b(?:this project uses|this repo uses|in this repo|in this project|remember that|architecture decision|convention:|project uses|we switched to|merge freeze|release freeze|test command is|build command is|api key|password|token|secret)\b/i.test(
        clause
      )
    ) {
      const value = cleanFactValue(clause)
      candidates.push({
        type: "project",
        scope: "project",
        key: buildFactKey("project", value),
        value,
        confidence: 0.8,
        sourceClause: clause
      })
    }
  }

  return candidates
}

/**
 * Determines whether a completed turn qualifies for background turn-end memory extraction.
 */
export function shouldExtractMemoriesForTurn(summary: TurnSummaryForExtraction): boolean {
  const prompt = summary.userPrompt.trim()
  if (prompt.length < 10 || prompt.startsWith("/")) return false
  if (summary.explicitFacts && summary.explicitFacts.length > 0) return true
  return extractHeuristicCandidates(summary).length > 0
}

/**
 * Extracts typed memory facts (`user`, `feedback`, `project`, `reference`) with freshness
 * metadata from a completed turn, rejecting any secret/credential patterns prior to writing
 * and confining all disk writes strictly inside `memoryDir`.
 */
export function extractTurnMemories(
  turnSummary: TurnSummaryForExtraction,
  opts: ExtractTurnMemoriesOptions
): TurnMemoryExtractionResult {
  const memoryDir = path.resolve(opts.memoryDir ?? opts.memoryStore.memoryDir)
  const minConfidence = Math.max(0, Math.min(1, opts.minConfidence ?? 0.6))
  const maxFactsPerTurn = Math.max(1, Math.floor(opts.maxFactsPerTurn ?? 4))
  const persist = opts.persist !== false
  const writeMetadata = opts.writeMetadataFile !== false && persist
  const nowMs = turnSummary.nowMs ?? Date.now()
  const extractedAt = new Date(nowMs).toISOString()

  const rawCandidates: Array<CandidateExtraction> = []
  if (turnSummary.explicitFacts && turnSummary.explicitFacts.length > 0) {
    for (const f of turnSummary.explicitFacts) {
      const cleanedVal = cleanFactValue(f.value)
      if (cleanedVal.length === 0) continue
      const scope = f.scope ?? defaultScopeForType(f.type)
      rawCandidates.push({
        type: f.type,
        scope,
        key: buildFactKey(f.type, cleanedVal, f.key),
        value: cleanedVal,
        confidence: f.confidence ?? 0.9,
        sourceClause: `${f.key ?? ""} ${f.value}`,
        ...(f.expiresAt !== undefined ? { expiresAt: f.expiresAt } : {})
      })
    }
  } else {
    rawCandidates.push(...extractHeuristicCandidates(turnSummary))
  }

  const persisted: Array<ExtractedMemoryFact> = []
  const rejectedSecrets: Array<RejectedSecretFact> = []
  let skippedCount = 0

  const existingByScopeKey = new Map(
    opts.memoryStore.listActiveFacts().map((f) => [makeMetadataRecordKey(f.scope, f.key), f])
  )
  const metadataMap = writeMetadata ? readMemoryMetadataMap(memoryDir) : {}
  let metadataDirty = false
  const seenKeysThisTurn = new Set<string>()

  for (const cand of rawCandidates) {
    if (cand.confidence < minConfidence) {
      skippedCount += 1
      continue
    }

    // Fail-closed secret scan across source clause, key, and value BEFORE any persistence
    const scanClause = scanForSecretPatterns(cand.sourceClause)
    const scanValue = scanForSecretPatterns(cand.value)
    const scanKey = scanForSecretPatterns(cand.key)
    const failedScan = !scanClause.ok
      ? scanClause
      : !scanValue.ok
        ? scanValue
        : !scanKey.ok
          ? scanKey
          : undefined
    if (failedScan) {
      rejectedSecrets.push({
        key: cand.key,
        type: cand.type,
        reason: failedScan.reason ?? "Blocked secret pattern"
      })
      continue
    }

    if (persisted.length >= maxFactsPerTurn) {
      skippedCount += 1
      continue
    }

    const scopeKey = makeMetadataRecordKey(cand.scope, cand.key)
    if (seenKeysThisTurn.has(scopeKey)) {
      skippedCount += 1
      continue
    }
    seenKeysThisTurn.add(scopeKey)

    const existing = existingByScopeKey.get(scopeKey)
    if (existing && existing.value.trim().toLowerCase() === cand.value.trim().toLowerCase()) {
      skippedCount += 1
      continue
    }

    const factRecord: ExtractedMemoryFact = {
      type: cand.type,
      scope: cand.scope,
      key: cand.key,
      value: cand.value,
      extractedAt,
      sourceSessionId: turnSummary.sessionId,
      turnNumber: turnSummary.turnNumber,
      confidence: cand.confidence,
      ...(cand.expiresAt !== undefined ? { expiresAt: cand.expiresAt } : {})
    }

    if (persist) {
      if (!opts.memoryStore.enabled) {
        skippedCount += 1
        continue
      }
      // Verify store target ledger is confined inside memoryDir
      const targetLog =
        cand.scope === "user" ? opts.memoryStore.userLogPath : opts.memoryStore.projectLogPath
      resolveConfinedMemoryFilePath(memoryDir, path.basename(targetLog))

      const receipt = existing
        ? opts.memoryStore.revise({
            scope: cand.scope,
            key: cand.key,
            value: cand.value,
            reason: "update",
            sessionId: turnSummary.sessionId
          })
        : opts.memoryStore.remember({
            scope: cand.scope,
            key: cand.key,
            value: cand.value,
            sessionId: turnSummary.sessionId
          })

      if (!receipt.ok) {
        if (receipt.error && /secret|credential|key/i.test(receipt.error)) {
          rejectedSecrets.push({
            key: cand.key,
            type: cand.type,
            reason: receipt.error
          })
        } else {
          skippedCount += 1
        }
        continue
      }

      if (writeMetadata) {
        metadataMap[scopeKey] = {
          type: factRecord.type,
          scope: factRecord.scope,
          key: factRecord.key,
          extractedAt: factRecord.extractedAt,
          sourceSessionId: factRecord.sourceSessionId,
          turnNumber: factRecord.turnNumber,
          confidence: factRecord.confidence,
          ...(factRecord.expiresAt !== undefined ? { expiresAt: factRecord.expiresAt } : {})
        }
        metadataDirty = true
      }
    }

    persisted.push(factRecord)
  }

  if (writeMetadata && metadataDirty) {
    writeMemoryMetadataMap(memoryDir, metadataMap)
  }

  return {
    persisted,
    rejectedSecrets,
    skippedCount
  }
}

/**
 * Schedules turn-end memory extraction non-blockingly on `TaskRuntime` so user turn
 * latency is unaffected while keeping all writes strictly confined to `memoryDir`.
 */
export function scheduleTurnMemoryExtraction(
  taskRuntime: TaskRuntime,
  turnSummary: TurnSummaryForExtraction,
  opts: ExtractTurnMemoriesOptions & {
    readonly ownerAgentId?: AgentId | string | undefined
    readonly onComplete?: ((result: TurnMemoryExtractionResult) => void) | undefined
  }
): TaskState | undefined {
  if (!opts.memoryStore.enabled || taskRuntime.isDisposed()) return undefined
  if (!shouldExtractMemoriesForTurn(turnSummary)) return undefined

  return taskRuntime.launchEffectTask({
    kind: "local_workflow",
    label: `Memory extraction (turn ${turnSummary.turnNumber})`,
    ownerAgentId: opts.ownerAgentId,
    run: ({ appendOutput, signal }) =>
      Effect.sync(() => {
        if (signal.aborted) {
          return { ok: true, suppressNotification: true }
        }
        const result = extractTurnMemories(turnSummary, opts)
        appendOutput(
          `Extracted ${result.persisted.length} fact(s), rejected ${result.rejectedSecrets.length} secret(s), skipped ${result.skippedCount}.\n`
        )
        try {
          opts.onComplete?.(result)
        } catch {
          // Never fail background task on observer error
        }
        return {
          ok: true,
          suppressNotification: true
        }
      })
  })
}

// ---------------------------------------------------------------------------
// Optional Local-LLM Auto-Memory Extraction (Strict Loopback Only)
// ---------------------------------------------------------------------------

export const DEFAULT_LOCAL_LLM_MEMORY_TIMEOUT_MS = 8_000

export type LocalLlmMemoryCaller = (input: {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly retryOptions: ProviderRetryOptions
  readonly signal?: AbortSignal | undefined
}) => Promise<string>

export interface LocalLlmMemoryExtractionOptions extends ExtractTurnMemoriesOptions {
  /** Local Psionic loopback endpoint (strictly validated with `isStrictLoopbackUrl`). */
  readonly endpoint?: ChatEndpoint | undefined
  /** Injectable local-LLM text completion caller (for tests or custom local runners). */
  readonly callLocalLlm?: LocalLlmMemoryCaller | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs?: number | undefined
  /** Defaults to `BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS` (0 retries). */
  readonly retryOptions?: ProviderRetryOptions | undefined
  /** When `true` (default), falls back to deterministic heuristic extraction if LLM is offline/fails. */
  readonly fallbackToHeuristics?: boolean | undefined
}

export type MemoryExtractionStrategy = "llm" | "heuristic-fallback" | "heuristic"

export interface LocalLlmTurnMemoryExtractionResult extends TurnMemoryExtractionResult {
  readonly strategy: MemoryExtractionStrategy
  readonly llmError?: string | undefined
  readonly llmCandidateCount: number
}

function extractJsonArraySlice(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = (fenced ? fenced[1]! : trimmed).trim()
  const start = candidate.indexOf("[")
  const end = candidate.lastIndexOf("]")
  if (start === -1 || end === -1 || end <= start) return undefined
  return candidate.slice(start, end + 1)
}

export function parseLocalLlmExtractedFacts(
  rawText: string
): ReadonlyArray<ExplicitMemoryFactInput> {
  const jsonSlice = extractJsonArraySlice(rawText)
  if (!jsonSlice) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonSlice)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []

  const out: Array<ExplicitMemoryFactInput> = []
  for (const item of parsed) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const rawType = typeof rec["type"] === "string" ? rec["type"].trim().toLowerCase() : ""
    if (
      rawType !== "user" &&
      rawType !== "feedback" &&
      rawType !== "project" &&
      rawType !== "reference"
    ) {
      continue
    }
    const rawValue = typeof rec["value"] === "string" ? cleanFactValue(rec["value"]) : ""
    if (rawValue.length < 4) continue
    const rawScope =
      typeof rec["scope"] === "string" ? rec["scope"].trim().toLowerCase() : undefined
    const scope: MemoryScope | undefined =
      rawScope === "user" || rawScope === "project" || rawScope === "session" ? rawScope : undefined
    const rawKey = typeof rec["key"] === "string" ? rec["key"].trim() : undefined
    const rawConf =
      typeof rec["confidence"] === "number" && Number.isFinite(rec["confidence"])
        ? Math.max(0, Math.min(1, rec["confidence"]))
        : 0.85
    const rawExpires = typeof rec["expiresAt"] === "string" ? rec["expiresAt"].trim() : undefined

    out.push({
      type: rawType,
      ...(scope !== undefined ? { scope } : {}),
      ...(rawKey && rawKey.length > 0 ? { key: rawKey } : {}),
      value: rawValue,
      confidence: rawConf,
      ...(rawExpires && rawExpires.length > 0 ? { expiresAt: rawExpires } : {})
    })
  }
  return out
}

export class MemoryExtractionError extends Data.TaggedError("MemoryExtractionError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const toMemoryExtractionError = (err: unknown): MemoryExtractionError =>
  err instanceof MemoryExtractionError
    ? err
    : new MemoryExtractionError({
        message: err instanceof Error ? err.message : String(err),
        cause: err
      })

export const extractTurnMemoriesWithLocalLlmEffect = (
  turnSummary: TurnSummaryForExtraction,
  opts: LocalLlmMemoryExtractionOptions
): Effect.Effect<LocalLlmTurnMemoryExtractionResult, MemoryExtractionError> =>
  Effect.gen(function* () {
    if (opts.endpoint && !opts.callLocalLlm) {
      if (!isStrictLoopbackUrl(opts.endpoint.baseUrl)) {
        yield* Effect.try({
          try: () =>
            assertLocalPsionicEndpointUrl(opts.endpoint!.baseUrl, {
              context: "Local-LLM memory extraction"
            }),
          catch: toMemoryExtractionError
        })
      }
      const endpoint = opts.endpoint
      const fallbackToHeuristics = opts.fallbackToHeuristics !== false
      const timeoutMs = Math.max(
        250,
        Math.floor(opts.timeoutMs ?? DEFAULT_LOCAL_LLM_MEMORY_TIMEOUT_MS)
      )
      if (turnSummary.explicitFacts && turnSummary.explicitFacts.length > 0) {
        return {
          ...extractTurnMemories(turnSummary, opts),
          strategy: "heuristic",
          llmCandidateCount: 0
        }
      }
      const prompt = turnSummary.userPrompt.trim()
      if (prompt.length < 10 || prompt.startsWith("/")) {
        return {
          persisted: [],
          rejectedSecrets: [],
          skippedCount: 0,
          strategy: "heuristic",
          llmCandidateCount: 0
        }
      }
      const messages = buildLocalLlmMemoryExtractionMessages(
        turnSummary,
        opts.memoryStore.listActiveFacts()
      )
      const timed = createTimedAbortSignal(opts.signal, timeoutMs)
      const outcome = yield* requestNonStreamingChatTurn(endpoint, messages, {
        toolChoice: "none",
        signal: timed.signal,
        fetchImpl: opts.fetchImpl
      }).pipe(
        Effect.match({
          onSuccess: (completion) => ({ ok: true as const, text: completion.text }),
          onFailure: (err) => ({
            ok: false as const,
            error: err instanceof Error ? err.message : String(err)
          })
        }),
        Effect.ensuring(Effect.sync(() => timed.cleanup()))
      )
      if (!outcome.ok) {
        if (!fallbackToHeuristics) {
          return {
            persisted: [],
            rejectedSecrets: [],
            skippedCount: 0,
            strategy: "heuristic-fallback",
            llmError: outcome.error,
            llmCandidateCount: 0
          }
        }
        return {
          ...extractTurnMemories(turnSummary, opts),
          strategy: "heuristic-fallback",
          llmError: outcome.error,
          llmCandidateCount: 0
        }
      }
      return yield* Effect.tryPromise({
        try: () =>
          extractTurnMemoriesWithLocalLlm(turnSummary, {
            ...opts,
            callLocalLlm: async () => outcome.text
          }),
        catch: toMemoryExtractionError
      })
    }
    return yield* Effect.tryPromise({
      try: () => extractTurnMemoriesWithLocalLlm(turnSummary, opts),
      catch: toMemoryExtractionError
    })
  })

/**
 * Optional local-LLM auto-memory extraction pass.
 *
 * Strictly enforces local Psionic loopback endpoints via `isStrictLoopbackUrl` and
 * `assertLocalPsionicEndpointUrl`, caps retries to `BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS`
 * (0 retries), runs every LLM-proposed fact through the fail-closed secret scanner and
 * confined memory persistence pipeline, and gracefully falls back to deterministic
 * heuristic extraction when the local server is offline or returns invalid JSON.
 */
export async function extractTurnMemoriesWithLocalLlm(
  turnSummary: TurnSummaryForExtraction,
  opts: LocalLlmMemoryExtractionOptions
): Promise<LocalLlmTurnMemoryExtractionResult> {
  const fallbackToHeuristics = opts.fallbackToHeuristics !== false
  const retryOptions: ProviderRetryOptions =
    opts.retryOptions ?? BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS
  const timeoutMs = Math.max(250, Math.floor(opts.timeoutMs ?? DEFAULT_LOCAL_LLM_MEMORY_TIMEOUT_MS))

  // Caller already supplied explicit facts — run deterministic pipeline directly
  if (turnSummary.explicitFacts && turnSummary.explicitFacts.length > 0) {
    const res = extractTurnMemories(turnSummary, opts)
    return { ...res, strategy: "heuristic", llmCandidateCount: 0 }
  }

  // Validate endpoint strictly before any network call (fail closed on remote/cloud URLs!)
  if (opts.endpoint) {
    if (!isStrictLoopbackUrl(opts.endpoint.baseUrl)) {
      assertLocalPsionicEndpointUrl(opts.endpoint.baseUrl, {
        context: "Local-LLM memory extraction"
      })
    }
  }

  if (!opts.callLocalLlm && !opts.endpoint) {
    const res = extractTurnMemories(turnSummary, opts)
    return { ...res, strategy: "heuristic", llmCandidateCount: 0 }
  }

  const prompt = turnSummary.userPrompt.trim()
  if (prompt.length < 10 || prompt.startsWith("/")) {
    return {
      persisted: [],
      rejectedSecrets: [],
      skippedCount: 0,
      strategy: "heuristic",
      llmCandidateCount: 0
    }
  }

  const messages = buildLocalLlmMemoryExtractionMessages(
    turnSummary,
    opts.memoryStore.listActiveFacts()
  )
  const timed = createTimedAbortSignal(opts.signal, timeoutMs)

  try {
    let rawResponse: string
    if (opts.callLocalLlm) {
      rawResponse = await opts.callLocalLlm({
        messages,
        retryOptions,
        signal: timed.signal
      })
    } else {
      const endpoint = opts.endpoint!
      rawResponse = await postLocalPsionicChatCompletionText(endpoint, messages, {
        context: "Local-LLM memory extraction",
        signal: timed.signal,
        fetchImpl: opts.fetchImpl
      })
    }

    const llmFacts = parseLocalLlmExtractedFacts(rawResponse)
    if (llmFacts.length === 0) {
      // Valid empty array `[]` means model explicitly found no facts; unparseable output falls back
      const hasValidArray = extractJsonArraySlice(rawResponse) !== undefined
      if (hasValidArray || !fallbackToHeuristics) {
        return {
          persisted: [],
          rejectedSecrets: [],
          skippedCount: 0,
          strategy: "llm",
          llmCandidateCount: 0
        }
      }
      const fallback = extractTurnMemories(turnSummary, opts)
      return {
        ...fallback,
        strategy: "heuristic-fallback",
        llmError: "Unparseable local-LLM extraction response",
        llmCandidateCount: 0
      }
    }

    const persistedRes = extractTurnMemories(
      {
        ...turnSummary,
        explicitFacts: llmFacts
      },
      opts
    )
    return {
      ...persistedRes,
      strategy: "llm",
      llmCandidateCount: llmFacts.length
    }
  } catch (err) {
    const llmError = err instanceof Error ? err.message : String(err)
    if (!fallbackToHeuristics) {
      return {
        persisted: [],
        rejectedSecrets: [],
        skippedCount: 0,
        strategy: "heuristic-fallback",
        llmError,
        llmCandidateCount: 0
      }
    }
    const fallback = extractTurnMemories(turnSummary, opts)
    return {
      ...fallback,
      strategy: "heuristic-fallback",
      llmError,
      llmCandidateCount: 0
    }
  } finally {
    timed.cleanup()
  }
}

/**
 * Schedules optional local-LLM turn-end memory extraction non-blockingly on `TaskRuntime`.
 */
export function scheduleTurnMemoryExtractionWithLocalLlm(
  taskRuntime: TaskRuntime,
  turnSummary: TurnSummaryForExtraction,
  opts: LocalLlmMemoryExtractionOptions & {
    readonly ownerAgentId?: AgentId | string | undefined
    readonly onComplete?: ((result: LocalLlmTurnMemoryExtractionResult) => void) | undefined
  }
): TaskState | undefined {
  if (!opts.memoryStore.enabled || taskRuntime.isDisposed()) return undefined
  const prompt = turnSummary.userPrompt.trim()
  if (prompt.length < 10 || prompt.startsWith("/")) return undefined

  return taskRuntime.launchEffectTask({
    kind: "local_workflow",
    label: `Local-LLM memory extraction (turn ${turnSummary.turnNumber})`,
    ownerAgentId: opts.ownerAgentId,
    run: ({ appendOutput, signal }) =>
      Effect.promise(async () => {
        if (signal.aborted) {
          return { ok: true, suppressNotification: true }
        }
        const result = await extractTurnMemoriesWithLocalLlm(turnSummary, {
          ...opts,
          signal
        })
        appendOutput(
          `[${result.strategy}] Extracted ${result.persisted.length} fact(s), rejected ${result.rejectedSecrets.length} secret(s), skipped ${result.skippedCount}.\n`
        )
        try {
          opts.onComplete?.(result)
        } catch {
          // Never fail background task on observer error
        }
        return { ok: true, suppressNotification: true }
      })
  })
}

// ---------------------------------------------------------------------------
// Legacy Memory Read-Compat (Strictly Read-Only — Zero Foreign File Mutations)
// ---------------------------------------------------------------------------

export type LegacyMemorySource = "claude-legacy" | "openagents-legacy"

export interface LegacyMemoryFileDescriptor {
  readonly source: LegacyMemorySource
  readonly filePath: string
  readonly projectSlug?: string | undefined
  readonly format: "markdown" | "json"
}

export interface LegacyMemoryEntry {
  readonly source: LegacyMemorySource
  readonly filePath: string
  readonly projectSlug?: string | undefined
  readonly title: string
  readonly type: MemoryFactType | "unknown"
  readonly content: string
  readonly updatedAtMs: number
  readonly readOnly: true
}

export interface ReadLegacyMemoryOptions {
  readonly homeDir?: string | undefined
  /** Optional workspace cwd; when set, prioritizes/filters project-scoped legacy dirs matching cwd. */
  readonly projectCwd?: string | undefined
  /** When `true`, include all project slugs under `~/.claude/projects/<project>/memory` regardless of `projectCwd`. */
  readonly includeAllProjects?: boolean | undefined
  readonly maxEntries?: number | undefined
  readonly maxContentChars?: number | undefined
}

function encodeLegacyProjectSlug(cwd: string): string {
  return path
    .resolve(cwd)
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
}

function matchesLegacyProjectSlug(slug: string, projectCwd: string | undefined): boolean {
  if (!projectCwd || projectCwd.trim().length === 0) return true
  const resolved = path.resolve(projectCwd)
  const encodedFull = encodeLegacyProjectSlug(resolved)
  const normalizedSlug = slug
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
  if (normalizedSlug === encodedFull) return true
  const baseName = path.basename(resolved).toLowerCase()
  if (baseName.length > 0 && normalizedSlug.endsWith(`-${baseName}`)) return true
  return false
}

function listLegacyFilesInDir(
  dir: string,
  source: LegacyMemorySource,
  projectSlug: string | undefined
): ReadonlyArray<LegacyMemoryFileDescriptor> {
  const out: Array<LegacyMemoryFileDescriptor> = []
  let entries: Array<fs.Dirent>
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue
    const lower = entry.name.toLowerCase()
    if (lower.endsWith(".md")) {
      out.push({
        source,
        filePath: path.join(dir, entry.name),
        ...(projectSlug !== undefined ? { projectSlug } : {}),
        format: "markdown"
      })
    } else if (lower === "facts.json" || lower === "memory.json") {
      out.push({
        source,
        filePath: path.join(dir, entry.name),
        ...(projectSlug !== undefined ? { projectSlug } : {}),
        format: "json"
      })
    }
  }
  return out
}

/**
 * Discover legacy memory files under `~/.claude/projects/<project>/memory` and
 * `~/.openagents/` (`memory/`, `projects/<project>/memory/`, `MEMORY.md`) strictly read-only.
 */
export function discoverLegacyMemoryFiles(
  options: ReadLegacyMemoryOptions = {}
): ReadonlyArray<LegacyMemoryFileDescriptor> {
  const home = path.resolve(options.homeDir ?? os.homedir())
  const includeAll = options.includeAllProjects === true || !options.projectCwd
  const files: Array<LegacyMemoryFileDescriptor> = []
  const seenRealPaths = new Set<string>()

  const pushUnique = (desc: LegacyMemoryFileDescriptor): void => {
    const real = safeRealpathSync(desc.filePath)
    if (seenRealPaths.has(real)) return
    seenRealPaths.add(real)
    files.push(desc)
  }

  // 1. Legacy `~/.claude/projects/*/memory/*`
  const claudeProjectsRoot = path.join(home, ".claude", "projects")
  try {
    if (fs.existsSync(claudeProjectsRoot) && fs.statSync(claudeProjectsRoot).isDirectory()) {
      const projectDirs = fs
        .readdirSync(claudeProjectsRoot, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))
      for (const proj of projectDirs) {
        if (!proj.isDirectory() && !proj.isSymbolicLink()) continue
        if (!includeAll && !matchesLegacyProjectSlug(proj.name, options.projectCwd)) continue
        const memDir = path.join(claudeProjectsRoot, proj.name, "memory")
        for (const desc of listLegacyFilesInDir(memDir, "claude-legacy", proj.name)) {
          pushUnique(desc)
        }
      }
    }
  } catch {
    // Never fail on unreadable foreign directories
  }

  // 2. Legacy `~/.openagents/memory/*`, `~/.openagents/MEMORY.md`, `~/.openagents/projects/*/memory/*`
  const oaRoot = path.join(home, ".openagents")
  const oaTopMemoryMd = path.join(oaRoot, "MEMORY.md")
  try {
    if (fs.existsSync(oaTopMemoryMd) && fs.statSync(oaTopMemoryMd).isFile()) {
      pushUnique({
        source: "openagents-legacy",
        filePath: oaTopMemoryMd,
        format: "markdown"
      })
    }
  } catch {
    // Ignore
  }

  for (const desc of listLegacyFilesInDir(
    path.join(oaRoot, "memory"),
    "openagents-legacy",
    undefined
  )) {
    pushUnique(desc)
  }

  const oaProjectsRoot = path.join(oaRoot, "projects")
  try {
    if (fs.existsSync(oaProjectsRoot) && fs.statSync(oaProjectsRoot).isDirectory()) {
      const projectDirs = fs
        .readdirSync(oaProjectsRoot, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))
      for (const proj of projectDirs) {
        if (!proj.isDirectory() && !proj.isSymbolicLink()) continue
        if (!includeAll && !matchesLegacyProjectSlug(proj.name, options.projectCwd)) continue
        const memDir = path.join(oaProjectsRoot, proj.name, "memory")
        for (const desc of listLegacyFilesInDir(memDir, "openagents-legacy", proj.name)) {
          pushUnique(desc)
        }
      }
    }
  } catch {
    // Ignore
  }

  return files
}

function normalizeLegacyMemoryType(raw: unknown): MemoryFactType | "unknown" {
  if (typeof raw !== "string") return "unknown"
  const low = raw.trim().toLowerCase()
  if (low === "user" || low === "feedback" || low === "project" || low === "reference") {
    return low
  }
  return "unknown"
}

/**
 * Read legacy memory entries from `~/.claude/projects/<project>/memory` and `~/.openagents/`
 * strictly read-only without mutating any foreign files, filtering out secret patterns.
 */
export function readLegacyMemoryEntries(
  options: ReadLegacyMemoryOptions = {}
): ReadonlyArray<LegacyMemoryEntry> {
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 64))
  const maxContentChars = Math.max(120, Math.floor(options.maxContentChars ?? 2_000))
  const descriptors = discoverLegacyMemoryFiles(options)
  const entries: Array<LegacyMemoryEntry> = []

  for (const desc of descriptors) {
    if (entries.length >= maxEntries) break
    let raw: string
    let mtimeMs = 0
    try {
      const stat = fs.statSync(desc.filePath)
      mtimeMs = stat.mtimeMs
      raw = fs.readFileSync(desc.filePath, "utf8")
    } catch {
      continue
    }
    if (raw.trim().length === 0) continue

    if (desc.format === "json") {
      try {
        const parsed: unknown = JSON.parse(raw)
        const list = Array.isArray(parsed)
          ? parsed
          : typeof parsed === "object" &&
              parsed !== null &&
              Array.isArray((parsed as Record<string, unknown>)["facts"])
            ? ((parsed as Record<string, unknown>)["facts"] as ReadonlyArray<unknown>)
            : []
        for (const item of list) {
          if (entries.length >= maxEntries) break
          if (typeof item !== "object" || item === null || Array.isArray(item)) continue
          const rec = item as Record<string, unknown>
          const title =
            typeof rec["key"] === "string"
              ? rec["key"].trim()
              : typeof rec["title"] === "string"
                ? rec["title"].trim()
                : path.basename(desc.filePath, ".json")
          const content =
            typeof rec["value"] === "string"
              ? rec["value"].trim()
              : typeof rec["content"] === "string"
                ? rec["content"].trim()
                : ""
          if (content.length === 0) continue
          if (!scanForSecretPatterns(content).ok || !scanForSecretPatterns(title).ok) continue
          entries.push({
            source: desc.source,
            filePath: desc.filePath,
            ...(desc.projectSlug !== undefined ? { projectSlug: desc.projectSlug } : {}),
            title,
            type: normalizeLegacyMemoryType(rec["type"]),
            content: content.slice(0, maxContentChars),
            updatedAtMs: mtimeMs,
            readOnly: true
          })
        }
      } catch {
        // Ignore malformed legacy JSON
      }
      continue
    }

    const { frontmatter, body } = parseYamlFrontmatter(raw)
    const trimmedBody = body.trim()
    if (trimmedBody.length === 0) continue
    if (!scanForSecretPatterns(trimmedBody).ok) continue

    const headingLine = trimmedBody
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.startsWith("#"))
      ?.replace(/^#+\s*/, "")
      .trim()

    const title =
      normalizeFrontmatterString(frontmatter["name"]) ??
      normalizeFrontmatterString(frontmatter["title"]) ??
      headingLine ??
      path.basename(desc.filePath, ".md")
    const fmType = normalizeLegacyMemoryType(frontmatter["type"])
    const fmDescription = normalizeFrontmatterString(frontmatter["description"])
    const combinedContent =
      fmDescription && !trimmedBody.includes(fmDescription)
        ? `${fmDescription}\n\n${trimmedBody}`
        : trimmedBody

    entries.push({
      source: desc.source,
      filePath: desc.filePath,
      ...(desc.projectSlug !== undefined ? { projectSlug: desc.projectSlug } : {}),
      title,
      type: fmType,
      content: combinedContent.slice(0, maxContentChars),
      updatedAtMs: mtimeMs,
      readOnly: true
    })
  }

  return entries
}
