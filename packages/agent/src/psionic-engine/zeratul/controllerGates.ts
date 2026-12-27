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
