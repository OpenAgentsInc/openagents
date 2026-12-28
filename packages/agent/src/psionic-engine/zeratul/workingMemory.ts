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

const SAFE_TEMP_REDIRECT_RE =
  /(?:[0-9]|&)?>>?\s*(?:\/dev\/null|\/dev\/tcp\/[^\s;|&)'"]+|\/tmp\/[^\s;|&)'"]+)/g

const SAFE_TEMP_CLEANUP_CLAUSE_RE =
  /(?:^|(?<=[;&|(\n]))\s*\b(?:rm|mkdir)\b(?:\s+-[rfpv]+)*(?:\s+(?:\/tmp\/[^\s;|&)'"]+|['"]\/tmp\/[^'"]+['"]|(?:\/app\/[^\s;|&)'"]*\/)?\*\.gcov|[A-Za-z0-9_./-]+\.gcov))+(?:\s+\d*>\s*\/dev\/null|\s+2>&1)*\s*(?=$|[;&|)\n])/gm

const COMPREHENSIVE_SELFTEST_CMD_RE =
  /(?:\/tmp\/(?:selftest|verify|check_|test_)[A-Za-z0-9_.-]*|\b(?:pytest|vitest|jest|cargo\s+test|go\s+test|coax\s+test|swift\s+test|make\s+(?:test|check)|npm\s+test|pnpm\s+(?:--dir\s+\S+\s+)?test|bun\s+test|node\s+--test|python3?\s+\S*(?:benchmark|selftest|verify|test_)\S*\.py)\b)/i

export function isComprehensiveSelftestCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  return COMPREHENSIVE_SELFTEST_CMD_RE.test(trimmed)
}

const LOCAL_PIP_VERIFY_CLAUSE_RE =
  /\b(?:uv\s+)?pip3?\s+install\b[^\n;&|]*(?:--index-url(?:=|\s+)https?:\/\/(?:localhost|127\.0\.0\.1)\b|--find-links\b|--dry-run\b)[^\n;&|]*/g

const GREP_QUOTED_PATTERN_RE =
  /\b(?:e?grep|fgrep|rg|pgrep)\s+(?:-[A-Za-z0-9]+\s+)*(?:'[^']*'|"[^"]*")/g

const COMMAND_POSITION_DAEMON_MUTATION_RE =
  /(?:^|[;&(\n]\s*|\|\s+|(?:\b(?:setsid|nohup|sudo|exec|env)\s+)+)(?:\/[^\s;&|]*\/)?(?:nginx\b(?!\s+-[tvT]\b)|pypiserver\b|python3?\s+-m\s+pypiserver\b)/m

const MUTATING_BASH_TOKEN_RE =
  /(?:^|[^0-9>])>(?!&)|>>|\b(?:rm|mv|cp|mkdir|rmdir|touch|chmod|chown|ln|truncate|sed\s+-i|perl\s+-i|tee|dd\s+[^|;&]*\bof=(?!\/dev\/null|\/tmp\/)|patch|install|git\s+(?:commit|push|reset|rebase|filter-branch|filter-repo|checkout|switch|merge|cherry-pick|clean|gc|init|clone|bundle|tag|am|apply|rm|mv|update-ref)|apt(?:-get)?\s+(?:install|remove|purge)|(?:python3?\s+-m\s+)?(?:uv\s+)?pip3?\s+(?:install|wheel)|python3?\s+-m\s+build\b|npm\s+(?:install|ci)|pnpm\s+(?:add|install)|cargo\s+build|make\b|cmake\b|gcc\b|g\+\+\b|clang\b|rustc\b|service\s+\S+\s+(?!status\b)|systemctl\s+(?!status\b|is-active\b|is-enabled\b|show\b|list-)|supervisorctl\s+(?!status\b)|kill\b|pkill\b|killall\b)\b/

export function isReadOnlyBashCommand(command: string): boolean {
  const trimmed = command
    .replace(SAFE_TEMP_REDIRECT_RE, " ")
    .replace(SAFE_TEMP_CLEANUP_CLAUSE_RE, " ")
    .replace(LOCAL_PIP_VERIFY_CLAUSE_RE, " ")
    .replace(GREP_QUOTED_PATTERN_RE, "grep PATTERN")
    .trim()
  if (trimmed.length === 0) return true
  if (MUTATING_BASH_TOKEN_RE.test(trimmed)) return false
  if (COMMAND_POSITION_DAEMON_MUTATION_RE.test(trimmed)) return false
  if (
    /\bsqlite3\b/i.test(trimmed) &&
    /\b(?:insert|update|delete|create|drop|alter|replace|vacuum|attach|reindex|wal_checkpoint)\b/i.test(
      trimmed
    )
  ) {
    return false
  }
  if (
    /\bpython3?\b/.test(trimmed) &&
    /(?:\bopen\s*\([^)]{0,180}['"][wa+]|\b(?:write_text|write_bytes|unlink|rmtree|makedirs|replace|rename|subprocess|setup\.py\s+build)\b|\bjson\.dump\s*\(|\bshutil\.(?:copy2?|copytree|move)\b|\.(?:to_csv|to_excel|to_parquet|save|saveAs)\s*\()/.test(
      trimmed
    )
  ) {
    return false
  }
  return true
}

const HOMOGENEOUS_BINARY_OR_DATA_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|bmp|tiff?|ico|pdf|db|sqlite3?|wal|shm|bin|dat|parquet|feather|arrow|xlsx?|ods|npz|npy|pkl|pickle|h5|hdf5|fcstd|stl|step|stp|iges|igs|zip|tar|gz|bz2|xz|zst|7z|so|dylib|dll|o|a|wasm|pyc)$/i

export function isScratchTempPath(rawPath: string): boolean {
  const trimmed = rawPath.trim().replace(/\\/g, "/").replace(/^\.\//, "")
  return trimmed === "/tmp" || trimmed.startsWith("/tmp/") || trimmed === "tmp" || trimmed.startsWith("tmp/")
}

export function isHomogeneousBinaryOrDataAssetPath(rawPath: string): boolean {
  const trimmed = rawPath.trim().replace(/\\/g, "/")
  return HOMOGENEOUS_BINARY_OR_DATA_EXT_RE.test(trimmed)
}

export function isBlindGrepBashCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0 || !isReadOnlyBashCommand(trimmed)) return false
  if (/\bpython3?\b/.test(trimmed)) return false
  return /^\s*(?:cd\s+\S+\s*(?:&&|;)\s*)*(?:e?grep|fgrep|rg)\b/i.test(trimmed)
}

const ENV_PACKAGE_INSTALL_CLAUSE_RE =
  /(?:^|(?<=[;&|(\n]))\s*(?:DEBIAN_FRONTEND=\S+\s+)*(?:sudo\s+)?(?:apt(?:-get)?\s+(?:-[A-Za-z0-9=-]+\s+)*(?:update|install)(?!\s+[^\n;&|]*\.(?:deb))\b|(?:python3?\s+-m\s+|uv\s+)?pip3?\s+install(?!\s+[^\n;&|]*(?:(?:-e\s+)?\.(?:\s|$|[;&|])|\/app\b))\b|apk\s+add\b|yum\s+install\b|dnf\s+install\b)[^\n;&|]*/gim

const TMP_ONLY_PYTHON_WRITE_CALL_RE =
  /(?:\bopen\s*\(\s*f?['"]\/tmp\/[^'"]*['"]\s*,\s*['"][wa+][b+]?['"]\s*\)|(?:\.save|\.savefig|\.saveAs|\.to_csv|\.to_json|\.to_parquet)\s*\(\s*f?['"]\/tmp\/[^'"]*['"][^)]*\)|Path\s*\(\s*f?['"]\/tmp\/[^'"]*['"]\s*\)\.(?:write_text|write_bytes)\s*\()/g

/**
 * Identify mutating `bash` commands that perform ONLY environment package installation
 * (`pip install`, `apt-get update && apt-get install`) or `/tmp/*` scratch inspection/output
 * without mutating workspace or target system deliverables. Such prep commands must NOT
 * increment `solutionEditEpoch` or delay `deep_frontier_route` / `zero_edit_stagnation`.
 */
export function isEnvironmentOrScratchPrepBash(command: string): boolean {
  if (isReadOnlyBashCommand(command)) return true
  const withoutTmpHeredocs = command.replace(
    /(?:cat|tee)\s+(?:-[a-zA-Z]+\s+)?(?:>\s*\/tmp\/[^\s;|&)'"]+\s*<<-?\s*['"]?([A-Za-z0-9_]+)['"]?|<<-?\s*['"]?([A-Za-z0-9_]+)['"]?\s*>\s*\/tmp\/[^\s;|&)'"]+)[^\n]*\n[\s\S]*?\n(?:\1|\2)\b/g,
    " "
  )
  const stripped = withoutTmpHeredocs
    .replace(SAFE_TEMP_REDIRECT_RE, " ")
    .replace(SAFE_TEMP_CLEANUP_CLAUSE_RE, " ")
    .replace(ENV_PACKAGE_INSTALL_CLAUSE_RE, " ")
    .replace(TMP_ONLY_PYTHON_WRITE_CALL_RE, "open('/tmp/ro', 'r')")
    .trim()
  if (stripped.length === 0) return true
  return isReadOnlyBashCommand(stripped)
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

export interface ParsedPromptEnvelope {
  readonly spec: ZeratulGoalSpec
  readonly environmentSnapshot?: string | undefined
  readonly inlineFiles: ReadonlyArray<{
    readonly path: string
    readonly content: string
  }>
}

function stripStepZeroLineNumbers(block: string): string {
  const rawLines = block.split(/\r?\n/)
  const nonEmpty = rawLines.filter((l) => l.length > 0)
  if (nonEmpty.length === 0) return block
  const allNlFormatted = nonEmpty.every((l) => /^\s*\d+\t/.test(l))
  if (!allNlFormatted) return block
  return rawLines.map((l) => l.replace(/^\s*\d+\t/, "")).join("\n")
}

function parseStepZeroSnapshotBlock(rawSnapshot: string): {
  readonly environmentSnapshot: string | undefined
  readonly inlineFiles: ReadonlyArray<{ readonly path: string; readonly content: string }>
} {
  const unfenced = rawSnapshot
    .trim()
    .replace(/^```[A-Za-z0-9_-]*\r?\n/, "")
    .replace(/\r?\n```$/, "")
    .trim()
  if (unfenced.length === 0) {
    return { environmentSnapshot: undefined, inlineFiles: [] }
  }

  const inlineMarker = "=== INLINE_SOURCE ==="
  const inlineIdx = unfenced.indexOf(inlineMarker)
  const headerPart = (inlineIdx >= 0 ? unfenced.slice(0, inlineIdx) : unfenced).trim()
  const inlinePart = inlineIdx >= 0 ? unfenced.slice(inlineIdx + inlineMarker.length).trim() : ""

  const inlineFiles: Array<{ readonly path: string; readonly content: string }> = []
  if (inlinePart.length > 0) {
    const fileHeaderRe = /^---\s*FILE:\s*(.+?)\s*---\s*$/gm
    const matches: Array<{ readonly path: string; readonly headerEnd: number; readonly headerStart: number }> = []
    let fm: RegExpExecArray | null
    while ((fm = fileHeaderRe.exec(inlinePart)) !== null) {
      const p = fm[1]?.trim()
      if (p) {
        matches.push({
          path: p,
          headerStart: fm.index,
          headerEnd: fm.index + fm[0].length
        })
      }
    }
    for (let i = 0; i < matches.length && inlineFiles.length < 12; i += 1) {
      const cur = matches[i]!
      const nextStart = matches[i + 1]?.headerStart ?? inlinePart.length
      const rawBody = inlinePart.slice(cur.headerEnd, nextStart).replace(/^\r?\n/, "").replace(/\r?\n$/, "")
      const cleanRel = normalizeRepoPathKey(cur.path.replace(/^\/app\/+/, ""))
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
  const withoutReminders = prompt
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .trim()
  if (!/^##\s+(?:Available skills|Skills(?:\s+delta|\s+update)?)\b/i.test(withoutReminders)) {
    return withoutReminders
  }
  const lines = withoutReminders.split(/\r?\n/)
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
    if (
      /^Note:\s/i.test(line) ||
      /^Warning:\s/i.test(line) ||
      /^Invoke\s+a\s+skill\b/i.test(line) ||
      /^Call\s+`skill\(/i.test(line) ||
      /^###\s+(?:Skill roots|Skills|Added skills|Removed skills|Updated skills)\b/i.test(line) ||
      /^r\d+\s*=\s*\S/.test(line)
    ) {
      idx += 1
      continue
    }
    if (/^[-*]\s+/.test(line)) {
      sawSkillItem = true
      idx += 1
      continue
    }
    break
  }
  const remainder = lines.slice(idx).join("\n").trim()
  return remainder.length > 0 ? remainder : withoutReminders
}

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
    const compactHeaderLines = preamble
      .split(/\r?\n/)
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
  const pathRe = /(?:^|[\s`"'([:])(\/?[A-Za-z0-9_@.-]+(?:\/[A-Za-z0-9_@.-]+)+\.[A-Za-z0-9]+)(?=$|[\s`"')\].,:;])/g
  let m: RegExpExecArray | null
  while ((m = pathRe.exec(objectiveSource)) !== null) {
    const p = m[1]
    if (p && !p.startsWith("http") && !p.includes("//") && !p.startsWith("/tmp/")) {
      fileMatches.add(normalizeRepoPathKey(p.replace(/^\/app\/+/, "")))
    }
  }
  for (const inlined of inlineFiles) {
    fileMatches.add(inlined.path)
  }

  const acceptanceCriteria: Array<string> = []
  const constraints: Array<string> = []
  for (const rawLine of objectiveSource.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    if (/^(?:[-*]|\d+\.)\s+/.test(line)) {
      const item = line.replace(/^(?:[-*]|\d+\.)\s+/, "").trim()
      if (/\b(?:must|never|do not|don't|without|only|strictly)\b/i.test(item)) {
        if (constraints.length < 16) constraints.push(item.slice(0, 200))
      } else if (acceptanceCriteria.length < 24) {
        acceptanceCriteria.push(item.slice(0, 200))
      }
    } else if (
      /\b(?:pnpm|npm|vitest|pytest|cargo|go\s+test|make\s+test|benchmark\.py|setup\.py)\b/.test(line) &&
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

export function extractProseChecklistForBrief(objectiveSource: string, maxItems = 14): ReadonlyArray<string> {
  const out: Array<string> = []
  const seen = new Set<string>()
  const push = (prefix: string, raw: string): void => {
    const cleanItem = raw.replace(/\s+/g, " ").trim().slice(0, 200)
    const key = cleanItem.toLowerCase()
    if (cleanItem.length < 16 || seen.has(key) || out.length >= maxItems) return
    seen.add(key)
    out.push(`- [${prefix}] ${cleanItem}`)
  }
  const BOILERPLATE_SENTENCE_RE =
    /^(?:you\s+have\s+\d+\s+seconds\s+to\s+complete|do\s+not\s+cheat\s+by\s+using\s+online|-?\s*(?:working\s+directory|turn\s+budget|small\s+initial\s+workspace\s+files)\b)/i

  let inCodeFence = false
  for (const rawLine of objectiveSource.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith("```")) {
      inCodeFence = !inCodeFence
      continue
    }
    if (inCodeFence || line.length === 0) continue
    if (/^(?:[-*]|\d+\.)\s+/.test(line)) {
      const item = line.replace(/^(?:[-*]|\d+\.)\s+/, "").trim()
      if (!BOILERPLATE_SENTENCE_RE.test(item)) {
        push(/\b(?:must|never|do not|don't|without|only|strictly)\b/i.test(item) ? "Constraint" : "Deliverable", item)
      }
      continue
    }
    for (const rawSent of line.split(/(?<=[.!?])\s+(?=[A-Z`"/])/)) {
      const sent = rawSent.trim()
      if (sent.length < 18 || BOILERPLATE_SENTENCE_RE.test(sent)) continue
      if (
        /\b(?:must|must\s+not|shall|never|do\s+not|don't|cannot|is\s+not\s+accepted|without\s+gaps|at\s+least\s+\d|at\s+most\s+\d|no\s+more\s+than\s+\d)\b|[≥≤]|>=|<=/i.test(
          sent
        )
      ) {
        push("Constraint", sent)
      } else if (
        /\b(?:you\s+should\s+(?:insert|write|create|produce|build|implement|save|configure)|write\s+a\s+[^\n.]{3,60}\s+at\s+\/app\/|build\s+a\s+[^\n.]{3,60}\s+at\s+\/app\/|saves?\s+two\b|create\s+exactly\s+one\b)\b/i.test(
          sent
        )
      ) {
        push("Deliverable", sent)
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
      const lineCount = file.content.split(/\r?\n/).length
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
    const target = input.target.replace(/\s+/g, " ").trim().slice(0, 80)
    const outcome = input.outcome.replace(/\s+/g, " ").trim().slice(0, 140)
    if (!target || !outcome) return
    const key = `${target.toLowerCase()}::${outcome.toLowerCase().replace(/\b\d+(?:\.\d+)?\b/g, "#")}`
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
    const cmd = rec.commandOrTarget.replace(/\s+/g, " ").trim()
    if (cmd.length === 0) return

    if (
      (tool === "bash" || tool === "shell") &&
      /(?:^|[;&|]\s*)(?:cat|head|tail|sed\s+-n)\s+(?!>)/i.test(cmd) &&
      !/(?:^|[^0-9>&])>>?\s*/.test(cmd)
    ) {
      this.bashFileReadCountWithoutRecall += 1
    }
    if (tool === "grep" || tool === "rg" || tool === "glob") {
      this.recursiveBashScanCount = 0
    } else if (
      (tool === "bash" || tool === "shell") &&
      /(?:^|[;&|]\s*)(?:(?:e|f)?grep\s+[^\n;&|]*-[a-zA-Z]*[rR]|find\s+(?:\.|\S+)\s+)/i.test(cmd)
    ) {
      this.recursiveBashScanCount += 1
    }

    const rawBody = rec.prunedOutput
      .replace(/^exit\s+\d+\s*\n?/i, "")
      .trim()
    const nonEmptyLines = rawBody
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && l !== "---")

    const pushFact = (key: string, text: string): void => {
      const normKey = key.toLowerCase().slice(0, 80)
      const cleanText = text.replace(/\s+/g, " ").trim().slice(0, 145)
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
    // Capture zero-match grep / wc -l == 0 probes explicitly so the model never hallucinates positive matches later
    if (
      (nonEmptyLines.length === 0 ||
        rawBody === "(empty output)" ||
        (nonEmptyLines.length === 1 && nonEmptyLines[0] === "0")) &&
      /(?:grep|rg|wc\s+-l)/i.test(cmd)
    ) {
      pushFact(`zero:${shortCmd}`, `[r${rec.round}] 0 matches for \`${shortCmd}\``)
      return
    }

    if (!rec.ok) return

    // Capture high-signal numeric counts, versions, git remotes, and compact grep/glob findings
    const signalLines = nonEmptyLines.filter(
      (l) =>
        /^(?:===|origin\s+|\d+\s+\S|"[^"]+"\s*:\s*"[\^~>=<\d]|\d+:\s*"[^"]+"|Matches for )/i.test(
          l
        ) ||
        /\b\d+\s+(?:total|files?|lines?|tests?|tables?)\b/i.test(l)
    )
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
      const padWidth = String(Math.max(1, clampedEnd)).length
      const sliceLines = existing.lines
        .slice(clampedStart - 1, clampedEnd)
        .map((line, idx) => formatHashline(clampedStart + idx, line, padWidth))
      this.fileCache.set(key, {
        ...existing,
        slicesRead: updatedRanges,
        lastRequestedRange: { startLine: clampedStart, endLine: clampedEnd },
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
      lastRequestedRange: { startLine: clampedStart, endLine: clampedEnd },
      lastRecalledAtRound: this.roundsExecutedCounter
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
    const key = normalizeRepoPathKey(filePath.replace(/^\/app\/+/, ""))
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
    const raw = input.rawOutput
    const sections = /\r?\n\r?\n---\r?\n\r?\n/.test(raw)
      ? raw.split(/\r?\n\r?\n---\r?\n\r?\n/)
      : [raw]
    const results: Array<ZeratulRecallResult> = []

    for (const section of sections) {
      const trimmed = section.trim()
      if (trimmed.length === 0) continue

      const unchangedMatch =
        /^\[File unchanged since last read:\s*(.+?)\s*\((\d+)\s+lines,.*?lines\s+(\d+)-(\d+)\)/i.exec(
          trimmed
        )
      if (unchangedMatch) {
        const rawPath = unchangedMatch[1]?.trim() || input.fallbackPath || "unknown"
        const cleanKey = normalizeRepoPathKey(rawPath.replace(/^\/app\/+/, ""))
        const totalHint = Number.parseInt(unchangedMatch[2] ?? "0", 10) || 0
        const parsedStart = Number.parseInt(unchangedMatch[3] ?? "1", 10) || 1
        const parsedEnd =
          Number.parseInt(unchangedMatch[4] ?? String(parsedStart), 10) || parsedStart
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

      const rawLines = section.split(/\r?\n/)
      let bodyStartIdx = 0
      let headerPath: string | undefined
      let headerStart: number | undefined
      let headerEnd: number | undefined
      let headerTotal: number | undefined

      const firstLine = rawLines[0]?.trim() ?? ""
      const fileHdr =
        /^File:\s*(.+?)\s*\(lines\s+(\d+)-(\d+)\s+of\s+(\d+)\)\s*$/i.exec(firstLine) ??
        /^\[(?:File|Showing)(?:\s*:\s*|\s+lines\s+)(?:(.+?)\s+)?(\d+)-(\d+)\s+of\s+(\d+)\]/i.exec(
          firstLine
        )
      if (fileHdr) {
        if (fileHdr[1]) headerPath = fileHdr[1].trim()
        headerStart = Number.parseInt(fileHdr[2] ?? "1", 10) || undefined
        headerEnd = Number.parseInt(fileHdr[3] ?? "1", 10) || undefined
        headerTotal = Number.parseInt(fileHdr[4] ?? "0", 10) || undefined
        bodyStartIdx = 1
      } else if (/^File:\s*(.+?)\s*$/i.test(firstLine) && rawLines.length > 1) {
        headerPath = firstLine.replace(/^File:\s*/i, "").trim()
        if (/^Error:/i.test(rawLines[1]?.trim() ?? "")) {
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
        /^…\s*\(\d+\s+(?:more|bytes|lines)/i.test(bodyLines[bodyLines.length - 1]?.trim() ?? "")
      ) {
        bodyLines = bodyLines.slice(0, -1)
      }

      const resolvedKey = normalizeRepoPathKey(
        (headerPath ?? input.fallbackPath ?? "unknown").replace(/^\/app\/+/, "")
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
          lastRecalledAtRound: this.roundsExecutedCounter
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
        const lines = input.updatedContent.split(/\r?\n/)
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
      diffSummary: input.command.replace(/\s+/g, " ").trim().slice(0, 200),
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
        input.prunedOutput
          .split(/\r?\n/)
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
    const normalizedProbeKey = `${rec.toolName.toLowerCase()}::${rec.commandOrTarget
      .replace(/^\s*cd\s+(?:'[^']+'|"[^"]+"|[^\s;&|]+)\s*&&\s*/i, "")
      .replace(/\s*2>\/dev\/null/g, "")
      .replace(/\s*\|\s*head(?:\s+-n?\s*\d+)?/g, "")
      .replace(/\s+/g, " ")
      .trim()}`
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
    const cleanOutLines = rec.prunedOutput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("[container "))
    const firstNonHeader = cleanOutLines[0] ?? "(empty)"
    const lastNonHeader = cleanOutLines[cleanOutLines.length - 1] ?? firstNonHeader
    const isEmptyOrDone =
      cleanOutLines.length === 0 ||
      (cleanOutLines.length <= 2 && /^(?:done|\(empty output\)|0|none|\[\])$/i.test(lastNonHeader))
    const hasLowMetric =
      /\b(?:0\s*hits|no\s+match(?:es)?|not\s+periodic|mismatch|failed|error|match\s+\d+\/\d+\s*=\s*0\.[0-4])/i.test(
        rec.prunedOutput
      )
    if (!rec.ok || isEmptyOrDone || hasLowMetric || adjacentDuplicate || crossRoundDuplicate) {
      const targetLabel = rec.commandOrTarget
        .replace(/^\s*cd\s+(?:'[^']+'|"[^"]+"|[^\s;&|]+)\s*&&\s*/i, "")
        .split(/\r?\n/, 1)[0]!
        .slice(0, 64)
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
    const compact = rawNudge
      .replace(/<\/?stall_watchdog_intervention[^>]*>/gi, "")
      .replace(/\s+/g, " ")
      .trim()
    if (compact.length > 0) {
      this.pendingVerifyDirective = compact.slice(0, 480)
    }
  }

  noteSystem2SpecialistCompleted(summary: string, verifiedComplete = true): void {
    this.system2SpecialistDigest = summary.trim().slice(0, 1_100) || undefined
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
