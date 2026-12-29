/**
 * Zeratul v0 External Structured Working Memory (`workingMemory.ts`).
 *
 * Lives in TypeScript process memory across rounds and turns independently of the
 * ephemeral `1K–4K` crafted LLM prompt:
 * - `goalSpec`: user objective, extracted target paths, acceptance checks, constraints
 * - `fileCache`: SHA-256 content-indexed line cache powering idempotent `recall(path, a, b)`
 * - `evidenceScores`: ranked candidate file paths from `oa.zealot.evidence.v2`
 * - `editHistory`: monotonic `editEpoch`, diff summaries, `oa.zealot.flag-sec.v2` findings
 * - `verificationHistory`: monotonic `verifyEpoch`, exit codes, `oa.zealot.meta-attn.v2` pruned logs
 * - `roundBudget`: round counter + read-only streak transition cue (`#13444`)
 */
import crypto from "node:crypto"
import {
  extractNormalizedInlineScriptProbe,
  extractBashCommandFromRawToolArgs,
  evaluateInlineProbeLoopBlock,
  extractVerificationScoreRatio,
  canonicalizeZeratulProbeSignature,
  formatDuplicateProbeBlockedMessage,
  isPostEditTestOrTypecheckCommand,
  type InlineProbeHistoryEntry
} from "./controllerGates.ts"
import * as Schema from "effect/Schema"
import { formatHashline } from "../../tools/workspace/hashline.ts"
import {
  collapseWhitespace,
  detectMaskedVerificationCommand as detectMaskedVerificationCommandImpl,
  extractAsciiWordsLower,
  extractFilePathsFromText,
  hasExtensionInSet,
  isAsciiDigit,
  isBlindGrepBashCommand as isBlindGrepBashCommandImpl,
  isComprehensiveSelftestCommand as isComprehensiveSelftestCommandImpl,
  isDigitsOnly,
  isEnvironmentOrScratchPrepBash as isEnvironmentOrScratchPrepBashImpl,
  isReadOnlyBashCommand as isReadOnlyBashCommandImpl,
  isScratchTempPath as isScratchTempPathImpl,
  normalizeReadOnlyBashForProbe,
  normalizeSlashes,
  splitLines,
  splitShellClauses,
  stripLeadingAppPrefix,
  stripLeadingDotSlash,
  stripMarkdownCodeFence,
  stripXmlTagBlocks
} from "./textAndShellSyntax.ts"

export const ZeratulLineRange = Schema.Struct({
  startLine: Schema.Int,
  endLine: Schema.Int
})
export interface ZeratulLineRange extends Schema.Schema.Type<typeof ZeratulLineRange> {}

export const ZeratulGoalSpec = Schema.Struct({
  objective: Schema.String,
  acceptanceCriteria: Schema.Array(Schema.String),
  targetFiles: Schema.Array(Schema.String),
  constraints: Schema.Array(Schema.String),
  steeringNotes: Schema.Array(Schema.String)
})
export interface ZeratulGoalSpec extends Schema.Schema.Type<typeof ZeratulGoalSpec> {}

export const ZeratulEvidenceEntry = Schema.Struct({
  path: Schema.String,
  score: Schema.Number,
  reason: Schema.String,
  symbolPreview: Schema.optional(Schema.String)
})
export interface ZeratulEvidenceEntry extends Schema.Schema.Type<typeof ZeratulEvidenceEntry> {}

export const ZeratulFlagSecSeverity = Schema.Literals(["warn", "high", "critical"])
export type ZeratulFlagSecSeverity = typeof ZeratulFlagSecSeverity.Type

export const ZeratulFlagSecFinding = Schema.Struct({
  path: Schema.String,
  lineNumber: Schema.Int,
  severity: ZeratulFlagSecSeverity,
  ruleId: Schema.String,
  excerpt: Schema.String,
  source: Schema.Literals(["cartridge", "systemone", "layer1"])
})
export interface ZeratulFlagSecFinding extends Schema.Schema.Type<typeof ZeratulFlagSecFinding> {}

export const ZeratulEditRecord = Schema.Struct({
  epoch: Schema.Int,
  round: Schema.Int,
  path: Schema.String,
  toolName: Schema.Literals(["edit", "write", "bash"]),
  addedLines: Schema.Int,
  removedLines: Schema.Int,
  diffSummary: Schema.String,
  diffExcerpt: Schema.String,
  securityFindings: Schema.Array(ZeratulFlagSecFinding)
})
export interface ZeratulEditRecord extends Schema.Schema.Type<typeof ZeratulEditRecord> {}

export const ZeratulVerificationRecord = Schema.Struct({
  epoch: Schema.Int,
  round: Schema.Int,
  command: Schema.String,
  exitCode: Schema.Int,
  passed: Schema.Boolean,
  maskedFailure: Schema.Boolean,
  prunedOutput: Schema.String,
  rawLineCount: Schema.Int,
  keptLineCount: Schema.Int
})
export interface ZeratulVerificationRecord extends Schema.Schema.Type<
  typeof ZeratulVerificationRecord
> {}

export const ZeratulToolOutputRecord = Schema.Struct({
  round: Schema.Int,
  toolName: Schema.String,
  commandOrTarget: Schema.String,
  ok: Schema.Boolean,
  exitCode: Schema.optional(Schema.Int),
  prunedOutput: Schema.String,
  rawLineCount: Schema.Int,
  keptLineCount: Schema.Int
})
export interface ZeratulToolOutputRecord extends Schema.Schema.Type<
  typeof ZeratulToolOutputRecord
> {}

export interface ZeratulCachedFileEntry {
  readonly path: string
  readonly sha256: string
  readonly totalLines: number
  readonly lines: ReadonlyArray<string>
  readonly symbolSkeleton: string
  readonly slicesRead: ReadonlyArray<ZeratulLineRange>
  readonly lastRequestedRange: ZeratulLineRange
  readonly lastRecalledAtRound: number
  readonly firstRecalledOrder?: number | undefined
}

export interface ZeratulRecallResult {
  readonly path: string
  readonly sha256: string
  readonly startLine: number
  readonly endLine: number
  readonly totalLines: number
  readonly alreadyInWorkingMemory: boolean
  readonly invalidated: boolean
  readonly sliceText: string
}

const READ_ONLY_TOOL_NAMES = new Set([
  "read",
  "read_file",
  "grep",
  "rg",
  "glob",
  "list",
  "ls",
  "env_info",
  "get_dynamic_tools"
])

export function detectMaskedVerificationCommand(command: string): boolean {
  return detectMaskedVerificationCommandImpl(command)
}

export function isComprehensiveSelftestCommand(command: string): boolean {
  return isComprehensiveSelftestCommandImpl(command)
}

export function isReadOnlyBashCommand(command: string): boolean {
  return isReadOnlyBashCommandImpl(command)
}

const HOMOGENEOUS_BINARY_OR_DATA_EXTS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "ico", "pdf",
  "db", "sqlite", "sqlite3", "wal", "shm", "bin", "dat", "parquet", "feather",
  "arrow", "xls", "xlsx", "ods", "npz", "npy", "pkl", "pickle", "h5", "hdf5",
  "fcstd", "stl", "step", "stp", "iges", "igs", "zip", "tar", "gz", "bz2",
  "xz", "zst", "7z", "so", "dylib", "dll", "o", "a", "wasm", "pyc"
])

export function isScratchTempPath(rawPath: string): boolean {
  return isScratchTempPathImpl(rawPath)
}

export function isHomogeneousBinaryOrDataAssetPath(rawPath: string): boolean {
  return hasExtensionInSet(rawPath, HOMOGENEOUS_BINARY_OR_DATA_EXTS)
}

export function isBlindGrepBashCommand(command: string): boolean {
  return isBlindGrepBashCommandImpl(command)
}

export function isEnvironmentOrScratchPrepBash(command: string): boolean {
  return isEnvironmentOrScratchPrepBashImpl(command)
}

function normalizeRepoPathKey(rawPath: string): string {
  return stripLeadingDotSlash(normalizeSlashes(rawPath.trim()))
}

function computeContentSha256(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex")
}

function coalesceRanges(ranges: ReadonlyArray<ZeratulLineRange>): ReadonlyArray<ZeratulLineRange> {
  if (ranges.length <= 1) return ranges
  const sorted = [...ranges].sort((a, b) =>
    a.startLine !== b.startLine ? a.startLine - b.startLine : a.endLine - b.endLine
  )
  const merged: Array<ZeratulLineRange> = [sorted[0]!]
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i]!
    const last = merged[merged.length - 1]!
    if (cur.startLine <= last.endLine + 1) {
      merged[merged.length - 1] = {
        startLine: last.startLine,
        endLine: Math.max(last.endLine, cur.endLine)
      }
    } else {
      merged.push(cur)
    }
  }
  return merged
}

function isRangeCovered(
  ranges: ReadonlyArray<ZeratulLineRange>,
  startLine: number,
  endLine: number
): boolean {
  return ranges.some((r) => r.startLine <= startLine && r.endLine >= endLine)
}

const SYMBOL_DECL_KEYWORDS = new Set([
  "function", "class", "interface", "type", "const", "enum", "def", "fn", "struct", "impl"
])

function isSymbolSignatureLine(line: string): boolean {
  const trimmed = line.trimStart()
  if (trimmed.length === 0) return false
  const parts = trimmed.split(" ").filter((p) => p.length > 0)
  let idx = 0
  if (parts[idx] === "export" || parts[idx] === "pub") idx += 1
  if (parts[idx] === "async") idx += 1
  const kw = parts[idx] ?? ""
  const name = parts[idx + 1] ?? ""
  return SYMBOL_DECL_KEYWORDS.has(kw) && name.length > 0
}

export function buildCompactSymbolSkeleton(content: string, maxLines = 28): string {
  const lines = splitLines(content)
  const out: Array<string> = []
  for (let i = 0; i < lines.length && out.length < maxLines; i += 1) {
    const line = lines[i]!
    if (isSymbolSignatureLine(line)) {
      out.push(`L${i + 1}: ${line.trim().slice(0, 110)}`)
    }
  }
  return out.join("\n")
}

export interface ParsedPromptEnvelope {
  readonly spec: ZeratulGoalSpec
  readonly environmentSnapshot?: string | undefined
  readonly inlineFiles: ReadonlyArray<{
    readonly path: string
    readonly content: string
  }>
}

function stripStepZeroLineNumbers(block: string): string {
  const rawLines = splitLines(block)
  const nonEmpty = rawLines.filter((l) => l.length > 0)
  if (nonEmpty.length === 0) return block
  const hasNlPrefix = (l: string): boolean => {
    const tabIdx = l.indexOf("\t")
    if (tabIdx <= 0) return false
    return isDigitsOnly(l.slice(0, tabIdx).trim())
  }
  if (!nonEmpty.every(hasNlPrefix)) return block
  return rawLines
    .map((l) => {
      const tabIdx = l.indexOf("\t")
      return tabIdx > 0 && isDigitsOnly(l.slice(0, tabIdx).trim()) ? l.slice(tabIdx + 1) : l
    })
    .join("\n")
}

function parseStepZeroSnapshotBlock(rawSnapshot: string): {
  readonly environmentSnapshot: string | undefined
  readonly inlineFiles: ReadonlyArray<{ readonly path: string; readonly content: string }>
} {
  const unfenced = stripMarkdownCodeFence(rawSnapshot)
  if (unfenced.length === 0) {
    return { environmentSnapshot: undefined, inlineFiles: [] }
  }

  const inlineMarker = "=== INLINE_SOURCE ==="
  const inlineIdx = unfenced.indexOf(inlineMarker)
  const headerPart = (inlineIdx >= 0 ? unfenced.slice(0, inlineIdx) : unfenced).trim()
  const inlinePart = inlineIdx >= 0 ? unfenced.slice(inlineIdx + inlineMarker.length).trim() : ""

  const inlineFiles: Array<{ readonly path: string; readonly content: string }> = []
  if (inlinePart.length > 0) {
    const inlineLines = splitLines(inlinePart)
    const headers: Array<{ readonly path: string; readonly lineIdx: number }> = []
    for (let i = 0; i < inlineLines.length; i += 1) {
      const t = inlineLines[i]!.trim()
      if (t.startsWith("---") && t.endsWith("---")) {
        const inner = t.slice(3, -3).trim()
        if (inner.startsWith("FILE:")) {
          const p = inner.slice(5).trim()
          if (p.length > 0) headers.push({ path: p, lineIdx: i })
        }
      }
    }
    for (let i = 0; i < headers.length && inlineFiles.length < 12; i += 1) {
      const cur = headers[i]!
      const nextIdx = headers[i + 1]?.lineIdx ?? inlineLines.length
      const rawBody = inlineLines.slice(cur.lineIdx + 1, nextIdx).join("\n").trim()
      const cleanRel = normalizeRepoPathKey(stripLeadingAppPrefix(cur.path))
      if (cleanRel.length > 0 && rawBody.length > 0 && rawBody.length <= 64 * 1024) {
        inlineFiles.push({
          path: cleanRel,
          content: stripStepZeroLineNumbers(rawBody)
        })
      }
    }
  }

  return {
    environmentSnapshot: headerPart.length > 0 ? headerPart.slice(0, 2_400) : undefined,
    inlineFiles
  }
}

function stripInjectedSkillsCatalogPreamble(prompt: string): string {
  const withoutReminders = stripXmlTagBlocks(prompt, ["system-reminder"]).trim()
  const lines = splitLines(withoutReminders)
  const firstLower = (lines[0] ?? "").trim().toLowerCase()
  if (!firstLower.startsWith("## available skills") && !firstLower.startsWith("## skills")) {
    return withoutReminders
  }
  let idx = 1
  let sawSkillItem = false
  while (idx < lines.length) {
    const line = lines[idx]!.trim()
    if (line.length === 0) {
      idx += 1
      if (sawSkillItem) {
        while (idx < lines.length && lines[idx]!.trim().length === 0) idx += 1
        break
      }
      continue
    }
    const lower = line.toLowerCase()
    const isRootAlias =
      lower.startsWith("r") &&
      lower.includes("=") &&
      isDigitsOnly(lower.slice(1, lower.indexOf("=")).trim())
    if (
      lower.startsWith("note: ") ||
      lower.startsWith("warning: ") ||
      lower.startsWith("invoke a skill") ||
      lower.startsWith("call `skill(") ||
      lower.startsWith("### skill") ||
      lower.startsWith("### added skills") ||
      lower.startsWith("### removed skills") ||
      lower.startsWith("### updated skills") ||
      isRootAlias
    ) {
      idx += 1
      continue
    }
    if (line.startsWith("- ") || line.startsWith("* ")) {
      sawSkillItem = true
      idx += 1
      continue
    }
    break
  }
  const remainder = lines.slice(idx).join("\n").trim()
  return remainder.length > 0 ? remainder : withoutReminders
}

function stripBulletOrNumberPrefix(line: string): string | undefined {
  if (line.startsWith("- ") || line.startsWith("* ")) {
    return line.slice(2).trim()
  }
  let i = 0
  while (i < line.length && isAsciiDigit(line.charCodeAt(i))) i += 1
  if (i > 0 && line[i] === "." && line[i + 1] === " ") {
    return line.slice(i + 2).trim()
  }
  return undefined
}

const CONSTRAINT_KEYWORDS: ReadonlyArray<string> = [
  "must", "never", "do not", "don't", "without", "only", "strictly"
]

const VERIFY_MENTION_TOKENS: ReadonlyArray<string> = [
  "pnpm", "npm", "vitest", "pytest", "cargo", "go test", "make test", "benchmark.py", "setup.py"
]

export function parseStructuredPromptEnvelope(prompt: string): ParsedPromptEnvelope {
  const clean = stripInjectedSkillsCatalogPreamble(prompt)
  const taskMarker = "Task Instruction:"
  const snapMarker = "[Step-0 Container Snapshot]"
  const taskIdx = clean.indexOf(taskMarker)
  const snapIdx = clean.indexOf(snapMarker)

  let objectiveSource = clean
  let environmentSnapshot: string | undefined
  let inlineFiles: ReadonlyArray<{ readonly path: string; readonly content: string }> = []

  if (snapIdx >= 0) {
    const afterSnap = clean.slice(snapIdx + snapMarker.length)
    const extraMarker = "\nAdditional Operator Guidance:"
    const extraIdx = afterSnap.indexOf(extraMarker)
    const rawSnap = extraIdx >= 0 ? afterSnap.slice(0, extraIdx) : afterSnap
    const parsedSnap = parseStepZeroSnapshotBlock(rawSnap)
    environmentSnapshot = parsedSnap.environmentSnapshot
    inlineFiles = parsedSnap.inlineFiles
  }

  if (taskIdx >= 0) {
    const preamble = clean.slice(0, taskIdx).trim()
    const compactHeaderLines = splitLines(preamble)
      .map((l) => l.trim())
      .filter(
        (l) =>
          l.startsWith("- Working directory") ||
          l.startsWith("- Compose Project") ||
          l.startsWith("- VNC Bridge") ||
          l.startsWith("- Turn budget:") ||
          l.startsWith("- Small initial workspace files")
      )
      .map((l) => (l.length > 200 ? `${l.slice(0, 197)}...` : l))
    const instructionEnd = snapIdx > taskIdx ? snapIdx : clean.length
    const instructionBody = clean.slice(taskIdx + taskMarker.length, instructionEnd).trim()
    objectiveSource =
      compactHeaderLines.length > 0
        ? `${compactHeaderLines.join("\n")}\n\n${instructionBody}`
        : instructionBody
  } else if (snapIdx > 0) {
    objectiveSource = clean.slice(0, snapIdx).trim()
  }

  const fileMatches = new Set<string>()
  for (const p of extractFilePathsFromText(objectiveSource, { requireSlash: true, excludeTmp: true })) {
    fileMatches.add(normalizeRepoPathKey(stripLeadingAppPrefix(p)))
  }
  for (const inlined of inlineFiles) {
    fileMatches.add(inlined.path)
  }

  const acceptanceCriteria: Array<string> = []
  const constraints: Array<string> = []
  for (const rawLine of splitLines(objectiveSource)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const bulletItem = stripBulletOrNumberPrefix(line)
    if (bulletItem !== undefined) {
      const lowerItem = bulletItem.toLowerCase()
      if (CONSTRAINT_KEYWORDS.some((kw) => lowerItem.includes(kw))) {
        if (constraints.length < 16) constraints.push(bulletItem.slice(0, 200))
      } else if (acceptanceCriteria.length < 24) {
        acceptanceCriteria.push(bulletItem.slice(0, 200))
      }
    } else if (
      VERIFY_MENTION_TOKENS.some((tok) => line.includes(tok)) &&
      acceptanceCriteria.length < 24
    ) {
      acceptanceCriteria.push(line.slice(0, 200))
    }
  }

  return {
    spec: {
      objective: objectiveSource.slice(0, 5_600),
      acceptanceCriteria,
      targetFiles: [...fileMatches].slice(0, 12),
      constraints,
      steeringNotes: []
    },
    environmentSnapshot,
    inlineFiles
  }
}

function isBoilerplateChecklistLine(item: string): boolean {
  const lower = item.toLowerCase()
  return (
    (lower.startsWith("you have ") && lower.includes("seconds to complete")) ||
    lower.startsWith("do not cheat by using online") ||
    lower.startsWith("working directory") ||
    lower.startsWith("- working directory") ||
    lower.startsWith("turn budget") ||
    lower.startsWith("- turn budget") ||
    lower.startsWith("small initial workspace files") ||
    lower.startsWith("- small initial workspace files")
  )
}

export function extractProseChecklistForBrief(objectiveSource: string, maxItems = 14): ReadonlyArray<string> {
  const out: Array<string> = []
  const seen = new Set<string>()
  const push = (prefix: string, raw: string): void => {
    const cleanItem = collapseWhitespace(raw).slice(0, 200)
    const key = cleanItem.toLowerCase()
    if (cleanItem.length < 16 || seen.has(key) || out.length >= maxItems) return
    seen.add(key)
    out.push(`- [${prefix}] ${cleanItem}`)
  }

  let inCodeFence = false
  for (const rawLine of splitLines(objectiveSource)) {
    const line = rawLine.trim()
    if (line.startsWith("```")) {
      inCodeFence = !inCodeFence
      continue
    }
    if (inCodeFence || line.length === 0) continue
    const bulletItem = stripBulletOrNumberPrefix(line)
    if (bulletItem !== undefined) {
      if (!isBoilerplateChecklistLine(bulletItem)) {
        const lowerItem = bulletItem.toLowerCase()
        push(CONSTRAINT_KEYWORDS.some((kw) => lowerItem.includes(kw)) ? "Constraint" : "Deliverable", bulletItem)
      }
      continue
    }
    // Extract structural numeric/constraint sentences without regexes
    for (const rawSent of line.split(". ")) {
      const sent = rawSent.trim()
      if (sent.length < 18 || isBoilerplateChecklistLine(sent)) continue
      const lowerSent = sent.toLowerCase()
      if (
        CONSTRAINT_KEYWORDS.some((kw) => lowerSent.includes(kw)) ||
        lowerSent.includes(">=") ||
        lowerSent.includes("<=") ||
        lowerSent.includes("≥") ||
        lowerSent.includes("≤")
      ) {
        push("Constraint", sent)
      }
    }
  }
  return out
}

export function extractGoalSpecFromPrompt(prompt: string): ZeratulGoalSpec {
  return parseStructuredPromptEnvelope(prompt).spec
}

export class ZeratulWorkingMemory {
  private goalSpec: ZeratulGoalSpec
  private environmentSnapshot: string | undefined
  private readonly fileCache = new Map<string, ZeratulCachedFileEntry>()
  private evidenceScores: Array<ZeratulEvidenceEntry> = []
  private readonly editHistory: Array<ZeratulEditRecord> = []
  private readonly verificationHistory: Array<ZeratulVerificationRecord> = []
  private readonly recentToolOutputs: Array<ZeratulToolOutputRecord> = []
  private readonly verifiedFacts: Array<{ readonly key: string; readonly text: string }> = []
  private readonly attemptedAndFalsified: Array<{ readonly key: string; readonly text: string }> = []
  private readonly recentInlineProbes: Array<InlineProbeHistoryEntry> = []
  private consecutiveInlineHeredocsCounter = 0
  private readonly priorReadOnlyProbes = new Map<
    string,
    { readonly round: number; readonly outputHash: string }
  >()
  private lastDuplicateProbeDetail:
    | { readonly command: string; readonly priorRound: number }
    | undefined
  private bashFileReadCountWithoutRecall = 0
  private recursiveBashScanCount = 0
  private readonly recentToolDigest: Array<{
    readonly round: number
    readonly toolName: string
    readonly ok: boolean
    readonly summary: string
  }> = []

  private editEpochCounter = 0
  private solutionEditEpochCounter = 0
  private verifyEpochCounter = 0
  private lastCleanVerifyEditEpoch = 0
  private lastSelftestVerifyEditEpoch = 0
  private lastVerifiedGreenEditEpoch = -1
  private lastVerifiedGreenCommand: string | undefined
  private duplicateProbesBlockedCounter = 0
  private readonly probeSignatureCache = new Map<
    string,
    {
      readonly round: number
      readonly editEpoch: number
      readonly summary: string
      readonly outputExcerpt: string
    }
  >()
  private roundsExecutedCounter = 0
  private consecutiveReadOnlyRoundsCounter = 0
  private roundsSinceLastMutationCounter = 0
  private lastVerifyScoreValue: number | undefined
  private roundsSinceVerifyProgressCounter = 0
  private duplicateOutputStreakCounter = 0
  private consecutiveDataAssetReads = 0
  private consecutiveBlindGreps = 0
  private pendingVerifyDirective: string | undefined
  private system2SpecialistDigest: string | undefined
  private system2EscalatedAtRound: number | undefined
  private system2SpecialistVerifiedCompleteFlag = false
  private recallHits = 0
  private recallTotal = 0
  private touchedEvidenceHits = 0
  private nextFileRecallOrder = 1
  private round0WorkspaceIndex: ReadonlyArray<string> = []

  constructor(initialPrompt = "") {
    const parsed = parseStructuredPromptEnvelope(initialPrompt)
    this.goalSpec = parsed.spec
    this.environmentSnapshot = parsed.environmentSnapshot
    this.ingestInlineFiles(parsed.inlineFiles)
  }

  private ingestInlineFiles(
    inlineFiles: ReadonlyArray<{ readonly path: string; readonly content: string }>
  ): void {
    if (inlineFiles.length === 0) return
    const seededEvidence: Array<ZeratulEvidenceEntry> = []
    for (const file of inlineFiles) {
      const lineCount = splitLines(file.content).length
      this.recall(file.path, 1, Math.min(120, Math.max(1, lineCount)), file.content)
      seededEvidence.push({
        path: file.path,
        score: 0.9,
        reason: "step0-inline-source",
        symbolPreview: buildCompactSymbolSkeleton(file.content, 16)
      })
    }
    this.recordEvidenceScores(seededEvidence)
  }

  getGoalSpec(): ZeratulGoalSpec {
    return this.goalSpec
  }

  getEnvironmentSnapshot(): string | undefined {
    return this.environmentSnapshot
  }

  updateGoalFromTurnPrompt(prompt: string): void {
    const parsed = parseStructuredPromptEnvelope(prompt)
    const next = parsed.spec
    if (parsed.environmentSnapshot) {
      this.environmentSnapshot = parsed.environmentSnapshot
    }
    this.ingestInlineFiles(parsed.inlineFiles)
    if (this.goalSpec.objective.trim().length === 0) {
      this.goalSpec = next
      return
    }
    const mergedTargets = new Set([...this.goalSpec.targetFiles, ...next.targetFiles])
    const mergedCriteria = new Set([
      ...this.goalSpec.acceptanceCriteria,
      ...next.acceptanceCriteria
    ])
    const mergedConstraints = new Set([...this.goalSpec.constraints, ...next.constraints])
    this.goalSpec = {
      objective: next.objective,
      acceptanceCriteria: [...mergedCriteria].slice(0, 24),
      targetFiles: [...mergedTargets].slice(0, 16),
      constraints: [...mergedConstraints].slice(0, 8),
      steeringNotes: []
    }
    this.pendingVerifyDirective = undefined
    this.system2SpecialistDigest = undefined
    this.system2EscalatedAtRound = undefined
    this.system2SpecialistVerifiedCompleteFlag = false
    this.consecutiveReadOnlyRoundsCounter = 0
    this.roundsSinceLastMutationCounter = 0
    this.lastVerifyScoreValue = undefined
    this.roundsSinceVerifyProgressCounter = 0
    this.consecutiveInlineHeredocsCounter = 0
    this.recentInlineProbes.length = 0
    this.duplicateOutputStreakCounter = 0
    this.consecutiveDataAssetReads = 0
    this.consecutiveBlindGreps = 0
    this.bashFileReadCountWithoutRecall = 0
    this.recursiveBashScanCount = 0
    this.priorReadOnlyProbes.clear()
    this.lastDuplicateProbeDetail = undefined
  }

  addSteeringNote(note: string): void {
    const trimmed = note.trim()
    if (trimmed.length === 0) return
    this.goalSpec = {
      ...this.goalSpec,
      steeringNotes: [...this.goalSpec.steeringNotes.slice(-4), trimmed.slice(0, 400)]
    }
  }

  getEditEpoch(): number {
    return this.editEpochCounter
  }

  getSolutionEditEpoch(): number {
    return this.solutionEditEpochCounter
  }

  getConsecutiveDataAssetReads(): number {
    return this.consecutiveDataAssetReads
  }

  getConsecutiveBlindGreps(): number {
    return this.consecutiveBlindGreps
  }

  noteInspectionToolCall(
    kind: "asset_read" | "source_read" | "blind_grep" | "batch_or_other"
  ): void {
    if (kind === "asset_read") {
      this.consecutiveDataAssetReads += 1
      this.consecutiveBlindGreps = 0
    } else if (kind === "blind_grep") {
      this.consecutiveBlindGreps += 1
      this.consecutiveDataAssetReads = 0
    } else {
      this.consecutiveDataAssetReads = 0
      this.consecutiveBlindGreps = 0
    }
  }

  getBatchInspectionNudge(): string | undefined {
    if (this.consecutiveDataAssetReads >= 3) {
      return `BATCH INTROSPECTION REQUIRED: ${this.consecutiveDataAssetReads} consecutive binary/image/data file reads detected. STOP calling read on individual asset/data files — write and run ONE batch Python introspection script (/tmp/inspect_batch.py) to inspect all files, dimensions, schemas, or byte layouts in a single call, then write the target output.`
    }
    if (this.consecutiveBlindGreps >= 5) {
      return `BATCH INTROSPECTION REQUIRED: ${this.consecutiveBlindGreps} consecutive blind grep probes executed without edits. STOP running one-by-one greps — execute ONE batch Python inspection script (/tmp/inspect_batch.py) to map relevant symbols, call sites, and schemas at once, then implement the solution.`
    }
    return undefined
  }

  getPreferNativeReadNudge(): string | undefined {
    if (this.bashFileReadCountWithoutRecall >= 2 && this.fileCache.size === 0) {
      return `PREFER NATIVE READ: You ran ${this.bashFileReadCountWithoutRecall} bash file-inspection commands (cat/head/tail/sed) with 0 recalled files. Use the native \`read\` tool on key source files so their slices stay pinned in [RecalledFileSlices] instead of rolling out of [RecentToolOutputs].`
    }
    return undefined
  }

  getPreferNativeSearchNudge(): string | undefined {
    if (this.recursiveBashScanCount >= 1) {
      return `PREFER NATIVE SEARCH: Recursive bash \`grep -r\` / \`find .\` scans ignored trees (\`.venv\`, \`.coder/worktrees\`, \`node_modules\`) and is slow. Use the native \`grep\` / \`glob\` tools instead (they respect \`.gitignore\`).`
    }
    return undefined
  }

  getLastDuplicateProbeDetail():
    | { readonly command: string; readonly priorRound: number }
    | undefined {
    return this.lastDuplicateProbeDetail
  }

  getVerifiedFacts(): ReadonlyArray<string> {
    return this.verifiedFacts.map((f) => f.text)
  }

  getAttemptedAndFalsified(): ReadonlyArray<string> {
    return this.attemptedAndFalsified.map((e) => e.text)
  }

  recordAttemptedAndFalsified(input: {
    readonly round?: number | undefined
    readonly target: string
    readonly outcome: string
  }): void {
    const r = Math.max(1, Math.floor(input.round ?? this.roundsExecutedCounter + 1))
    const target = collapseWhitespace(input.target).slice(0, 80)
    const outcome = collapseWhitespace(input.outcome).slice(0, 140)
    if (!target || !outcome) return
    let outcomeNorm = ""
    let idx = 0
    const outLower = outcome.toLowerCase()
    while (idx < outLower.length) {
      if (isAsciiDigit(outLower.charCodeAt(idx))) {
        while (idx < outLower.length && (isAsciiDigit(outLower.charCodeAt(idx)) || outLower[idx] === ".")) idx += 1
        outcomeNorm += "#"
      } else {
        outcomeNorm += outLower[idx]!
        idx += 1
      }
    }
    const key = `${target.toLowerCase()}::${outcomeNorm}`
    const line = `R${r}: ${target} -> ${outcome}`
    const existingIdx = this.attemptedAndFalsified.findIndex((e) => e.key === key)
    if (existingIdx >= 0) {
      this.attemptedAndFalsified.splice(existingIdx, 1)
    }
    this.attemptedAndFalsified.push({ key, text: line })
    if (this.attemptedAndFalsified.length > 12) {
      this.attemptedAndFalsified.splice(0, this.attemptedAndFalsified.length - 12)
    }
  }

  getRoundsSinceLastMutation(): number {
    return this.roundsSinceLastMutationCounter
  }

  getLastVerifyScore(): number | undefined {
    return this.lastVerifyScoreValue
  }

  getRoundsSinceVerifyProgress(): number {
    return this.roundsSinceVerifyProgressCounter
  }

  getConsecutiveInlineHeredocs(): number {
    return this.consecutiveInlineHeredocsCounter
  }

  getPostEditStagnationNudge(): string | undefined {
    if (
      this.editEpochCounter >= 1 &&
      this.roundsSinceLastMutationCounter >= 8 &&
      !this.isVerifiedGreen()
    ) {
      const scorePart =
        this.lastVerifyScoreValue !== undefined
          ? ` (latest verify score=${(this.lastVerifyScoreValue * 100).toFixed(1)}%, ${this.roundsSinceVerifyProgressCounter} rounds without score gain)`
          : ""
      return (
        `POST-EDIT STAGNATION WATCHDOG: ${this.roundsSinceLastMutationCounter} rounds elapsed since your last edit (e${this.editEpochCounter}) without passing verification${scorePart}. ` +
        `STOP repeating exploratory probes — review [AttemptedAndFalsified], write a single focused diagnostic script under /tmp/analyze.py if needed, and update the target deliverable directly.`
      )
    }
    return undefined
  }

  private captureVerifiedFactsFromToolOutput(rec: ZeratulToolOutputRecord): void {
    const tool = rec.toolName.toLowerCase()
    if (tool !== "bash" && tool !== "shell" && tool !== "grep" && tool !== "rg" && tool !== "glob") {
      return
    }
    const cmd = collapseWhitespace(rec.commandOrTarget)
    if (cmd.length === 0) return

    if (tool === "bash" || tool === "shell") {
      const clauses = splitShellClauses(cmd)
      const isBashFileRead = clauses.some((cl) => {
        const c0 = cl.tokens[0]?.text.toLowerCase() ?? ""
        return (
          cl.redirects.length === 0 &&
          (c0 === "cat" || c0 === "head" || c0 === "tail" || (c0 === "sed" && cl.tokens[1]?.text === "-n"))
        )
      })
      if (isBashFileRead && clauses.every((cl) => cl.redirects.length === 0)) {
        this.bashFileReadCountWithoutRecall += 1
      }
      const isRecursiveScan = clauses.some((cl) => {
        const c0 = cl.tokens[0]?.text.toLowerCase() ?? ""
        if (c0 === "find" && cl.tokens.length >= 2) return true
        if (c0 === "grep" || c0 === "egrep" || c0 === "fgrep") {
          return cl.tokens.some(
            (t) => !t.quoted && t.text.startsWith("-") && (t.text.includes("r") || t.text.includes("R"))
          )
        }
        return false
      })
      if (isRecursiveScan) {
        this.recursiveBashScanCount += 1
      }
    } else if (tool === "grep" || tool === "rg" || tool === "glob") {
      this.recursiveBashScanCount = 0
    }

    let rawBody = rec.prunedOutput.trim()
    if (rawBody.toLowerCase().startsWith("exit ")) {
      const nl = rawBody.indexOf("\n")
      rawBody = nl >= 0 ? rawBody.slice(nl + 1).trim() : ""
    }
    const nonEmptyLines = splitLines(rawBody)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && l !== "---")

    const pushFact = (key: string, text: string): void => {
      const normKey = key.toLowerCase().slice(0, 80)
      const cleanText = collapseWhitespace(text).slice(0, 145)
      if (cleanText.length < 6) return
      const idx = this.verifiedFacts.findIndex((f) => f.key === normKey)
      if (idx >= 0) {
        this.verifiedFacts[idx] = { key: normKey, text: cleanText }
        return
      }
      this.verifiedFacts.push({ key: normKey, text: cleanText })
      if (this.verifiedFacts.length > 14) {
        this.verifiedFacts.splice(0, this.verifiedFacts.length - 14)
      }
    }

    const shortCmd = cmd.slice(0, 68)
    const cmdLower = cmd.toLowerCase()
    const isCountOrSearchCmd =
      cmdLower.includes("grep") || cmdLower.includes("rg") || cmdLower.includes("wc -l")
    // Capture zero-match grep / wc -l == 0 probes explicitly so the model never hallucinates positive matches later
    if (
      (nonEmptyLines.length === 0 ||
        rawBody === "(empty output)" ||
        (nonEmptyLines.length === 1 && nonEmptyLines[0] === "0")) &&
      isCountOrSearchCmd
    ) {
      pushFact(`zero:${shortCmd}`, `[r${rec.round}] 0 matches for \`${shortCmd}\``)
      return
    }

    if (!rec.ok) return

    const signalLines = nonEmptyLines.filter((l) => {
      const ll = l.toLowerCase()
      return (
        ll.startsWith("===") ||
        ll.startsWith("origin ") ||
        ll.startsWith("matches for ") ||
        (l.length >= 2 && isAsciiDigit(l.charCodeAt(0)) && (l.includes(" ") || l.includes(":"))) ||
        ll.includes(" total") ||
        ll.includes(" files") ||
        ll.includes(" lines") ||
        ll.includes(" tests") ||
        ll.includes(" tables")
      )
    })
    const chosen = (signalLines.length > 0 ? signalLines : nonEmptyLines).slice(0, 2)
    if (chosen.length > 0) {
      const joined = chosen.join(" | ")
      pushFact(`cmd:${shortCmd}`, `[r${rec.round}] ${shortCmd} -> ${joined}`)
    }
  }

  getVerifyEpoch(): number {
    return this.verifyEpochCounter
  }

  getRoundsExecuted(): number {
    return this.roundsExecutedCounter
  }

  getConsecutiveReadOnlyRounds(): number {
    return this.consecutiveReadOnlyRoundsCounter
  }

  getDuplicateOutputStreak(): number {
    return this.duplicateOutputStreakCounter
  }

  hasUnverifiedEdits(): boolean {
    return this.editEpochCounter > this.lastCleanVerifyEditEpoch
  }

  hasComprehensiveSelftestRun(): boolean {
    return this.editEpochCounter > 0 && this.lastSelftestVerifyEditEpoch >= this.editEpochCounter
  }

  /**
   * True immediately after a real post-edit test/typecheck/verifier exits `0` cleanly
   * with no subsequent unverified edits. Automatically resets when `editEpoch` advances
   * or a later verification fails.
   */
  isVerifiedGreen(): boolean {
    const latest = this.getLatestVerification()
    return (
      this.editEpochCounter > 0 &&
      this.lastVerifiedGreenEditEpoch === this.editEpochCounter &&
      !this.hasUnverifiedEdits() &&
      Boolean(latest?.passed)
    )
  }

  getVerifiedGreenInfo():
    | { readonly command: string; readonly editEpoch: number; readonly verifyEpoch: number }
    | undefined {
    if (!this.isVerifiedGreen()) return undefined
    const latest = this.getLatestVerification()
    if (!latest) return undefined
    return {
      command: this.lastVerifiedGreenCommand ?? latest.command,
      editEpoch: this.editEpochCounter,
      verifyEpoch: latest.epoch
    }
  }

  /**
   * Checks whether an identical read-only probe already executed at the current `editEpoch`.
   * If so, records the block in working memory & returns a compact cached redirect message.
   */
  checkDuplicateProbe(
    toolName: string,
    rawArgs: string | undefined
  ):
    | {
        readonly blocked: true
        readonly priorRound: number
        readonly signature: string
        readonly summary: string
        readonly message: string
      }
    | { readonly blocked: false } {
    const canonical = canonicalizeZeratulProbeSignature(toolName, rawArgs)
    if (canonical) {
      const existing = this.probeSignatureCache.get(canonical.signature)
      if (existing && existing.editEpoch === this.editEpochCounter) {
        this.duplicateProbesBlockedCounter += 1
        this.duplicateOutputStreakCounter += 1
        this.lastDuplicateProbeDetail = {
          command: canonical.summary,
          priorRound: existing.round
        }
        let continuationHint: string | undefined
        if (canonical.toolName === "read" && canonical.readTarget) {
          const cached = this.fileCache.get(normalizeRepoPathKey(canonical.readTarget))
          if (cached && cached.totalLines > 0) {
            const coveredMax = cached.slicesRead.reduce(
              (mx, r) => Math.max(mx, r.endLine),
              canonical.readEnd ?? 0
            )
            const rangesStr =
              cached.slicesRead.map((r) => `${r.startLine}-${r.endLine}`).join(", ") ||
              `${canonical.readStart ?? 1}-${canonical.readEnd ?? coveredMax}`
            if (coveredMax < cached.totalLines) {
              continuationHint =
                `Hint: \`${canonical.readTarget}\` has ${cached.totalLines} lines (already read: ${rangesStr}). ` +
                `Pass \`offset: ${coveredMax + 1}\` (or call \`grep\` on \`${canonical.readTarget}\`) to read later lines.`
            } else {
              continuationHint =
                `Hint: all ${cached.totalLines} lines of \`${canonical.readTarget}\` are already cached in [RecalledFileSlices]; ` +
                `edit the target lines directly or synthesize your final answer.`
            }
          }
        }
        return {
          blocked: true,
          priorRound: existing.round,
          signature: canonical.signature,
          summary: canonical.summary,
          message: formatDuplicateProbeBlockedMessage({
            priorRound: existing.round,
            summary: canonical.summary,
            outputExcerpt: existing.outputExcerpt,
            ...(continuationHint ? { continuationHint } : {})
          })
        }
      }
    }

    const lowerTool = toolName.trim().toLowerCase()
    if ((lowerTool === "bash" || lowerTool === "shell") && rawArgs) {
      const inlineProbe = extractNormalizedInlineScriptProbe(
        extractBashCommandFromRawToolArgs(rawArgs)
      )
      if (inlineProbe) {
        const loopHit = evaluateInlineProbeLoopBlock({
          inlineProbe,
          recentInlineProbes: this.recentInlineProbes,
          consecutiveInlineHeredocs: this.consecutiveInlineHeredocsCounter,
          currentRound: this.roundsExecutedCounter + 1,
          editEpoch: this.editEpochCounter
        })
        if (loopHit.blocked) {
          this.duplicateProbesBlockedCounter += 1
          this.duplicateOutputStreakCounter += 1
          this.lastDuplicateProbeDetail = {
            command: loopHit.summary,
            priorRound: loopHit.priorRound
          }
          return loopHit
        }
      }
    }

    return { blocked: false }
  }

  /**
   * Records a successfully executed read-only probe at the current `editEpoch` so later
   * identical probes (even across turns or after truncation) are short-circuited cleanly.
   */
  recordExecutedProbe(
    toolName: string,
    rawArgs: string | undefined,
    round: number,
    outputExcerpt: string
  ): void {
    const lowerTool = toolName.trim().toLowerCase()
    if ((lowerTool === "bash" || lowerTool === "shell") && rawArgs) {
      const inlineProbe = extractNormalizedInlineScriptProbe(
        extractBashCommandFromRawToolArgs(rawArgs)
      )
      if (inlineProbe) {
        this.recentInlineProbes.push({
          round: Math.max(1, Math.floor(round)),
          editEpoch: this.editEpochCounter,
          isInlineHeredoc: inlineProbe.isInlineHeredoc,
          targetFiles: inlineProbe.targetFiles,
          targetFilesKey: inlineProbe.targetFilesKey,
          opTokens: inlineProbe.opTokens,
          summary: inlineProbe.summary,
          outputExcerpt: outputExcerpt.trim().slice(0, 600)
        })
        if (this.recentInlineProbes.length > 10) {
          this.recentInlineProbes.splice(0, this.recentInlineProbes.length - 10)
        }
        if (inlineProbe.isInlineHeredoc) {
          this.consecutiveInlineHeredocsCounter += 1
        }
      } else {
        this.consecutiveInlineHeredocsCounter = 0
      }
    }

    const canonical = canonicalizeZeratulProbeSignature(toolName, rawArgs)
    if (!canonical) return
    const existing = this.probeSignatureCache.get(canonical.signature)
    if (existing && existing.editEpoch === this.editEpochCounter) {
      return
    }
    this.probeSignatureCache.set(canonical.signature, {
      round: Math.max(1, Math.floor(round)),
      editEpoch: this.editEpochCounter,
      summary: canonical.summary,
      outputExcerpt: outputExcerpt.trim().slice(0, 600)
    })
    if (this.probeSignatureCache.size > 256) {
      const oldest = this.probeSignatureCache.keys().next().value
      if (oldest !== undefined) this.probeSignatureCache.delete(oldest)
    }
  }

  getDuplicateProbesBlockedCount(): number {
    return this.duplicateProbesBlockedCounter
  }

  /**
   * Compact `[AlreadyExecuted]` ledger of read-only probes executed at the active `editEpoch`
   * so PQ4A sees every command/grep/read it already ran and avoids attempting duplicate calls.
   */
  getExecutedProbeSummaries(maxEntries = 12): ReadonlyArray<string> {
    const cap = Math.max(0, Math.floor(maxEntries))
    if (cap === 0 || this.probeSignatureCache.size === 0) return []
    const out: Array<string> = []
    for (const entry of this.probeSignatureCache.values()) {
      if (entry.editEpoch !== this.editEpochCounter) continue
      out.push(`[r${entry.round}] ${entry.summary}`)
    }
    return out.length > cap ? out.slice(-cap) : out
  }

  setRound0WorkspaceIndex(paths: ReadonlyArray<string>): void {
    if (this.round0WorkspaceIndex.length > 0) return
    const clean = paths.map((p) => normalizeRepoPathKey(p)).filter((p) => p.length > 0)
    this.round0WorkspaceIndex = [...new Set(clean)].slice(0, 10)
  }

  getRound0WorkspaceIndex(): ReadonlyArray<string> {
    return this.round0WorkspaceIndex
  }

  setPendingVerifyDirective(directive: string | undefined): void {
    this.pendingVerifyDirective = directive
  }

  getPendingVerifyDirective(): string | undefined {
    return this.pendingVerifyDirective
  }

  getFileCacheEntry(filePath: string): ZeratulCachedFileEntry | undefined {
    return this.fileCache.get(normalizeRepoPathKey(filePath))
  }

  listCachedFiles(): ReadonlyArray<ZeratulCachedFileEntry> {
    return [...this.fileCache.values()]
  }

  /**
   * Compact deduplicated summary of files inspected so far in Working Memory
   * (`- <path> (lines A-B, C-D of N)`), ordered most-recently-recalled first,
   * so System-Two escalation handoffs preserve verified file coverage.
   */
  getInspectedFileSummary(maxFiles = 8): ReadonlyArray<string> {
    const limit = Math.max(0, Math.floor(maxFiles))
    if (limit === 0 || this.fileCache.size === 0) return []
    const entries = [...this.fileCache.values()]
      .filter((entry) => entry.path.length > 0 && entry.path !== "unknown")
      .sort((a, b) => b.lastRecalledAtRound - a.lastRecalledAtRound)
      .slice(0, limit)
    return entries.map((entry) => {
      const ranges =
        entry.slicesRead.length > 0
          ? entry.slicesRead.map((r) => `${r.startLine}-${r.endLine}`).join(", ")
          : `${entry.lastRequestedRange.startLine}-${entry.lastRequestedRange.endLine}`
      const totalSuffix = entry.totalLines > 0 ? ` of ${entry.totalLines}` : ""
      return `- ${entry.path} (lines ${ranges}${totalSuffix})`
    })
  }

  clearCachedFiles(): void {
    this.fileCache.clear()
  }

  /**
   * Recall an exact 1-indexed inclusive `[startLine, endLine]` slice for `filePath`.
   *
   * - Idempotent when `sha256` matches and `[startLine, endLine]` was already read:
   *   returns `alreadyInWorkingMemory: true` without duplicating slice ranges.
   * - Automatically invalidates stale cached ranges whenever `content` SHA-256 changes!
   */
  recall(
    filePath: string,
    startLine: number,
    endLine: number,
    content?: string,
    recalledAtRound?: number
  ): ZeratulRecallResult {
    const key = normalizeRepoPathKey(filePath)
    const existing = this.fileCache.get(key)
    this.recallTotal += 1

    if (content === undefined) {
      if (!existing) {
        return {
          path: key,
          sha256: "",
          startLine: Math.max(1, Math.floor(startLine)),
          endLine: Math.max(1, Math.floor(endLine)),
          totalLines: 0,
          alreadyInWorkingMemory: false,
          invalidated: false,
          sliceText: ""
        }
      }
      const clampedStart = Math.max(1, Math.min(existing.totalLines || 1, Math.floor(startLine)))
      const clampedEnd = Math.max(
        clampedStart,
        Math.min(existing.totalLines || 1, Math.floor(endLine))
      )
      const already = isRangeCovered(existing.slicesRead, clampedStart, clampedEnd)
      if (already) this.recallHits += 1
      const updatedRanges = coalesceRanges([
        ...existing.slicesRead,
        { startLine: clampedStart, endLine: clampedEnd }
      ])
      const padWidth = String(Math.max(1, clampedEnd)).length
      const sliceLines = existing.lines
        .slice(clampedStart - 1, clampedEnd)
        .map((line, idx) => formatHashline(clampedStart + idx, line, padWidth))
      this.fileCache.set(key, {
        ...existing,
        slicesRead: updatedRanges,
        lastRequestedRange: { startLine: clampedStart, endLine: clampedEnd },
        lastRecalledAtRound: recalledAtRound ?? this.roundsExecutedCounter + 1,
        firstRecalledOrder: existing.firstRecalledOrder ?? this.nextFileRecallOrder++
      })
      return {
        path: key,
        sha256: existing.sha256,
        startLine: clampedStart,
        endLine: clampedEnd,
        totalLines: existing.totalLines,
        alreadyInWorkingMemory: already,
        invalidated: false,
        sliceText: sliceLines.join("\n")
      }
    }

    const nextSha = computeContentSha256(content)
    const lines = splitLines(content)
    const totalLines = lines.length
    const clampedStart = Math.max(1, Math.min(Math.max(1, totalLines), Math.floor(startLine)))
    const clampedEnd = Math.max(
      clampedStart,
      Math.min(Math.max(1, totalLines), Math.floor(endLine))
    )

    const invalidated = existing !== undefined && existing.sha256 !== nextSha
    const priorRanges = existing && !invalidated ? existing.slicesRead : []
    const already = isRangeCovered(priorRanges, clampedStart, clampedEnd)
    if (already) {
      this.recallHits += 1
    }

    const nextRanges = coalesceRanges([
      ...priorRanges,
      { startLine: clampedStart, endLine: clampedEnd }
    ])
    const skeleton =
      existing && !invalidated ? existing.symbolSkeleton : buildCompactSymbolSkeleton(content)

    this.fileCache.set(key, {
      path: key,
      sha256: nextSha,
      totalLines,
      lines,
      symbolSkeleton: skeleton,
      slicesRead: nextRanges,
      lastRequestedRange: { startLine: clampedStart, endLine: clampedEnd },
      lastRecalledAtRound: recalledAtRound ?? this.roundsExecutedCounter + 1,
      firstRecalledOrder: existing?.firstRecalledOrder ?? this.nextFileRecallOrder++
    })
    this.bashFileReadCountWithoutRecall = 0

    if (this.evidenceScores.some((e) => normalizeRepoPathKey(e.path) === key)) {
      this.touchedEvidenceHits += 1
    }

    const padWidth = String(Math.max(1, clampedEnd)).length
    const sliceLines = lines
      .slice(clampedStart - 1, clampedEnd)
      .map((line, idx) => formatHashline(clampedStart + idx, line, padWidth))

    return {
      path: key,
      sha256: nextSha,
      startLine: clampedStart,
      endLine: clampedEnd,
      totalLines,
      alreadyInWorkingMemory: already,
      invalidated,
      sliceText: sliceLines.join("\n")
    }
  }

  /**
   * Refresh focus & requested `[startLine, endLine]` viewport on an already-cached file
   * (e.g. when `read` returns `[File unchanged since last read...]` or duplicate-read skip).
   */
  touchCachedFileRange(
    filePath: string,
    requestedStart?: number,
    requestedEnd?: number
  ): boolean {
    const key = normalizeRepoPathKey(stripLeadingAppPrefix(filePath))
    const existing = this.fileCache.get(key)
    if (!existing) return false
    const total = Math.max(1, existing.totalLines)
    const start =
      requestedStart !== undefined
        ? Math.max(1, Math.min(total, Math.floor(requestedStart)))
        : existing.lastRequestedRange.startLine
    const end =
      requestedEnd !== undefined
        ? Math.max(start, Math.min(total, Math.floor(requestedEnd)))
        : existing.lastRequestedRange.endLine
    this.fileCache.set(key, {
      ...existing,
      lastRequestedRange: { startLine: start, endLine: end },
      lastRecalledAtRound: this.roundsExecutedCounter + 1
    })
    return true
  }

  /**
   * Parse single-file or batch `read` tool output (`File: <path> (lines A-B of N)` with
   * `<line>#<hash> | <content>` Hashlines, numbered lines, or `[File unchanged since last read...]`)
   * into Working Memory at exact 1-indexed line offsets without clobbering earlier slices.
   */
  recallFormattedReadOutput(input: {
    readonly fallbackPath?: string | undefined
    readonly rawOutput: string
    readonly requestedStart?: number | undefined
    readonly requestedEnd?: number | undefined
  }): ReadonlyArray<ZeratulRecallResult> {
    const raw = input.rawOutput.replaceAll("\r\n", "\n")
    const sections = raw.includes("\n\n---\n\n") ? raw.split("\n\n---\n\n") : [raw]
    const results: Array<ZeratulRecallResult> = []

    for (const section of sections) {
      const trimmed = section.trim()
      if (trimmed.length === 0) continue

      const unchangedPrefix = "[file unchanged since last read:"
      if (trimmed.toLowerCase().startsWith(unchangedPrefix)) {
        const afterPrefix = trimmed.slice(unchangedPrefix.length)
        const parenOpen = afterPrefix.indexOf("(")
        const parenClose = afterPrefix.indexOf(")", parenOpen + 1)
        const rawPath = (parenOpen > 0 ? afterPrefix.slice(0, parenOpen) : "").trim() || input.fallbackPath || "unknown"
        const inside = parenOpen >= 0 && parenClose > parenOpen ? afterPrefix.slice(parenOpen + 1, parenClose) : ""
        const nums = extractAsciiWordsLower(inside).filter(isDigitsOnly)
        const cleanKey = normalizeRepoPathKey(stripLeadingAppPrefix(rawPath))
        const totalHint = Number.parseInt(nums[0] ?? "0", 10) || 0
        const parsedStart = Number.parseInt(nums[1] ?? "1", 10) || 1
        const parsedEnd = Number.parseInt(nums[2] ?? String(parsedStart), 10) || parsedStart
        const sLine =
          input.requestedStart !== undefined
            ? Math.max(1, Math.floor(input.requestedStart))
            : parsedStart
        const eLine =
          input.requestedEnd !== undefined
            ? Math.max(sLine, Math.floor(input.requestedEnd))
            : input.requestedStart !== undefined
              ? Math.max(sLine, totalHint || parsedEnd)
              : parsedEnd
        if (this.touchCachedFileRange(cleanKey, sLine, eLine)) {
          results.push(this.recall(cleanKey, sLine, eLine))
        }
        continue
      }

      const rawLines = splitLines(section)
      let bodyStartIdx = 0
      let headerPath: string | undefined
      let headerStart: number | undefined
      let headerEnd: number | undefined
      let headerTotal: number | undefined

      const firstLine = rawLines[0]?.trim() ?? ""
      const fileHdr =
        /^(?:File:\s*(.+?)\s*\(lines\s+|\[(?:File|Showing)(?:\s*:\s*|\s+lines\s+)(?:(.+?)\s+)?)(\d+)-(\d+)\s+of\s+(\d+)[)\]]\s*$/i.exec(
          firstLine
        )
      if (fileHdr) {
        const parsedPath = fileHdr[1] ?? fileHdr[2]
        if (parsedPath) headerPath = parsedPath.trim()
        headerStart = Number.parseInt(fileHdr[3] ?? "1", 10) || undefined
        headerEnd = Number.parseInt(fileHdr[4] ?? "1", 10) || undefined
        headerTotal = Number.parseInt(fileHdr[5] ?? "0", 10) || undefined
        bodyStartIdx = 1
      } else if (firstLine.toLowerCase().startsWith("file:") && rawLines.length > 1) {
        headerPath = firstLine.slice(5).trim()
        if ((rawLines[1]?.trim() ?? "").toLowerCase().startsWith("error:")) {
          continue
        }
        bodyStartIdx = 1
      } else if (firstLine === "<file>" && rawLines.length > 1) {
        bodyStartIdx = 1
      }

      let bodyLines = rawLines.slice(bodyStartIdx)
      if (bodyLines.length > 0 && bodyLines[bodyLines.length - 1]?.trim() === "</file>") {
        bodyLines = bodyLines.slice(0, -1)
      }
      if (
        bodyLines.length > 0 &&
        (bodyLines[bodyLines.length - 1]?.trim() ?? "").startsWith("… (")
      ) {
        bodyLines = bodyLines.slice(0, -1)
      }

      const resolvedKey = normalizeRepoPathKey(
        stripLeadingAppPrefix(headerPath ?? input.fallbackPath ?? "unknown")
      )

      const numberedEntries: Array<{ readonly lineNum: number; readonly text: string }> = []
      const numberedLineRe = /^\s*0*(\d+)(?:#[0-9a-zA-Z]{2,4})?\s*(?:\|\s?|→\s?|\t|:\s)(.*)$/
      let numberedHits = 0
      for (const bl of bodyLines) {
        const m = numberedLineRe.exec(bl)
        if (m && m[1] !== undefined) {
          const ln = Number.parseInt(m[1], 10)
          if (Number.isFinite(ln) && ln >= 1) {
            numberedHits += 1
            numberedEntries.push({ lineNum: ln, text: m[2] ?? "" })
          }
        }
      }

      if (
        numberedEntries.length > 0 &&
        numberedHits >= Math.max(1, Math.floor(bodyLines.filter((l) => l.length > 0).length * 0.7))
      ) {
        const existing = this.fileCache.get(resolvedKey)
        this.recallTotal += 1
        const minLine = numberedEntries[0]!.lineNum
        const maxLine = numberedEntries[numberedEntries.length - 1]!.lineNum
        const totalLines = Math.max(
          existing?.totalLines ?? 0,
          headerTotal ?? 0,
          maxLine
        )
        const mergedLines: Array<string> = existing
          ? [...existing.lines]
          : Array.from({ length: totalLines }, () => "")
        while (mergedLines.length < totalLines) {
          mergedLines.push("")
        }

        let mutatedVsCached = false
        for (const entry of numberedEntries) {
          const idx = entry.lineNum - 1
          if (
            existing &&
            isRangeCovered(existing.slicesRead, entry.lineNum, entry.lineNum) &&
            existing.lines[idx] !== entry.text
          ) {
            mutatedVsCached = true
          }
          mergedLines[idx] = entry.text
        }

        const priorRanges = existing && !mutatedVsCached ? existing.slicesRead : []
        const already = isRangeCovered(priorRanges, minLine, maxLine)
        if (already && !mutatedVsCached) {
          this.recallHits += 1
        }
        const nextRanges = coalesceRanges([
          ...priorRanges,
          { startLine: minLine, endLine: maxLine }
        ])
        const joinedContent = mergedLines.join("\n")
        const nextSha = computeContentSha256(joinedContent)
        const skeleton = buildCompactSymbolSkeleton(joinedContent)

        this.fileCache.set(resolvedKey, {
          path: resolvedKey,
          sha256: nextSha,
          totalLines,
          lines: mergedLines,
          symbolSkeleton: skeleton,
          slicesRead: nextRanges,
          lastRequestedRange: { startLine: minLine, endLine: maxLine },
          lastRecalledAtRound: this.roundsExecutedCounter + 1,
          firstRecalledOrder: existing?.firstRecalledOrder ?? this.nextFileRecallOrder++
        })

        if (this.evidenceScores.some((e) => normalizeRepoPathKey(e.path) === resolvedKey)) {
          this.touchedEvidenceHits += 1
        }

        const padWidth = String(Math.max(1, maxLine)).length
        const sliceText = numberedEntries
          .map((e) => formatHashline(e.lineNum, e.text, padWidth))
          .join("\n")

        results.push({
          path: resolvedKey,
          sha256: nextSha,
          startLine: minLine,
          endLine: maxLine,
          totalLines,
          alreadyInWorkingMemory: already && !mutatedVsCached,
          invalidated: mutatedVsCached,
          sliceText
        })
        continue
      }

      // Fallback for unnumbered raw file strings (e.g. unit test mocks)
      const reqStart = Math.max(1, Math.floor(headerStart ?? input.requestedStart ?? 1))
      const paddedLines =
        reqStart > 1
          ? [...Array.from({ length: reqStart - 1 }, () => ""), ...bodyLines]
          : bodyLines
      const reqEnd = Math.max(
        reqStart,
        Math.floor(headerEnd ?? input.requestedEnd ?? paddedLines.length)
      )
      results.push(this.recall(resolvedKey, reqStart, reqEnd, paddedLines.join("\n")))
    }

    return results
  }

  invalidateFile(filePath: string): void {
    this.fileCache.delete(normalizeRepoPathKey(filePath))
  }

  recordEvidenceScores(entries: ReadonlyArray<ZeratulEvidenceEntry>): void {
    const byPath = new Map<string, ZeratulEvidenceEntry>()
    for (const entry of [...this.evidenceScores, ...entries]) {
      const key = normalizeRepoPathKey(entry.path)
      const prev = byPath.get(key)
      if (!prev || entry.score >= prev.score) {
        byPath.set(key, { ...entry, path: key })
      }
    }
    this.evidenceScores = [...byPath.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 16)
  }

  getEvidenceScores(): ReadonlyArray<ZeratulEvidenceEntry> {
    return this.evidenceScores
  }

  getEvidenceHitRate(): number {
    if (this.evidenceScores.length === 0) {
      return this.recallTotal > 0 ? Math.min(1, this.recallHits / this.recallTotal) : 1
    }
    const topPaths = new Set(this.evidenceScores.slice(0, 5).map((e) => normalizeRepoPathKey(e.path)))
    const editedOrReadPaths = new Set<string>([
      ...this.fileCache.keys(),
      ...this.editHistory.map((e) => normalizeRepoPathKey(e.path))
    ])
    if (editedOrReadPaths.size === 0) return 0
    let overlap = 0
    for (const p of editedOrReadPaths) {
      if (topPaths.has(p)) overlap += 1
    }
    return Number(Math.min(1, overlap / Math.min(topPaths.size, editedOrReadPaths.size)).toFixed(4))
  }

  recordEdit(input: {
    readonly path: string
    readonly toolName: "edit" | "write" | "bash"
    readonly addedLines: number
    readonly removedLines: number
    readonly diffSummary: string
    readonly diffExcerpt: string
    readonly securityFindings?: ReadonlyArray<ZeratulFlagSecFinding> | undefined
    readonly updatedContent?: string | undefined
    readonly countAsSolutionEdit?: boolean | undefined
  }): ZeratulEditRecord {
    this.editEpochCounter += 1
    const isSolutionMutation =
      input.countAsSolutionEdit !== undefined
        ? input.countAsSolutionEdit
        : !isScratchTempPath(input.path)
    if (isSolutionMutation) {
      this.solutionEditEpochCounter += 1
      this.consecutiveDataAssetReads = 0
      this.consecutiveBlindGreps = 0
      this.roundsSinceLastMutationCounter = 0
      this.consecutiveInlineHeredocsCounter = 0
    }
    this.consecutiveReadOnlyRoundsCounter = 0
    this.duplicateOutputStreakCounter = 0
    this.pendingVerifyDirective = undefined
    const normPath = normalizeRepoPathKey(input.path)

    if (input.toolName !== "bash") {
      if (input.updatedContent !== undefined) {
        const lines = splitLines(input.updatedContent)
        this.recall(normPath, 1, Math.min(lines.length, 120), input.updatedContent)
      } else {
        this.fileCache.delete(normPath)
      }
    }

    const record: ZeratulEditRecord = {
      epoch: this.editEpochCounter,
      round: this.roundsExecutedCounter + 1,
      path: normPath,
      toolName: input.toolName,
      addedLines: Math.max(0, Math.floor(input.addedLines)),
      removedLines: Math.max(0, Math.floor(input.removedLines)),
      diffSummary: input.diffSummary.slice(0, 240),
      diffExcerpt: input.diffExcerpt.slice(0, 1_200),
      securityFindings: input.securityFindings ? [...input.securityFindings] : []
    }
    this.editHistory.push(record)
    if (this.editHistory.length > 24) {
      this.editHistory.splice(0, this.editHistory.length - 24)
    }
    // Workspace changed: invalidate prior read-only probe signatures so post-edit re-checks are not flagged as duplicates
    this.priorReadOnlyProbes.clear()
    this.lastDuplicateProbeDetail = undefined
    return record
  }

  recordShellMutation(input: {
    readonly command: string
    readonly outputExcerpt: string
    readonly securityFindings?: ReadonlyArray<ZeratulFlagSecFinding> | undefined
    readonly countAsSolutionEdit?: boolean | undefined
  }): ZeratulEditRecord {
    const countAsSolutionEdit =
      input.countAsSolutionEdit !== undefined
        ? input.countAsSolutionEdit
        : !isEnvironmentOrScratchPrepBash(input.command)
    return this.recordEdit({
      path: "<shell>",
      toolName: "bash",
      addedLines: 1,
      removedLines: 0,
      diffSummary: collapseWhitespace(input.command).slice(0, 200),
      diffExcerpt: input.outputExcerpt.slice(0, 800),
      securityFindings: input.securityFindings,
      countAsSolutionEdit
    })
  }

  getEditHistory(): ReadonlyArray<ZeratulEditRecord> {
    return this.editHistory
  }

  getActiveSecurityFindings(): ReadonlyArray<ZeratulFlagSecFinding> {
    const latestByPath = new Map<string, ReadonlyArray<ZeratulFlagSecFinding>>()
    for (const edit of this.editHistory) {
      latestByPath.set(edit.path, edit.securityFindings)
    }
    const all: Array<ZeratulFlagSecFinding> = []
    for (const findings of latestByPath.values()) {
      all.push(...findings)
    }
    return all
  }

  getTotalFlagSecFindingsCount(): number {
    return this.editHistory.reduce((sum, e) => sum + e.securityFindings.length, 0)
  }

  recordVerification(input: {
    readonly command: string
    readonly exitCode: number
    readonly prunedOutput: string
    readonly rawLineCount: number
    readonly keptLineCount: number
  }): ZeratulVerificationRecord {
    this.verifyEpochCounter += 1
    const maskedFailure = detectMaskedVerificationCommand(input.command)
    const passed = input.exitCode === 0 && !maskedFailure
    const extractedScore = extractVerificationScoreRatio(input.prunedOutput, passed)
    const improved =
      this.lastVerifyScoreValue === undefined
        ? passed && extractedScore >= 0.99
        : extractedScore > this.lastVerifyScoreValue + 0.01
    this.lastVerifyScoreValue = extractedScore
    if (improved) {
      this.roundsSinceVerifyProgressCounter = 0
    } else {
      this.roundsSinceVerifyProgressCounter += 1
    }
    const lowAccuracyFailure = passed && extractedScore < 0.95 && extractedScore >= 0
    if (passed && !lowAccuracyFailure) {
      this.lastCleanVerifyEditEpoch = this.editEpochCounter
      if (isComprehensiveSelftestCommand(input.command)) {
        this.lastSelftestVerifyEditEpoch = this.editEpochCounter
      }
      if (this.editEpochCounter > 0 && isPostEditTestOrTypecheckCommand(input.command)) {
        this.lastVerifiedGreenEditEpoch = this.editEpochCounter
        this.lastVerifiedGreenCommand = input.command.slice(0, 180)
      }
      this.pendingVerifyDirective = undefined
    } else {
      this.lastVerifiedGreenEditEpoch = -1
      this.lastVerifiedGreenCommand = undefined
      const firstDiagLine =
        splitLines(input.prunedOutput)
          .map((l) => l.trim())
          .find((l) => l.length > 0 && !l.startsWith("[container ")) ?? `exit=${input.exitCode}`
      const scoreSummary = lowAccuracyFailure
        ? `low score ${(extractedScore * 100).toFixed(1)}% (${firstDiagLine.slice(0, 90)})`
        : `exit ${input.exitCode} (${firstDiagLine.slice(0, 90)})`
      this.recordAttemptedAndFalsified({
        round: this.roundsExecutedCounter + 1,
        target: input.command.slice(0, 64),
        outcome: scoreSummary
      })
    }

    const rec: ZeratulVerificationRecord = {
      epoch: this.verifyEpochCounter,
      round: this.roundsExecutedCounter,
      command: input.command.slice(0, 300),
      exitCode: Math.floor(input.exitCode),
      passed,
      maskedFailure,
      prunedOutput: input.prunedOutput.slice(0, 2_400),
      rawLineCount: Math.max(0, Math.floor(input.rawLineCount)),
      keptLineCount: Math.max(0, Math.floor(input.keptLineCount))
    }
    this.verificationHistory.push(rec)
    if (this.verificationHistory.length > 12) {
      this.verificationHistory.splice(0, this.verificationHistory.length - 12)
    }
    return rec
  }

  getVerificationHistory(): ReadonlyArray<ZeratulVerificationRecord> {
    return this.verificationHistory
  }

  getLatestVerification(): ZeratulVerificationRecord | undefined {
    return this.verificationHistory[this.verificationHistory.length - 1]
  }

  recordToolOutput(input: {
    readonly round?: number | undefined
    readonly toolName: string
    readonly commandOrTarget: string
    readonly ok: boolean
    readonly exitCode?: number | undefined
    readonly prunedOutput: string
    readonly rawLineCount: number
    readonly keptLineCount: number
  }): ZeratulToolOutputRecord {
    const trimmedOut = input.prunedOutput.trim()
    const rec: ZeratulToolOutputRecord = {
      round: Math.max(1, Math.floor(input.round ?? this.roundsExecutedCounter + 1)),
      toolName: input.toolName.trim() || "tool",
      commandOrTarget: input.commandOrTarget.trim().slice(0, 260),
      ok: input.ok,
      ...(input.exitCode !== undefined ? { exitCode: Math.floor(input.exitCode) } : {}),
      prunedOutput: (trimmedOut.length > 0 ? trimmedOut : "(empty output)").slice(0, 2_000),
      rawLineCount: Math.max(0, Math.floor(input.rawLineCount)),
      keptLineCount: Math.max(0, Math.floor(input.keptLineCount))
    }
    const normCmd = `${rec.toolName.toLowerCase()}::${rec.commandOrTarget}`
    const normalizedBash = normalizeReadOnlyBashForProbe(rec.commandOrTarget)
    const strippedTarget = (normalizedBash ?? collapseWhitespace(rec.commandOrTarget))
      .split(" | head")[0]!
      .trim()
    const normalizedProbeKey = `${rec.toolName.toLowerCase()}::${strippedTarget}`
    const outputHash = computeContentSha256(rec.prunedOutput).slice(0, 16)
    const isReadOnlyProbe =
      rec.toolName.toLowerCase() === "grep" ||
      rec.toolName.toLowerCase() === "glob" ||
      rec.toolName.toLowerCase() === "list" ||
      ((rec.toolName.toLowerCase() === "bash" || rec.toolName.toLowerCase() === "shell") &&
        isReadOnlyBashCommand(rec.commandOrTarget))
    const prevLatest = this.recentToolOutputs[this.recentToolOutputs.length - 1]
    const adjacentDuplicate =
      prevLatest !== undefined &&
      `${prevLatest.toolName.toLowerCase()}::${prevLatest.commandOrTarget}` === normCmd &&
      prevLatest.prunedOutput === rec.prunedOutput
    const priorCrossRound = isReadOnlyProbe
      ? this.priorReadOnlyProbes.get(normalizedProbeKey)
      : undefined
    const crossRoundDuplicate =
      priorCrossRound !== undefined &&
      priorCrossRound.round < rec.round &&
      priorCrossRound.outputHash === outputHash
    if (adjacentDuplicate || crossRoundDuplicate) {
      this.duplicateOutputStreakCounter += 1
      this.lastDuplicateProbeDetail = {
        command: rec.commandOrTarget.slice(0, 80),
        priorRound: crossRoundDuplicate ? priorCrossRound.round : prevLatest!.round
      }
    } else {
      this.duplicateOutputStreakCounter = 0
      this.lastDuplicateProbeDetail = undefined
    }
    if (isReadOnlyProbe && !this.priorReadOnlyProbes.has(normalizedProbeKey)) {
      this.priorReadOnlyProbes.set(normalizedProbeKey, { round: rec.round, outputHash })
      if (this.priorReadOnlyProbes.size > 48) {
        const oldestKey = this.priorReadOnlyProbes.keys().next().value
        if (oldestKey !== undefined) this.priorReadOnlyProbes.delete(oldestKey)
      }
    }
    const existingIdx = this.recentToolOutputs.findIndex(
      (prev) => `${prev.toolName.toLowerCase()}::${prev.commandOrTarget}` === normCmd
    )
    if (existingIdx >= 0) {
      this.recentToolOutputs.splice(existingIdx, 1)
    }
    this.recentToolOutputs.push(rec)
    if (this.recentToolOutputs.length > 4) {
      this.recentToolOutputs.splice(0, this.recentToolOutputs.length - 4)
    }
    this.captureVerifiedFactsFromToolOutput(rec)
    // Persist compact 1-line summary in [AttemptedAndFalsified] whenever a probe fails, returns empty/done-only,
    // or reports low/zero match ratios so Zeratul does not forget and re-test falsified hypotheses after 3 rounds.
    const cleanOutLines = splitLines(rec.prunedOutput)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("[container "))
    const firstNonHeader = cleanOutLines[0] ?? "(empty)"
    const lastNonHeader = cleanOutLines[cleanOutLines.length - 1] ?? firstNonHeader
    const lastLower = lastNonHeader.toLowerCase()
    const isEmptyOrDone =
      cleanOutLines.length === 0 ||
      (cleanOutLines.length <= 2 &&
        (lastLower === "done" ||
          lastLower === "(empty output)" ||
          lastLower === "0" ||
          lastLower === "none" ||
          lastLower === "[]"))
    const prunedLower = rec.prunedOutput.toLowerCase()
    const hasLowMetric =
      prunedLower.includes("0 hits") ||
      prunedLower.includes("no match") ||
      prunedLower.includes("not periodic") ||
      prunedLower.includes("mismatch") ||
      prunedLower.includes("failed") ||
      prunedLower.includes("error")
    if (!rec.ok || isEmptyOrDone || hasLowMetric || adjacentDuplicate || crossRoundDuplicate) {
      const targetLabel = splitLines(normalizedBash ?? rec.commandOrTarget)[0]!.slice(0, 64)
      const outcomeLabel = !rec.ok
        ? `err (exit=${rec.exitCode ?? 1}): ${firstNonHeader.slice(0, 90)}`
        : isEmptyOrDone
          ? `no matches / empty output (${lastNonHeader.slice(0, 50)})`
          : cleanOutLines.slice(0, 2).join(" | ").slice(0, 120)
      this.recordAttemptedAndFalsified({
        round: rec.round,
        target: targetLabel || rec.toolName,
        outcome: outcomeLabel
      })
    }
    return rec
  }

  getRecentToolOutputs(): ReadonlyArray<ZeratulToolOutputRecord> {
    return this.recentToolOutputs
  }

  noteRoundCompleted(
    toolsExecuted: ReadonlyArray<{
      readonly name: string
      readonly ok: boolean
      readonly summary: string
      readonly readOnly?: boolean | undefined
    }>
  ): void {
    this.roundsExecutedCounter += 1
    for (const t of toolsExecuted) {
      this.recentToolDigest.push({
        round: this.roundsExecutedCounter,
        toolName: t.name,
        ok: t.ok,
        summary: t.summary.slice(0, 220)
      })
    }
    if (this.recentToolDigest.length > 16) {
      this.recentToolDigest.splice(0, this.recentToolDigest.length - 16)
    }

    if (toolsExecuted.length === 0) return
    const allReadOnly = toolsExecuted.every((t) =>
      t.readOnly !== undefined
        ? t.readOnly
        : READ_ONLY_TOOL_NAMES.has(t.name.trim().toLowerCase())
    )
    if (allReadOnly) {
      this.consecutiveReadOnlyRoundsCounter += 1
      this.roundsSinceLastMutationCounter += 1
      this.roundsSinceVerifyProgressCounter += 1
    } else {
      this.consecutiveReadOnlyRoundsCounter = 0
    }
  }

  getRecentToolDigest(): ReadonlyArray<{
    readonly round: number
    readonly toolName: string
    readonly ok: boolean
    readonly summary: string
  }> {
    return this.recentToolDigest
  }

  forwardWatchdogNudge(rawNudge: string): void {
    const compact = collapseWhitespace(stripXmlTagBlocks(rawNudge, ["stall_watchdog_intervention"]))
    if (compact.length > 0) {
      this.pendingVerifyDirective = compact.slice(0, 480)
    }
  }

  noteSystem2SpecialistCompleted(summary: string, verifiedComplete = true): void {
    this.system2SpecialistDigest = summary.trim().slice(0, 2_400) || undefined
    this.system2EscalatedAtRound = this.roundsExecutedCounter
    this.system2SpecialistVerifiedCompleteFlag = verifiedComplete
  }

  isSystem2SpecialistVerifiedComplete(): boolean {
    return this.system2SpecialistVerifiedCompleteFlag
  }

  getSystem2SpecialistDigest(): string | undefined {
    return this.system2SpecialistDigest
  }

  getRoundsSinceSystem2Escalation(): number | undefined {
    if (this.system2EscalatedAtRound === undefined) return undefined
    return Math.max(0, this.roundsExecutedCounter - this.system2EscalatedAtRound)
  }

  /**
   * Compact `<= 500`-char `State:` summary aligned with `oa.zealot.route.v3.4c.zct1`
   * State-first training records (`round/epochs + targetFiles + inspectedFiles + latestCheck + recentSteps`).
   */
  formatRouteStateSummary(opts?: {
    readonly roundIndex?: number | undefined
    readonly system2Escalations?: number | undefined
    readonly maxChars?: number | undefined
  }): string {
    const budget = Math.max(64, Math.min(500, Math.floor(opts?.maxChars ?? 500)))
    const roundIdx = Math.max(0, Math.floor(opts?.roundIndex ?? this.roundsExecutedCounter))
    const s2Count = Math.max(0, Math.floor(opts?.system2Escalations ?? 0))
    const latestVer = this.getLatestVerification()
    const cachedPaths = this.listCachedFiles()
      .slice(-6)
      .map((f) => f.path)
    const steps = this.recentToolDigest
      .slice(-4)
      .map((s) => `  - [${s.ok ? "ok" : "err"}] ${s.toolName}: ${s.summary.slice(0, 68)}`)
    const lines = [
      `round=${roundIdx} edits=${this.editEpochCounter} solutionEdits=${this.solutionEditEpochCounter} verifies=${this.verifyEpochCounter} readStreak=${this.consecutiveReadOnlyRoundsCounter} s2Escalations=${s2Count}`,
      `targetFiles=${this.goalSpec.targetFiles.slice(0, 6).join(",") || "(auto)"} checklistItems=${this.goalSpec.acceptanceCriteria.length}`,
      `inspectedFiles=${cachedPaths.join(", ") || "(none)"}`,
      latestVer
        ? `latestCheck=${latestVer.command.slice(0, 110)} (exit=${latestVer.exitCode}, passed=${latestVer.passed})`
        : "latestCheck=(none)",
      steps.length > 0 ? `recentSteps:\n${steps.join("\n")}` : "recentSteps: (initial round)"
    ]
    return lines.join("\n").slice(0, budget)
  }
}
