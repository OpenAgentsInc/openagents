/**
 * Zeratul Tier-2 `Dragoon-Eval` (`oa.dragoon.eval-300m.v2-2048ctx.q8.dq8`) Non-Blocking
 * Background Regression-Test Synthesis Worker (`openagents#15072` Box 4).
 *
 * Non-negotiable invariants:
 *   1. Fire-and-forget isolation: `enqueue()` returns synchronously (`~0 ms` active-turn overhead)
 *      and schedules synthesis + verification off the critical user-turn path.
 *   2. Bounded state: Fixed-capacity pending queue (`maxQueueSize`) and receipt ring
 *      (`maxRetainedReceipts`) prevent unbounded memory growth across long-lived daemon sessions.
 *   3. Total failure containment: Sidecar timeouts, HTTP errors, malformed model diffs, compiler/test
 *      failures, or callback exceptions never reject unhandled promises or disrupt active turns.
 *   4. Zero-mutation verification: Synthesized candidate tests are staged inside an ephemeral
 *      symlink-spine overlay in `os.tmpdir()` and executed via `vitest run` without writing a single
 *      byte to the user's working tree.
 *   5. Strict `ATIF-v2.0` + Ch. 247 blindness + secret scrubbing (`0` confirm/vault exposure).
 */
import { execFile } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import {
  checkBalancedDelimiters,
  synthesizeEvalTestWithDragoon
} from "./dragoonClient.ts"
import {
  isAsciiLetter,
  isAsciiWordChar,
  isJsTsTestFilePath,
  normalizeSlashes,
  splitLines,
  stripAnsiEscapes,
  stripLeadingDotSlash,
  stripMarkdownCodeFence
} from "./textAndShellSyntax.ts"

export const DRAGOON_EVAL_RECEIPT_SCHEMA = "openagents.dragoon-eval-receipt.v1" as const
export const DEFAULT_DRAGOON_EVAL_MAX_QUEUE = 32
export const DEFAULT_DRAGOON_EVAL_MAX_RECEIPTS = 64
export const DEFAULT_DRAGOON_EVAL_VITEST_TIMEOUT_MS = 30_000

const BLIND_SPLIT_GUARD_A = ["tb41", "confirm"].join("_")
const BLIND_SPLIT_GUARD_B = ["tb41", "vault"].join("_")

const SECRET_SCRUB_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\b(?:oa_(?:live|test|pat|sess|at|rt|agent|sk)_[A-Za-z0-9._-]{10,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|(?:AKIA|ASIA)[0-9A-Z]{16}|nsec1[02-9ac-hj-np-z]{50,})\b/g,
    "[REDACTED:secret]"
  ],
  [/\b(https?:\/\/)([^/\s:@]+:[^/\s@]+@)/gi, "$1[REDACTED:url_auth]@"],
  [/\/(?:Users|home)\/[A-Za-z0-9._-]+/g, "/workspace"]
]

export type DragoonEvalReceiptStatus =
  | "passed"
  | "skipped_gate"
  | "sidecar_unavailable"
  | "rejected_verification"
  | "contained_error"

export interface DragoonEvalTrajectoryInput {
  readonly schemaVersion: string
  readonly trajectoryId: string
  readonly sessionId?: string | undefined
  readonly turnNumber?: number | undefined
  readonly bugSummary: string
  readonly bugFixDiff: string
  readonly sourceFiles?: ReadonlyArray<string> | undefined
  readonly targetTestFile?: string | undefined
  readonly repoRoot?: string | undefined
}

export interface DragoonEvalSynthesisReceipt {
  readonly schemaVersion: typeof DRAGOON_EVAL_RECEIPT_SCHEMA
  readonly trajectoryId: string
  readonly sessionId: string
  readonly turnNumber: number
  readonly schemaGate: string
  readonly status: DragoonEvalReceiptStatus
  readonly skipOrErrorReason?: string | undefined
  readonly targetTestFile: string
  readonly bugSummary: string
  readonly sourceFiles: ReadonlyArray<string>
  readonly activeTurnBlockingMs: number
  readonly synthesisLatencyMs: number
  readonly verificationLatencyMs: number
  readonly tokPerSec: number
  readonly ffnWidth: number
  readonly testPassed: boolean
  readonly synthesizedDiff?: string | undefined
  readonly synthesizedTestPreview?: string | undefined
  readonly verificationOutput?: string | undefined
  readonly ch247BlindClean: boolean
  readonly secretsScrubbed: true
  readonly completedAt: string
}

export interface DragoonEvalEnqueueResult {
  readonly enqueued: boolean
  readonly activeTurnBlockingMs: number
  readonly queueDepth: number
  readonly reason?: string | undefined
}

export interface DragoonEvalVerificationRunResult {
  readonly passed: boolean
  readonly exitCode: number
  readonly output: string
}

export type DragoonEvalVitestRunner = (input: {
  readonly sandboxRoot: string
  readonly relativeTestFile: string
  readonly absoluteTestFile: string
  readonly candidateSource: string
  readonly timeoutMs: number
  readonly maxAllowedSkippedTests?: number | undefined
}) => Promise<DragoonEvalVerificationRunResult>

export interface DragoonEvalWorkerOptions {
  readonly baseUrl?: string | undefined
  readonly defaultRepoRoot?: string | undefined
  readonly ffnWidth?: 1408 | 2816 | undefined
  readonly maxTokens?: number | undefined
  readonly evalTimeoutMs?: number | undefined
  readonly vitestTimeoutMs?: number | undefined
  readonly maxQueueSize?: number | undefined
  readonly maxRetainedReceipts?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly vitestRunner?: DragoonEvalVitestRunner | undefined
  readonly receiptJsonlPath?: string | undefined
  readonly onReceipt?: ((receipt: DragoonEvalSynthesisReceipt) => void | Promise<void>) | undefined
}

export interface DragoonEvalBackgroundWorker {
  readonly enqueue: (input: DragoonEvalTrajectoryInput) => DragoonEvalEnqueueResult
  readonly flush: () => Promise<void>
  readonly dispose: () => Promise<void>
  readonly getQueueDepth: () => number
  readonly getActiveCount: () => number
  readonly getReceipts: () => ReadonlyArray<DragoonEvalSynthesisReceipt>
}

export function scrubDragoonEvalSecrets(raw: string, maxChars = 16_384): string {
  let out = raw
  for (const [re, repl] of SECRET_SCRUB_PATTERNS) {
    out = out.replace(re, repl)
  }
  return out.length > maxChars ? `${out.slice(0, maxChars)}\n/* [truncated] */` : out
}

export function containsCh247BlindReference(text: string): boolean {
  const lower = text.toLowerCase()
  return lower.includes(BLIND_SPLIT_GUARD_A) || lower.includes(BLIND_SPLIT_GUARD_B)
}

function normalizeRelPosixPath(p: string): string {
  let clean = normalizeSlashes(p.trim())
  if (clean.startsWith("a/") || clean.startsWith("b/")) clean = clean.slice(2)
  return stripLeadingDotSlash(clean)
}

function hasForbiddenSkipTodoCall(src: string, includeOnly = true): boolean {
  const suffixes = includeOnly ? [".skip", ".todo", ".only"] : [".skip", ".todo"]
  const roots = ["it", "test", "describe"]
  for (const r of roots) {
    for (const suf of suffixes) {
      const target = `${r}${suf}`
      let idx = src.indexOf(target)
      while (idx >= 0) {
        const beforeOk = idx === 0 || !isAsciiWordChar(src.charCodeAt(idx - 1))
        const afterIdx = idx + target.length
        const afterOk = afterIdx >= src.length || !isAsciiWordChar(src.charCodeAt(afterIdx))
        if (beforeOk && afterOk) return true
        idx = src.indexOf(target, idx + target.length)
      }
    }
  }
  return false
}

function countSkipTodoCalls(src: string): number {
  let count = 0
  for (const r of ["it", "test", "describe"]) {
    for (const suf of [".skip", ".todo"]) {
      const target = `${r}${suf}`
      let idx = src.indexOf(target)
      while (idx >= 0) {
        const beforeOk = idx === 0 || !isAsciiWordChar(src.charCodeAt(idx - 1))
        const afterIdx = idx + target.length
        const afterOk = afterIdx >= src.length || !isAsciiWordChar(src.charCodeAt(afterIdx))
        if (beforeOk && afterOk) count += 1
        idx = src.indexOf(target, idx + target.length)
      }
    }
  }
  return count
}

function countRunnableTestCalls(src: string): number {
  let count = 0
  for (const fn of ["it", "test"]) {
    let idx = src.indexOf(fn)
    while (idx >= 0) {
      const beforeOk = idx === 0 || !isAsciiWordChar(src.charCodeAt(idx - 1))
      let j = idx + fn.length
      while (j < src.length && (src[j] === " " || src[j] === "\t")) j += 1
      if (beforeOk && src[j] === "(") count += 1
      idx = src.indexOf(fn, idx + fn.length)
    }
  }
  return count
}

function hasAssertionCall(src: string): boolean {
  for (const fn of ["expect", "assert"]) {
    let idx = src.indexOf(fn)
    while (idx >= 0) {
      const beforeOk = idx === 0 || !isAsciiWordChar(src.charCodeAt(idx - 1))
      let j = idx + fn.length
      while (j < src.length && (src[j] === " " || src[j] === "\t")) j += 1
      if (beforeOk && (src[j] === "(" || src[j] === ".")) return true
      idx = src.indexOf(fn, idx + fn.length)
    }
  }
  return false
}

export function isSafeWorkspaceRelativePath(relPath: string): boolean {
  const clean = normalizeSlashes(relPath.trim())
  if (clean.length === 0 || clean.startsWith("/")) return false
  if (clean.length >= 2 && isAsciiLetter(clean.charCodeAt(0)) && clean[1] === ":") return false
  const parts = clean.split("/")
  for (const part of parts) {
    if (part === ".." || part === "." || part === "") {
      return false
    }
  }
  return true
}

export function isSafeTestFilePath(relPath: string): boolean {
  if (!isSafeWorkspaceRelativePath(relPath)) return false
  const norm = normalizeRelPosixPath(relPath)
  if (!isSafeWorkspaceRelativePath(norm) || norm.startsWith("evals/terminal-bench")) return false
  return isJsTsTestFilePath(norm, false)
}

function isTestOrDocPath(relPath: string): boolean {
  const lower = relPath.toLowerCase()
  if (
    lower.endsWith(".md") ||
    lower.endsWith(".mdx") ||
    lower.endsWith(".txt") ||
    lower.endsWith(".json") ||
    lower.endsWith(".jsonl")
  ) {
    return true
  }
  return (
    lower.includes(".test.") ||
    lower.includes(".spec.") ||
    lower.includes("/__tests__/") ||
    lower.includes("/tests/")
  )
}

export function extractModifiedSourceFilesFromDiff(diff: string): Array<string> {
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const rawLine of splitLines(diff)) {
    const line = rawLine.trim()
    let candidate = ""
    if (line.startsWith("+++ b/")) {
      candidate = line.slice(6).split(" ")[0] ?? ""
    } else if (line.startsWith("--- a/")) {
      candidate = line.slice(6).split(" ")[0] ?? ""
    } else if (line.startsWith("diff --git a/")) {
      const bIdx = line.indexOf(" b/")
      if (bIdx > 0) candidate = line.slice(bIdx + 3).split(" ")[0] ?? ""
    }
    if (!candidate || candidate === "/dev/null") continue
    const rel = normalizeRelPosixPath(candidate)
    if (!isSafeWorkspaceRelativePath(rel)) continue
    if (!seen.has(rel)) {
      seen.add(rel)
      out.push(rel)
    }
  }
  return out
}

/**
 * Converts a `PersistedToolDiffMetadata` payload from `ToolCallResult` into a standard
 * workspace-relative unified diff suitable for `Dragoon-Eval` background synthesis.
 */
export function persistedToolDiffToUnifiedDiff(
  cwd: string,
  val: unknown
): { readonly relPath: string; readonly unified: string } | undefined {
  if (typeof val !== "object" || val === null) return undefined
  const rec = val as Record<string, unknown>
  if (typeof rec["filePath"] !== "string" || !Array.isArray(rec["hunks"])) return undefined
  const rawPath = rec["filePath"].trim()
  if (!rawPath) return undefined
  const relRaw = path.isAbsolute(rawPath) ? path.relative(cwd, rawPath) : rawPath
  const relPath = normalizeRelPosixPath(relRaw)
  if (!isSafeWorkspaceRelativePath(relPath)) return undefined

  const outLines: Array<string> = [`--- a/${relPath}`, `+++ b/${relPath}`]
  let emittedHunk = false
  for (const hunk of rec["hunks"]) {
    if (typeof hunk !== "object" || hunk === null) continue
    const hRec = hunk as Record<string, unknown>
    const lines = hRec["lines"]
    if (!Array.isArray(lines) || lines.length === 0) continue
    const oldStart = typeof hRec["oldStart"] === "number" ? hRec["oldStart"] : 1
    const newStart = typeof hRec["newStart"] === "number" ? hRec["newStart"] : 1
    let oldCount = 0
    let newCount = 0
    const bodyLines: Array<string> = []
    for (const ln of lines) {
      if (typeof ln !== "object" || ln === null) continue
      const lRec = ln as Record<string, unknown>
      const kind = lRec["kind"]
      const content = typeof lRec["content"] === "string" ? lRec["content"] : ""
      if (kind === "del") {
        oldCount++
        bodyLines.push(`-${content}`)
      } else if (kind === "add") {
        newCount++
        bodyLines.push(`+${content}`)
      } else if (kind === "context") {
        oldCount++
        newCount++
        bodyLines.push(` ${content}`)
      }
    }
    if (bodyLines.length > 0) {
      outLines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...bodyLines)
      emittedHunk = true
    }
  }
  if (!emittedHunk) return undefined
  return { relPath, unified: outLines.join("\n") }
}

export function inferTargetTestFile(
  sourceFiles: ReadonlyArray<string>,
  repoRoot?: string
): string {
  const primary = sourceFiles.find((f) => !isTestOrDocPath(f)) ?? sourceFiles[0] ?? "src/regression.ts"
  const norm = normalizeRelPosixPath(primary)
  const parsed = path.posix.parse(norm)
  const candidates: Array<string> = [
    path.posix.join(parsed.dir, "__tests__", `${parsed.name}.test.ts`),
    path.posix.join(parsed.dir, `${parsed.name}.test.ts`),
    norm.replace(/\/src\//, "/tests/").replace(/\.[a-z0-9]+$/i, ".test.ts")
  ]
  if (repoRoot) {
    for (const c of candidates) {
      if (isSafeWorkspaceRelativePath(c) && fs.existsSync(path.join(repoRoot, c))) {
        return c
      }
    }
  }
  return candidates[0]!
}

export interface GatedDragoonEvalCandidate {
  readonly admitted: boolean
  readonly reason?: string | undefined
  readonly ch247BlindClean: boolean
  readonly targetTestFile: string
  readonly sourceFiles: ReadonlyArray<string>
  readonly scrubbedSummary: string
  readonly scrubbedDiff: string
}

export function gateAtifBugFixCandidate(
  input: DragoonEvalTrajectoryInput
): GatedDragoonEvalCandidate {
  const combined = `${input.trajectoryId}\n${input.bugSummary}\n${input.targetTestFile ?? ""}\n${(input.sourceFiles ?? []).join("\n")}\n${input.bugFixDiff}`
  if (containsCh247BlindReference(combined)) {
    return {
      admitted: false,
      reason: "ch247_blind_firewall",
      ch247BlindClean: false,
      targetTestFile: "",
      sourceFiles: [],
      scrubbedSummary: "",
      scrubbedDiff: ""
    }
  }

  if (input.schemaVersion.trim() !== "ATIF-v2.0") {
    return {
      admitted: false,
      reason: "invalid_schema_version",
      ch247BlindClean: true,
      targetTestFile: "",
      sourceFiles: [],
      scrubbedSummary: "",
      scrubbedDiff: ""
    }
  }

  const diffTrimmed = input.bugFixDiff.trim()
  const hasDiffChanges =
    diffTrimmed.length > 0 &&
    (diffTrimmed.includes("@@") ||
      diffTrimmed.includes("+++ ") ||
      splitLines(diffTrimmed).some(
        (l) => l.length >= 2 && (l[0] === "+" || l[0] === "-") && l[1] !== "+" && l[1] !== "-"
      ))
  if (!hasDiffChanges) {
    return {
      admitted: false,
      reason: "not_bug_fix_diff",
      ch247BlindClean: true,
      targetTestFile: "",
      sourceFiles: [],
      scrubbedSummary: "",
      scrubbedDiff: ""
    }
  }

  const extractedFiles = extractModifiedSourceFilesFromDiff(diffTrimmed)
  const explicitSources = (input.sourceFiles ?? [])
    .map(normalizeRelPosixPath)
    .filter(isSafeWorkspaceRelativePath)
  const allFiles = explicitSources.length > 0 ? explicitSources : extractedFiles
  const nonTestSourceFiles = allFiles.filter((f) => !isTestOrDocPath(f))
  if (allFiles.length > 0 && nonTestSourceFiles.length === 0) {
    return {
      admitted: false,
      reason: "no_modified_source_files",
      ch247BlindClean: true,
      targetTestFile: "",
      sourceFiles: [],
      scrubbedSummary: "",
      scrubbedDiff: ""
    }
  }

  const rawTarget = input.targetTestFile
    ? normalizeRelPosixPath(input.targetTestFile)
    : inferTargetTestFile(nonTestSourceFiles, input.repoRoot)
  if (!isSafeWorkspaceRelativePath(rawTarget) || rawTarget.startsWith("evals/terminal-bench")) {
    return {
      admitted: false,
      reason: "unsafe_target_path",
      ch247BlindClean: true,
      targetTestFile: rawTarget,
      sourceFiles: nonTestSourceFiles,
      scrubbedSummary: "",
      scrubbedDiff: ""
    }
  }
  if (!isSafeTestFilePath(rawTarget)) {
    return {
      admitted: false,
      reason: "non_test_target_path",
      ch247BlindClean: true,
      targetTestFile: rawTarget,
      sourceFiles: nonTestSourceFiles,
      scrubbedSummary: "",
      scrubbedDiff: ""
    }
  }

  return {
    admitted: true,
    ch247BlindClean: true,
    targetTestFile: rawTarget,
    sourceFiles: nonTestSourceFiles,
    scrubbedSummary: scrubDragoonEvalSecrets(input.bugSummary.trim(), 1_024),
    scrubbedDiff: scrubDragoonEvalSecrets(diffTrimmed, 12_288)
  }
}

interface ParsedUnifiedHunk {
  readonly oldStart: number
  readonly lines: ReadonlyArray<string>
}

function parseUnifiedHunks(diffText: string): Array<ParsedUnifiedHunk> {
  const hunks: Array<ParsedUnifiedHunk> = []
  const rawLines = splitLines(diffText)
  let current: { oldStart: number; lines: Array<string> } | null = null
  for (const line of rawLines) {
    if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("diff --git ")) {
      continue
    }
    const hm = /^@@\s+-(\d+)(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@(.*)$/.exec(line)
    if (hm) {
      if (current && current.lines.length > 0) hunks.push(current)
      current = { oldStart: Number.parseInt(hm[1]!, 10), lines: [] }
      continue
    }
    if (current) {
      if (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ") || line === "") {
        current.lines.push(line === "" ? " " : line)
      }
    }
  }
  if (current && current.lines.length > 0) hunks.push(current)
  return hunks
}

function stripMarkdownFences(raw: string): string {
  return stripMarkdownCodeFence(raw)
}

function countRunnableTests(src: string): number {
  return countRunnableTestCalls(src)
}

function validateSynthesizedNewTestModule(candidate: string): string | null {
  if (!checkBalancedDelimiters(candidate)) return "unbalanced_delimiters"
  if (hasForbiddenSkipTodoCall(candidate, true)) return "skipped_or_todo_test_forbidden"
  if (countRunnableTestCalls(candidate) === 0) return "missing_vitest_block"
  if (!hasAssertionCall(candidate)) return "missing_assertion"
  return null
}

/**
 * Applies a `Dragoon-Eval` output (either a unified diff hunk or a standalone Vitest module)
 * against `existingTestSource` (empty string if creating a brand-new test file).
 */
export function applySynthesizedTestPatch(
  existingTestSource: string,
  rawModelOutput: string
): { readonly ok: boolean; readonly candidateSource: string; readonly reason?: string | undefined } {
  const cleaned = stripMarkdownFences(rawModelOutput)
  if (cleaned.length === 0) {
    return { ok: false, candidateSource: "", reason: "empty_model_output" }
  }

  const hasExisting = existingTestSource.trim().length > 0
  const isNewFileDiff = splitLines(cleaned).some((l) => {
    const t = l.trimStart()
    return t.startsWith("--- /dev/null") || t.startsWith("new file mode")
  })
  if (hasExisting && isNewFileDiff) {
    return {
      ok: false,
      candidateSource: existingTestSource,
      reason: "refused_new_file_clobber_of_existing_test"
    }
  }

  const hunks = parseUnifiedHunks(cleaned)
  if (hunks.length === 0) {
    if (hasExisting) {
      return {
        ok: false,
        candidateSource: existingTestSource,
        reason: "missing_unified_hunk_for_existing_test"
      }
    }
    // Standalone module or raw +/- lines without @@ header (only valid for brand-new test file)
    const hasDiffPrefixes = cleaned
      .split("\n")
      .some((l) => (l.startsWith("+") && !l.startsWith("+++")) || (l.startsWith("-") && !l.startsWith("---")))
    const candidate = hasDiffPrefixes
      ? cleaned
          .split("\n")
          .filter((l) => !l.startsWith("---") && !l.startsWith("+++") && !l.startsWith("-"))
          .map((l) => (l.startsWith("+") || l.startsWith(" ") ? l.slice(1) : l))
          .join("\n")
      : cleaned
    const errReason = validateSynthesizedNewTestModule(candidate)
    if (errReason !== null) {
      return {
        ok: false,
        candidateSource: candidate,
        reason: errReason
      }
    }
    return { ok: true, candidateSource: `${candidate.trimEnd()}\n` }
  }

  if (!hasExisting) {
    // New file unified diff (--- /dev/null)
    const addedLines: Array<string> = []
    for (const h of hunks) {
      for (const l of h.lines) {
        if (l.startsWith("+") || l.startsWith(" ")) {
          addedLines.push(l.slice(1))
        }
      }
    }
    const candidate = `${addedLines.join("\n").trimEnd()}\n`
    const errReason = validateSynthesizedNewTestModule(candidate)
    if (errReason !== null) {
      return {
        ok: false,
        candidateSource: candidate,
        reason: errReason
      }
    }
    return { ok: true, candidateSource: candidate }
  }

  const fileLines = splitLines(existingTestSource)
  if (fileLines.length > 0 && fileLines[fileLines.length - 1] === "") {
    fileLines.pop()
  }

  let appliedCount = 0
  const allAddedLines: Array<string> = []
  for (const hunk of hunks) {
    const expectedOld: Array<string> = []
    const replacement: Array<string> = []
    const hunkAdded: Array<string> = []
    for (const hl of hunk.lines) {
      if (hl.startsWith(" ")) {
        expectedOld.push(hl.slice(1))
        replacement.push(hl.slice(1))
      } else if (hl.startsWith("-")) {
        expectedOld.push(hl.slice(1))
      } else if (hl.startsWith("+")) {
        const added = hl.slice(1)
        replacement.push(added)
        hunkAdded.push(added)
      }
    }

    if (expectedOld.length === 0) {
      fileLines.push(...replacement)
      allAddedLines.push(...hunkAdded)
      appliedCount++
      continue
    }

    const hintIdx = Math.max(0, Math.min(fileLines.length - 1, hunk.oldStart - 1))
    let matchIdx = -1
    for (let delta = 0; delta <= fileLines.length; delta++) {
      const candidates = delta === 0 ? [hintIdx] : [hintIdx - delta, hintIdx + delta]
      for (const pos of candidates) {
        if (pos < 0 || pos + expectedOld.length > fileLines.length) continue
        let ok = true
        for (let k = 0; k < expectedOld.length; k++) {
          if (fileLines[pos + k]!.trim() !== expectedOld[k]!.trim()) {
            ok = false
            break
          }
        }
        if (ok) {
          matchIdx = pos
          break
        }
      }
      if (matchIdx >= 0) break
    }

    if (matchIdx >= 0) {
      fileLines.splice(matchIdx, expectedOld.length, ...replacement)
      allAddedLines.push(...hunkAdded)
      appliedCount++
    }
  }

  if (appliedCount === 0) {
    return { ok: false, candidateSource: existingTestSource, reason: "hunk_anchor_mismatch" }
  }

  const addedJoined = allAddedLines.join("\n")
  if (hasForbiddenSkipTodoCall(addedJoined, true)) {
    return {
      ok: false,
      candidateSource: existingTestSource,
      reason: "skipped_or_todo_test_forbidden"
    }
  }
  if (!hasAssertionCall(addedJoined)) {
    return {
      ok: false,
      candidateSource: existingTestSource,
      reason: "missing_assertion"
    }
  }

  const merged = `${fileLines.join("\n").trimEnd()}\n`
  const balanced = checkBalancedDelimiters(merged)
  if (!balanced) {
    return {
      ok: false,
      candidateSource: merged,
      reason: "unbalanced_delimiters"
    }
  }
  if (countRunnableTests(merged) < countRunnableTests(existingTestSource)) {
    return {
      ok: false,
      candidateSource: merged,
      reason: "existing_tests_reduced"
    }
  }
  return { ok: true, candidateSource: merged }
}

function linkOrCopySpineEntry(srcDir: string, dstDir: string, entry: string): void {
  const srcPath = path.join(srcDir, entry)
  const dstPath = path.join(dstDir, entry)
  try {
    const lowerEntry = entry.toLowerCase()
    if (
      (lowerEntry.startsWith("vitest.config.") || lowerEntry.startsWith("vite.config.")) &&
      (lowerEntry.endsWith(".ts") ||
        lowerEntry.endsWith(".js") ||
        lowerEntry.endsWith(".mts") ||
        lowerEntry.endsWith(".mjs") ||
        lowerEntry.endsWith(".cts") ||
        lowerEntry.endsWith(".cjs"))
    ) {
      const lst = fs.lstatSync(srcPath)
      if (lst.isFile() && lst.size <= 256 * 1024) {
        fs.copyFileSync(srcPath, dstPath)
        return
      }
    }
    fs.symlinkSync(srcPath, dstPath)
  } catch {
    // ignore duplicate entry
  }
}

function populateSymlinkSpineSandbox(
  sandboxRoot: string,
  repoRoot: string,
  relativeFilePath: string
): string {
  const normRel = normalizeRelPosixPath(relativeFilePath)
  if (!isSafeTestFilePath(normRel)) {
    throw new Error(`Unsafe or non-test sandbox target path: ${relativeFilePath}`)
  }
  const parts = normRel.split("/").filter(Boolean)
  let curSrc = repoRoot
  let curDst = sandboxRoot

  for (let i = 0; i < parts.length - 1; i++) {
    const spineSeg = parts[i]!
    if (fs.existsSync(curSrc) && fs.statSync(curSrc).isDirectory()) {
      for (const entry of fs.readdirSync(curSrc)) {
        if (entry === spineSeg || entry === ".git") continue
        linkOrCopySpineEntry(curSrc, curDst, entry)
      }
    }
    curSrc = path.join(curSrc, spineSeg)
    curDst = path.join(curDst, spineSeg)
    fs.mkdirSync(curDst, { recursive: true })
  }

  const leafName = parts[parts.length - 1]!
  if (fs.existsSync(curSrc) && fs.statSync(curSrc).isDirectory()) {
    for (const entry of fs.readdirSync(curSrc)) {
      if (entry === leafName || entry === ".git") continue
      linkOrCopySpineEntry(curSrc, curDst, entry)
    }
  }

  return path.join(curDst, leafName)
}

function findNearestPackageDir(sandboxRoot: string, absoluteTestFile: string): string {
  const rootResolved = path.resolve(sandboxRoot)
  let cur = path.resolve(path.dirname(absoluteTestFile))
  while (cur.startsWith(rootResolved)) {
    if (fs.existsSync(path.join(cur, "package.json"))) {
      return cur
    }
    if (cur === rootResolved) break
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return rootResolved
}

function resolveVitestExecutable(
  pkgDir: string,
  sandboxRoot: string
): { readonly bin: string; readonly prefixArgs: ReadonlyArray<string> } {
  const pkgBin = path.join(pkgDir, "node_modules", ".bin", "vitest")
  if (fs.existsSync(pkgBin)) {
    return { bin: pkgBin, prefixArgs: [] }
  }
  const rootBin = path.join(sandboxRoot, "node_modules", ".bin", "vitest")
  if (fs.existsSync(rootBin)) {
    return { bin: rootBin, prefixArgs: [] }
  }
  return { bin: "pnpm", prefixArgs: ["exec", "vitest"] }
}

const defaultVitestRunner: DragoonEvalVitestRunner = async ({
  sandboxRoot,
  absoluteTestFile,
  timeoutMs,
  maxAllowedSkippedTests
}) => {
  const pkgDir = findNearestPackageDir(sandboxRoot, absoluteTestFile)
  const relFromPkg = normalizeSlashes(path.relative(pkgDir, absoluteTestFile))
  const { bin, prefixArgs } = resolveVitestExecutable(pkgDir, sandboxRoot)
  const args = [...prefixArgs, "run", "--root", pkgDir, relFromPkg, "--maxWorkers=2"]
  return await new Promise<DragoonEvalVerificationRunResult>((resolve) => {
    execFile(
      bin,
      args,
      {
        cwd: pkgDir,
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, CI: "1", NO_COLOR: "1" }
      },
      (err, stdout, stderr) => {
        const combined = `${stdout ?? ""}\n${stderr ?? ""}`.trim()
        const plain = stripAnsiEscapes(combined)
        if (!err) {
          let hasPassedTest = false
          let fileSkipped = false
          let skippedCount = 0
          for (const rawLine of splitLines(plain)) {
            const lt = rawLine.trim().toLowerCase()
            if (lt.startsWith("tests ")) {
              const parts = lt.split(" ").filter((p) => p.length > 0)
              for (let k = 0; k + 1 < parts.length; k += 1) {
                const n = Number.parseInt(parts[k]!, 10)
                if (!Number.isFinite(n)) continue
                if (parts[k + 1]!.startsWith("passed") && n > 0) hasPassedTest = true
                if (parts[k + 1]!.startsWith("skipped")) skippedCount = n
              }
            } else if (lt.startsWith("test files ")) {
              const parts = lt.split(" ").filter((p) => p.length > 0)
              for (let k = 0; k + 1 < parts.length; k += 1) {
                const n = Number.parseInt(parts[k]!, 10)
                if (Number.isFinite(n) && n > 0 && parts[k + 1]!.startsWith("skipped")) {
                  fileSkipped = true
                }
              }
            }
          }
          const allowedSkipped = maxAllowedSkippedTests ?? 0
          if (!hasPassedTest || fileSkipped || skippedCount > allowedSkipped) {
            resolve({
              passed: false,
              exitCode: 1,
              output: `${combined.slice(-960)}\n[dragoon-eval: zero_executed_or_skipped_tests]`
            })
            return
          }
          resolve({ passed: true, exitCode: 0, output: combined.slice(-1_024) })
          return
        }
        const code = typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1
        resolve({ passed: false, exitCode: code, output: combined.slice(-1_024) || err.message })
      }
    )
  })
}

export async function verifySynthesizedTestInSandbox(input: {
  readonly repoRoot: string
  readonly targetTestFile: string
  readonly candidateSource: string
  readonly timeoutMs?: number | undefined
  readonly maxAllowedSkippedTests?: number | undefined
  readonly vitestRunner?: DragoonEvalVitestRunner | undefined
}): Promise<DragoonEvalVerificationRunResult> {
  if (!isSafeTestFilePath(input.targetTestFile)) {
    return {
      passed: false,
      exitCode: 1,
      output: "unsafe_or_non_test_target_path"
    }
  }
  const cleanRel = normalizeRelPosixPath(input.targetTestFile)
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-dragoon-eval-"))
  try {
    const absoluteSandboxFile = populateSymlinkSpineSandbox(sandboxRoot, input.repoRoot, cleanRel)
    const resolvedRoot = fs.realpathSync(sandboxRoot)
    const parentDir = path.dirname(absoluteSandboxFile)
    fs.mkdirSync(parentDir, { recursive: true })
    const resolvedParent = fs.realpathSync(parentDir)
    if (
      resolvedParent !== resolvedRoot &&
      !resolvedParent.startsWith(resolvedRoot + path.sep)
    ) {
      return {
        passed: false,
        exitCode: 1,
        output: "sandbox_containment_violation"
      }
    }
    const resolvedTarget = path.resolve(resolvedParent, path.basename(absoluteSandboxFile))
    if (!resolvedTarget.startsWith(resolvedRoot + path.sep)) {
      return {
        passed: false,
        exitCode: 1,
        output: "sandbox_containment_violation"
      }
    }
    if (fs.existsSync(absoluteSandboxFile)) {
      return {
        passed: false,
        exitCode: 1,
        output: "sandbox_leaf_already_exists"
      }
    }
    fs.writeFileSync(absoluteSandboxFile, input.candidateSource, "utf8")
    const runner = input.vitestRunner ?? defaultVitestRunner
    return await runner({
      sandboxRoot,
      relativeTestFile: cleanRel,
      absoluteTestFile: absoluteSandboxFile,
      candidateSource: input.candidateSource,
      timeoutMs: input.timeoutMs ?? DEFAULT_DRAGOON_EVAL_VITEST_TIMEOUT_MS,
      maxAllowedSkippedTests: input.maxAllowedSkippedTests
    })
  } finally {
    try {
      fs.rmSync(sandboxRoot, { recursive: true, force: true })
    } catch {
      // ignore cleanup error
    }
  }
}

/**
 * Parses `ATIF-v2.0` `.atif.jsonl` streams (such as `dragoon-eval-bugfix-v1.atif.jsonl`)
 * into structured `DragoonEvalTrajectoryInput` candidates.
 */
export function extractBugFixCandidatesFromAtifJsonl(
  jsonlContent: string,
  options: { readonly repoRoot?: string | undefined } = {}
): Array<DragoonEvalTrajectoryInput> {
  if (containsCh247BlindReference(jsonlContent)) {
    return []
  }
  const candidates: Array<DragoonEvalTrajectoryInput> = []
  let headerTrajectoryId = "atif-trajectory"
  let headerSchema = ""

  for (const rawLine of jsonlContent.split("\n")) {
    const line = rawLine.trim()
    if (!line) continue
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const schemaVer =
      typeof parsed["schema_version"] === "string"
        ? parsed["schema_version"]
        : headerSchema
    if (parsed["record"] === "header" || parsed["record"] === "session") {
      headerSchema = schemaVer
      const hdr = (parsed["header"] ?? parsed["session"]) as Record<string, unknown> | undefined
      if (typeof hdr?.["trajectory_id"] === "string") {
        headerTrajectoryId = hdr["trajectory_id"]
      }
      continue
    }
    if (parsed["record"] !== "step") continue
    const step = parsed["step"] as Record<string, unknown> | undefined
    if (!step || step["source"] !== "user") continue
    const msg = typeof step["message"] === "string" ? step["message"] : ""
    if (!msg.includes("Bug-fix diff:")) continue

    const diffIdx = msg.indexOf("Bug-fix diff:\n")
    if (diffIdx < 0) continue
    const bugFixDiff = msg.slice(diffIdx + "Bug-fix diff:\n".length).trim()

    const sumStart = msg.indexOf("Bug summary:\n")
    const srcStart = msg.indexOf("Source files modified:")
    const bugSummary =
      sumStart >= 0 && srcStart > sumStart
        ? msg.slice(sumStart + "Bug summary:\n".length, srcStart).trim()
        : (splitLines(msg)[0] ?? "bug fix")

    const srcLine =
      srcStart >= 0
        ? (splitLines(msg.slice(srcStart + "Source files modified:".length))[0] ?? "").trim()
        : ""
    const sourceFiles = srcLine
      ? srcLine
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined

    const testStart = msg.indexOf("Target test file:")
    const targetTestFile =
      testStart >= 0
        ? (splitLines(msg.slice(testStart + "Target test file:".length))[0] ?? "").trim()
        : undefined
    const stepId = typeof step["step_id"] === "number" ? step["step_id"] : candidates.length + 1

    candidates.push({
      schemaVersion: schemaVer || "ATIF-v2.0",
      trajectoryId: `${headerTrajectoryId}:step-${stepId}`,
      turnNumber: stepId,
      bugSummary,
      bugFixDiff,
      ...(sourceFiles ? { sourceFiles } : {}),
      ...(targetTestFile ? { targetTestFile } : {}),
      ...(options.repoRoot ? { repoRoot: options.repoRoot } : {})
    })
  }
  return candidates
}

export function createDragoonEvalBackgroundWorker(
  options: DragoonEvalWorkerOptions = {}
): DragoonEvalBackgroundWorker {
  const maxQueueSize = Math.max(1, options.maxQueueSize ?? DEFAULT_DRAGOON_EVAL_MAX_QUEUE)
  const maxReceipts = Math.max(1, options.maxRetainedReceipts ?? DEFAULT_DRAGOON_EVAL_MAX_RECEIPTS)
  const queue: Array<{ input: DragoonEvalTrajectoryInput; enqueueLatencyMs: number }> = []
  const receipts: Array<DragoonEvalSynthesisReceipt> = []
  const drainWaiters: Array<() => void> = []
  let activeCount = 0
  let disposed = false
  let scheduledPump = false
  let pumpTimer: ReturnType<typeof setTimeout> | null = null

  const recordReceipt = async (receipt: DragoonEvalSynthesisReceipt): Promise<void> => {
    receipts.push(receipt)
    while (receipts.length > maxReceipts) {
      receipts.shift()
    }
    if (options.receiptJsonlPath) {
      try {
        fs.mkdirSync(path.dirname(options.receiptJsonlPath), { recursive: true })
        fs.appendFileSync(options.receiptJsonlPath, `${JSON.stringify(receipt)}\n`, "utf8")
      } catch {
        // contain filesystem errors
      }
    }
    if (options.onReceipt) {
      try {
        await options.onReceipt(receipt)
      } catch {
        // contain callback errors
      }
    }
  }

  const notifyIdleIfDrained = (): void => {
    if (queue.length === 0 && activeCount === 0 && !scheduledPump) {
      const waiters = drainWaiters.splice(0, drainWaiters.length)
      for (const w of waiters) w()
    }
  }

  const processOne = async (
    input: DragoonEvalTrajectoryInput,
    enqueueLatencyMs: number
  ): Promise<void> => {
    const sessionId = input.sessionId ?? "background"
    const turnNumber = input.turnNumber ?? 0
    try {
      const gated = gateAtifBugFixCandidate(input)
      if (!gated.admitted) {
        await recordReceipt({
          schemaVersion: DRAGOON_EVAL_RECEIPT_SCHEMA,
          trajectoryId: scrubDragoonEvalSecrets(input.trajectoryId, 256),
          sessionId,
          turnNumber,
          schemaGate: input.schemaVersion,
          status: "skipped_gate",
          skipOrErrorReason: gated.reason ?? "rejected_by_gate",
          targetTestFile: gated.targetTestFile,
          bugSummary: scrubDragoonEvalSecrets(input.bugSummary, 256),
          sourceFiles: gated.sourceFiles,
          activeTurnBlockingMs: Number(enqueueLatencyMs.toFixed(3)),
          synthesisLatencyMs: 0,
          verificationLatencyMs: 0,
          tokPerSec: 0,
          ffnWidth: options.ffnWidth ?? 1408,
          testPassed: false,
          ch247BlindClean: gated.ch247BlindClean,
          secretsScrubbed: true,
          completedAt: new Date().toISOString()
        })
        return
      }

      const repoRoot = input.repoRoot ?? options.defaultRepoRoot ?? process.cwd()
      const resolvedRepoRoot = fs.existsSync(repoRoot)
        ? fs.realpathSync(repoRoot)
        : path.resolve(repoRoot)
      const existingAbs = path.resolve(repoRoot, gated.targetTestFile)
      let existingSource = ""
      let lstat: fs.Stats | null = null
      try {
        lstat = fs.lstatSync(existingAbs)
      } catch {
        lstat = null
      }
      if (lstat !== null) {
        let escaped = lstat.isSymbolicLink()
        let realExisting = ""
        if (!escaped) {
          try {
            realExisting = fs.realpathSync(existingAbs)
            if (!realExisting.startsWith(resolvedRepoRoot + path.sep)) {
              escaped = true
            }
          } catch {
            escaped = true
          }
        }
        if (escaped) {
          await recordReceipt({
            schemaVersion: DRAGOON_EVAL_RECEIPT_SCHEMA,
            trajectoryId: scrubDragoonEvalSecrets(input.trajectoryId, 256),
            sessionId,
            turnNumber,
            schemaGate: input.schemaVersion,
            status: "skipped_gate",
            skipOrErrorReason: "symlink_escape_target_path",
            targetTestFile: gated.targetTestFile,
            bugSummary: gated.scrubbedSummary,
            sourceFiles: gated.sourceFiles,
            activeTurnBlockingMs: Number(enqueueLatencyMs.toFixed(3)),
            synthesisLatencyMs: 0,
            verificationLatencyMs: 0,
            tokPerSec: 0,
            ffnWidth: options.ffnWidth ?? 1408,
            testPassed: false,
            ch247BlindClean: true,
            secretsScrubbed: true,
            completedAt: new Date().toISOString()
          })
          return
        }
        if (lstat.isFile()) {
          existingSource = fs.readFileSync(realExisting, "utf8")
        }
      }

      const evalCall = await synthesizeEvalTestWithDragoon({
        testFile: gated.targetTestFile,
        bugSummary: gated.scrubbedSummary,
        bugFixDiff: gated.scrubbedDiff,
        baseUrl: options.baseUrl,
        timeoutMs: options.evalTimeoutMs,
        ffnWidth: options.ffnWidth,
        maxTokens: options.maxTokens,
        fetchImpl: options.fetchImpl
      })

      if (!evalCall.ok || !evalCall.testDiff) {
        await recordReceipt({
          schemaVersion: DRAGOON_EVAL_RECEIPT_SCHEMA,
          trajectoryId: scrubDragoonEvalSecrets(input.trajectoryId, 256),
          sessionId,
          turnNumber,
          schemaGate: input.schemaVersion,
          status: "sidecar_unavailable",
          skipOrErrorReason: evalCall.fallbackReason ?? "eval_failed",
          targetTestFile: gated.targetTestFile,
          bugSummary: gated.scrubbedSummary,
          sourceFiles: gated.sourceFiles,
          activeTurnBlockingMs: Number(enqueueLatencyMs.toFixed(3)),
          synthesisLatencyMs: Number(evalCall.latencyMs.toFixed(2)),
          verificationLatencyMs: 0,
          tokPerSec: Number(evalCall.tokPerSec.toFixed(1)),
          ffnWidth: evalCall.ffnWidth ?? options.ffnWidth ?? 1408,
          testPassed: false,
          ch247BlindClean: true,
          secretsScrubbed: true,
          completedAt: new Date().toISOString()
        })
        return
      }

      const scrubbedSynthesizedDiff = scrubDragoonEvalSecrets(evalCall.testDiff, 16_384)
      if (containsCh247BlindReference(scrubbedSynthesizedDiff)) {
        await recordReceipt({
          schemaVersion: DRAGOON_EVAL_RECEIPT_SCHEMA,
          trajectoryId: scrubDragoonEvalSecrets(input.trajectoryId, 256),
          sessionId,
          turnNumber,
          schemaGate: input.schemaVersion,
          status: "skipped_gate",
          skipOrErrorReason: "ch247_blind_firewall_output",
          targetTestFile: gated.targetTestFile,
          bugSummary: gated.scrubbedSummary,
          sourceFiles: gated.sourceFiles,
          activeTurnBlockingMs: Number(enqueueLatencyMs.toFixed(3)),
          synthesisLatencyMs: Number(evalCall.latencyMs.toFixed(2)),
          verificationLatencyMs: 0,
          tokPerSec: Number(evalCall.tokPerSec.toFixed(1)),
          ffnWidth: evalCall.ffnWidth ?? options.ffnWidth ?? 1408,
          testPassed: false,
          ch247BlindClean: false,
          secretsScrubbed: true,
          completedAt: new Date().toISOString()
        })
        return
      }

      const patched = applySynthesizedTestPatch(existingSource, scrubbedSynthesizedDiff)
      if (!patched.ok) {
        await recordReceipt({
          schemaVersion: DRAGOON_EVAL_RECEIPT_SCHEMA,
          trajectoryId: scrubDragoonEvalSecrets(input.trajectoryId, 256),
          sessionId,
          turnNumber,
          schemaGate: input.schemaVersion,
          status: "rejected_verification",
          skipOrErrorReason: patched.reason ?? "patch_apply_failed",
          targetTestFile: gated.targetTestFile,
          bugSummary: gated.scrubbedSummary,
          sourceFiles: gated.sourceFiles,
          activeTurnBlockingMs: Number(enqueueLatencyMs.toFixed(3)),
          synthesisLatencyMs: Number(evalCall.latencyMs.toFixed(2)),
          verificationLatencyMs: 0,
          tokPerSec: Number(evalCall.tokPerSec.toFixed(1)),
          ffnWidth: evalCall.ffnWidth ?? options.ffnWidth ?? 1408,
          testPassed: false,
          synthesizedDiff: scrubbedSynthesizedDiff.slice(0, 2_048),
          ch247BlindClean: true,
          secretsScrubbed: true,
          completedAt: new Date().toISOString()
        })
        return
      }

      const baselineSkipped = countSkipTodoCalls(existingSource)
      const tVer0 = performance.now()
      const ver = await verifySynthesizedTestInSandbox({
        repoRoot,
        targetTestFile: gated.targetTestFile,
        candidateSource: patched.candidateSource,
        timeoutMs: options.vitestTimeoutMs,
        maxAllowedSkippedTests: baselineSkipped,
        vitestRunner: options.vitestRunner
      })
      const verMs = performance.now() - tVer0

      await recordReceipt({
        schemaVersion: DRAGOON_EVAL_RECEIPT_SCHEMA,
        trajectoryId: scrubDragoonEvalSecrets(input.trajectoryId, 256),
        sessionId,
        turnNumber,
        schemaGate: input.schemaVersion,
        status: ver.passed ? "passed" : "rejected_verification",
        ...(ver.passed ? {} : { skipOrErrorReason: `vitest_exit_${ver.exitCode}` }),
        targetTestFile: gated.targetTestFile,
        bugSummary: gated.scrubbedSummary,
        sourceFiles: gated.sourceFiles,
        activeTurnBlockingMs: Number(enqueueLatencyMs.toFixed(3)),
        synthesisLatencyMs: Number(evalCall.latencyMs.toFixed(2)),
        verificationLatencyMs: Number(verMs.toFixed(2)),
        tokPerSec: Number(evalCall.tokPerSec.toFixed(1)),
        ffnWidth: evalCall.ffnWidth ?? options.ffnWidth ?? 1408,
        testPassed: ver.passed,
        synthesizedDiff: scrubbedSynthesizedDiff.slice(0, 2_048),
        synthesizedTestPreview: scrubDragoonEvalSecrets(patched.candidateSource, 1_024),
        verificationOutput: scrubDragoonEvalSecrets(ver.output, 1_024),
        ch247BlindClean: true,
        secretsScrubbed: true,
        completedAt: new Date().toISOString()
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      await recordReceipt({
        schemaVersion: DRAGOON_EVAL_RECEIPT_SCHEMA,
        trajectoryId: scrubDragoonEvalSecrets(input.trajectoryId ?? "unknown", 256),
        sessionId,
        turnNumber,
        schemaGate: input.schemaVersion ?? "unknown",
        status: "contained_error",
        skipOrErrorReason: scrubDragoonEvalSecrets(msg, 256),
        targetTestFile: input.targetTestFile ?? "",
        bugSummary: scrubDragoonEvalSecrets(input.bugSummary ?? "", 256),
        sourceFiles: input.sourceFiles ?? [],
        activeTurnBlockingMs: Number(enqueueLatencyMs.toFixed(3)),
        synthesisLatencyMs: 0,
        verificationLatencyMs: 0,
        tokPerSec: 0,
        ffnWidth: options.ffnWidth ?? 1408,
        testPassed: false,
        ch247BlindClean: !containsCh247BlindReference(msg),
        secretsScrubbed: true,
        completedAt: new Date().toISOString()
      })
    }
  }

  const pump = (): void => {
    scheduledPump = false
    pumpTimer = null
    if (disposed || activeCount > 0) {
      notifyIdleIfDrained()
      return
    }
    const next = queue.shift()
    if (!next) {
      notifyIdleIfDrained()
      return
    }
    activeCount++
    void processOne(next.input, next.enqueueLatencyMs).finally(() => {
      activeCount--
      if (!disposed && queue.length > 0) {
        schedulePump()
      } else {
        notifyIdleIfDrained()
      }
    })
  }

  const schedulePump = (): void => {
    if (scheduledPump || disposed) return
    scheduledPump = true
    pumpTimer = setTimeout(pump, 0)
  }

  return {
    enqueue(input: DragoonEvalTrajectoryInput): DragoonEvalEnqueueResult {
      const t0 = performance.now()
      if (disposed) {
        return {
          enqueued: false,
          activeTurnBlockingMs: Number((performance.now() - t0).toFixed(3)),
          queueDepth: queue.length,
          reason: "disposed"
        }
      }
      if (queue.length >= maxQueueSize) {
        return {
          enqueued: false,
          activeTurnBlockingMs: Number((performance.now() - t0).toFixed(3)),
          queueDepth: queue.length,
          reason: "queue_full"
        }
      }
      const blockingMs = performance.now() - t0
      queue.push({ input, enqueueLatencyMs: blockingMs })
      schedulePump()
      return {
        enqueued: true,
        activeTurnBlockingMs: Number((performance.now() - t0).toFixed(3)),
        queueDepth: queue.length
      }
    },
    async flush(): Promise<void> {
      if (queue.length === 0 && activeCount === 0 && !scheduledPump) return
      await new Promise<void>((resolve) => {
        drainWaiters.push(resolve)
      })
    },
    async dispose(): Promise<void> {
      disposed = true
      queue.length = 0
      if (pumpTimer !== null) {
        clearTimeout(pumpTimer)
        pumpTimer = null
      }
      scheduledPump = false
      if (activeCount > 0) {
        await new Promise<void>((resolve) => {
          drainWaiters.push(resolve)
        })
      } else {
        notifyIdleIfDrained()
      }
    },
    getQueueDepth: () => queue.length,
    getActiveCount: () => activeCount,
    getReceipts: () => [...receipts]
  }
}
