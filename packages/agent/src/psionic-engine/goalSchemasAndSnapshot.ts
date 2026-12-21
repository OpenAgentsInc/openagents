/**
 * Goal schemas, dynamic-nonce untrusted fencing, `GitWorktreeSnapshot` hashing, and
 * `GoalVerificationGateCache` (`#14916` `PBD-04`).
 *
 * Pure leaf module — zero `SubagentService` or `TurnLoopService` imports.
 */
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

export const DEFAULT_MAX_GOAL_CONTINUATIONS = Number.POSITIVE_INFINITY
export const DEFAULT_MAX_UNCHANGED_GOAL_SNAPSHOTS = 3
export const MIN_CONSECUTIVE_BLOCKER_TURNS = 3
export const MAX_CONSECUTIVE_EMPTY_GOAL_TURNS = 2
const MAX_UNTRACKED_HASH_FILES = 256
const MAX_UNTRACKED_FILE_HASH_BYTES = 4 * 1024 * 1024
const MAX_VERIFICATION_DIFF_EXCERPT_CHARS = 16_000
export const MAX_GAP_DETAIL_CHARS = 2_000

const ASK_USER_QUESTION_TOOL_NAMES = new Set([
  "ask_user_question",
  "ask_question",
  "AskUserQuestion",
  "request_user_input"
])

// Strip ANSI OSC/DCS/CSI/ESC terminal control sequences + C0/C1 control chars (preserving \t and \n).
const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P^_X][\s\S]*?\x1b\\|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]|\x1b/g
// eslint-disable-next-line no-control-regex
const C0_C1_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g

export interface FenceUntrustedOptions {
  readonly label?: string | undefined
  readonly nonce?: string | undefined
  readonly infoString?: string | undefined
}

export interface FencedUntrustedBlock {
  readonly fenced: string
  readonly openFence: string
  readonly closeFence: string
  readonly backtickFence: string
  readonly label: string
  readonly nonce: string
  readonly angleWidth: number
  readonly backtickWidth: number
  readonly sanitizedBody: string
}

/**
 * Strip terminal ANSI escape sequences and C0/C1 control characters in $O(n)$ time
 * while normalizing `\r\n` and bare `\r` to `\n` and preserving `\t` / `\n`.
 */
export function stripAnsiAndControlChars(raw: string): string {
  if (raw.length === 0) return ""
  return raw.replace(/\r\n?/g, "\n").replace(ANSI_ESCAPE_RE, "").replace(C0_C1_CONTROL_RE, "")
}

function sanitizeFenceLabel(label: string | undefined): string {
  const cleaned = (label ?? "untrusted_objective")
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .replace(/^_+|_+$/g, "")
  return cleaned.length > 0 ? cleaned.slice(0, 64) : "untrusted_objective"
}

function resolveFenceNonce(explicitNonce: string | undefined): string {
  if (explicitNonce !== undefined) {
    const cleaned = explicitNonce.trim().replace(/[^A-Za-z0-9]/g, "")
    if (cleaned.length >= 8) {
      return cleaned.slice(0, 64)
    }
  }
  return crypto.randomBytes(8).toString("hex")
}

function escapeRegExpLiteral(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * $O(n)$ single-pass run-length scanner computing the longest consecutive run of `<` or `>`
 * and the longest consecutive run of `` ` `` in `text`.
 */
export function computeFenceDelimiterRuns(text: string): {
  readonly maxAngleRun: number
  readonly maxBacktickRun: number
} {
  let maxAngleRun = 0
  let maxBacktickRun = 0
  let curOpenAngle = 0
  let curCloseAngle = 0
  let curBacktick = 0

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 60) {
      curOpenAngle += 1
      curCloseAngle = 0
      curBacktick = 0
      if (curOpenAngle > maxAngleRun) maxAngleRun = curOpenAngle
    } else if (code === 62) {
      curCloseAngle += 1
      curOpenAngle = 0
      curBacktick = 0
      if (curCloseAngle > maxAngleRun) maxAngleRun = curCloseAngle
    } else if (code === 96) {
      curBacktick += 1
      curOpenAngle = 0
      curCloseAngle = 0
      if (curBacktick > maxBacktickRun) maxBacktickRun = curBacktick
    } else {
      curOpenAngle = 0
      curCloseAngle = 0
      curBacktick = 0
    }
  }

  return { maxAngleRun, maxBacktickRun }
}

/**
 * Construct an uncloseable dynamic quote fence combining:
 * 1. ANSI/C0/C1 control-sequence stripping (`stripAnsiAndControlChars`),
 * 2. Per-render 64-bit cryptographic hex nonce (`crypto.randomBytes(8).toString("hex")`) with
 *    case-insensitive collision scrubbing inside the body,
 * 3. $O(n)$ angle-bracket run scaling (`'<'.repeat(maxAngleRun + 3)` / `'>'.repeat(maxAngleRun + 3)`),
 * 4. $O(n)$ Markdown backtick-fence scaling (`'`'.repeat(Math.max(3, maxBacktickRun + 1))`).
 */
export function fenceUntrustedBlock(
  raw: string,
  options?: FenceUntrustedOptions
): FencedUntrustedBlock {
  const label = sanitizeFenceLabel(options?.label)
  const nonce = resolveFenceNonce(options?.nonce)
  const stripped = stripAnsiAndControlChars(raw)
  const nonceCollisionRe = new RegExp(escapeRegExpLiteral(nonce), "gi")
  const sanitizedBody = stripped.replace(nonceCollisionRe, "[escaped_nonce]")

  const { maxAngleRun, maxBacktickRun } = computeFenceDelimiterRuns(sanitizedBody)
  const angleWidth = maxAngleRun + 3
  const backtickWidth = Math.max(3, maxBacktickRun + 1)

  const openAngles = "<".repeat(angleWidth)
  const closeAngles = ">".repeat(angleWidth)
  const backtickFence = "`".repeat(backtickWidth)
  const openFence = `${openAngles}${label}_${nonce}${closeAngles}`
  const closeFence = `${openAngles}/${label}_${nonce}${closeAngles}`
  const infoSuffix = options?.infoString ? options.infoString.replace(/[\r\n`<>]/g, "") : "text"

  const fenced = [
    openFence,
    `${backtickFence}${infoSuffix}`,
    sanitizedBody,
    backtickFence,
    closeFence
  ].join("\n")

  return {
    fenced,
    openFence,
    closeFence,
    backtickFence,
    label,
    nonce,
    angleWidth,
    backtickWidth,
    sanitizedBody
  }
}

export function fenceUntrustedText(raw: string, options?: FenceUntrustedOptions): string {
  return fenceUntrustedBlock(raw, options).fenced
}

export const fenceQuotedText = fenceUntrustedText

// ---------------------------------------------------------------------------
// Goal Schemas, Receipts & Lifecycle Contracts
// ---------------------------------------------------------------------------

export const GoalLifecycleStatus = Schema.Literals([
  "active",
  "pending_verification",
  "complete",
  "paused",
  "blocked",
  "budget_limited"
])
export type GoalLifecycleStatus = typeof GoalLifecycleStatus.Type

export const HardBlockerCategory = Schema.Literals([
  "auth",
  "capability",
  "missing_secret",
  "missing_hardware"
])
export type HardBlockerCategory = typeof HardBlockerCategory.Type

const HARD_BLOCKER_CATEGORIES = new Set<string>([
  "auth",
  "capability",
  "missing_secret",
  "missing_hardware"
])

export const HardBlockerReceiptObject = Schema.Struct({
  kind: HardBlockerCategory,
  detail: Schema.optionalKey(Schema.String),
  recordedAt: Schema.optionalKey(Schema.Number)
})
export interface HardBlockerReceiptObject extends Schema.Schema.Type<
  typeof HardBlockerReceiptObject
> {}

export const HardBlockerReceipt = Schema.Union([HardBlockerCategory, HardBlockerReceiptObject])
export type HardBlockerReceipt = typeof HardBlockerReceipt.Type

export function normalizeHardBlockerReceipt(
  raw: unknown,
  nowMs: number = Date.now()
): HardBlockerReceiptObject | undefined {
  if (typeof raw === "string") {
    const clean = raw.trim().toLowerCase()
    if (HARD_BLOCKER_CATEGORIES.has(clean)) {
      return {
        kind: clean as HardBlockerCategory,
        recordedAt: nowMs
      }
    }
    return undefined
  }
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    const rawKind = typeof rec["kind"] === "string" ? rec["kind"].trim().toLowerCase() : ""
    if (!HARD_BLOCKER_CATEGORIES.has(rawKind)) {
      return undefined
    }
    const detail =
      typeof rec["detail"] === "string" && rec["detail"].trim().length > 0
        ? stripAnsiAndControlChars(rec["detail"]).trim().slice(0, 512)
        : undefined
    const recordedAt =
      typeof rec["recordedAt"] === "number" && Number.isFinite(rec["recordedAt"])
        ? rec["recordedAt"]
        : nowMs
    return {
      kind: rawKind as HardBlockerCategory,
      ...(detail !== undefined ? { detail } : {}),
      recordedAt
    }
  }
  return undefined
}

export const GoalVerificationGapCode = Schema.Literals([
  "background_tasks_running",
  "missing_check_receipt",
  "failed_check_receipt",
  "stale_check_receipt",
  "verifier_rejected",
  "verifier_lazy"
])
export type GoalVerificationGapCode = typeof GoalVerificationGapCode.Type

export const GoalVerificationGap = Schema.Struct({
  code: GoalVerificationGapCode,
  summary: Schema.String,
  command: Schema.optionalKey(Schema.String),
  snapshotDigest: Schema.optionalKey(Schema.String),
  exitCode: Schema.optionalKey(Schema.Number),
  detail: Schema.optionalKey(Schema.String)
})
export interface GoalVerificationGap extends Schema.Schema.Type<typeof GoalVerificationGap> {}

export const EngineGoal = Schema.Struct({
  goalId: Schema.NonEmptyString,
  sessionId: Schema.NonEmptyString,
  objective: Schema.NonEmptyString,
  status: GoalLifecycleStatus,
  tokenBudget: Schema.optionalKey(Schema.Number),
  tokensUsed: Schema.Number,
  timeUsedSeconds: Schema.Number,
  continuationTurns: Schema.Number,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  /**
   * Human UI display note ONLY — strictly excluded from `buildGoalContinuationPrompt`
   * and `buildActiveGoalSystemContext` (anti-injection channel break).
   */
  reason: Schema.optionalKey(Schema.String),
  verificationCommands: Schema.optionalKey(Schema.Array(Schema.String)),
  baselineSnapshotDigest: Schema.optionalKey(Schema.String),
  verifiedSnapshotDigest: Schema.optionalKey(Schema.String),
  consecutiveBlockerTurns: Schema.optionalKey(Schema.Number),
  hardBlockerReceipt: Schema.optionalKey(HardBlockerReceiptObject),
  verificationGaps: Schema.optionalKey(Schema.Array(GoalVerificationGap))
})
export interface EngineGoal extends Schema.Schema.Type<typeof EngineGoal> {}

export const ThreadGoalStatus = GoalLifecycleStatus
export type ThreadGoalStatus = GoalLifecycleStatus
export const ThreadGoal = EngineGoal
export type ThreadGoal = EngineGoal

export const EngineGoalJson = Schema.fromJsonString(EngineGoal)

export const CreateGoalArgsJson = Schema.fromJsonString(
  Schema.Struct({
    objective: Schema.NonEmptyString,
    token_budget: Schema.optionalKey(Schema.Number),
    verification_commands: Schema.optionalKey(Schema.Array(Schema.String))
  })
)

export const UpdateGoalArgsJson = Schema.fromJsonString(
  Schema.Struct({
    status: Schema.String,
    reason: Schema.optionalKey(Schema.String),
    hard_blocker_receipt: Schema.optionalKey(Schema.Unknown),
    hardBlockerReceipt: Schema.optionalKey(Schema.Unknown)
  })
)

export class GoalTransitionDeniedError extends Schema.TaggedError<GoalTransitionDeniedError>()(
  "GoalService.TransitionDeniedError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

export interface GoalRuntimeState {
  readonly outstandingBackgroundTasks?: number | undefined
  readonly elapsedSeconds?: number | undefined
  readonly worktreeSnapshotDigest?: string | undefined
  readonly worktreeDirty?: boolean | undefined
  readonly consecutiveUnchangedSnapshots?: number | undefined
  readonly pendingAskUserQuestion?: boolean | undefined
  readonly verificationGaps?: ReadonlyArray<GoalVerificationGap> | undefined
}

export function formatGoalRuntimeStateHeader(state: GoalRuntimeState): string {
  const outstanding = Math.max(0, Math.floor(state.outstandingBackgroundTasks ?? 0))
  const elapsed = Math.max(0, Math.round(state.elapsedSeconds ?? 0))
  const lines: Array<string> = [
    "[runtime_state]",
    `outstandingBackgroundTasks: ${outstanding}`,
    `elapsedSeconds: ${elapsed}`
  ]
  if (state.worktreeSnapshotDigest) {
    lines.push(`worktreeSnapshotDigest: ${state.worktreeSnapshotDigest}`)
  }
  if (state.worktreeDirty !== undefined) {
    lines.push(`worktreeDirty: ${state.worktreeDirty ? "true" : "false"}`)
  }
  if (
    state.consecutiveUnchangedSnapshots !== undefined &&
    state.consecutiveUnchangedSnapshots > 0
  ) {
    lines.push(`consecutiveUnchangedSnapshots: ${Math.floor(state.consecutiveUnchangedSnapshots)}`)
  }
  if (state.pendingAskUserQuestion !== undefined) {
    lines.push(`pendingAskUserQuestion: ${state.pendingAskUserQuestion ? "true" : "false"}`)
  }
  lines.push("[/runtime_state]")
  return lines.join("\n")
}

export interface GoalHistoryMessageLike {
  readonly role: string
  readonly toolCallId?: string | undefined
  readonly toolCalls?: ReadonlyArray<{ readonly id: string; readonly name: string }> | undefined
}

/**
 * Returns `true` when the conversation history ends with an unanswered interactive
 * `ask_user_question` / `ask_question` tool call so `/goal` auto-continuation pauses
 * cleanly rather than spinning autonomous turns while waiting on human input.
 */
export function hasPendingAskUserQuestion(history: ReadonlyArray<GoalHistoryMessageLike>): boolean {
  const answeredCallIds = new Set<string>()
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const msg = history[i]!
    if (msg.role === "user") {
      return false
    }
    if (msg.role === "tool" && msg.toolCallId) {
      answeredCallIds.add(msg.toolCallId)
      continue
    }
    if (msg.role === "assistant") {
      if (!msg.toolCalls || msg.toolCalls.length === 0) {
        return false
      }
      for (const tc of msg.toolCalls) {
        if (ASK_USER_QUESTION_TOOL_NAMES.has(tc.name) && !answeredCallIds.has(tc.id)) {
          return true
        }
      }
      return false
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// GitWorktreeSnapshot & GoalVerificationGateCache
// ---------------------------------------------------------------------------

export interface GitCommandResult {
  readonly status: number | null
  readonly stdout: Buffer
  readonly stderr: Buffer
}

export type GitExecImpl = (
  args: ReadonlyArray<string>,
  cwd: string,
  timeoutMs: number
) => GitCommandResult

export interface ComputeGitWorktreeSnapshotOptions {
  readonly timeoutMs?: number | undefined
  readonly execGit?: GitExecImpl | undefined
}

export interface GitWorktreeSnapshot {
  readonly isGitRepo: boolean
  readonly cwd: string
  readonly headSha: string | null
  readonly statusSha256: string
  readonly diffSha256: string
  readonly stagedDiffSha256: string
  readonly untrackedSha256: string
  readonly digest: string
  readonly dirty: boolean
  readonly changedPaths: ReadonlyArray<string>
}

const DEFAULT_GIT_SNAPSHOT_FLAGS: ReadonlyArray<string> = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "color.ui=false"
]

function defaultExecGit(
  args: ReadonlyArray<string>,
  cwd: string,
  timeoutMs: number
): GitCommandResult {
  const res = spawnSync("git", [...DEFAULT_GIT_SNAPSHOT_FLAGS, ...args], {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0"
    }
  })
  return {
    status: res.status,
    stdout: Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout ?? ""),
    stderr: Buffer.isBuffer(res.stderr) ? res.stderr : Buffer.from(res.stderr ?? "")
  }
}

function sha256HexBuffer(input: Buffer | string): string {
  return crypto.createHash("sha256").update(input).digest("hex")
}

function parsePorcelainV2NulPaths(statusBuf: Buffer): {
  readonly changedPaths: ReadonlyArray<string>
  readonly untrackedPaths: ReadonlyArray<string>
} {
  const raw = statusBuf.toString("utf8")
  if (raw.length === 0) {
    return { changedPaths: [], untrackedPaths: [] }
  }
  const tokens = raw.split("\0")
  const changed = new Set<string>()
  const untracked: Array<string> = []

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]
    if (!entry || entry.length === 0) continue
    if (entry.startsWith("? ")) {
      const rel = entry.slice(2)
      if (rel.length > 0) {
        changed.add(rel)
        untracked.push(rel)
      }
      continue
    }
    if (entry.startsWith("1 ") || entry.startsWith("u ")) {
      const spaceTarget = entry.startsWith("1 ") ? 8 : 10
      let spaces = 0
      let pos = 0
      while (pos < entry.length && spaces < spaceTarget) {
        if (entry.charCodeAt(pos) === 32) spaces += 1
        pos += 1
      }
      const rel = entry.slice(pos)
      if (rel.length > 0) changed.add(rel)
      continue
    }
    if (entry.startsWith("2 ")) {
      let spaces = 0
      let pos = 0
      while (pos < entry.length && spaces < 9) {
        if (entry.charCodeAt(pos) === 32) spaces += 1
        pos += 1
      }
      const rel = entry.slice(pos)
      if (rel.length > 0) changed.add(rel)
      const origPath = tokens[i + 1]
      if (origPath && origPath.length > 0) changed.add(origPath)
      i += 1
      continue
    }
    if (!entry.startsWith("# ") && /^[ MADRCU?!]{2} /.test(entry) && entry.length > 3) {
      const xy = entry.slice(0, 2)
      const rel = entry.slice(3)
      if (rel.length > 0) {
        changed.add(rel)
        if (xy === "??") untracked.push(rel)
      }
    }
  }

  return {
    changedPaths: [...changed].sort(),
    untrackedPaths: [...new Set(untracked)].sort()
  }
}

function computeUntrackedFilesDigest(cwd: string, untrackedPaths: ReadonlyArray<string>): string {
  if (untrackedPaths.length === 0) {
    return sha256HexBuffer("")
  }
  const resolvedRoot = path.resolve(cwd)
  const hash = crypto.createHash("sha256")
  const bounded = untrackedPaths.slice(0, MAX_UNTRACKED_HASH_FILES)
  for (const relPath of bounded) {
    const candidate = path.resolve(resolvedRoot, relPath)
    if (candidate !== resolvedRoot && !candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
      continue
    }
    hash.update(`path:${relPath}\0`)
    try {
      const st = fs.lstatSync(candidate)
      if (st.isSymbolicLink()) {
        const target = fs.readlinkSync(candidate)
        hash.update(`symlink:${target}\0`)
      } else if (st.isFile()) {
        if (st.size <= MAX_UNTRACKED_FILE_HASH_BYTES) {
          hash.update(`file:${st.size}:`)
          hash.update(fs.readFileSync(candidate))
          hash.update("\0")
        } else {
          hash.update(`large:${st.size}:${Math.trunc(st.mtimeMs)}\0`)
        }
      } else {
        hash.update(`other:${st.mode}:${st.size}\0`)
      }
    } catch {
      hash.update("missing\0")
    }
  }
  if (untrackedPaths.length > MAX_UNTRACKED_HASH_FILES) {
    hash.update(`overflow:${untrackedPaths.length}\0`)
  }
  return hash.digest("hex")
}

/**
 * Compute a deterministic, side-effect-free `GitWorktreeSnapshot` (`--no-optional-locks`,
 * `-c core.fsmonitor=false`, `-c core.hooksPath=/dev/null`) combining `HEAD` SHA,
 * `git status --porcelain=v2 -z --untracked-files=all`, `git diff HEAD --binary`,
 * `git diff --cached --binary`, and untracked file content digests.
 */
export function computeGitWorktreeSnapshot(
  cwd: string,
  options?: ComputeGitWorktreeSnapshotOptions
): GitWorktreeSnapshot {
  const resolvedCwd = path.resolve(cwd)
  const timeoutMs = Math.max(500, Math.floor(options?.timeoutMs ?? 5_000))
  const execGit = options?.execGit ?? defaultExecGit

  const inside = execGit(["rev-parse", "--is-inside-work-tree"], resolvedCwd, timeoutMs)
  if (inside.status !== 0 || inside.stdout.toString("utf8").trim() !== "true") {
    const emptyHash = sha256HexBuffer("")
    const fallbackDigest = sha256HexBuffer(`psionic-non-git-worktree-v1\0${resolvedCwd}`)
    return {
      isGitRepo: false,
      cwd: resolvedCwd,
      headSha: null,
      statusSha256: emptyHash,
      diffSha256: emptyHash,
      stagedDiffSha256: emptyHash,
      untrackedSha256: emptyHash,
      digest: fallbackDigest,
      dirty: false,
      changedPaths: []
    }
  }

  const headRes = execGit(["rev-parse", "--verify", "HEAD"], resolvedCwd, timeoutMs)
  const headText = headRes.stdout.toString("utf8").trim()
  const headSha =
    headRes.status === 0 && /^[0-9a-f]{7,64}$/i.test(headText) ? headText.toLowerCase() : null

  const statusRes = execGit(
    ["status", "--porcelain=v2", "-z", "--untracked-files=all"],
    resolvedCwd,
    timeoutMs
  )
  const statusSha256 = sha256HexBuffer(statusRes.stdout)
  const { changedPaths, untrackedPaths } = parsePorcelainV2NulPaths(statusRes.stdout)

  const diffArgs =
    headSha !== null
      ? ["diff", "HEAD", "--binary", "--no-ext-diff", "--no-color"]
      : ["diff", "--binary", "--no-ext-diff", "--no-color"]
  const diffRes = execGit(diffArgs, resolvedCwd, timeoutMs)
  const diffSha256 = sha256HexBuffer(diffRes.stdout)

  const stagedRes = execGit(
    ["diff", "--cached", "--binary", "--no-ext-diff", "--no-color"],
    resolvedCwd,
    timeoutMs
  )
  const stagedDiffSha256 = sha256HexBuffer(stagedRes.stdout)
  const untrackedSha256 = computeUntrackedFilesDigest(resolvedCwd, untrackedPaths)

  const dirty = changedPaths.length > 0 || diffRes.stdout.length > 0 || stagedRes.stdout.length > 0
  const digest = sha256HexBuffer(
    [
      "psionic-git-worktree-snapshot-v1",
      headSha ?? "UNBORN",
      statusSha256,
      diffSha256,
      stagedDiffSha256,
      untrackedSha256
    ].join("\0")
  )

  return {
    isGitRepo: true,
    cwd: resolvedCwd,
    headSha,
    statusSha256,
    diffSha256,
    stagedDiffSha256,
    untrackedSha256,
    digest,
    dirty,
    changedPaths
  }
}

export function captureGitDiffExcerpt(
  snapshot: GitWorktreeSnapshot,
  options?: ComputeGitWorktreeSnapshotOptions
): string {
  if (!snapshot.isGitRepo) return ""
  const timeoutMs = Math.max(500, Math.floor(options?.timeoutMs ?? 5_000))
  const execGit = options?.execGit ?? defaultExecGit
  const parts: Array<string> = []
  if (snapshot.changedPaths.length > 0) {
    parts.push(
      `Changed paths (${snapshot.changedPaths.length}): ${snapshot.changedPaths.slice(0, 64).join(", ")}`
    )
  }
  const diffArgs =
    snapshot.headSha !== null
      ? ["diff", "HEAD", "--no-ext-diff", "--no-color"]
      : ["diff", "--no-ext-diff", "--no-color"]
  const diffRes = execGit(diffArgs, snapshot.cwd, timeoutMs)
  const rawDiff = diffRes.stdout.toString("utf8").trim()
  if (rawDiff.length > 0) {
    parts.push(
      rawDiff.length <= MAX_VERIFICATION_DIFF_EXCERPT_CHARS
        ? rawDiff
        : `${rawDiff.slice(0, MAX_VERIFICATION_DIFF_EXCERPT_CHARS)}\n…[diff truncated]`
    )
  }
  return parts.join("\n\n")
}

export function collectCommittedPathsBetweenHeads(
  cwd: string,
  baselineHeadSha: string | null | undefined,
  currentHeadSha: string | null,
  options?: ComputeGitWorktreeSnapshotOptions
): ReadonlyArray<string> {
  if (!currentHeadSha || baselineHeadSha === currentHeadSha) return []
  const timeoutMs = Math.max(500, Math.floor(options?.timeoutMs ?? 5_000))
  const execGit = options?.execGit ?? defaultExecGit
  const res = baselineHeadSha
    ? execGit(["diff", "--name-only", baselineHeadSha, currentHeadSha], cwd, timeoutMs)
    : execGit(["ls-tree", "-r", "--name-only", currentHeadSha], cwd, timeoutMs)
  if (res.status !== 0) return []
  return res.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

export interface GoalGateCommandOutput {
  readonly ok: boolean
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export interface GoalGateEvaluationRecord extends GoalGateCommandOutput {
  readonly command: string
  readonly snapshotDigest: string
  readonly evaluatedAt: number
  readonly deduplicated: boolean
}

/**
 * Deduplicates expensive `/goal` verification gate executions (`pnpm test`, `tsc`, etc.)
 * across turns whenever `(GitWorktreeSnapshot.digest, command)` is byte-identical.
 */
export class GoalVerificationGateCache {
  private readonly maxEntries: number
  private readonly entries = new Map<string, Omit<GoalGateEvaluationRecord, "deduplicated">>()
  private deduplicatedHits = 0
  private freshExecutions = 0

  constructor(options?: { readonly maxEntries?: number | undefined }) {
    this.maxEntries = Math.max(4, Math.floor(options?.maxEntries ?? 64))
  }

  private makeKey(snapshotDigest: string, command: string): string {
    return `${snapshotDigest}\0${command.trim()}`
  }

  getStats(): {
    readonly size: number
    readonly deduplicatedHits: number
    readonly freshExecutions: number
  } {
    return {
      size: this.entries.size,
      deduplicatedHits: this.deduplicatedHits,
      freshExecutions: this.freshExecutions
    }
  }

  clear(): void {
    this.entries.clear()
    this.deduplicatedHits = 0
    this.freshExecutions = 0
  }

  lookup(snapshotDigest: string, command: string): GoalGateEvaluationRecord | undefined {
    const key = this.makeKey(snapshotDigest, command)
    const found = this.entries.get(key)
    if (!found) return undefined
    this.entries.delete(key)
    this.entries.set(key, found)
    return { ...found, deduplicated: true }
  }

  reuseCached(snapshotDigest: string, command: string): GoalGateEvaluationRecord | undefined {
    const hit = this.lookup(snapshotDigest, command)
    if (hit) {
      this.deduplicatedHits += 1
    }
    return hit
  }

  getReceiptsForSnapshot(
    snapshotDigest: string,
    options?: { readonly countAsHit?: boolean | undefined }
  ): ReadonlyArray<GoalGateEvaluationRecord> {
    const matches: Array<GoalGateEvaluationRecord> = []
    for (const entry of this.entries.values()) {
      if (entry.snapshotDigest === snapshotDigest) {
        matches.push({ ...entry, deduplicated: true })
      }
    }
    if (matches.length > 0 && options?.countAsHit) {
      this.deduplicatedHits += 1
    }
    return matches
  }

  listPassingCommands(): ReadonlyArray<string> {
    const passed = new Set<string>()
    for (const entry of this.entries.values()) {
      if (entry.ok) {
        passed.add(entry.command)
      }
    }
    return [...passed]
  }

  hasReceiptAtOtherSnapshot(command: string | undefined, currentDigest: string): boolean {
    const normalized = command?.trim()
    for (const entry of this.entries.values()) {
      if (entry.snapshotDigest !== currentDigest) {
        if (normalized === undefined || entry.command === normalized) {
          return true
        }
      }
    }
    return false
  }

  store(
    snapshotDigest: string,
    command: string,
    output: GoalGateCommandOutput,
    evaluatedAt: number = Date.now()
  ): GoalGateEvaluationRecord {
    const normalizedCmd = command.trim()
    const key = this.makeKey(snapshotDigest, normalizedCmd)
    const entry: Omit<GoalGateEvaluationRecord, "deduplicated"> = {
      command: normalizedCmd,
      snapshotDigest,
      ok: output.ok,
      exitCode: output.exitCode,
      stdout: output.stdout,
      stderr: output.stderr,
      evaluatedAt
    }
    this.entries.delete(key)
    this.entries.set(key, entry)
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey === undefined) break
      this.entries.delete(oldestKey)
    }
    return { ...entry, deduplicated: false }
  }

  evaluateSync(options: {
    readonly cwd: string
    readonly command: string
    readonly snapshot?: GitWorktreeSnapshot | undefined
    readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
    readonly runCommand: (command: string, cwd: string) => GoalGateCommandOutput
  }): GoalGateEvaluationRecord {
    const snapshot =
      options.snapshot ?? computeGitWorktreeSnapshot(options.cwd, options.snapshotOptions)
    if (snapshot.isGitRepo) {
      const cached = this.lookup(snapshot.digest, options.command)
      if (cached) {
        this.deduplicatedHits += 1
        return cached
      }
    }
    this.freshExecutions += 1
    const rawOut = options.runCommand(options.command, snapshot.cwd)
    if (!snapshot.isGitRepo) {
      return {
        command: options.command.trim(),
        snapshotDigest: snapshot.digest,
        ok: rawOut.ok,
        exitCode: rawOut.exitCode,
        stdout: rawOut.stdout,
        stderr: rawOut.stderr,
        evaluatedAt: Date.now(),
        deduplicated: false
      }
    }
    return this.store(snapshot.digest, options.command, rawOut)
  }

  evaluateEffect = Effect.fn("GoalVerificationGateCache.evaluateEffect")(
    (
      self: GoalVerificationGateCache,
      options: {
        readonly cwd: string
        readonly command: string
        readonly snapshot?: GitWorktreeSnapshot | undefined
        readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
        readonly runCommand: (command: string, cwd: string) => Effect.Effect<GoalGateCommandOutput>
      }
    ): Effect.Effect<GoalGateEvaluationRecord> =>
      Effect.gen(function* () {
        const snapshot =
          options.snapshot ?? computeGitWorktreeSnapshot(options.cwd, options.snapshotOptions)
        if (snapshot.isGitRepo) {
          const cached = self.lookup(snapshot.digest, options.command)
          if (cached) {
            self.deduplicatedHits += 1
            return cached
          }
        }
        self.freshExecutions += 1
        const rawOut = yield* options.runCommand(options.command, snapshot.cwd)
        if (!snapshot.isGitRepo) {
          return {
            command: options.command.trim(),
            snapshotDigest: snapshot.digest,
            ok: rawOut.ok,
            exitCode: rawOut.exitCode,
            stdout: rawOut.stdout,
            stderr: rawOut.stderr,
            evaluatedAt: Date.now(),
            deduplicated: false
          }
        }
        return self.store(snapshot.digest, options.command, rawOut)
      })
  )
}
