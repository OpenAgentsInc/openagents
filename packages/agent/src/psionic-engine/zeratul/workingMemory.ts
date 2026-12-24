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
import * as Schema from "effect/Schema"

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
  toolName: Schema.Literals(["edit", "write"]),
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

export interface ZeratulCachedFileEntry {
  readonly path: string
  readonly sha256: string
  readonly totalLines: number
  readonly lines: ReadonlyArray<string>
  readonly symbolSkeleton: string
  readonly slicesRead: ReadonlyArray<ZeratulLineRange>
  readonly lastRecalledAtRound: number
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

const MASKED_EXIT_COMMAND_PATTERNS: ReadonlyArray<RegExp> = [
  /\|\|\s*true\b/,
  /\|\|\s*:\s*(?:$|[;&|])/,
  /;\s*true\s*$/,
  /;\s*:\s*$/,
  /\|\|\s*echo\b[^|;&]*$/i,
  /;\s*exit\s+0\s*$/
]

export function detectMaskedVerificationCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  return MASKED_EXIT_COMMAND_PATTERNS.some((re) => re.test(trimmed))
}

function normalizeRepoPathKey(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/g, "/")
  return trimmed.replace(/^\.\//, "")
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

export function buildCompactSymbolSkeleton(content: string, maxLines = 28): string {
  const lines = content.split(/\r?\n/)
  const out: Array<string> = []
  const sigRe =
    /^\s*(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|const|enum|def|fn|pub\s+fn|struct|impl)\s+[A-Za-z0-9_$]+/
  for (let i = 0; i < lines.length && out.length < maxLines; i += 1) {
    const line = lines[i]!
    if (sigRe.test(line)) {
      out.push(`L${i + 1}: ${line.trim().slice(0, 110)}`)
    }
  }
  return out.join("\n")
}

export function extractGoalSpecFromPrompt(prompt: string): ZeratulGoalSpec {
  const clean = prompt.trim()
  const fileMatches = new Set<string>()
  const pathRe = /(?:^|[\s`"'([:])([A-Za-z0-9_@.-]+(?:\/[A-Za-z0-9_@.-]+)+\.[A-Za-z0-9]+)(?=$|[\s`"')\].,:;])/g
  let m: RegExpExecArray | null
  while ((m = pathRe.exec(clean)) !== null) {
    const p = m[1]
    if (p && !p.startsWith("http") && !p.includes("//")) {
      fileMatches.add(normalizeRepoPathKey(p))
    }
  }

  const acceptanceCriteria: Array<string> = []
  const constraints: Array<string> = []
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    if (/^(?:[-*]|\d+\.)\s+/.test(line)) {
      const item = line.replace(/^(?:[-*]|\d+\.)\s+/, "").trim()
      if (/\b(?:must|never|do not|don't|without|only|strictly)\b/i.test(item)) {
        if (constraints.length < 6) constraints.push(item.slice(0, 180))
      } else if (acceptanceCriteria.length < 6) {
        acceptanceCriteria.push(item.slice(0, 180))
      }
    } else if (
      /\b(?:pnpm|npm|vitest|pytest|cargo|go\s+test|make\s+test)\b/.test(line) &&
      acceptanceCriteria.length < 6
    ) {
      acceptanceCriteria.push(line.slice(0, 180))
    }
  }

  return {
    objective: clean.slice(0, 1_200),
    acceptanceCriteria,
    targetFiles: [...fileMatches].slice(0, 12),
    constraints,
    steeringNotes: []
  }
}

export class ZeratulWorkingMemory {
  private goalSpec: ZeratulGoalSpec
  private readonly fileCache = new Map<string, ZeratulCachedFileEntry>()
  private evidenceScores: Array<ZeratulEvidenceEntry> = []
  private readonly editHistory: Array<ZeratulEditRecord> = []
  private readonly verificationHistory: Array<ZeratulVerificationRecord> = []
  private readonly recentToolDigest: Array<{
    readonly round: number
    readonly toolName: string
    readonly ok: boolean
    readonly summary: string
  }> = []

  private editEpochCounter = 0
  private verifyEpochCounter = 0
  private lastCleanVerifyEditEpoch = 0
  private roundsExecutedCounter = 0
  private consecutiveReadOnlyRoundsCounter = 0
  private pendingVerifyDirective: string | undefined
  private recallHits = 0
  private recallTotal = 0
  private touchedEvidenceHits = 0

  constructor(initialPrompt = "") {
    this.goalSpec = extractGoalSpecFromPrompt(initialPrompt)
  }

  getGoalSpec(): ZeratulGoalSpec {
    return this.goalSpec
  }

  updateGoalFromTurnPrompt(prompt: string): void {
    const next = extractGoalSpecFromPrompt(prompt)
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
      acceptanceCriteria: [...mergedCriteria].slice(0, 8),
      targetFiles: [...mergedTargets].slice(0, 16),
      constraints: [...mergedConstraints].slice(0, 8),
      steeringNotes: []
    }
    this.pendingVerifyDirective = undefined
    this.consecutiveReadOnlyRoundsCounter = 0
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

  getVerifyEpoch(): number {
    return this.verifyEpochCounter
  }

  getRoundsExecuted(): number {
    return this.roundsExecutedCounter
  }

  getConsecutiveReadOnlyRounds(): number {
    return this.consecutiveReadOnlyRoundsCounter
  }

  hasUnverifiedEdits(): boolean {
    return this.editEpochCounter > this.lastCleanVerifyEditEpoch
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
    content?: string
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
      const sliceLines = existing.lines
        .slice(clampedStart - 1, clampedEnd)
        .map((line, idx) => `${clampedStart + idx}| ${line}`)
      this.fileCache.set(key, {
        ...existing,
        slicesRead: updatedRanges,
        lastRecalledAtRound: this.roundsExecutedCounter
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
    const lines = content.split(/\r?\n/)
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
      lastRecalledAtRound: this.roundsExecutedCounter
    })

    if (this.evidenceScores.some((e) => normalizeRepoPathKey(e.path) === key)) {
      this.touchedEvidenceHits += 1
    }

    const sliceLines = lines
      .slice(clampedStart - 1, clampedEnd)
      .map((line, idx) => `${clampedStart + idx}| ${line}`)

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
    readonly toolName: "edit" | "write"
    readonly addedLines: number
    readonly removedLines: number
    readonly diffSummary: string
    readonly diffExcerpt: string
    readonly securityFindings?: ReadonlyArray<ZeratulFlagSecFinding> | undefined
    readonly updatedContent?: string | undefined
  }): ZeratulEditRecord {
    this.editEpochCounter += 1
    this.consecutiveReadOnlyRoundsCounter = 0
    this.pendingVerifyDirective = undefined
    const normPath = normalizeRepoPathKey(input.path)

    if (input.updatedContent !== undefined) {
      const lines = input.updatedContent.split(/\r?\n/)
      this.recall(normPath, 1, Math.min(lines.length, 120), input.updatedContent)
    } else {
      this.fileCache.delete(normPath)
    }

    const record: ZeratulEditRecord = {
      epoch: this.editEpochCounter,
      round: this.roundsExecutedCounter,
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
    return record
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
    if (passed) {
      this.lastCleanVerifyEditEpoch = this.editEpochCounter
      this.pendingVerifyDirective = undefined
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

  noteRoundCompleted(
    toolsExecuted: ReadonlyArray<{
      readonly name: string
      readonly ok: boolean
      readonly summary: string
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
      READ_ONLY_TOOL_NAMES.has(t.name.trim().toLowerCase())
    )
    if (allReadOnly) {
      this.consecutiveReadOnlyRoundsCounter += 1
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
}
