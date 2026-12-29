/**
 * Task-neutral Zeratul Turn Controller Gates (`controllerGates.ts`).
 *
 * Addresses the 3 concrete engineering failure modes observed in the `RealRepo-12` baseline:
 *   1. Trailing-colon / no-tool intent auto-nudge (`detectIncompleteActionAnnouncement`),
 *   2. Hard canonical duplicate-probe short-circuit (`canonicalizeZeratulProbeSignature`),
 *   3. Immediate post-verification `[VERIFIED_GREEN]` wrap-up gate (`isPostEditTestOrTypecheckCommand`).
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { ChatToolCall } from "../providers/index.ts"
import {
  parsePsionicQwen4XmlToolCalls,
  type Qwen4ToolParamSchemaMap
} from "../../providers/qwen4XmlToolCalls.ts"
import {
  collapseWhitespace,
  extractAsciiWordsLower,
  extractFilePathsFromText,
  isAsciiDigit,
  isAsciiLetter,
  isPostEditTestOrTypecheckCommand as isPostEditTestOrTypecheckCommandImpl,
  normalizeReadOnlyBashForProbe,
  normalizeSlashes,
  splitLines,
  stripBacktickSpans,
  splitShellClauses,
  stripLeadingDotSlash,
  stripTrailingSlashes
} from "./textAndShellSyntax.ts"

export const NO_TOOL_INTENT_MAX_NUDGES_PER_TURN = 2

export const NO_TOOL_INTENT_NUDGE_DIRECTIVE =
  "You announced an action without emitting a tool call. Emit the exact tool call now, or write your complete final answer citing verified facts."

const ACTION_INTENT_PREFIXES: ReadonlyArray<string> = [
  "reading ", "inspecting ", "checking ", "searching ", "running ", "editing ",
  "writing ", "opening ", "looking ", "verifying ", "grepping ", "finding ",
  "listing ", "examining ", "fetching ", "executing ", "testing ",
  "let me ", "i'll ", "i will ", "i am going to ", "i need to ", "i still need to ",
  "now i'll ", "now i will ", "next, i'll ", "next i'll ", "next, i will ", "next i will ",
  "next ", "next, ", "now ", "now, ", "first ", "first, "
]

const SELF_TALK_LEADERS: ReadonlyArray<string> = [
  "let me ", "i'll ", "i will ", "i am going to ", "i need to ", "i still need to "
]

const SELF_TALK_VERBS = new Set([
  "read", "inspect", "check", "look", "search", "open", "find",
  "examine", "verify", "edit", "fix", "run", "grep", "locate"
])

function hasFinalReportStructure(text: string): boolean {
  if (text.includes("\n|") && text.includes("---")) return true
  const lower = text.toLowerCase()
  for (const hdr of ["summary:", "conclusion:", "findings:", "verified:", "result:", "answer:"]) {
    if (lower.includes(hdr)) return true
  }
  return false
}

function splitSentenceClauses(text: string): Array<string> {
  const out: Array<string> = []
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!
    if (c === "." || c === "!" || c === "?" || c === "\n") {
      const next = text[i + 1]
      if (c === "\n" || next === undefined || next === " " || next === "\t" || next === "\n") {
        const seg = collapseWhitespace(text.slice(start, i + 1))
        if (seg.length > 0) out.push(seg)
        start = i + 1
      }
    }
  }
  if (start < text.length) {
    const tail = collapseWhitespace(text.slice(start))
    if (tail.length > 0) out.push(tail)
  }
  return out
}

/**
 * Detects when an assistant response ends by announcing an upcoming inspection/tool action
 * (e.g. `"Reading the definition range directly:"`, `"Let me check ..."`) or loops in repeated
 * self-talk intent sentences (`"Let me inspect ... Let me read ... Let me look ..."`) without
 * emitting a tool call or providing a complete final answer. Strictly task-neutral, zero regexes.
 */
export function detectIncompleteActionAnnouncement(assistantText: string): boolean {
  const trimmed = assistantText.trim()
  if (trimmed.length === 0) return false
  if (trimmed.endsWith("```")) return false

  const lines = splitLines(trimmed)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  if (lines.length === 0) return false
  const lastLine = lines[lines.length - 1]!
  const lastLineLower = lastLine.toLowerCase()

  if (lastLine.endsWith(":")) {
    if (ACTION_INTENT_PREFIXES.some((p) => lastLineLower.startsWith(p))) {
      return true
    }
    if (trimmed.length < 700 && !hasFinalReportStructure(trimmed)) {
      return true
    }
  }

  if (!trimmed.includes("```") && !hasFinalReportStructure(trimmed)) {
    const tailLower = trimmed.slice(-520).toLowerCase()
    let selfTalkHits = 0
    for (const leader of SELF_TALK_LEADERS) {
      let idx = tailLower.indexOf(leader)
      while (idx >= 0) {
        const after = tailLower.slice(idx + leader.length).trimStart()
        const firstWord = extractAsciiWordsLower(after)[0] ?? ""
        if (SELF_TALK_VERBS.has(firstWord)) selfTalkHits += 1
        idx = tailLower.indexOf(leader, idx + leader.length)
      }
    }
    if (selfTalkHits >= 2) return true
    if (trimmed.length < 1_200) {
      const clauses = splitSentenceClauses(trimmed)
      const tailClause = (clauses[clauses.length - 1] ?? "").toLowerCase()
      if (
        tailClause.length >= 6 &&
        tailClause.length <= 200 &&
        ACTION_INTENT_PREFIXES.some((p) => tailClause.startsWith(p))
      ) {
        return true
      }
    }
  }

  return false
}

const ARGS_RECORD_SCHEMA = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

function normalizePathArg(raw: string): string {
  return stripTrailingSlashes(stripLeadingDotSlash(normalizeSlashes(raw.trim()))) || "."
}

function stableNormalizeValue(value: unknown): unknown {
  if (typeof value === "string") {
    return collapseWhitespace(value)
  }
  if (Array.isArray(value)) {
    return value.map(stableNormalizeValue)
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key]
      if (v !== undefined && v !== null && v !== "") {
        out[key] = stableNormalizeValue(v)
      }
    }
    return out
  }
  return value
}

export interface CanonicalZeratulProbe {
  readonly toolName: string
  readonly signature: string
  readonly summary: string
  readonly readTarget?: string | undefined
  readonly readStart?: number | undefined
  readonly readEnd?: number | undefined
}

/**
 * Produces a canonical session-level deduplication signature for read-only probe tools
 * (`read`, `grep`, `glob`, `list`, `exec_vm`, and read-only `bash`).
 * Returns `undefined` for mutating tools (`edit`, `write`, mutating `bash`, etc.).
 */
export function canonicalizeZeratulProbeSignature(
  toolName: string,
  rawArgs: string | undefined
): CanonicalZeratulProbe | undefined {
  const lower = toolName.trim().toLowerCase()
  const parsedOpt = rawArgs ? Schema.decodeUnknownOption(ARGS_RECORD_SCHEMA)(rawArgs) : Option.none()
  const args: Record<string, unknown> = Option.isSome(parsedOpt) ? parsedOpt.value : {}

  if (lower === "read" || lower === "read_file") {
    const rawPath =
      (typeof args["filePath"] === "string" && args["filePath"]) ||
      (typeof args["file_path"] === "string" && args["file_path"]) ||
      (typeof args["path"] === "string" && args["path"]) ||
      (typeof args["TargetFile"] === "string" && args["TargetFile"]) ||
      ""
    const batch = Array.isArray(args["paths"])
      ? (args["paths"] as Array<unknown>)
          .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
          .map(normalizePathArg)
          .sort()
      : []
    const start =
      typeof args["offset"] === "number"
        ? args["offset"]
        : typeof args["startLine"] === "number"
          ? args["startLine"]
          : typeof args["start_line"] === "number"
            ? args["start_line"]
            : typeof args["StartLine"] === "number"
              ? args["StartLine"]
              : 1
    const limit =
      typeof args["limit"] === "number"
        ? args["limit"]
        : typeof args["maxLines"] === "number"
          ? args["maxLines"]
          : undefined
    const end =
      typeof args["endLine"] === "number"
        ? args["endLine"]
        : typeof args["end_line"] === "number"
          ? args["end_line"]
          : typeof args["EndLine"] === "number"
            ? args["EndLine"]
            : limit !== undefined
              ? start + limit - 1
              : 160
    const target = rawPath ? normalizePathArg(rawPath) : batch.join(",")
    if (!target) return undefined
    return {
      toolName: "read",
      signature: `read:${JSON.stringify({ target, start, end })}`,
      summary: `${target}:${start}-${end}`,
      ...(rawPath ? { readTarget: normalizePathArg(rawPath), readStart: start, readEnd: end } : {})
    }
  }

  if (lower === "grep" || lower === "rg") {
    const pattern = String(args["pattern"] ?? args["query"] ?? args["Query"] ?? "").trim()
    if (!pattern) return undefined
    const rawTarget = String(
      args["path"] ?? args["SearchPath"] ?? args["include"] ?? args["glob"] ?? "."
    )
    const target = normalizePathArg(rawTarget)
    const include = typeof args["include"] === "string" ? args["include"].trim() : ""
    const caseInsensitive = Boolean(args["caseInsensitive"] ?? args["ignoreCase"] ?? args["i"])
    return {
      toolName: "grep",
      signature: `grep:${JSON.stringify({ pattern, target, include, caseInsensitive })}`,
      summary: `grep("${pattern.slice(0, 60)}", ${target})`
    }
  }

  if (lower === "glob" || lower === "list" || lower === "ls") {
    const pattern = String(args["pattern"] ?? args["glob"] ?? "*").trim()
    const target = normalizePathArg(String(args["path"] ?? args["dir"] ?? "."))
    return {
      toolName: lower === "glob" ? "glob" : "list",
      signature: `glob:${JSON.stringify({ pattern, target })}`,
      summary: `${lower}("${pattern.slice(0, 50)}", ${target})`
    }
  }

  if (lower === "exec_vm" || lower === "tassadar") {
    const normalized = stableNormalizeValue(args)
    const sig = JSON.stringify(normalized)
    if (sig === "{}") return undefined
    return {
      toolName: "exec_vm",
      signature: `exec_vm:${sig}`,
      summary: `exec_vm(${sig.slice(0, 80)})`
    }
  }

  if (lower === "bash" || lower === "shell") {
    const rawCmd = collapseWhitespace(String(args["command"] ?? args["cmd"] ?? ""))
    const normalizedCmd = normalizeReadOnlyBashForProbe(rawCmd)
    if (!normalizedCmd) return undefined
    return {
      toolName: "bash",
      signature: `bash_ro:${normalizedCmd}`,
      summary: normalizedCmd.slice(0, 90)
    }
  }

  return undefined
}

export interface NormalizedInlineScriptProbe {
  readonly isInlineHeredoc: boolean
  readonly interpreter: string
  readonly targetFiles: ReadonlyArray<string>
  readonly targetFilesKey: string
  readonly opTokens: ReadonlySet<string>
  readonly summary: string
}

const INLINE_INTERPRETERS = new Set(["python", "python3", "perl", "node", "ruby", "bash", "sh"])
const INLINE_FIRST_LINE_MUTATORS = new Set(["rm", "mv", "cp", "chmod", "chown", "patch"])
const INLINE_OP_MOTIFS: ReadonlyArray<string> = ["==", "!=", "<=", ">=", "+=", "-=", "**", "//", "<<", ">>"]

function stripNumbersForFingerprint(text: string): string {
  let out = ""
  let i = 0
  while (i < text.length) {
    if (isAsciiDigit(text.charCodeAt(i))) {
      while (i < text.length && (isAsciiDigit(text.charCodeAt(i)) || text[i] === ".")) i += 1
      out += "#N"
      continue
    }
    out += text[i]!
    i += 1
  }
  return out
}

function hasInlineOpenWriteOutsideTmp(text: string): boolean {
  const lower = text.toLowerCase()
  let idx = lower.indexOf("open(")
  while (idx >= 0) {
    const close = lower.indexOf(")", idx)
    const snippet = close > idx ? lower.slice(idx, close + 1) : lower.slice(idx, idx + 120)
    const hasWrite =
      snippet.includes("'w") || snippet.includes('"w') ||
      snippet.includes("'a") || snippet.includes('"a') ||
      snippet.includes("'+") || snippet.includes('"+')
    if (hasWrite && !snippet.includes("'/tmp/") && !snippet.includes('"/tmp/')) {
      return true
    }
    idx = lower.indexOf("open(", idx + 5)
  }
  return false
}

const INLINE_OP_KEYWORD_SET = new Set([
  "import",
  "from",
  "for",
  "while",
  "if",
  "elif",
  "else",
  "def",
  "class",
  "return",
  "try",
  "except",
  "with",
  "open",
  "read",
  "readlines",
  "split",
  "splitlines",
  "join",
  "print",
  "len",
  "range",
  "sum",
  "zip",
  "enumerate",
  "sorted",
  "set",
  "dict",
  "list",
  "tuple",
  "int",
  "ord",
  "chr",
  "abs",
  "min",
  "max",
  "map",
  "filter",
  "any",
  "all",
  "re",
  "finditer",
  "findall",
  "search",
  "match",
  "sub",
  "compile",
  "collections",
  "counter",
  "defaultdict",
  "most_common",
  "struct",
  "unpack",
  "zlib",
  "gzip",
  "lzma",
  "json",
  "loads",
  "load",
  "isalpha",
  "isdigit",
  "lower",
  "upper",
  "strip",
  "encode",
  "decode",
  "startswith",
  "endswith",
  "count",
  "index",
  "append",
  "items",
  "values",
  "keys"
])

/**
 * Extracts a task-neutral structural fingerprint for inline script / heredoc probes
 * (`python3 - <<'EOF'`, `perl -e`, `node -e`, etc.) so renamed local variables or
 * tweaked numeric bounds (`range(1, 40)` vs `range(1, 300)`) still match as near-duplicate probes.
 */
export function extractNormalizedInlineScriptProbe(
  rawCommand: string
): NormalizedInlineScriptProbe | undefined {
  const trimmed = rawCommand.trim()
  if (trimmed.length === 0) return undefined
  const clauses = splitShellClauses(trimmed)
  let interpreter: string | undefined
  let isInlineHeredoc = false
  for (const cl of clauses) {
    const first = cl.tokens[0]?.text.toLowerCase() ?? ""
    const slash = first.lastIndexOf("/")
    const base = slash >= 0 ? first.slice(slash + 1) : first
    if (INLINE_FIRST_LINE_MUTATORS.has(base)) return undefined
    if (base === "git" && ["add", "commit", "push", "reset", "checkout"].includes((cl.tokens[1]?.text ?? "").toLowerCase())) {
      return undefined
    }
    if ((base === "sed" || base === "perl") && cl.tokens.some((t) => !t.quoted && t.text.startsWith("-i"))) {
      return undefined
    }
    if (INLINE_INTERPRETERS.has(base)) {
      const hasInlineFlag = cl.tokens.some((t) => !t.quoted && (t.text === "-c" || t.text === "-e"))
      if (cl.hasHeredoc || hasInlineFlag) {
        interpreter = base
        isInlineHeredoc = cl.hasHeredoc
      }
    }
  }
  if (!interpreter) return undefined
  if (hasInlineOpenWriteOutsideTmp(trimmed)) return undefined

  const targetFiles = extractFilePathsFromText(trimmed)
    .map((f) => stripLeadingDotSlash(f).toLowerCase())
    .filter((f, idx, arr) => f.length >= 3 && arr.indexOf(f) === idx)
    .sort()
  const targetFilesKey = targetFiles.join(",")

  const noComments = stripNumbersForFingerprint(
    splitLines(trimmed)
      .map((line) => {
        const lt = line.trimStart()
        return lt.startsWith("#") || lt.startsWith("//") ? "" : line
      })
      .join("\n")
  )

  const opTokens = new Set<string>()
  for (const f of targetFiles) {
    opTokens.add(`file:${f}`)
  }
  for (const w of extractAsciiWordsLower(noComments)) {
    if (INLINE_OP_KEYWORD_SET.has(w)) {
      opTokens.add(`kw:${w}`)
    }
  }
  for (const motif of INLINE_OP_MOTIFS) {
    if (noComments.includes(motif)) opTokens.add(`op:${motif}`)
  }
  if (noComments.includes("%")) opTokens.add("op:%")
  if (noComments.includes("[:#N]")) opTokens.add("op:[:#N]")
  if (noComments.includes("[#N:#N]")) opTokens.add("op:[#N:#N]")

  if (opTokens.size < 3) return undefined
  const firstLine = collapseWhitespace(splitLines(trimmed)[0] ?? trimmed)
  const summary =
    targetFiles.length > 0
      ? `${interpreter} inline(${targetFiles.slice(0, 2).join(", ")})`
      : firstLine.slice(0, 90)

  return {
    isInlineHeredoc,
    interpreter,
    targetFiles,
    targetFilesKey,
    opTokens,
    summary
  }
}

export function computeTokenJaccardSimilarity(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>
): number {
  if (a.size === 0 || b.size === 0) return 0
  let intersection = 0
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a]
  for (const tok of smaller) {
    if (larger.has(tok)) intersection += 1
  }
  const union = a.size + b.size - intersection
  return union <= 0 ? 0 : intersection / union
}

export interface InlineProbeHistoryEntry {
  readonly round: number
  readonly editEpoch: number
  readonly isInlineHeredoc: boolean
  readonly targetFiles: ReadonlyArray<string>
  readonly targetFilesKey: string
  readonly opTokens: ReadonlySet<string>
  readonly summary: string
  readonly outputExcerpt: string
}

export function extractBashCommandFromRawToolArgs(rawArgs: string | undefined): string {
  if (!rawArgs) return ""
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>
    return String(parsed["command"] ?? parsed["cmd"] ?? "")
  } catch {
    return ""
  }
}

export function evaluateInlineProbeLoopBlock(input: {
  readonly inlineProbe: NormalizedInlineScriptProbe
  readonly recentInlineProbes: ReadonlyArray<InlineProbeHistoryEntry>
  readonly consecutiveInlineHeredocs: number
  readonly currentRound: number
  readonly editEpoch: number
}):
  | {
      readonly blocked: true
      readonly priorRound: number
      readonly signature: string
      readonly summary: string
      readonly message: string
    }
  | { readonly blocked: false } {
  const recentWindow = input.recentInlineProbes.filter(
    (p) => p.editEpoch === input.editEpoch && input.currentRound - p.round <= 6
  )
  const nearDups = recentWindow.filter((p) => {
    const sameTargets =
      input.inlineProbe.targetFiles.length === 0 ||
      p.targetFiles.length === 0 ||
      input.inlineProbe.targetFilesKey === p.targetFilesKey ||
      input.inlineProbe.targetFiles.some((f) => p.targetFiles.includes(f))
    if (!sameTargets) return false
    return computeTokenJaccardSimilarity(input.inlineProbe.opTokens, p.opTokens) >= 0.75
  })
  if (nearDups.length >= 3) {
    const prior = nearDups[nearDups.length - 1]!
    return {
      blocked: true,
      priorRound: prior.round,
      signature: `inline_probe_loop:${input.inlineProbe.interpreter}:${input.inlineProbe.targetFilesKey || "stdin"}`,
      summary: input.inlineProbe.summary,
      message: formatDuplicateProbeBlockedMessage({
        priorRound: prior.round,
        summary: input.inlineProbe.summary,
        outputExcerpt: prior.outputExcerpt,
        continuationHint:
          `MANDATORY PIVOT: ${nearDups.length} near-duplicate inline script probes ran in the last 6 rounds (${input.inlineProbe.summary}). ` +
          `STOP pasting inline heredocs — use \`write\` to create a single persistent reusable analysis script at \`/tmp/analyze.py\` (testing a genuinely NEW hypothesis) or edit the target deliverable directly.`
      })
    }
  }
  if (input.inlineProbe.isInlineHeredoc && input.consecutiveInlineHeredocs >= 5) {
    const prior = input.recentInlineProbes[input.recentInlineProbes.length - 1]
    const priorRound = prior?.round ?? Math.max(1, input.currentRound - 1)
    return {
      blocked: true,
      priorRound,
      signature: `inline_heredoc_streak:${input.inlineProbe.interpreter}`,
      summary: input.inlineProbe.summary,
      message: formatDuplicateProbeBlockedMessage({
        priorRound,
        summary: input.inlineProbe.summary,
        outputExcerpt: prior?.outputExcerpt,
        continuationHint:
          `MANDATORY PIVOT: ${input.consecutiveInlineHeredocs} consecutive inline heredoc probes executed without editing the target deliverable. ` +
          `Write a persistent script under \`/tmp/analyze.py\` via \`write\` or apply your changes to the target file now.`
      })
    }
  }
  return { blocked: false }
}

const SCORE_METRIC_LABELS: ReadonlyArray<string> = [
  "matches", "matched", "match", "passed", "pass rate", "pass", "score", "accuracy", "correct", "criteria"
]

function parseNumberAt(s: string, start: number): { readonly val: number; readonly next: number } | undefined {
  let i = start
  let seenDigit = false
  let seenDot = false
  while (i < s.length) {
    const c = s.charCodeAt(i)
    if (isAsciiDigit(c)) {
      seenDigit = true
      i += 1
    } else if (c === 46 && !seenDot) {
      seenDot = true
      i += 1
    } else {
      break
    }
  }
  if (!seenDigit) return undefined
  const val = Number(s.slice(start, i))
  return Number.isFinite(val) ? { val, next: i } : undefined
}

/**
 * Extracts a task-neutral numeric accuracy / pass-ratio (0..1) from verification output.
 */
export function extractVerificationScoreRatio(prunedOutput: string, passed: boolean): number {
  const lower = prunedOutput.toLowerCase()
  for (const label of SCORE_METRIC_LABELS) {
    let idx = lower.indexOf(label)
    while (idx >= 0) {
      const prevOk = idx === 0 || !isAsciiLetter(lower.charCodeAt(idx - 1))
      let pos = idx + label.length
      if (prevOk) {
        while (pos < lower.length && (lower[pos] === ":" || lower[pos] === "=" || lower[pos] === " " || lower[pos] === "\t")) {
          pos += 1
        }
        const first = parseNumberAt(lower, pos)
        if (first) {
          let after = first.next
          while (after < lower.length && lower[after] === " ") after += 1
          if (lower[after] === "/") {
            after += 1
            while (after < lower.length && lower[after] === " ") after += 1
            const second = parseNumberAt(lower, after)
            if (second && second.val > 0 && first.val <= second.val) {
              return first.val / second.val
            }
          } else if (lower[after] === "%" && first.val >= 0 && first.val <= 100) {
            return first.val / 100
          }
        }
      }
      idx = lower.indexOf(label, idx + label.length)
    }
  }
  return passed ? 1.0 : 0.0
}

export function formatDuplicateProbeBlockedMessage(input: {
  readonly priorRound: number
  readonly summary: string
  readonly outputExcerpt?: string | undefined
  readonly continuationHint?: string | undefined
}): string {
  const base =
    `[DUPLICATE_PROBE_BLOCKED] Already ran this exact query in round #${input.priorRound}; ` +
    `inspect a DIFFERENT path/line range or synthesize from existing observations.`
  const hint = input.continuationHint?.trim() ?? ""
  const withHint = hint.length > 0 ? `${base}\n${hint}` : base
  const excerpt = input.outputExcerpt?.trim() ?? ""
  if (excerpt.length === 0) return withHint
  return `${withHint}\n\nCached observation from round #${input.priorRound} (${input.summary}):\n${excerpt.slice(0, 500)}`
}

/**
 * Matches real test / typecheck / verifier commands (never masked exit codes like `|| true`).
 */
export function isPostEditTestOrTypecheckCommand(command: string): boolean {
  return isPostEditTestOrTypecheckCommandImpl(command)
}

export function formatVerifiedGreenBanner(input: {
  readonly command: string
  readonly editEpoch: number
  readonly verifyEpoch: number
}): string {
  return (
    `[VERIFIED_GREEN] Post-edit verification (\`${input.command}\`, v${input.verifyEpoch}) exited 0 cleanly after e${input.editEpoch}. ` +
    `Stop exploring and emit your concise verified final summary immediately with NO tool calls (unless a new failure appears).`
  )
}

const STREAM_LOOP_TAIL_CHARS = 720
const STREAM_LOOP_MIN_UNIT_CHARS = 16
const STREAM_LOOP_MAX_UNIT_CHARS = 180

/**
 * Detects an in-stream prose decode repetition loop (e.g. a quantized local model repeating
 * `"Let me read the test section. "` 3+ times consecutively in one generation).
 * Never triggers inside fenced code blocks or markdown tables. Strictly task-neutral.
 */
export function detectStreamDecodeRepetitionLoop(partialText: string): boolean {
  if (partialText.length < STREAM_LOOP_MIN_UNIT_CHARS * 3) return false
  // Never interrupt inside an open fenced code block
  let fenceCount = 0
  let fIdx = partialText.indexOf("```")
  while (fIdx >= 0) {
    fenceCount += 1
    fIdx = partialText.indexOf("```", fIdx + 3)
  }
  if (fenceCount % 2 === 1) return false

  const tail = partialText.slice(-STREAM_LOOP_TAIL_CHARS)
  if (tail.includes("\n|") || tail.includes("```")) return false

  // Check 3+ consecutive identical sentence/clause units at the tail (delimited by .!? or newline)
  const segments = splitSentenceClauses(tail).filter(
    (s) => s.length >= STREAM_LOOP_MIN_UNIT_CHARS && s.length <= STREAM_LOOP_MAX_UNIT_CHARS
  )

  if (segments.length >= 3) {
    const checkRun = (endIdx: number): boolean => {
      if (endIdx < 2) return false
      const a = segments[endIdx]!.toLowerCase()
      const b = segments[endIdx - 1]!.toLowerCase()
      const c = segments[endIdx - 2]!.toLowerCase()
      return a === b && b === c
    }
    if (checkRun(segments.length - 1) || checkRun(segments.length - 2)) {
      return true
    }
  }

  return false
}

const RAW_XML_TOOL_CALL_SPILL_RE =
  /(?:<\/?tool_call\b|<function=[A-Za-z0-9_.-]+>|<\/function>|<parameter=[A-Za-z0-9_.-]+>)/i

function stripFencedCodeBlocksForSpillCheck(text: string): string {
  if (!text.includes("```")) return text
  let out = ""
  let i = 0
  while (i < text.length) {
    const open = text.indexOf("```", i)
    if (open < 0) {
      out += text.slice(i)
      break
    }
    out += text.slice(i, open)
    const close = text.indexOf("```", open + 3)
    if (close < 0) {
      out += text.slice(open)
      break
    }
    i = close + 3
  }
  return out
}

/**
 * Detects raw `<tool_call>` / `<function=...>` XML tags leaked into plain assistant text
 * outside fenced code blocks. Strictly task-neutral.
 */
export function hasRawXmlToolCallSpill(text: string): boolean {
  if (text.trim().length === 0) return false
  const outsideFences = stripFencedCodeBlocksForSpillCheck(text)
  return RAW_XML_TOOL_CALL_SPILL_RE.test(outsideFences)
}

/**
 * Strips raw `<tool_call>...</tool_call>` and dangling `<function=...>` / `<parameter=...>`
 * XML spill fragments from assistant prose as a defense-in-depth sanitizer when tools are disabled.
 */
export function stripRawXmlToolCallSpills(text: string): string {
  return text
    .replace(/<tool_call\b[\s\S]*?(?:<\/tool_call>|<\/\s*$|$)|<function=[A-Za-z0-9_.-]+>[\s\S]*?(?:<\/function>|$)|<\/?(?:tool_call|function|parameter)\b[^>]*>/gi, "")
    .trim()
}

function normalizeTruncatedXmlToolCallTail(text: string): string {
  const openIdx = text.indexOf("<tool_call>")
  if (openIdx === -1) return text
  const lastOpenIdx = text.lastIndexOf("<tool_call>")
  const lastCloseIdx = text.lastIndexOf("</tool_call>")
  if (lastCloseIdx > lastOpenIdx) return text
  const afterLastOpen = text.slice(lastOpenIdx).toLowerCase()
  if (!afterLastOpen.includes("</function")) return text
  let trimmedTail = text.trimEnd()
  const lastLt = trimmedTail.lastIndexOf("<")
  if (lastLt > lastOpenIdx) {
    const tailFrag = trimmedTail.slice(lastLt).toLowerCase().trim()
    if (tailFrag === "<" || tailFrag === "</" || "</tool_call>".startsWith(tailFrag)) {
      trimmedTail = trimmedTail.slice(0, lastLt).trimEnd()
    }
  }
  return `${trimmedTail}</tool_call>`
}

export interface RawXmlToolCallRecoveryResult {
  readonly recovered: boolean
  readonly toolCalls: ReadonlyArray<ChatToolCall>
  readonly cleanedText: string
  readonly hasResidualSpill: boolean
}

/**
 * Task-neutral post-model recovery guard for raw `<tool_call>` XML text spills emitted as plain
 * assistant text (including Wire v2 local quantized checkpoints that emit literal ASCII
 * `<tool_call>` tokens instead of special token IDs).
 *
 * Strictly validates that every recovered tool call targets an allowed tool in `allowedToolNames`
 * and carries a valid JSON object payload. Never executes unknown or syntactically broken calls.
 */
const TRIM_XML_SCALAR_KEYS = new Set([
  "path",
  "filePath",
  "file_path",
  "pattern",
  "query",
  "glob",
  "command",
  "cmd",
  "workdir",
  "cwd",
  "include",
  "domain",
  "task"
])

function normalizeRecoveredXmlArgs(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") {
      if (TRIM_XML_SCALAR_KEYS.has(k)) {
        out[k] = v.trim()
      } else if (!v.includes("\n") && v.startsWith(" ") && v.endsWith(" ") && v.trim().length > 0) {
        // Local quantized models emit `<parameter=oldText> code </parameter>` with symmetric padding spaces
        out[k] = v.slice(1, -1)
      } else {
        out[k] = v
      }
    } else {
      out[k] = v
    }
  }
  return out
}

export function recoverRawXmlToolCallSpill(input: {
  readonly text: string
  readonly allowedToolNames: ReadonlySet<string>
  readonly toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
}): RawXmlToolCallRecoveryResult {
  if (!hasRawXmlToolCallSpill(input.text)) {
    return {
      recovered: false,
      toolCalls: [],
      cleanedText: input.text,
      hasResidualSpill: false
    }
  }

  const candidate = normalizeTruncatedXmlToolCallTail(input.text)
  const parsed = parsePsionicQwen4XmlToolCalls(candidate, input.toolParamTypes, 0)
  const validCalls: Array<ChatToolCall> = []

  for (const call of parsed.toolCalls) {
    const name = call.name.trim()
    if (!input.allowedToolNames.has(name)) continue
    let normalizedArgsJson: string | undefined
    try {
      const obj = JSON.parse(call.argumentsJson) as unknown
      if (typeof obj === "object" && obj !== null && !Array.isArray(obj)) {
        normalizedArgsJson = JSON.stringify(normalizeRecoveredXmlArgs(obj as Record<string, unknown>))
      }
    } catch {
      normalizedArgsJson = undefined
    }
    if (normalizedArgsJson === undefined) continue
    validCalls.push({
      id: call.id,
      name,
      arguments: normalizedArgsJson
    })
  }

  const cleanedText = parsed.cleanedContent.trim()
  const hasResidualSpill = validCalls.length === 0 || hasRawXmlToolCallSpill(cleanedText)
  return {
    recovered: validCalls.length > 0,
    toolCalls: validCalls,
    cleanedText,
    hasResidualSpill
  }
}

const IMPERATIVE_EDIT_VERBS = new Set([
  "fix",
  "edit",
  "patch",
  "modify",
  "refactor",
  "implement",
  "resolve",
  "ship",
  "create"
])

/**
 * Returns true when `text` contains an imperative workspace-edit verb outside backticks
 * that is NOT immediately negated (e.g. "Do not edit files", "without modifying").
 */
export function hasUnnegatedImperativeEditVerb(text: string): boolean {
  const words = extractAsciiWordsLower(stripBacktickSpans(text))
  return words.some((w, idx) => {
    if (!IMPERATIVE_EDIT_VERBS.has(w)) return false
    const prev1 = idx > 0 ? words[idx - 1] : ""
    const prev2 = idx > 1 ? words[idx - 2] : ""
    if (
      prev1 === "not" ||
      prev1 === "no" ||
      prev1 === "never" ||
      prev1 === "without" ||
      prev1 === "dont" ||
      (prev2 === "do" && prev1 === "not") ||
      (prev2 === "don" && prev1 === "t")
    ) {
      return false
    }
    return true
  })
}
