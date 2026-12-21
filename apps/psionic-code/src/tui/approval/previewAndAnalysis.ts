/**
 * Approval panel types, destructive shell AST risk detector, rule suggestion, and preview formatter.
 */
import * as path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  isFileEditToolName,
  parsePermissionRuleSpec,
  type AgentPermissionMode,
  type PermissionRule,
  type PermissionUpdate,
  type PermissionUpdateScope,
  type StructuredToolApprovalDecision,
  type ToolApprovalDecision,
  type ToolApprovalRequest
} from "../../chat/permissions.ts"
import {
  detectDestructiveGitOperationsFromAst,
  evaluateShellCommandRules,
  parseShellCommandAst,
  type CompoundShellPermissionEvaluation,
  type ParsedShellAst,
  type ParsedShellCommand,
  type ShellRedirect
} from "../../contracts/permission.ts"
import {
  buildInlineDiffFromToolArgs,
  buildStructuredInlineDiffFromToolArgs,
  type StructuredInlineDiff
} from "../diff.ts"

export const DEFAULT_TYPING_GUARD_WINDOW_MS = 0
export const TYPING_GUARD_HINT_TEXT = "[composer focused — Tab/Alt+A to review approval · Esc deny]"

export type ApprovalChoiceAction =
  | "allow-once"
  | "allow-session"
  | "allow-pattern"
  | "deny"

export type ApprovalToolDialogKind =
  | "bash"
  | "edit"
  | "write"
  | "webfetch"
  | "filesystem"
  | "skill"
  | "mcp"
  | "fallback"

export type ApprovalPreviewLineKind =
  | "header"
  | "meta"
  | "warning"
  | "command"
  | "subcommand"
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

export interface DestructiveCommandWarning {
  readonly severity: "high" | "medium"
  readonly category: string
  readonly message: string
  readonly subcommand?: string | undefined
}

export interface ApprovalSubcommandSummary {
  readonly raw: string
  readonly command: string
  readonly origin: ParsedShellCommand["origin"]
  readonly precededBy?: ParsedShellCommand["precededBy"] | undefined
  readonly redirects: ReadonlyArray<ShellRedirect>
  readonly hasUnsafeWriteRedirect: boolean
}

export interface BashApprovalAnalysis {
  readonly rawCommand: string
  readonly ast: ParsedShellAst
  readonly subcommands: ReadonlyArray<ApprovalSubcommandSummary>
  readonly destructiveWarnings: ReadonlyArray<DestructiveCommandWarning>
  readonly suggestedSubcommandRules: ReadonlyArray<string>
}

export interface ApprovalPreview {
  readonly title: string
  readonly toolName: string
  readonly dialogKind: ApprovalToolDialogKind
  readonly queueBadge: string | undefined
  readonly reason: string | undefined
  readonly suggestedPatternSpec: string | undefined
  readonly supportsAutoAcceptEdits: boolean
  readonly bashAnalysis?: BashApprovalAnalysis | undefined
  readonly destructiveWarnings: ReadonlyArray<DestructiveCommandWarning>
  readonly structuredDiff?: StructuredInlineDiff | undefined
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
  readonly resolveStructured?: ((decision: StructuredToolApprovalDecision) => void) | undefined
}

export interface ApprovalDecisionResolution {
  readonly entryId: string
  readonly request: ToolApprovalRequest
  readonly action: ApprovalChoiceAction
  readonly decision: ToolApprovalDecision
  readonly structuredDecision: StructuredToolApprovalDecision
  readonly patternSpec?: string | undefined
  readonly patternRule?: PermissionRule | undefined
  readonly ruleScope?: PermissionUpdateScope | undefined
  readonly permissionUpdates?: ReadonlyArray<PermissionUpdate> | undefined
  readonly switchToMode?: AgentPermissionMode | undefined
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

export interface ApprovalKeyOptions {
  readonly nowMs?: number | undefined
  readonly composerText?: string | undefined
  readonly composerFocused?: boolean | undefined
  readonly passthroughComposerOnTypingGuard?: boolean | undefined
}

export interface ApprovalQueueControllerOptions {
  /** Deprecated wall-clock guard (ignored: focus routing is deterministic with zero wall-clock timers). */
  readonly typingGuardWindowMs?: number | undefined
  /** Live focus predicate for the composer editor (`() => renderer.currentFocusedEditor === input`). */
  readonly isComposerFocused?: (() => boolean) | undefined
  /**
   * When `true` (default), `handleKey` returns `{ handled: false, blockedByTypingGuard: true }`
   * whenever the composer holds focus or has unsent draft text, routing `1`-`4`, `Enter`, and typing
   * keys cleanly to the composer until explicit focus handoff (`Tab` / `Alt+A` / `focusApprovalPanel()`).
   */
  readonly passthroughComposerOnTypingGuard?: boolean | undefined
  /**
   * Whether `decideCurrent("allow-pattern")` writes persistent rules directly to disk when
   * `cwd` is configured (default: `true` for standalone controller usage; pass `false` when
   * `ChatSession` / `onPersistRule` already persists `permissionUpdates`).
   */
  readonly persistRulesInternally?: boolean | undefined
  readonly now?: (() => number) | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly activeRules?: (() => ReadonlyArray<PermissionRule>) | ReadonlyArray<PermissionRule> | undefined
  readonly explainRequest?:
    | ((request: ToolApprovalRequest, preview: ApprovalPreview) => ReadonlyArray<string>)
    | undefined
  readonly onChange?: (() => void) | undefined
  readonly onAllowPatternRule?:
    | ((rule: PermissionRule, spec: string, request: ToolApprovalRequest) => void)
    | undefined
  readonly onPersistRule?:
    | ((
        rule: PermissionRule,
        scope: PermissionUpdateScope,
        spec: string,
        request: ToolApprovalRequest
      ) => void)
    | undefined
  readonly onSwitchPermissionMode?:
    | ((mode: AgentPermissionMode, request: ToolApprovalRequest) => void)
    | undefined
  readonly onDecision?: ((resolution: ApprovalDecisionResolution) => void) | undefined
}

export const PERSISTENT_RULE_SCOPES: ReadonlyArray<PermissionUpdateScope> = [
  "session",
  "localSettings",
  "projectSettings",
  "userSettings"
]

export function formatRuleScopeLabel(scope: PermissionUpdateScope): string {
  switch (scope) {
    case "session":
      return "session only"
    case "localSettings":
      return "local (.psionic/settings.local.json)"
    case "projectSettings":
      return "project (.psionic/settings.json)"
    case "userSettings":
      return "user (~/.openagents/psionic-code/settings.json)"
  }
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
    prompt: Schema.optionalKey(Schema.String),
    skill: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    pattern: Schema.optionalKey(Schema.String)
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

export function classifyApprovalToolDialog(toolName: string): ApprovalToolDialogKind {
  const lower = toolName.trim().toLowerCase()
  if (lower === "bash") return "bash"
  if (lower === "edit" || lower === "patch") return "edit"
  if (lower === "write") return "write"
  if (lower === "webfetch") return "webfetch"
  if (lower === "read" || lower === "glob" || lower === "grep" || lower === "list") {
    return "filesystem"
  }
  if (lower === "skill") return "skill"
  if (lower.startsWith("mcp__")) return "mcp"
  return "fallback"
}

const BENIGN_REDIRECT_TARGETS = new Set([
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
  "&1",
  "&2",
  "-"
])

const SENSITIVE_WRITE_PATH_RE = /^(\/etc\/|\/usr\/|\/bin\/|\/sbin\/|\/System\/|~\/\.ssh\/|.*\/\.ssh\/|.*\/\.gitconfig$|.*\/\.zshrc$|.*\/\.bashrc$)/

/**
 * Inspect a shell command and its parsed AST for destructive or high-risk operations
 * (`rm -rf`, `git push --force`, `git reset --hard`, `chmod 777`, `dd of=/dev/...`,
 * pipe-to-shell `curl | sh`, `sudo`, sensitive file redirects, and shell parse errors).
 */
export function detectDestructiveShellWarnings(
  rawCommand: string,
  ast: ParsedShellAst = parseShellCommandAst(rawCommand)
): ReadonlyArray<DestructiveCommandWarning> {
  const warnings: Array<DestructiveCommandWarning> = []
  const seen = new Set<string>()
  const push = (warning: DestructiveCommandWarning): void => {
    const key = `${warning.category}:${warning.message}`
    if (!seen.has(key)) {
      seen.add(key)
      warnings.push(warning)
    }
  }

  if (ast.hasParseError) {
    push({
      severity: "high",
      category: "syntax",
      message: `Shell parse error (fail-closed): ${ast.parseError ?? "malformed syntax"}`
    })
  }

  // Pipe-to-shell detection across full command
  if (/\b(?:curl|wget|fetch)\b[\s\S]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|fish|python3?|node)\b/i.test(rawCommand)) {
    push({
      severity: "high",
      category: "remote-exec",
      message: "Remote script piped directly into a shell or interpreter"
    })
  }

  // Shared destructive-git policy detector (single source of truth with Layer 4 permissions)
  for (const gitMatch of detectDestructiveGitOperationsFromAst(ast)) {
    push({
      severity: gitMatch.severity,
      category: "git-destructive",
      message: gitMatch.message,
      subcommand: gitMatch.subcommand
    })
  }

  for (const sub of ast.commands) {
    const argv = sub.argv
    const exe = (argv[0] ?? "").toLowerCase()
    const baseExe = exe.includes("/") ? (exe.split("/").pop() ?? exe) : exe
    const rest = argv.slice(1)
    const cmdText = sub.command

    if (baseExe === "sudo" || baseExe === "su" || baseExe === "doas") {
      push({
        severity: "high",
        category: "privilege",
        message: `Privilege escalation via '${baseExe}'`,
        subcommand: cmdText
      })
    }

    if (baseExe === "rm") {
      const hasRecursive = rest.some(
        (a) => a === "-r" || a === "-R" || a === "--recursive" || /^-[a-zA-Z]*[rR]/.test(a)
      )
      const hasForce = rest.some(
        (a) => a === "-f" || a === "--force" || /^-[a-zA-Z]*f/.test(a)
      )
      const targetsRoot = rest.some(
        (a) => a === "/" || a === "/*" || a === "~" || a === "$HOME" || a === "${HOME}"
      )
      if (targetsRoot) {
        push({
          severity: "high",
          category: "destructive-delete",
          message: "Destructive deletion targeting root or home directory",
          subcommand: cmdText
        })
      } else if (hasRecursive && hasForce) {
        push({
          severity: "high",
          category: "destructive-delete",
          message: "Recursive forced deletion (`rm -rf`) cannot be undone",
          subcommand: cmdText
        })
      } else if (hasRecursive) {
        push({
          severity: "medium",
          category: "destructive-delete",
          message: "Recursive deletion (`rm -r`)",
          subcommand: cmdText
        })
      }
    }

    if (baseExe === "dd" && rest.some((a) => a.startsWith("of=/dev/"))) {
      push({
        severity: "high",
        category: "disk-overwrite",
        message: "Raw block device write via `dd of=/dev/...`",
        subcommand: cmdText
      })
    }

    if (baseExe.startsWith("mkfs") || baseExe === "fdisk" || baseExe === "diskutil") {
      if (baseExe !== "diskutil" || rest.some((a) => /erase|partition|format/i.test(a))) {
        push({
          severity: "high",
          category: "disk-overwrite",
          message: `Disk formatting / partitioning command ('${baseExe}')`,
          subcommand: cmdText
        })
      }
    }

    if (baseExe === "chmod" && rest.some((a) => a === "777" || a === "0777" || a === "a+rwx")) {
      push({
        severity: "medium",
        category: "permissions",
        message: "World-writable permissions (`chmod 777`)",
        subcommand: cmdText
      })
    }

    if (baseExe === "kill" && rest.includes("-9")) {
      push({
        severity: "medium",
        category: "process",
        message: "Force-killing process with SIGKILL (`kill -9`)",
        subcommand: cmdText
      })
    }

    if (/\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/i.test(cmdText)) {
      push({
        severity: "high",
        category: "database",
        message: "Destructive SQL statement (`DROP` / `TRUNCATE`)",
        subcommand: cmdText
      })
    }

    for (const redir of sub.redirects) {
      if (redir.isWrite && !BENIGN_REDIRECT_TARGETS.has(redir.target)) {
        if (SENSITIVE_WRITE_PATH_RE.test(redir.target)) {
          push({
            severity: "high",
            category: "redirect",
            message: `Shell write redirection targets sensitive path '${redir.target}'`,
            subcommand: cmdText
          })
        }
      }
    }
  }

  return warnings
}

function deriveRuleForSubcommand(sub: ParsedShellCommand): string | undefined {
  const exe = sub.argv[0]?.trim() ?? ""
  if (exe.length === 0 || !/^[a-zA-Z0-9._/-]+$/.test(exe)) return undefined
  // For multi-word CLIs (git, npm, pnpm, cargo, docker, kubectl), suggest 2-token prefix when safe
  const subArg = sub.argv[1]?.trim()
  const isSubcommandCli =
    exe === "git" ||
    exe === "npm" ||
    exe === "pnpm" ||
    exe === "yarn" ||
    exe === "bun" ||
    exe === "cargo" ||
    exe === "docker" ||
    exe === "kubectl"
  if (
    isSubcommandCli &&
    subArg &&
    /^[a-zA-Z0-9._-]+$/.test(subArg) &&
    !subArg.startsWith("-")
  ) {
    return sub.argv.length > 2 ? `bash:${exe} ${subArg} *` : `bash:${exe} ${subArg}*`
  }
  return sub.argv.length > 1 ? `bash:${exe} *` : `bash:${exe}*`
}

export function analyzeBashCommandForApproval(rawCommand: string): BashApprovalAnalysis {
  const ast = parseShellCommandAst(rawCommand)
  const subcommands: Array<ApprovalSubcommandSummary> = ast.commands.map((sub) => ({
    raw: sub.raw,
    command: sub.command,
    origin: sub.origin,
    ...(sub.precededBy !== undefined ? { precededBy: sub.precededBy } : {}),
    redirects: sub.redirects,
    hasUnsafeWriteRedirect: sub.redirects.some(
      (r) => r.isWrite && !BENIGN_REDIRECT_TARGETS.has(r.target)
    )
  }))
  const destructiveWarnings = detectDestructiveShellWarnings(rawCommand, ast)
  const suggestedSubcommandRules: Array<string> = []
  const seenRules = new Set<string>()
  for (const sub of ast.commands) {
    const derived = deriveRuleForSubcommand(sub)
    if (derived && !seenRules.has(derived)) {
      seenRules.add(derived)
      suggestedSubcommandRules.push(derived)
    }
  }
  return {
    rawCommand,
    ast,
    subcommands,
    destructiveWarnings,
    suggestedSubcommandRules
  }
}

/**
 * Derive a sensible scoped session allow pattern rule for `request`, e.g.:
 * - `bash` running `git status --short` -> `bash:git *`
 * - `edit` targeting `src/app.ts` -> `edit:src/*`
 * - `write` targeting `docs/guide.md` -> `write:docs/*`
 * - `webfetch` targeting `https://example.com/a/b` -> `webfetch:https://example.com/*`
 */
export function suggestPatternRuleSpec(request: ToolApprovalRequest): string | undefined {
  const args = parseToolArgs(request.rawArgs)

  if (request.toolName === "bash") {
    const command = (args?.command ?? request.summary ?? "").trim()
    if (command.length === 0) return undefined
    const ast = parseShellCommandAst(command)
    if (ast.hasParseError) return undefined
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
 * Build deterministic risk & impact explainer lines for `Ctrl+E`.
 */
export function buildApprovalExplainerLines(
  request: ToolApprovalRequest,
  preview: ApprovalPreview
): ReadonlyArray<string> {
  const out: Array<string> = []
  out.push(`Tool: ${request.toolName} (${preview.dialogKind})`)
  if (preview.reason) {
    out.push(`Trigger: ${preview.reason}`)
  }

  if (preview.bashAnalysis) {
    const { ast, subcommands, destructiveWarnings } = preview.bashAnalysis
    out.push(
      `Shell structure: ${subcommands.length} subcommand${subcommands.length === 1 ? "" : "s"}` +
        (ast.isCompound ? " (compound)" : " (single)") +
        (ast.hasRedirects ? " · redirects" : "") +
        (ast.hasSubshell ? " · subshell" : "") +
        (ast.hasSubstitution ? " · command substitution" : "") +
        (ast.hasHeredoc ? " · heredoc" : "")
    )
    for (let i = 0; i < Math.min(5, subcommands.length); i += 1) {
      const sub = subcommands[i]!
      const opPart = sub.precededBy ? `[after ${sub.precededBy}] ` : ""
      const originPart = sub.origin !== "top-level" ? ` (${sub.origin})` : ""
      out.push(`  ${i + 1}. ${opPart}${sub.command}${originPart}`)
    }
    if (subcommands.length > 5) {
      out.push(`  … (+${subcommands.length - 5} more subcommands)`)
    }
    if (destructiveWarnings.length > 0) {
      out.push(`Risks detected (${destructiveWarnings.length}):`)
      for (const w of destructiveWarnings) {
        out.push(`  • [${w.severity.toUpperCase()}] ${w.message}`)
      }
    } else {
      out.push("Risk assessment: no known destructive command patterns matched.")
    }
  } else if (preview.structuredDiff) {
    out.push(
      `File mutation: ${preview.structuredDiff.filePath} (${preview.structuredDiff.summary})`
    )
    out.push(
      "Tip: press Shift+Tab to switch to acceptEdits mode and auto-approve subsequent file edits."
    )
  } else if (preview.dialogKind === "webfetch") {
    const args = parseToolArgs(request.rawArgs)
    out.push(`Outbound HTTP fetch: ${args?.url ?? request.summary}`)
    out.push("Risk assessment: read-only network request; verify the target host is trusted.")
  } else if (preview.dialogKind === "mcp") {
    out.push(`External MCP tool call: ${request.toolName}`)
    out.push("Risk assessment: side effects depend on the connected MCP server.")
  } else {
    out.push(`Requested summary: ${request.summary || "(none)"}`)
  }

  return out
}

/**
 * Build permission diagnostic debug lines for `Ctrl+D`.
 */
export function buildApprovalDebugLines(
  request: ToolApprovalRequest,
  preview: ApprovalPreview,
  context?: {
    readonly queueSize?: number | undefined
    readonly activeRules?: ReadonlyArray<PermissionRule> | undefined
    readonly typingGuardActive?: boolean | undefined
    readonly ruleScope?: PermissionUpdateScope | undefined
  }
): ReadonlyArray<string> {
  const out: Array<string> = [
    `tool=${request.toolName} dialog=${preview.dialogKind} queue=${context?.queueSize ?? 1} typingGuard=${Boolean(context?.typingGuardActive)}`,
    `suggestedRule=${preview.suggestedPatternSpec ?? "(none)"} scope=${context?.ruleScope ?? "session"}`
  ]
  if (request.workerId || request.workerName) {
    out.push(`workerId=${request.workerId ?? "-"} workerName=${request.workerName ?? "-"}`)
  }
  if (preview.bashAnalysis) {
    const ast = preview.bashAnalysis.ast
    out.push(
      `ast: cmds=${ast.commands.length} compound=${ast.isCompound} subshell=${ast.hasSubshell} subst=${ast.hasSubstitution} redir=${ast.hasRedirects} heredoc=${ast.hasHeredoc} parseErr=${ast.hasParseError}`
    )
    if (context?.activeRules && context.activeRules.length > 0) {
      const evalRes: CompoundShellPermissionEvaluation = evaluateShellCommandRules(
        preview.bashAnalysis.rawCommand,
        context.activeRules,
        request.toolName
      )
      out.push(`ruleEval: overall=${evalRes.overallBehavior} · ${evalRes.summary}`)
    }
  }
  const rawCompact = request.rawArgs.trim()
  if (rawCompact.length > 0) {
    out.push(
      `rawArgs: ${rawCompact.length > 180 ? `${rawCompact.slice(0, 179)}…` : rawCompact}`
    )
  }
  return out
}

/**
 * Format a structured preview for a pending `ToolApprovalRequest`:
 * - Tool name, safety classifier verdict / reason, and queue count badge (`1 of N`)
 * - For `bash`: full bounded command preview, AST subcommand breakdown, and destructive warnings
 * - For `edit` / `write`: Myers syntax-tinted `StructuredInlineDiff` + summary
 * - For `webfetch` / `filesystem` / `skill` / `mcp`: tailored metadata lines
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

  const dialogKind = classifyApprovalToolDialog(request.toolName)
  const args = parseToolArgs(request.rawArgs)
  const reason = request.reason?.trim() ? request.reason.trim() : undefined
  const suggestedPatternSpec = suggestPatternRuleSpec(request)
  const supportsAutoAcceptEdits = isFileEditToolName(request.toolName)

  const lines: Array<ApprovalPreviewLine> = [{ kind: "header", text: title }]
  if (workerLabel) {
    lines.push({ kind: "meta", text: `Worker: ${workerLabel}` })
  }
  if (reason) {
    lines.push({ kind: "meta", text: `Reason: ${reason}` })
  }

  let bashAnalysis: BashApprovalAnalysis | undefined
  let destructiveWarnings: ReadonlyArray<DestructiveCommandWarning> = []
  let structuredDiff: StructuredInlineDiff | undefined

  if (dialogKind === "bash") {
    const command = (args?.command ?? request.summary ?? "").trim()
    if (args?.workdir) {
      lines.push({ kind: "meta", text: `cwd: ${args.workdir}` })
    }
    if (args?.description) {
      lines.push({ kind: "meta", text: `Description: ${args.description}` })
    }
    if (command.length > 0) {
      bashAnalysis = analyzeBashCommandForApproval(command)
      destructiveWarnings = bashAnalysis.destructiveWarnings
      for (const warn of destructiveWarnings) {
        lines.push({
          kind: "warning",
          text: `! [${warn.category}] ${warn.message}`
        })
      }
      const cmdLines = truncateCommandPreview(command, Math.min(6, maxPreviewLines), maxCommandChars)
      for (let i = 0; i < cmdLines.length; i += 1) {
        const prefix = i === 0 ? "$ " : "  "
        lines.push({ kind: "command", text: `${prefix}${cmdLines[i]}` })
      }
      if (bashAnalysis.ast.isCompound && bashAnalysis.subcommands.length > 1) {
        lines.push({
          kind: "meta",
          text: `AST subcommands (${bashAnalysis.subcommands.length}):`
        })
        const maxSubs = Math.min(4, bashAnalysis.subcommands.length)
        for (let i = 0; i < maxSubs; i += 1) {
          const sub = bashAnalysis.subcommands[i]!
          const sep = sub.precededBy ? `${sub.precededBy} ` : ""
          const originTag = sub.origin !== "top-level" ? ` [${sub.origin}]` : ""
          const redirTag = sub.hasUnsafeWriteRedirect ? " [write-redirect]" : ""
          lines.push({
            kind: "subcommand",
            text: `  ${i + 1}. ${sep}${sub.command}${originTag}${redirTag}`
          })
        }
        if (bashAnalysis.subcommands.length > maxSubs) {
          lines.push({
            kind: "meta",
            text: `  … (+${bashAnalysis.subcommands.length - maxSubs} more subcommands)`
          })
        }
      }
    } else if (request.summary.trim().length > 0) {
      lines.push({ kind: "command", text: `$ ${request.summary.trim()}` })
    }
  } else if (dialogKind === "edit" || dialogKind === "write") {
    const filePath = args?.filePath ?? args?.path ?? args?.file_path ?? request.summary
    if (filePath && filePath.trim().length > 0) {
      lines.push({ kind: "diff-file", text: `File: ${filePath.trim()}` })
    }
    structuredDiff = buildStructuredInlineDiffFromToolArgs(request.toolName, request.rawArgs, {
      maxLines: maxPreviewLines
    })
    const diffLines =
      structuredDiff?.lines ??
      buildInlineDiffFromToolArgs(request.toolName, request.rawArgs, maxPreviewLines)
    if (structuredDiff) {
      lines.push({ kind: "meta", text: structuredDiff.summary })
    }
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
  } else if (dialogKind === "webfetch") {
    const targetUrl = args?.url ?? request.summary
    if (targetUrl.trim().length > 0) {
      lines.push({ kind: "detail", text: `URL: ${targetUrl.trim()}` })
      try {
        const parsed = new URL(targetUrl.trim())
        lines.push({ kind: "meta", text: `Host: ${parsed.host} (${parsed.protocol.replace(":", "")})` })
      } catch {
        // ignore unparseable URL
      }
    }
    if (args?.prompt) {
      lines.push({ kind: "meta", text: `Prompt: ${args.prompt.slice(0, 140)}` })
    }
  } else if (dialogKind === "skill") {
    const skillName = args?.skill ?? args?.name ?? request.summary
    lines.push({ kind: "detail", text: `Skill: ${skillName}` })
  } else if (dialogKind === "filesystem") {
    const target = args?.filePath ?? args?.path ?? args?.file_path ?? args?.pattern ?? request.summary
    if (target.trim().length > 0) {
      lines.push({ kind: "detail", text: `Path: ${target.trim()}` })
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
      label: supportsAutoAcceptEdits
        ? "Allow once (Tab to amend · Shift+Tab auto-accept edits)"
        : "Allow once (Tab to amend)"
    },
    {
      index: 2,
      keyHint: "2",
      action: "allow-session",
      label: `Allow for session (${request.toolName})`
    },
    {
      index: 3,
      keyHint: "3",
      action: "allow-pattern",
      label: suggestedPatternSpec
        ? `Allow pattern rule (${suggestedPatternSpec}) [e to edit]`
        : "Allow pattern rule (unavailable)",
      patternSpec: suggestedPatternSpec,
      disabled: suggestedPatternSpec === undefined
    },
    {
      index: 4,
      keyHint: "4 / Esc",
      action: "deny",
      label: "Deny (Tab / f to add feedback)"
    }
  ]

  const plainText = [
    ...lines.map((l) => l.text),
    ...choices.map((c) => `  [${c.index}] ${c.label}`)
  ].join("\n")

  return {
    title,
    toolName: request.toolName,
    dialogKind,
    queueBadge,
    reason,
    suggestedPatternSpec,
    supportsAutoAcceptEdits,
    ...(bashAnalysis !== undefined ? { bashAnalysis } : {}),
    destructiveWarnings,
    ...(structuredDiff !== undefined ? { structuredDiff } : {}),
    lines,
    choices,
    plainText
  }
}
