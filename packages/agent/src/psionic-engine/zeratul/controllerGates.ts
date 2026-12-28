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

const MASKED_VERIFY_RE =
  /(?:\|\|\s*(?:true|:)\b|;\s*(?:true|:|exit\s+0)\s*$|2>\s*\/dev\/null\s*\|\|\s*true)/i

const LEADING_CD_OR_SET_RE =
  /^(?:(?:set\s+-[A-Za-z0-9+]+\s*(?:&&|;)\s*)*(?:cd\s+(?:'[^']+'|"[^"]+"|[^\s;&|]+)\s*&&\s*)+)+/i

const READ_ONLY_BASH_LEADING_RE =
  /^(?:ls|cat|head|tail|sed\s+-n|awk|wc|rg|grep|egrep|fgrep|find|stat|file|pwd|echo|printf|which|type|git\s+(?:-C\s+(?:'[^']+'|"[^"]+"|\S+)\s+)?(?:status|log|diff|show|branch|rev-parse|ls-files|grep)|jq|tr|cut|sort|uniq|xxd|hexdump|od|strings|shasum|sha256sum|md5|df|du|ps|uname|env|printenv)\b/i

const MUTATING_BASH_CUE_RE =
  /(?:(?:^|[^0-9>&])>>?\s*(?!\/dev\/null)|\b(?:rm|mv|cp|mkdir|rmdir|touch|chmod|chown|tee|dd|patch|git\s+(?:add|commit|push|reset|checkout|switch|merge|rebase|stash|clean|apply|cherry-pick)|sed\s+-i|perl\s+-i|npm\s+install|pnpm\s+install|pip\s+install|apt(?:-get)?\s+install|brew\s+install)\b)/i

function normalizeReadOnlyBashForProbe(cmd: string): string | undefined {
  const stripped = cmd
    .replace(LEADING_CD_OR_SET_RE, "")
    .replace(/\s*2>\s*\/dev\/null\b/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (stripped.length === 0) return undefined
  if (MUTATING_BASH_CUE_RE.test(stripped)) return undefined
  if (!READ_ONLY_BASH_LEADING_RE.test(stripped)) return undefined
  return stripped
}

export const NO_TOOL_INTENT_MAX_NUDGES_PER_TURN = 2

export const NO_TOOL_INTENT_NUDGE_DIRECTIVE =
  "You announced an action without emitting a tool call. Emit the exact tool call now, or write your complete final answer citing verified facts."

const LEADING_ACTION_ANNOUNCEMENT_RE =
  /^(?:Reading|Inspecting|Checking|Searching|Running|Editing|Writing|Opening|Looking|Verifying|Grepping|Finding|Listing|Examining|Fetching|Executing|Testing|Let me|I(?:'ll| will| am going to| need to| still need to)|Now I(?:'ll| will)|Next,?\s*I(?:'ll| will)|Next\b|Now\b|First\b)\b/i

const TRAILING_ACTION_SENTENCE_RE =
  /(?:^|[.!?\n]\s*)(?:Let me|I(?:'ll| will| am going to| need to| still need to)|Now I(?:'ll| will)|Next,?\s*I(?:'ll| will)|Reading|Inspecting|Checking|Searching|Running|Opening|Looking at|Verifying|Grepping|Examining)\b[^.!?\n]{2,180}(?::|\.\.\.|…|\.)?\s*$/i

const REPEATED_SELF_TALK_INTENT_RE =
  /\b(?:Let me|I(?:'ll| will| am going to| need to| still need to))\s+(?:read|inspect|check|look|search|open|find|examine|verify|edit|fix|run|grep|locate)\b/gi

const FINAL_REPORT_STRUCTURE_RE =
  /(?:\n\|[-:\s|]+\|\n|\b(?:Summary|Conclusion|Findings|Verified|Result|Answer)\s*:)/i

/**
 * Detects when an assistant response ends by announcing an upcoming inspection/tool action
 * (e.g. `"Reading the definition range directly:"`, `"Let me check ..."`) or loops in repeated
 * self-talk intent sentences (`"Let me inspect ... Let me read ... Let me look ..."`) without
 * emitting a tool call or providing a complete final answer. Strictly task-neutral.
 */
export function detectIncompleteActionAnnouncement(assistantText: string): boolean {
  const trimmed = assistantText.trim()
  if (trimmed.length === 0) return false
  // Complete fenced code blocks or long structured final reports are never premature stops
  if (trimmed.endsWith("```")) return false

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  if (lines.length === 0) return false
  const lastLine = lines[lines.length - 1]!

  if (lastLine.endsWith(":")) {
    if (LEADING_ACTION_ANNOUNCEMENT_RE.test(lastLine)) {
      return true
    }
    if (trimmed.length < 700 && !FINAL_REPORT_STRUCTURE_RE.test(trimmed)) {
      return true
    }
  }

  if (!trimmed.includes("```") && !FINAL_REPORT_STRUCTURE_RE.test(trimmed)) {
    const tailWindow = trimmed.slice(-520)
    const selfTalkMatches = tailWindow.match(REPEATED_SELF_TALK_INTENT_RE)
    if (selfTalkMatches && selfTalkMatches.length >= 2) {
      return true
    }
    if (trimmed.length < 1_200 && TRAILING_ACTION_SENTENCE_RE.test(trimmed)) {
      return true
    }
  }

  return false
}

const ARGS_RECORD_SCHEMA = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

function normalizePathArg(raw: string): string {
  const trimmed = raw.trim().replace(/\\/g, "/")
  return trimmed.replace(/^\.\//, "").replace(/\/+$/, "") || "."
}

function stableNormalizeValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(/\s+/g, " ").trim()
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
    const rawCmd = String(args["command"] ?? args["cmd"] ?? "").replace(/\s+/g, " ").trim()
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

const INLINE_SCRIPT_INTERPRETER_RE =
  /\b(python3?|perl|node|ruby|bash|sh)\b(?:\s+-[A-Za-z0-9]*)*\s*(?:<<\s*-?\s*['"]?[A-Za-z0-9_]+['"]?|-(?:c|e)\s+['"])/i

const INLINE_HEREDOC_RE = /<<\s*-?\s*['"]?[A-Za-z0-9_]+['"]?/

const INLINE_SCRIPT_WRITE_OUTSIDE_TMP_RE =
  /\bopen\(\s*['"](?!\/tmp\/)[^'"]+['"]\s*,\s*['"][wa+]/i

const GENERIC_PATH_LITERAL_RE =
  /(?:['"`])([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})(?:['"`])|(?:^|\s)((?:\/|\.\.?\/|[A-Za-z0-9_-]+\/)[A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})(?=\s|$|[;|&),])/g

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
  const interpMatch = INLINE_SCRIPT_INTERPRETER_RE.exec(trimmed)
  if (!interpMatch || !interpMatch[1]) return undefined

  const isInlineHeredoc = INLINE_HEREDOC_RE.test(trimmed)
  // Do not treat commands that explicitly write non-/tmp files as read-only probes
  if (INLINE_SCRIPT_WRITE_OUTSIDE_TMP_RE.test(trimmed)) return undefined
  const strippedLeading = trimmed.replace(LEADING_CD_OR_SET_RE, "")
  if (
    /\b(?:rm|mv|cp|chmod|chown|patch|git\s+(?:add|commit|push|reset|checkout)|sed\s+-i|perl\s+-i)\b/i.test(
      strippedLeading.split(/\r?\n/, 1)[0] ?? ""
    )
  ) {
    return undefined
  }

  // Extract sorted unique referenced file paths
  const files = new Set<string>()
  for (const m of trimmed.matchAll(GENERIC_PATH_LITERAL_RE)) {
    const candidate = (m[1] ?? m[2] ?? "").trim().replace(/^\.\//, "")
    if (candidate.length >= 3 && !candidate.startsWith("http")) {
      files.add(candidate.toLowerCase())
    }
  }
  const targetFiles = [...files].sort()
  const targetFilesKey = targetFiles.join(",")

  // Strip comments, canonicalize heredoc delimiters, and normalize numeric literals
  const noComments = trimmed
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*#.*$/, "").replace(/^\s*\/\/.*$/, ""))
    .join("\n")
    .replace(/<<\s*-?\s*['"]?([A-Za-z0-9_]+)['"]?/g, "<<HEREDOC")
    .replace(/\b\d+(?:\.\d+)?\b/g, "#N")

  // Build structural token set: referenced files + language/stdlib ops + operator patterns
  const opTokens = new Set<string>()
  for (const f of targetFiles) {
    opTokens.add(`file:${f}`)
  }
  const wordMatches = noComments.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? []
  for (const w of wordMatches) {
    if (INLINE_OP_KEYWORD_SET.has(w)) {
      opTokens.add(`kw:${w}`)
    }
  }
  // Structural operator motifs (modulo, slicing, indexing, comparisons, bit ops)
  const opMotifs = noComments.match(/%[A-Za-z0-9_#]+|==|!=|<=|>=|\[:#N\]|\[#N:#N\]|\[\w+-\w+\]|\+=|-=|\*\*|\/\/|<<|>>/g) ?? []
  for (const op of opMotifs) {
    opTokens.add(`op:${op.replace(/[a-zA-Z_][a-zA-Z0-9_]*/g, "v")}`)
  }

  if (opTokens.size < 3) return undefined
  const firstLine = (trimmed.split(/\r?\n/, 1)[0] ?? trimmed).replace(/\s+/g, " ").trim()
  const summary =
    targetFiles.length > 0
      ? `${interpMatch[1].toLowerCase()} inline(${targetFiles.slice(0, 2).join(", ")})`
      : firstLine.slice(0, 90)

  return {
    isInlineHeredoc,
    interpreter: interpMatch[1].toLowerCase(),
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

/**
 * Extracts a task-neutral numeric accuracy / pass-ratio (0..1) from verification output.
 */
export function extractVerificationScoreRatio(prunedOutput: string, passed: boolean): number {
  const ratioMatch =
    /\b(?:match(?:es|ed)?|pass(?:ed)?|score|accuracy|correct|criteria)[:=\s]+(\d+)\s*\/\s*(\d+)/i.exec(
      prunedOutput
    )
  if (ratioMatch && ratioMatch[1] && ratioMatch[2]) {
    const num = Number(ratioMatch[1])
    const den = Number(ratioMatch[2])
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num <= den) {
      return num / den
    }
  }
  const pctMatch =
    /\b(?:accuracy|score|match(?:es|ed)?|pass(?:\s*rate)?)[:=\s]+(\d+(?:\.\d+)?)\s*%/i.exec(
      prunedOutput
    )
  if (pctMatch && pctMatch[1]) {
    const pct = Number(pctMatch[1])
    if (Number.isFinite(pct) && pct >= 0 && pct <= 100) return pct / 100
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

const REAL_TEST_OR_TYPECHECK_RE =
  /\b(?:vitest|tsc\b|tsgo\b|coax\s+test|coax\s+mutate|cargo\s+test|cargo\s+check|pytest|go\s+test|jest|bun\s+test|swift\s+test|pnpm(?:\s+--dir\s+\S+)?\s+(?:check|test|typecheck|verify)|npm\s+(?:run\s+)?(?:check|test|typecheck)|python3?\s+-m\s+(?:pytest|unittest)|mypy|pyright|oxlint|eslint)\b/i

/**
 * Matches real test / typecheck / verifier commands (never masked exit codes like `|| true`).
 */
export function isPostEditTestOrTypecheckCommand(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
  if (MASKED_VERIFY_RE.test(trimmed)) return false
  return REAL_TEST_OR_TYPECHECK_RE.test(trimmed)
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
  const fenceCount = (partialText.match(/```/g) ?? []).length
  if (fenceCount % 2 === 1) return false

  const tail = partialText.slice(-STREAM_LOOP_TAIL_CHARS)
  if (tail.includes("\n|") || tail.includes("```")) return false

  // Check 3+ consecutive identical sentence/clause units at the tail (delimited by .!? or newline)
  const segments = tail
    .split(/(?<=[.!?\n])\s+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length >= STREAM_LOOP_MIN_UNIT_CHARS && s.length <= STREAM_LOOP_MAX_UNIT_CHARS)

  if (segments.length >= 3) {
    // Check either the last 3 segments or the 3 before a partial trailing fragment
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
  // Replace triple-backtick fenced blocks so markdown examples discussing `<tool_call>`
  // do not false-positive as live raw XML tool spills.
  return text.replace(/```[\s\S]*?```/g, "")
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
    .replace(/<tool_call\b[\s\S]*?(?:<\/tool_call>|<\/\s*$|$)/gi, "")
    .replace(/<function=[A-Za-z0-9_.-]+>[\s\S]*?(?:<\/function>|$)/gi, "")
    .replace(/<\/?(?:tool_call|function|parameter)\b[^>]*>/gi, "")
    .trim()
}

function normalizeTruncatedXmlToolCallTail(text: string): string {
  // Local quantized models occasionally truncate only the closing `</tool_call>` token
  // (e.g. `... </function> </` or `... </function>` at EOF) after emitting a complete
  // `<function=...><parameter=...>...</parameter></function>` block.
  const openIdx = text.indexOf("<tool_call>")
  if (openIdx === -1) return text
  const lastOpenIdx = text.lastIndexOf("<tool_call>")
  const lastCloseIdx = text.lastIndexOf("</tool_call>")
  if (lastCloseIdx > lastOpenIdx) return text
  const afterLastOpen = text.slice(lastOpenIdx)
  if (!/<\/function\s*>/i.test(afterLastOpen)) return text
  const trimmedTail = text.replace(/<\/?\s*(?:tool_cal?l?)?\s*$/i, "")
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
