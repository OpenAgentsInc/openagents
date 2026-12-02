/**
 * Zero-dependency durable cloud turn recovery & workspace checkpoint primitives.
 * Shared across Vercel control plane (`SessionHub`, `SessionEventStore`, `apiRoutes`)
 * and the standalone pure-Node Linux Sandbox Bridge (`src/sandbox/bridge-server.ts`).
 */
import {
  emptySideEffectLedger,
  formatSideEffectLedgerSection,
  reconcileSideEffects,
  type SideEffectLedger
} from "./side-effect-outbox.ts"

export {
  applySideEffectEventToEntries,
  buildSideEffectLedger,
  canonicalJson,
  checkSideEffectDuplicate,
  computeSideEffectArgsHash,
  computeSideEffectIdempotencyKey,
  createSideEffectIntent,
  createSideEffectReceipt,
  emptySideEffectLedger,
  encodeSideEffectIntentForTurnEvent,
  encodeSideEffectReceiptForTurnEvent,
  formatSideEffectLedgerSection,
  isMcpToolMutating,
  makeDeterministicToolCallId,
  parseSideEffectEvent,
  parseSideEffectLedger,
  reconcileSideEffects,
  sha256Hex,
  SIDE_EFFECT_INTENT_KIND,
  SIDE_EFFECT_RECEIPT_KIND,
  type SideEffectDuplicateCheckInput,
  type SideEffectDuplicateDecision,
  type SideEffectEntryState,
  type SideEffectIntentEvent,
  type SideEffectLedger,
  type SideEffectLedgerEntry,
  type SideEffectOutboxEvent,
  type SideEffectReceiptEvent,
  type SideEffectReceiptStatus,
  type SideEffectTarget,
  type SideEffectTurnEventEnvelope
} from "./side-effect-outbox.ts"

export const TURN_STATE_RUNNING = 1
export const TURN_STATE_WAITING_APPROVAL = 2
export const TURN_STATE_COMPLETED = 3
export const TURN_STATE_FAILED = 4
export const TURN_STATE_CANCELLED = 5
export const TURN_STATE_ROLLED_BACK = 6

export const MAX_AUTO_RESUME_ATTEMPTS = 3
export const AUTO_RESUME_MAX_AGE_MS = 45 * 60_000
export const AUTO_RESUME_COOLDOWN_MS = 10_000
export const STALE_RUNNING_TURN_MS = 15 * 60_000
export const STALE_APPROVAL_TURN_MS = 30 * 60_000
export const REAL_EPOCH_FLOOR_MS = 1_700_000_000_000
export const CHECKPOINT_MAX_TOTAL_BYTES = 512 * 1024
export const CHECKPOINT_MAX_UNTRACKED_FILE_BYTES = 64 * 1024
export const CHECKPOINT_MAX_UNTRACKED_FILES = 32

/**
 * Determine whether an active turn or conversation has gone silent long enough
 * without any event, stream delta, or checkpoint to be treated as stale/orphaned.
 *
 * Synthetic low timestamps (`< REAL_EPOCH_FLOOR_MS`, e.g. unit-test fixtures using
 * `0` or `1000`) are never flagged stale against wall-clock `Date.now()` unless an
 * explicit `nowMs` reference is supplied.
 */
export const isTurnActivityStale = (
  lastActivityAtMs: number | null | undefined,
  opts?: {
    readonly nowMs?: number | undefined
    readonly maxIdleMs?: number | undefined
    readonly waitingApproval?: boolean | undefined
  }
): boolean => {
  if (
    typeof lastActivityAtMs !== "number" ||
    !Number.isFinite(lastActivityAtMs) ||
    lastActivityAtMs <= 0
  ) {
    return false
  }
  const hasExplicitNow =
    typeof opts?.nowMs === "number" && Number.isFinite(opts.nowMs)
  if (!hasExplicitNow && lastActivityAtMs < REAL_EPOCH_FLOOR_MS) {
    return false
  }
  const now = hasExplicitNow ? opts!.nowMs! : Date.now()
  if (!hasExplicitNow && now < REAL_EPOCH_FLOOR_MS) {
    return false
  }
  const threshold =
    opts?.maxIdleMs ??
    (opts?.waitingApproval ? STALE_APPROVAL_TURN_MS : STALE_RUNNING_TURN_MS)
  return now - lastActivityAtMs > threshold
}

/**
 * True only when a conversation summary both advertises an active turn AND has
 * recent activity (within `STALE_RUNNING_TURN_MS`). Prevents orphaned zombie
 * turns (e.g. after a Cloud Run container recycle hours ago) from showing up as
 * live/working across the sidebar, usage strip, and session control bus.
 */
export const isConversationRunning = (
  conv: {
    readonly activeTurnId?: string | undefined
    readonly running?: boolean | undefined
    readonly updatedAtMs: number
  },
  opts?: {
    readonly nowMs?: number | undefined
    readonly maxIdleMs?: number | undefined
  }
): boolean => {
  const hasActiveFlag =
    (typeof conv.activeTurnId === "string" && conv.activeTurnId.trim().length > 0) ||
    conv.running === true
  if (!hasActiveFlag) return false
  return !isTurnActivityStale(conv.updatedAtMs, opts)
}

/**
 * True when a conversation has at least one persisted event/message (`lastEventId > 0`)
 * or is actively running. Empty draft conversations with zero messages must never be
 * saved ahead of time or displayed in the sidebar.
 */
export const isNonEmptyConversation = (
  conv: {
    readonly lastEventId: number
    readonly activeTurnId?: string | undefined
    readonly running?: boolean | undefined
    readonly updatedAtMs: number
  },
  opts?: {
    readonly nowMs?: number | undefined
    readonly maxIdleMs?: number | undefined
  }
): boolean => conv.lastEventId > 0 || isConversationRunning(conv, opts)

export interface RepoUntrackedFile {
  readonly path: string
  readonly content: string
}

export interface RepoWorkspaceCheckpoint {
  readonly dir: string
  readonly branch: string
  readonly headSha: string
  readonly patch: string
  readonly untrackedFiles: ReadonlyArray<RepoUntrackedFile>
  readonly truncated?: boolean | undefined
}

export interface WorkspaceCheckpoint {
  readonly version: 1
  readonly capturedAtMs: number
  readonly reason: "periodic" | "shutdown" | "pre_exit"
  readonly repos: ReadonlyArray<RepoWorkspaceCheckpoint>
}

export interface DurableTurnRepoSpec {
  readonly slug: string
  readonly ref?: string | undefined
  readonly dir?: string | undefined
}

export interface DurableTurnRequest {
  readonly task: string
  readonly cwd: string
  readonly gated?: boolean | undefined
  readonly local?: boolean | undefined
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly mode?: string | undefined
  readonly environmentId?: string | undefined
  readonly providerAccountId?: string | undefined
  readonly harness?: string | undefined
  readonly repos?: ReadonlyArray<DurableTurnRepoSpec> | undefined
  readonly setupCommand?: string | undefined
  readonly callbackUrl?: string | undefined
  readonly extraPinnedContext?: string | undefined
}

export interface TurnGitCheckpointRepo {
  readonly dir: string
  readonly ref: string
  readonly commitSha: string
  readonly headSha: string
  readonly branch: string
  readonly baselineRef?: string | undefined
  readonly fileCount?: number | undefined
  readonly additions?: number | undefined
  readonly deletions?: number | undefined
}

export interface TurnGitCheckpoint {
  readonly ref: string
  readonly baselineRef?: string | undefined
  readonly capturedAtMs: number
  readonly status: "ready" | "missing" | "stale" | "error"
  readonly source: "local" | "cloud_sandbox" | "desktop_host"
  readonly repos: ReadonlyArray<TurnGitCheckpointRepo>
  readonly error?: string | undefined
}

export interface TurnCheckpointSnapshot {
  readonly resumeAttempts: number
  readonly lastResumeAtMs?: number | undefined
  readonly lastResumeReason?: string | undefined
  readonly workspace?: WorkspaceCheckpoint | undefined
  readonly gitCheckpoint?: TurnGitCheckpoint | undefined
}

export interface DurableTurnRecord {
  readonly id: string
  readonly account: string
  readonly conversation: string
  readonly ordinal: number
  readonly state: number
  readonly stopRequested: boolean
  readonly request: DurableTurnRequest
  readonly snapshot: TurnCheckpointSnapshot
  readonly checkpointRef?: string | undefined
  readonly checkpointStorageId?: string | undefined
  readonly model: string
  readonly compute: string
  readonly workspace: string
  readonly stopReason: string
  readonly error: string
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface InterruptedTurnEventSummary {
  readonly editedFiles: ReadonlyArray<string>
  readonly readFiles: ReadonlyArray<string>
  readonly completedCommands: ReadonlyArray<string>
  readonly interruptedCommand: string | null
  readonly lastThoughtSnippet: string
  readonly lastReplySnippet: string
  readonly totalToolResults: number
  readonly lastEventAtMs: number | null
  readonly sideEffects: SideEffectLedger
}

export const isSafeRelativeFilePath = (raw: string): boolean => {
  if (raw.length === 0 || raw.length > 512) return false
  if (raw.startsWith("/") || raw.startsWith("\\") || raw.includes("\\")) return false
  if (/[\x00-\x1f\x7f]/.test(raw)) return false
  const parts = raw.split("/")
  for (const part of parts) {
    if (part.length === 0 || part === "." || part === "..") return false
    if (part === ".git" || part === "node_modules") return false
  }
  return true
}

export const isSafeRepoDir = (raw: string): boolean =>
  raw.length > 0 && raw.length <= 64 && !raw.startsWith(".") && /^[a-zA-Z0-9._-]+$/.test(raw)

export const parseWorkspaceCheckpoint = (raw: unknown): WorkspaceCheckpoint | undefined => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  if (rec["version"] !== 1) return undefined
  const capturedAtMs =
    typeof rec["capturedAtMs"] === "number" && Number.isFinite(rec["capturedAtMs"])
      ? rec["capturedAtMs"]
      : Date.now()
  const rawReason = rec["reason"]
  const reason: WorkspaceCheckpoint["reason"] =
    rawReason === "shutdown" || rawReason === "pre_exit" ? rawReason : "periodic"
  if (!Array.isArray(rec["repos"])) return undefined

  let totalBytes = 0
  const repos: Array<RepoWorkspaceCheckpoint> = []
  for (const item of rec["repos"].slice(0, 8)) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue
    const r = item as Record<string, unknown>
    const dir = typeof r["dir"] === "string" ? r["dir"].trim() : ""
    if (!isSafeRepoDir(dir)) continue
    const branch = typeof r["branch"] === "string" ? r["branch"].slice(0, 128) : ""
    const headSha = typeof r["headSha"] === "string" ? r["headSha"].slice(0, 64) : ""
    let patch = typeof r["patch"] === "string" ? r["patch"] : ""
    let truncated = r["truncated"] === true

    const patchBytes = Buffer.byteLength(patch, "utf8")
    if (totalBytes + patchBytes > CHECKPOINT_MAX_TOTAL_BYTES) {
      patch = ""
      truncated = true
    } else {
      totalBytes += patchBytes
    }

    const untrackedFiles: Array<RepoUntrackedFile> = []
    if (Array.isArray(r["untrackedFiles"])) {
      for (const uf of r["untrackedFiles"].slice(0, CHECKPOINT_MAX_UNTRACKED_FILES)) {
        if (typeof uf !== "object" || uf === null || Array.isArray(uf)) continue
        const u = uf as Record<string, unknown>
        const filePath = typeof u["path"] === "string" ? u["path"].trim() : ""
        const content = typeof u["content"] === "string" ? u["content"] : ""
        if (!isSafeRelativeFilePath(filePath)) continue
        if (content.includes("\0")) continue
        const contentBytes = Buffer.byteLength(content, "utf8")
        if (contentBytes > CHECKPOINT_MAX_UNTRACKED_FILE_BYTES) {
          truncated = true
          continue
        }
        if (totalBytes + contentBytes > CHECKPOINT_MAX_TOTAL_BYTES) {
          truncated = true
          break
        }
        totalBytes += contentBytes
        untrackedFiles.push({ path: filePath, content })
      }
    }

    if (patch.length > 0 || untrackedFiles.length > 0 || truncated) {
      repos.push({
        dir,
        branch,
        headSha,
        patch,
        untrackedFiles,
        ...(truncated ? { truncated: true } : {})
      })
    }
  }

  return {
    version: 1,
    capturedAtMs,
    reason,
    repos
  }
}

export const parseTurnCheckpointSnapshot = (
  raw: string | null | undefined
): TurnCheckpointSnapshot => {
  if (!raw || raw.trim().length === 0) {
    return { resumeAttempts: 0 }
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { resumeAttempts: 0 }
    }
    const rec = parsed as Record<string, unknown>
    const resumeAttempts =
      typeof rec["resumeAttempts"] === "number" &&
      Number.isFinite(rec["resumeAttempts"]) &&
      rec["resumeAttempts"] >= 0
        ? Math.floor(rec["resumeAttempts"])
        : 0
    const lastResumeAtMs =
      typeof rec["lastResumeAtMs"] === "number" && Number.isFinite(rec["lastResumeAtMs"])
        ? rec["lastResumeAtMs"]
        : undefined
    const lastResumeReason =
      typeof rec["lastResumeReason"] === "string" && rec["lastResumeReason"].length > 0
        ? rec["lastResumeReason"]
        : undefined
    const workspace = parseWorkspaceCheckpoint(rec["workspace"])
    return {
      resumeAttempts,
      ...(lastResumeAtMs !== undefined ? { lastResumeAtMs } : {}),
      ...(lastResumeReason !== undefined ? { lastResumeReason } : {}),
      ...(workspace !== undefined ? { workspace } : {})
    }
  } catch {
    return { resumeAttempts: 0 }
  }
}

export const parseDurableTurnRequest = (
  raw: string | null | undefined
): DurableTurnRequest => {
  if (!raw || raw.trim().length === 0) {
    return { task: "", cwd: "" }
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { task: "", cwd: "" }
    }
    const rec = parsed as Record<string, unknown>
    const task = typeof rec["task"] === "string" ? rec["task"] : ""
    const cwd = typeof rec["cwd"] === "string" ? rec["cwd"] : ""
    const repos: Array<DurableTurnRepoSpec> = []
    if (Array.isArray(rec["repos"])) {
      for (const item of rec["repos"].slice(0, 8)) {
        if (typeof item !== "object" || item === null || Array.isArray(item)) continue
        const r = item as Record<string, unknown>
        const slug = typeof r["slug"] === "string" ? r["slug"].trim() : ""
        if (slug.length === 0) continue
        const ref = typeof r["ref"] === "string" && r["ref"].trim().length > 0 ? r["ref"].trim() : undefined
        const dir = typeof r["dir"] === "string" && r["dir"].trim().length > 0 ? r["dir"].trim() : undefined
        repos.push({
          slug,
          ...(ref !== undefined ? { ref } : {}),
          ...(dir !== undefined ? { dir } : {})
        })
      }
    }
    return {
      task,
      cwd,
      ...(typeof rec["gated"] === "boolean" ? { gated: rec["gated"] } : {}),
      ...(typeof rec["local"] === "boolean" ? { local: rec["local"] } : {}),
      ...(typeof rec["model"] === "string" && rec["model"].length > 0 ? { model: rec["model"] } : {}),
      ...(typeof rec["effort"] === "string" && rec["effort"].length > 0 ? { effort: rec["effort"] } : {}),
      ...(typeof rec["mode"] === "string" && rec["mode"].length > 0 ? { mode: rec["mode"] } : {}),
      ...(typeof rec["environmentId"] === "string" && rec["environmentId"].length > 0
        ? { environmentId: rec["environmentId"] }
        : {}),
      ...(typeof rec["providerAccountId"] === "string" && rec["providerAccountId"].length > 0
        ? { providerAccountId: rec["providerAccountId"] }
        : {}),
      ...(typeof rec["harness"] === "string" && rec["harness"].length > 0
        ? { harness: rec["harness"] }
        : {}),
      ...(Array.isArray(rec["repos"]) ? { repos } : {}),
      ...(typeof rec["setupCommand"] === "string" && rec["setupCommand"].length > 0
        ? { setupCommand: rec["setupCommand"] }
        : {}),
      ...(typeof rec["callbackUrl"] === "string" && rec["callbackUrl"].length > 0
        ? { callbackUrl: rec["callbackUrl"] }
        : {})
    }
  } catch {
    return { task: "", cwd: "" }
  }
}

export interface MinimalTurnEvent {
  readonly turn: string
  readonly kind: string
  readonly text: string
  readonly toolName: string
  readonly toolArgs: string
  readonly failed: boolean
  readonly createdAtMs: number
  readonly toolId?: string | undefined
  readonly stopReason?: string | undefined
}

export const summarizeInterruptedTurnEvents = (
  events: ReadonlyArray<MinimalTurnEvent>,
  turnId: string
): InterruptedTurnEventSummary => {
  const editedSet = new Set<string>()
  const readSet = new Set<string>()
  const completedCommands: Array<string> = []
  let interruptedCommand: string | null = null
  let lastThought = ""
  let lastReply = ""
  let totalToolResults = 0
  let lastEventAtMs: number | null = null

  for (const ev of events) {
    if (ev.turn !== turnId) continue
    if (ev.createdAtMs > 0) lastEventAtMs = ev.createdAtMs

    if (ev.kind === "thinking_delta" && ev.text.trim().length > 0) {
      lastThought = ev.text.trim()
    } else if (ev.kind === "text_delta" && ev.text.trim().length > 0) {
      lastReply = `${lastReply}${ev.text}`.trim()
    } else if (ev.kind === "tool_progress" || ev.kind === "tool_call") {
      const cmd = ev.toolArgs.trim()
      if (cmd.length > 0) interruptedCommand = cmd
    } else if (ev.kind === "tool_result") {
      totalToolResults += 1
      const name = ev.toolName.toLowerCase()
      const args = ev.toolArgs.trim()
      if (interruptedCommand !== null && (args === interruptedCommand || interruptedCommand.endsWith(args))) {
        interruptedCommand = null
      }
      if (name === "read" || name === "view" || args.startsWith("Read ")) {
        const p = args.startsWith("Read ") ? args.slice(5).trim() : args
        if (p.length > 0) readSet.add(p)
      } else if (
        args.startsWith("Edit ") ||
        args.startsWith("edit ") ||
        args.startsWith("Write ") ||
        args.startsWith("write ")
      ) {
        const space = args.indexOf(" ")
        const p = space > 0 ? args.slice(space + 1).trim() : args
        if (p.length > 0 && !ev.failed) editedSet.add(p)
      } else if (args.length > 0) {
        completedCommands.push(ev.failed ? `${args} (failed)` : args)
      }
    }
  }

  const sideEffects = reconcileSideEffects(events, { turnId })

  return {
    editedFiles: Array.from(editedSet).slice(0, 40),
    readFiles: Array.from(readSet).slice(0, 20),
    completedCommands: completedCommands.slice(-12),
    interruptedCommand,
    lastThoughtSnippet: lastThought.slice(-500),
    lastReplySnippet: lastReply.slice(-600),
    totalToolResults,
    lastEventAtMs,
    sideEffects
  }
}

export const buildContinuationPrompt = (opts: {
  readonly originalTask: string
  readonly summary: InterruptedTurnEventSummary
  readonly attempt: number
  readonly maxAttempts: number
  readonly checkpoint?: WorkspaceCheckpoint | undefined
  readonly reason: string
}): string => {
  const lines: Array<string> = []
  lines.push(
    `[Automatic Continuation after Sandbox Restart — attempt ${opts.attempt}/${opts.maxAttempts}]`
  )
  lines.push("")
  lines.push(
    "Your previous execution was interrupted mid-turn because the cloud sandbox container restarted or rolled out a new revision. Continue the user's request seamlessly to completion and provide a clear final response."
  )
  lines.push("")
  lines.push("## Original User Request")
  lines.push(opts.originalTask.trim())
  lines.push("")

  const hasCheckpointEdits =
    opts.checkpoint !== undefined &&
    opts.checkpoint.repos.some((r) => r.patch.length > 0 || r.untrackedFiles.length > 0)

  lines.push("## Workspace Recovery State")
  if (hasCheckpointEdits && opts.checkpoint) {
    lines.push(
      "A workspace checkpoint from before the restart was automatically restored onto disk:"
    )
    for (const r of opts.checkpoint.repos) {
      const details: Array<string> = []
      if (r.branch) details.push(`branch ${r.branch}`)
      if (r.patch.length > 0) details.push("uncommitted git diff restored")
      if (r.untrackedFiles.length > 0) {
        details.push(
          `${r.untrackedFiles.length} untracked file(s) restored: ${r.untrackedFiles
            .map((f) => f.path)
            .slice(0, 8)
            .join(", ")}`
        )
      }
      if (r.truncated) details.push("checkpoint truncated at size cap — verify with git status")
      lines.push(`- ${r.dir}: ${details.join("; ")}`)
    }
    lines.push(
      "Run `git status` / `git diff --stat` first to verify the restored files, then continue directly without redoing already-restored edits."
    )
  } else {
    lines.push(
      "No uncommitted workspace patch checkpoint was saved before the restart. Run `git status` and inspect the files you need to change before continuing so you do not assume unpersisted edits are on disk."
    )
  }

  if (
    opts.summary.editedFiles.length > 0 ||
    opts.summary.completedCommands.length > 0 ||
    opts.summary.interruptedCommand !== null
  ) {
    lines.push("")
    lines.push("## Prior Progress Before Restart")
    if (opts.summary.editedFiles.length > 0) {
      lines.push(`- Files previously edited: ${opts.summary.editedFiles.join(", ")}`)
    }
    if (opts.summary.completedCommands.length > 0) {
      lines.push(
        `- Recent completed commands: ${opts.summary.completedCommands
          .map((c) => `\`${c.slice(0, 120)}\``)
          .join("; ")}`
      )
    }
    if (opts.summary.interruptedCommand !== null) {
      lines.push(
        `- Command that was interrupted mid-execution: \`${opts.summary.interruptedCommand.slice(0, 240)}\``
      )
    }
  }

  const sideEffectLines = formatSideEffectLedgerSection(
    opts.summary.sideEffects ?? emptySideEffectLedger()
  )
  if (sideEffectLines.length > 0) {
    lines.push("")
    lines.push(...sideEffectLines)
  }

  if (opts.summary.lastThoughtSnippet.length > 0) {
    lines.push("")
    lines.push("## Last Reasoning Note Before Restart")
    lines.push(opts.summary.lastThoughtSnippet)
  }

  lines.push("")
  lines.push(
    "Pick up directly from where work stopped, verify your changes, and finish with your complete concluding response to the user."
  )
  return lines.join("\n")
}
