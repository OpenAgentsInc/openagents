/**
 * Layer 7 — Queued non-blocking permission approval modal controller, rich tool
 * preview formatter (command/sandbox-override & inline diff), scoped pattern-rule
 * helper, and composer typing guard for Psionic Code's TUI.
 */
import * as path from "node:path"
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  extractDangerouslyDisableSandbox,
  parsePermissionRuleSpec,
  type PermissionRule,
  type ToolApprovalDecision,
  type ToolApprovalRequest
} from "../chat/permissions.ts"
import { buildInlineDiffFromToolArgs } from "./diff.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const DEFAULT_TYPING_GUARD_WINDOW_MS = 450
export const TYPING_GUARD_HINT_TEXT = "[typing guard active — press 1-4 or Enter]"

export type ApprovalChoiceAction =
  | "allow-once"
  | "allow-session"
  | "allow-pattern"
  | "deny"

export type ApprovalPreviewLineKind =
  | "header"
  | "meta"
  | "warning"
  | "command"
  | "diff-file"
  | "diff-hunk"
  | "diff-add"
  | "diff-del"
  | "diff-context"
  | "detail"

export interface ApprovalPreviewLine {
  readonly kind: ApprovalPreviewLineKind
  readonly text: string
}

export interface ApprovalChoiceOption {
  readonly index: 1 | 2 | 3 | 4
  readonly keyHint: string
  readonly action: ApprovalChoiceAction
  readonly label: string
  readonly patternSpec?: string | undefined
  readonly disabled?: boolean | undefined
}

export interface ApprovalPreview {
  readonly title: string
  readonly toolName: string
  readonly queueBadge: string | undefined
  readonly reason: string | undefined
  readonly sandboxBypassWarning: string | undefined
  readonly suggestedPatternSpec: string | undefined
  readonly lines: ReadonlyArray<ApprovalPreviewLine>
  readonly choices: ReadonlyArray<ApprovalChoiceOption>
  readonly plainText: string
}

export interface FormatApprovalPreviewOptions {
  readonly position?: number | undefined
  readonly total?: number | undefined
  readonly maxPreviewLines?: number | undefined
  readonly maxCommandChars?: number | undefined
}

export interface QueuedApprovalEntry {
  readonly id: string
  readonly request: ToolApprovalRequest
  readonly enqueuedAt: number
  readonly resolve: (decision: ToolApprovalDecision) => void
}

export interface ApprovalDecisionResolution {
  readonly entryId: string
  readonly request: ToolApprovalRequest
  readonly action: ApprovalChoiceAction
  readonly decision: ToolApprovalDecision
  readonly patternSpec?: string | undefined
  readonly patternRule?: PermissionRule | undefined
  readonly feedback?: string | undefined
}

export interface ApprovalKeyInput {
  readonly name?: string | undefined
  readonly sequence?: string | undefined
  readonly ctrl?: boolean | undefined
  readonly meta?: boolean | undefined
  readonly shift?: boolean | undefined
}

export interface ApprovalKeyResult {
  readonly handled: boolean
  readonly blockedByTypingGuard: boolean
  readonly notice?: string | undefined
  readonly resolved?: ApprovalDecisionResolution | undefined
}

export interface ApprovalQueueControllerOptions {
  readonly typingGuardWindowMs?: number | undefined
  readonly now?: (() => number) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onAllowPatternRule?:
    | ((rule: PermissionRule, spec: string, request: ToolApprovalRequest) => void)
    | undefined
  readonly onDecision?: ((resolution: ApprovalDecisionResolution) => void) | undefined
}

const RawToolArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    command: Schema.optionalKey(Schema.String),
    workdir: Schema.optionalKey(Schema.String),
    description: Schema.optionalKey(Schema.String),
    filePath: Schema.optionalKey(Schema.String),
    path: Schema.optionalKey(Schema.String),
    file_path: Schema.optionalKey(Schema.String),
    oldString: Schema.optionalKey(Schema.String),
    newString: Schema.optionalKey(Schema.String),
    old_string: Schema.optionalKey(Schema.String),
    new_string: Schema.optionalKey(Schema.String),
    content: Schema.optionalKey(Schema.String),
    url: Schema.optionalKey(Schema.String),
    dangerouslyDisableSandbox: Schema.optionalKey(Schema.Boolean)
  })
)

type ParsedToolArgs = typeof RawToolArgsSchema.Type

function parseToolArgs(rawArgs: string): ParsedToolArgs | undefined {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) return undefined
  const decoded = Schema.decodeOption(RawToolArgsSchema)(trimmed)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function normalizePosixPath(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/^\.\//, "").trim()
}

/**
 * Derive a sensible scoped session allow pattern rule for `request`, e.g.:
 * - `bash` running `git status --short` -> `bash:git *`
 * - `edit` targeting `src/app.ts` -> `edit:src/*`
 * - `write` targeting `docs/guide.md` -> `write:docs/*`
 * - `webfetch` targeting `https://example.com/a/b` -> `webfetch:https://example.com/*`
 *
 * Returns `undefined` when `dangerouslyDisableSandbox` is requested so sandbox
 * overrides are never suggested as reusable allow rules.
 */
export function suggestPatternRuleSpec(request: ToolApprovalRequest): string | undefined {
  if (extractDangerouslyDisableSandbox(request.toolName, request.rawArgs)) {
    return undefined
  }
  const args = parseToolArgs(request.rawArgs)

  if (request.toolName === "bash") {
    const command = (args?.command ?? request.summary ?? "").trim()
    if (command.length === 0) return undefined
    const tokens = command.split(/\s+/)
    // Skip leading simple VAR=value env prefixes to find the actual executable token
    let cmdToken = ""
    let cmdIndex = 0
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i] ?? ""
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) continue
      cmdToken = tok
      cmdIndex = i
      break
    }
    if (cmdToken.length === 0 || !/^[a-zA-Z0-9._/-]+$/.test(cmdToken)) {
      return undefined
    }
    const hasArgs = cmdIndex < tokens.length - 1
    return hasArgs ? `bash:${cmdToken} *` : `bash:${cmdToken}*`
  }

  if (request.toolName === "edit" || request.toolName === "write" || request.toolName === "patch") {
    const rawFile = args?.filePath ?? args?.path ?? args?.file_path ?? request.summary ?? ""
    const normalized = normalizePosixPath(rawFile)
    if (normalized.length === 0) return undefined
    const dir = path.posix.dirname(normalized)
    if (dir === "." || dir === "/" || dir.length === 0) {
      return `${request.toolName}:${normalized}`
    }
    return `${request.toolName}:${dir}/*`
  }

  if (args?.url) {
    try {
      const parsed = new URL(args.url)
      return `${request.toolName}:${parsed.origin}/*`
    } catch {
      // fall through
    }
  }

  if (request.summary.trim().length > 0) {
    const compact = request.summary.trim().split(/\s+/, 1)[0] ?? ""
    if (compact.length > 0) {
      return `${request.toolName}:${compact}*`
    }
  }
  return `${request.toolName}:*`
}

export function buildSessionPatternRule(spec: string): PermissionRule | undefined {
  return parsePermissionRuleSpec(spec, "allow", "session")
}

function buildFallbackEditDiffLines(
  args: ParsedToolArgs,
  maxLines: number
): ReadonlyArray<ApprovalPreviewLine> {
  const oldStr = args.oldString ?? args.old_string
  const newStr = args.newString ?? args.new_string
  if (oldStr === undefined && newStr === undefined) return []

  const lines: Array<ApprovalPreviewLine> = []
  const oldLines = (oldStr ?? "").split("\n")
  const newLines = (newStr ?? "").split("\n")
  for (const l of oldLines) {
    if (lines.length >= maxLines) break
    lines.push({ kind: "diff-del", text: `- ${l}` })
  }
  for (const l of newLines) {
    if (lines.length >= maxLines) break
    lines.push({ kind: "diff-add", text: `+ ${l}` })
  }
  const total = oldLines.length + newLines.length
  if (total > maxLines) {
    lines.push({ kind: "diff-context", text: `… (+${total - maxLines} more diff lines)` })
  }
  return lines
}

function truncateCommandPreview(
  command: string,
  maxLines: number,
  maxChars: number
): ReadonlyArray<string> {
  const bounded =
    command.length > maxChars ? `${command.slice(0, maxChars - 1)}… (truncated)` : command
  const split = bounded.split("\n")
  if (split.length <= maxLines) return split
  return [
    ...split.slice(0, maxLines),
    `… (+${split.length - maxLines} more command lines)`
  ]
}

/**
 * Format a structured preview for a pending `ToolApprovalRequest`:
 * - Tool name, safety classifier verdict / reason, and queue count badge (`1 of N`)
 * - Full bounded command preview + sandbox override warning for `bash`
 * - Inline unified `- old` / `+ new` diff preview for `edit` and `write`
 * - Structured choices (Allow once, Allow for session, Allow pattern rule, Deny)
 */
export function formatApprovalPreview(
  request: ToolApprovalRequest,
  options?: FormatApprovalPreviewOptions
): ApprovalPreview {
  const position = options?.position ?? 1
  const total = options?.total ?? 1
  const maxPreviewLines = Math.max(4, options?.maxPreviewLines ?? 10)
  const maxCommandChars = Math.max(80, options?.maxCommandChars ?? 480)
  const queueBadge = total >= 1 ? `${position} of ${total}` : undefined
  const workerLabel =
    request.workerName && request.workerId && request.workerName !== request.workerId
      ? `${request.workerName} (${request.workerId})`
      : (request.workerName ?? request.workerId)
  const workerSuffix = workerLabel ? ` [worker: ${workerLabel}]` : ""
  const title = queueBadge
    ? `Permission required · ${request.toolName}${workerSuffix} (${queueBadge})`
    : `Permission required · ${request.toolName}${workerSuffix}`

  const args = parseToolArgs(request.rawArgs)
  const sandboxBypass = extractDangerouslyDisableSandbox(request.toolName, request.rawArgs)
  const sandboxBypassWarning = sandboxBypass
    ? "SANDBOX OVERRIDE: dangerouslyDisableSandbox=true — command will run unsandboxed on host"
    : undefined
  const reason = request.reason?.trim() ? request.reason.trim() : undefined
  const suggestedPatternSpec = suggestPatternRuleSpec(request)

  const lines: Array<ApprovalPreviewLine> = [{ kind: "header", text: title }]
  if (workerLabel) {
    lines.push({ kind: "meta", text: `Worker: ${workerLabel}` })
  }
  if (reason) {
    lines.push({ kind: "meta", text: `Reason: ${reason}` })
  }
  if (sandboxBypassWarning) {
    lines.push({ kind: "warning", text: `⚠ ${sandboxBypassWarning}` })
  }

  if (request.toolName === "bash") {
    const command = (args?.command ?? request.summary ?? "").trim()
    if (args?.workdir) {
      lines.push({ kind: "meta", text: `cwd: ${args.workdir}` })
    }
    if (command.length > 0) {
      const cmdLines = truncateCommandPreview(command, Math.min(6, maxPreviewLines), maxCommandChars)
      for (let i = 0; i < cmdLines.length; i += 1) {
        const prefix = i === 0 ? "$ " : "  "
        lines.push({ kind: "command", text: `${prefix}${cmdLines[i]}` })
      }
    } else if (request.summary.trim().length > 0) {
      lines.push({ kind: "command", text: `$ ${request.summary.trim()}` })
    }
  } else if (request.toolName === "edit" || request.toolName === "write") {
    const filePath = args?.filePath ?? args?.path ?? args?.file_path ?? request.summary
    if (filePath && filePath.trim().length > 0) {
      lines.push({ kind: "diff-file", text: `File: ${filePath.trim()}` })
    }
    const diffLines = buildInlineDiffFromToolArgs(
      request.toolName,
      request.rawArgs,
      maxPreviewLines
    )
    if (diffLines.length > 0) {
      for (const dl of diffLines) {
        const kind: ApprovalPreviewLineKind =
          dl.kind === "add"
            ? "diff-add"
            : dl.kind === "del"
              ? "diff-del"
              : dl.kind === "hunk"
                ? "diff-hunk"
                : dl.kind === "file"
                  ? "diff-file"
                  : "diff-context"
        lines.push({ kind, text: dl.text })
      }
    } else if (args && request.toolName === "edit") {
      lines.push(...buildFallbackEditDiffLines(args, maxPreviewLines))
    } else if (request.summary.trim().length > 0) {
      lines.push({ kind: "detail", text: request.summary.trim() })
    }
  } else {
    if (request.summary.trim().length > 0) {
      lines.push({ kind: "detail", text: request.summary.trim() })
    }
    const rawTrimmed = request.rawArgs.trim()
    if (rawTrimmed.length > 0 && rawTrimmed !== "{}") {
      const compactArgs =
        rawTrimmed.length > 220 ? `${rawTrimmed.slice(0, 219)}…` : rawTrimmed
      lines.push({ kind: "meta", text: compactArgs })
    }
  }

  const choices: ReadonlyArray<ApprovalChoiceOption> = [
    {
      index: 1,
      keyHint: "1 / Enter",
      action: "allow-once",
      label: "Allow once"
    },
    {
      index: 2,
      keyHint: "2",
      action: "allow-session",
      label: `Allow for session (${request.toolName})`,
      disabled: sandboxBypass
    },
    {
      index: 3,
      keyHint: "3",
      action: "allow-pattern",
      label: suggestedPatternSpec
        ? `Allow pattern rule (${suggestedPatternSpec})`
        : "Allow pattern rule (unavailable)",
      patternSpec: suggestedPatternSpec,
      disabled: sandboxBypass || suggestedPatternSpec === undefined
    },
    {
      index: 4,
      keyHint: "4 / Esc",
      action: "deny",
      label: "Deny (f to add feedback)"
    }
  ]

  const plainText = [
    ...lines.map((l) => l.text),
    ...choices.map((c) => `  [${c.index}] ${c.label}`)
  ].join("\n")

  return {
    title,
    toolName: request.toolName,
    queueBadge,
    reason,
    sandboxBypassWarning,
    suggestedPatternSpec,
    lines,
    choices,
    plainText
  }
}

/**
 * FIFO approval queue controller with composer typing guard.
 *
 * Multiple concurrent tool approval requests queue cleanly in arrival order without
 * dropping or clobbering resolvers, and cancelling/exiting denies all remaining
 * queued items safely.
 */
export class ApprovalQueueController {
  private readonly queue: Array<QueuedApprovalEntry> = []
  private readonly typingGuardWindowMs: number
  private readonly now: () => number
  private readonly onChange?: (() => void) | undefined
  private readonly onAllowPatternRule?:
    | ((rule: PermissionRule, spec: string, request: ToolApprovalRequest) => void)
    | undefined
  private readonly onDecision?: ((resolution: ApprovalDecisionResolution) => void) | undefined

  private nextSeq = 0
  private lastComposerKeystrokeMs = 0
  private composerHasUnsentText = false
  private selectedChoiceIndex = 0
  private feedbackMode = false
  private feedbackBuffer = ""
  private lastNotice: string | undefined
  private lastResolution: ApprovalDecisionResolution | undefined

  constructor(options?: ApprovalQueueControllerOptions) {
    this.typingGuardWindowMs = Math.max(
      0,
      options?.typingGuardWindowMs ?? DEFAULT_TYPING_GUARD_WINDOW_MS
    )
    this.now = options?.now ?? Date.now
    this.onChange = options?.onChange
    this.onAllowPatternRule = options?.onAllowPatternRule
    this.onDecision = options?.onDecision
  }

  get size(): number {
    return this.queue.length
  }

  hasPending(): boolean {
    return this.queue.length > 0
  }

  getCurrent(): QueuedApprovalEntry | undefined {
    return this.queue[0]
  }

  listPending(): ReadonlyArray<Omit<QueuedApprovalEntry, "resolve">> {
    return this.queue.map(({ id, request, enqueuedAt }) => ({ id, request, enqueuedAt }))
  }

  getSelectedChoiceIndex(): number {
    return this.selectedChoiceIndex
  }

  isFeedbackMode(): boolean {
    return this.feedbackMode
  }

  getFeedbackBuffer(): string {
    return this.feedbackBuffer
  }

  getLastNotice(): string | undefined {
    return this.lastNotice
  }

  getLastResolution(): ApprovalDecisionResolution | undefined {
    return this.lastResolution
  }

  getLastComposerKeystrokeMs(): number {
    return this.lastComposerKeystrokeMs
  }

  recordComposerKeystroke(nowMs?: number): void {
    this.lastComposerKeystrokeMs = nowMs ?? this.now()
  }

  setComposerText(text: string): void {
    this.composerHasUnsentText = text.trim().length > 0
  }

  getTypingGuardRemainingMs(nowMs?: number): number {
    if (this.lastComposerKeystrokeMs <= 0 || this.typingGuardWindowMs <= 0) return 0
    const elapsed = (nowMs ?? this.now()) - this.lastComposerKeystrokeMs
    if (elapsed < 0) return this.typingGuardWindowMs
    return Math.max(0, this.typingGuardWindowMs - elapsed)
  }

  /**
   * Returns `true` when single-letter `y`/`a`/`n` shortcuts must be blocked to
   * prevent accidental approval while the user was actively typing in the composer.
   */
  isTypingGuardActive(nowMs?: number, composerText?: string): boolean {
    const hasUnsent =
      composerText !== undefined ? composerText.trim().length > 0 : this.composerHasUnsentText
    if (hasUnsent) return true
    return this.getTypingGuardRemainingMs(nowMs) > 0
  }

  /**
   * Enqueue a tool approval request in FIFO order and return a Promise that resolves
   * with the user's decision for THIS specific request.
   */
  enqueue(request: ToolApprovalRequest, nowMs?: number): Promise<ToolApprovalDecision> {
    return new Promise<ToolApprovalDecision>((resolve) => {
      this.nextSeq += 1
      const entry: QueuedApprovalEntry = {
        id: `appr_${this.nextSeq}`,
        request,
        enqueuedAt: nowMs ?? this.now(),
        resolve
      }
      const wasEmpty = this.queue.length === 0
      this.queue.push(entry)
      if (wasEmpty) {
        this.selectedChoiceIndex = 0
        this.feedbackMode = false
        this.feedbackBuffer = ""
        this.lastNotice = undefined
      }
      this.onChange?.()
    })
  }

  getCurrentPreview(options?: Omit<FormatApprovalPreviewOptions, "position" | "total">): ApprovalPreview | undefined {
    const current = this.queue[0]
    if (!current) return undefined
    return formatApprovalPreview(current.request, {
      ...options,
      position: 1,
      total: this.queue.length
    })
  }

  /**
   * Resolve the head-of-queue approval entry with the given structured action.
   */
  decideCurrent(
    action: ApprovalChoiceAction,
    options?: { readonly feedback?: string | undefined; readonly patternSpec?: string | undefined }
  ): ApprovalDecisionResolution | undefined {
    const current = this.queue[0]
    if (!current) return undefined

    const sandboxBypass = extractDangerouslyDisableSandbox(
      current.request.toolName,
      current.request.rawArgs
    )

    let effectiveAction: ApprovalChoiceAction = action
    let decision: ToolApprovalDecision = "deny"
    let patternSpec: string | undefined
    let patternRule: PermissionRule | undefined

    if (action === "allow-once") {
      decision = "allow"
    } else if (action === "allow-session") {
      if (sandboxBypass) {
        // Never silently grant session-wide approval for sandbox override
        effectiveAction = "allow-once"
        decision = "allow"
      } else {
        decision = "allow-session"
      }
    } else if (action === "allow-pattern") {
      const candidateSpec = options?.patternSpec ?? suggestPatternRuleSpec(current.request)
      const parsed = candidateSpec && !sandboxBypass ? buildSessionPatternRule(candidateSpec) : undefined
      if (parsed && candidateSpec) {
        patternSpec = candidateSpec
        patternRule = parsed
        this.onAllowPatternRule?.(parsed, candidateSpec, current.request)
        decision = "allow"
      } else {
        // Fallback safely to one-time allow if no pattern can be derived
        effectiveAction = "allow-once"
        decision = "allow"
      }
    } else {
      decision = "deny"
    }

    const trimmedFeedback = options?.feedback?.trim()
    const feedback = trimmedFeedback && trimmedFeedback.length > 0 ? trimmedFeedback : undefined

    // Pop head entry BEFORE resolving so re-entrant listeners observe updated queue
    this.queue.shift()
    this.selectedChoiceIndex = 0
    this.feedbackMode = false
    this.feedbackBuffer = ""
    this.lastNotice = undefined

    const resolution: ApprovalDecisionResolution = {
      entryId: current.id,
      request: current.request,
      action: effectiveAction,
      decision,
      ...(patternSpec !== undefined ? { patternSpec } : {}),
      ...(patternRule !== undefined ? { patternRule } : {}),
      ...(feedback !== undefined ? { feedback } : {})
    }
    this.lastResolution = resolution

    current.resolve(decision)
    this.onDecision?.(resolution)
    this.onChange?.()
    return resolution
  }

  /**
   * Deny and resolve every remaining queued approval entry cleanly (e.g. on
   * session exit, Ctrl+C abort, or teardown).
   */
  denyAllPending(feedback?: string): number {
    if (this.queue.length === 0) return 0
    const pending = this.queue.splice(0, this.queue.length)
    this.selectedChoiceIndex = 0
    this.feedbackMode = false
    this.feedbackBuffer = ""
    this.lastNotice = undefined

    for (const entry of pending) {
      const resolution: ApprovalDecisionResolution = {
        entryId: entry.id,
        request: entry.request,
        action: "deny",
        decision: "deny",
        ...(feedback ? { feedback } : {})
      }
      this.lastResolution = resolution
      entry.resolve("deny")
      this.onDecision?.(resolution)
    }
    this.onChange?.()
    return pending.length
  }

  /**
   * Handle a TUI keypress while an approval request is active.
   *
   * - Always allows `1`-`4`, `Enter`, `Esc`, and `Up`/`Down` navigation.
   * - Blocks single-letter `y`/`a`/`n`/`f` shortcuts while the typing guard is active,
   *   returning `{ handled: true, blockedByTypingGuard: true }`.
   * - Leaves `Ctrl+C` unhandled (`handled: false`) so the outer shell can abort/exit.
   */
  handleKey(
    key: ApprovalKeyInput,
    options?: { readonly nowMs?: number | undefined; readonly composerText?: string | undefined }
  ): ApprovalKeyResult {
    const current = this.queue[0]
    if (!current) {
      return { handled: false, blockedByTypingGuard: false }
    }

    // Never trap Ctrl+C inside the approval modal
    if (key.ctrl && key.name === "c") {
      return { handled: false, blockedByTypingGuard: false }
    }

    const preview = this.getCurrentPreview()
    const choices = preview?.choices ?? []

    // Optional deny-feedback input sub-mode
    if (this.feedbackMode) {
      if (key.name === "escape") {
        this.feedbackMode = false
        this.feedbackBuffer = ""
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (key.name === "return" || key.name === "kpenter") {
        const fb = this.feedbackBuffer.trim()
        const resolved = this.decideCurrent("deny", fb.length > 0 ? { feedback: fb } : undefined)
        return { handled: true, blockedByTypingGuard: false, resolved }
      }
      if (key.name === "backspace") {
        this.feedbackBuffer = this.feedbackBuffer.slice(0, -1)
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (!key.ctrl && !key.meta && key.sequence && key.sequence.length === 1 && key.sequence >= " ") {
        this.feedbackBuffer += key.sequence
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      return { handled: true, blockedByTypingGuard: false }
    }

    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    // Choice navigation (`Up` / `Down`)
    if (name === "up" && !key.ctrl && !key.meta) {
      this.selectedChoiceIndex = (this.selectedChoiceIndex - 1 + 4) % 4
      this.onChange?.()
      return { handled: true, blockedByTypingGuard: false }
    }
    if (name === "down" && !key.ctrl && !key.meta) {
      this.selectedChoiceIndex = (this.selectedChoiceIndex + 1) % 4
      this.onChange?.()
      return { handled: true, blockedByTypingGuard: false }
    }

    // Explicit number keys `1`-`4` (always allowed even while typing guard is active)
    const digit = !key.ctrl && !key.meta ? (seq || name) : ""
    if (digit === "1") {
      const resolved = this.decideCurrent("allow-once")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }
    if (digit === "2") {
      const opt = choices[1]
      if (opt?.disabled) {
        this.lastNotice = "Session-wide allow is disabled for sandbox override requests."
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
      }
      const resolved = this.decideCurrent("allow-session")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }
    if (digit === "3") {
      const opt = choices[2]
      if (opt?.disabled) {
        this.lastNotice = "Pattern rule is unavailable for this request."
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
      }
      const resolved = this.decideCurrent("allow-pattern")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }
    if (digit === "4") {
      const resolved = this.decideCurrent("deny")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }

    // Explicit `Enter` confirms highlighted choice (defaults to 1 = Allow once)
    if (name === "return" || name === "kpenter") {
      const opt = choices[this.selectedChoiceIndex] ?? choices[0]
      if (opt?.disabled) {
        this.lastNotice = "Selected option is unavailable for this request."
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
      }
      const resolved = this.decideCurrent(opt ? opt.action : "allow-once")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }

    // Explicit `Esc` denies immediately
    if (name === "escape") {
      const resolved = this.decideCurrent("deny")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }

    // Single-letter shortcuts (`y`, `a`, `n`, `f`) are protected by the composer typing guard
    const lowerChar = !key.ctrl && !key.meta ? (name.length === 1 ? name : seq).toLowerCase() : ""
    if (lowerChar === "y" || lowerChar === "a" || lowerChar === "n" || lowerChar === "f") {
      if (this.isTypingGuardActive(options?.nowMs, options?.composerText)) {
        this.lastNotice = TYPING_GUARD_HINT_TEXT
        this.onChange?.()
        return {
          handled: true,
          blockedByTypingGuard: true,
          notice: TYPING_GUARD_HINT_TEXT
        }
      }
      if (lowerChar === "y") {
        const resolved = this.decideCurrent("allow-once")
        return { handled: true, blockedByTypingGuard: false, resolved }
      }
      if (lowerChar === "a") {
        const opt = choices[1]
        if (opt?.disabled) {
          this.lastNotice = "Session-wide allow is disabled for sandbox override requests."
          this.onChange?.()
          return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
        }
        const resolved = this.decideCurrent("allow-session")
        return { handled: true, blockedByTypingGuard: false, resolved }
      }
      if (lowerChar === "n") {
        const resolved = this.decideCurrent("deny")
        return { handled: true, blockedByTypingGuard: false, resolved }
      }
      if (lowerChar === "f") {
        this.feedbackMode = true
        this.feedbackBuffer = ""
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
    }

    // Swallow other keys while modal is active so stray typing doesn't leak into composer
    return { handled: true, blockedByTypingGuard: false }
  }
}

/**
 * Render the multi-line bordered `<PermissionApprovalPanel>` modal above the composer
 * when an approval request is pending, or collapse it cleanly when the queue is empty.
 */
export function renderApprovalPanel(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  controller: ApprovalQueueController,
  options?: { readonly composerText?: string | undefined; readonly nowMs?: number | undefined }
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  const preview = controller.getCurrentPreview()
  if (!preview) {
    container.border = false
    container.paddingLeft = 0
    container.paddingRight = 0
    return
  }

  const guardActive = controller.isTypingGuardActive(options?.nowMs, options?.composerText)
  const selectedIdx = controller.getSelectedChoiceIndex()

  container.border = true
  container.borderStyle = "single"
  container.borderColor = preview.sandboxBypassWarning
    ? theme.feedback.error
    : theme.feedback.warning
  container.paddingLeft = 1
  container.paddingRight = 1

  for (const line of preview.lines) {
    if (line.kind === "header") {
      container.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(preview.sandboxBypassWarning ? theme.feedback.error : theme.feedback.warning)(line.text))}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    } else if (line.kind === "warning") {
      container.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.feedback.error)(line.text))}`,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (line.kind === "command") {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.text.primary,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (line.kind === "diff-file") {
      container.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.text.primary)(line.text))}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    } else if (line.kind === "diff-add") {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.feedback.success,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (line.kind === "diff-del") {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.feedback.error,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (line.kind === "diff-hunk") {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.syntax.type,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.text.secondary,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
  }

  for (let i = 0; i < preview.choices.length; i += 1) {
    const choice = preview.choices[i]!
    const isSelected = i === selectedIdx
    const prefix = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const keyPart = `[${choice.keyHint}] `
    const labelColor = choice.disabled
      ? theme.text.subtle
      : isSelected
        ? theme.text.primary
        : theme.text.secondary
    const prefixColor = isSelected ? theme.text.accent : theme.text.muted

    container.add(
      new TextRenderable(renderer, {
        content: isSelected
          ? t`${fg(prefixColor)(prefix)}${bold(fg(theme.text.accent)(keyPart))}${bold(fg(labelColor)(choice.label))}`
          : t`${fg(prefixColor)(prefix)}${fg(theme.text.muted)(keyPart)}${fg(labelColor)(choice.label)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  if (controller.isFeedbackMode()) {
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)("Deny feedback: "))}${fg(theme.text.primary)(`${controller.getFeedbackBuffer()}▌`)} ${fg(theme.text.muted)("(Enter to deny · Esc cancel)")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  } else {
    const hintText = guardActive
      ? TYPING_GUARD_HINT_TEXT
      : controller.getLastNotice() ?? "1-4 / Enter confirm · Esc deny · y/a/n · ↑↓ select"
    const hintColor = guardActive ? theme.feedback.warning : theme.text.muted
    container.add(
      new TextRenderable(renderer, {
        content: hintText,
        fg: hintColor,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }
}
