/**
 * Layer 7 — Queued non-blocking permission approval modal controller, rich per-tool
 * preview formatter (AST subcommand breakdown, destructive command warnings, Myers
 * syntax-tinted diffs, WebFetch/Skill/MCP previews), editable persistent prefix rules,
 * `Tab` Yes/No model feedback, `Shift+Tab` auto-accept edits, `Ctrl+E` risk explainer,
 * `Ctrl+D` permission debugger, and composer typing guard for Psionic Code's TUI.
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
  isFileEditToolName,
  parsePermissionRuleSpec,
  persistPermissionRuleToSettings,
  type AgentPermissionMode,
  type PermissionRule,
  type PermissionUpdate,
  type PermissionUpdateScope,
  type StructuredToolApprovalDecision,
  type ToolApprovalDecision,
  type ToolApprovalRequest
} from "../chat/permissions.ts"
import {
  evaluateShellCommandRules,
  parseShellCommandAst,
  type CompoundShellPermissionEvaluation,
  type ParsedShellAst,
  type ParsedShellCommand,
  type ShellRedirect
} from "../contracts/permission.ts"
import {
  buildInlineDiffFromToolArgs,
  buildStructuredInlineDiffFromToolArgs,
  createDiffBlockRenderable,
  type StructuredInlineDiff
} from "./diff.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const DEFAULT_TYPING_GUARD_WINDOW_MS = 450
export const TYPING_GUARD_HINT_TEXT = "[typing guard active — press 1-4 or Enter]"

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
  readonly sandboxBypassWarning: string | undefined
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
  readonly passthroughComposerOnTypingGuard?: boolean | undefined
}

export interface ApprovalQueueControllerOptions {
  readonly typingGuardWindowMs?: number | undefined
  /**
   * When `true`, `handleKey` returns `{ handled: false, blockedByTypingGuard: true }`
   * whenever `isTypingGuardActive()` is `true` (outside internal rule-edit/feedback sub-modes),
   * allowing `chatApp.ts` to route `1`-`4`, `Enter`, and typing keys smoothly to the composer.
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
    pattern: Schema.optionalKey(Schema.String),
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

    if (baseExe === "git") {
      const gitSub = (rest.find((a) => !a.startsWith("-")) ?? "").toLowerCase()
      if (
        gitSub === "push" &&
        rest.some((a) => a === "-f" || a === "--force" || a === "--force-with-lease" || a.startsWith("+"))
      ) {
        push({
          severity: "high",
          category: "git-destructive",
          message: "Force push rewrites remote git history",
          subcommand: cmdText
        })
      }
      if (gitSub === "reset" && rest.includes("--hard")) {
        push({
          severity: "high",
          category: "git-destructive",
          message: "`git reset --hard` discards uncommitted working-tree changes",
          subcommand: cmdText
        })
      }
      if (gitSub === "clean" && rest.some((a) => a.includes("f"))) {
        push({
          severity: "high",
          category: "git-destructive",
          message: "`git clean -f` permanently deletes untracked files",
          subcommand: cmdText
        })
      }
      if (gitSub === "checkout" && rest.includes("--")) {
        push({
          severity: "medium",
          category: "git-destructive",
          message: "`git checkout --` discards local file edits",
          subcommand: cmdText
        })
      }
      if (gitSub === "branch" && rest.includes("-D")) {
        push({
          severity: "medium",
          category: "git-destructive",
          message: "`git branch -D` force-deletes a branch regardless of merge status",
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
 * - For `bash`: full bounded command preview, AST subcommand breakdown, destructive warnings,
 *   and sandbox override warning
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
  const sandboxBypass = extractDangerouslyDisableSandbox(request.toolName, request.rawArgs)
  const sandboxBypassWarning = sandboxBypass
    ? "SANDBOX OVERRIDE: dangerouslyDisableSandbox=true — command will run unsandboxed on host"
    : undefined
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
  if (sandboxBypassWarning) {
    lines.push({ kind: "warning", text: `! ${sandboxBypassWarning}` })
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
      label: `Allow for session (${request.toolName})`,
      disabled: sandboxBypass
    },
    {
      index: 3,
      keyHint: "3",
      action: "allow-pattern",
      label: suggestedPatternSpec
        ? `Allow pattern rule (${suggestedPatternSpec}) [e to edit]`
        : "Allow pattern rule (unavailable)",
      patternSpec: suggestedPatternSpec,
      disabled: sandboxBypass || suggestedPatternSpec === undefined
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
    sandboxBypassWarning,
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

/**
 * FIFO approval queue controller with composer typing guard, Yes/No `Tab` feedback
 * amendment, editable persistent prefix rules, `Shift+Tab` auto-accept edits,
 * `Ctrl+E` explainer toggle, and `Ctrl+D` debug toggle.
 *
 * Multiple concurrent tool approval requests queue cleanly in arrival order without
 * dropping or clobbering resolvers, and cancelling/exiting denies all remaining
 * queued items safely.
 */
export class ApprovalQueueController {
  private readonly queue: Array<QueuedApprovalEntry> = []
  private readonly typingGuardWindowMs: number
  private passthroughComposerOnTypingGuard: boolean
  private readonly persistRulesInternally: boolean
  private readonly now: () => number
  private readonly cwd?: string | undefined
  private readonly homeDir?: string | undefined
  private readonly activeRulesSource?:
    | (() => ReadonlyArray<PermissionRule>)
    | ReadonlyArray<PermissionRule>
    | undefined
  private readonly explainRequest?:
    | ((request: ToolApprovalRequest, preview: ApprovalPreview) => ReadonlyArray<string>)
    | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onAllowPatternRule?:
    | ((rule: PermissionRule, spec: string, request: ToolApprovalRequest) => void)
    | undefined
  private readonly onPersistRule?:
    | ((
        rule: PermissionRule,
        scope: PermissionUpdateScope,
        spec: string,
        request: ToolApprovalRequest
      ) => void)
    | undefined
  private readonly onSwitchPermissionMode?:
    | ((mode: AgentPermissionMode, request: ToolApprovalRequest) => void)
    | undefined
  private readonly onDecision?: ((resolution: ApprovalDecisionResolution) => void) | undefined

  private nextSeq = 0
  private lastComposerKeystrokeMs = 0
  private composerHasUnsentText = false
  private panelFocusedOverride = false
  private selectedChoiceIndex = 0
  private feedbackMode = false
  private feedbackTarget: ApprovalChoiceAction = "deny"
  private feedbackBuffer = ""
  private ruleEditMode = false
  private ruleEditBuffer = ""
  private ruleScope: PermissionUpdateScope = "session"
  private explainerOpen = false
  private debugOpen = false
  private lastNotice: string | undefined
  private lastResolution: ApprovalDecisionResolution | undefined

  constructor(options?: ApprovalQueueControllerOptions) {
    this.typingGuardWindowMs = Math.max(
      0,
      options?.typingGuardWindowMs ?? DEFAULT_TYPING_GUARD_WINDOW_MS
    )
    this.passthroughComposerOnTypingGuard = options?.passthroughComposerOnTypingGuard ?? false
    this.persistRulesInternally = options?.persistRulesInternally ?? true
    this.now = options?.now ?? Date.now
    this.cwd = options?.cwd
    this.homeDir = options?.homeDir
    this.activeRulesSource = options?.activeRules
    this.explainRequest = options?.explainRequest
    this.onChange = options?.onChange
    this.onAllowPatternRule = options?.onAllowPatternRule
    this.onPersistRule = options?.onPersistRule
    this.onSwitchPermissionMode = options?.onSwitchPermissionMode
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

  listPending(): ReadonlyArray<Omit<QueuedApprovalEntry, "resolve" | "resolveStructured">> {
    return this.queue.map(({ id, request, enqueuedAt }) => ({ id, request, enqueuedAt }))
  }

  getSelectedChoiceIndex(): number {
    return this.selectedChoiceIndex
  }

  isFeedbackMode(): boolean {
    return this.feedbackMode
  }

  getFeedbackTarget(): ApprovalChoiceAction {
    return this.feedbackTarget
  }

  getFeedbackBuffer(): string {
    return this.feedbackBuffer
  }

  isRuleEditMode(): boolean {
    return this.ruleEditMode
  }

  getRuleEditBuffer(): string {
    return this.ruleEditBuffer
  }

  getRuleScope(): PermissionUpdateScope {
    return this.ruleScope
  }

  isExplainerOpen(): boolean {
    return this.explainerOpen
  }

  isDebugOpen(): boolean {
    return this.debugOpen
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
    this.panelFocusedOverride = false
  }

  setComposerText(text: string): void {
    const nextHasUnsent = text.trim().length > 0
    if (nextHasUnsent && !this.composerHasUnsentText) {
      this.panelFocusedOverride = false
    }
    this.composerHasUnsentText = nextHasUnsent
  }

  isPassthroughComposerOnTypingGuard(): boolean {
    return this.passthroughComposerOnTypingGuard
  }

  setPassthroughComposerOnTypingGuard(enabled: boolean): void {
    this.passthroughComposerOnTypingGuard = enabled
  }

  /**
   * Explicitly focuses the approval panel, clearing any active composer typing guard
   * until the user types in the composer again.
   */
  focusApprovalPanel(): void {
    this.lastComposerKeystrokeMs = 0
    this.panelFocusedOverride = true
    this.lastNotice = undefined
    this.onChange?.()
  }

  getTypingGuardRemainingMs(nowMs?: number): number {
    if (this.panelFocusedOverride) return 0
    if (this.lastComposerKeystrokeMs <= 0 || this.typingGuardWindowMs <= 0) return 0
    const elapsed = (nowMs ?? this.now()) - this.lastComposerKeystrokeMs
    if (elapsed < 0) return this.typingGuardWindowMs
    return Math.max(0, this.typingGuardWindowMs - elapsed)
  }

  /**
   * Returns `true` when composer typing guard is active to prevent accidental approval
   * while the user is typing or holding unsent draft text in the composer.
   */
  isTypingGuardActive(nowMs?: number, composerText?: string): boolean {
    if (this.panelFocusedOverride) return false
    const hasUnsent =
      composerText !== undefined ? composerText.trim().length > 0 : this.composerHasUnsentText
    if (hasUnsent) return true
    return this.getTypingGuardRemainingMs(nowMs) > 0
  }

  private resolveActiveRules(): ReadonlyArray<PermissionRule> {
    if (!this.activeRulesSource) return []
    return typeof this.activeRulesSource === "function"
      ? this.activeRulesSource()
      : this.activeRulesSource
  }

  private resetSubModesForNextHead(): void {
    this.selectedChoiceIndex = 0
    this.panelFocusedOverride = false
    this.feedbackMode = false
    this.feedbackTarget = "deny"
    this.feedbackBuffer = ""
    this.ruleEditMode = false
    this.ruleEditBuffer = ""
    this.ruleScope = "session"
    this.explainerOpen = false
    this.debugOpen = false
    this.lastNotice = undefined
  }

  /**
   * Enqueue a tool approval request in FIFO order and return a Promise that resolves
   * with the legacy string `ToolApprovalDecision` for THIS specific request.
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
        this.resetSubModesForNextHead()
      }
      this.onChange?.()
    })
  }

  /**
   * Enqueue a tool approval request in FIFO order and return a Promise that resolves
   * with the full `StructuredToolApprovalDecision` (including feedback on Yes/No,
   * permission updates, mode transitions, and optional updated input).
   */
  enqueueStructured(
    request: ToolApprovalRequest,
    nowMs?: number
  ): Promise<StructuredToolApprovalDecision> {
    return new Promise<StructuredToolApprovalDecision>((resolveStructured) => {
      this.nextSeq += 1
      const entry: QueuedApprovalEntry = {
        id: `appr_${this.nextSeq}`,
        request,
        enqueuedAt: nowMs ?? this.now(),
        resolve: () => {
          // Structured resolver receives full payload directly
        },
        resolveStructured
      }
      const wasEmpty = this.queue.length === 0
      this.queue.push(entry)
      if (wasEmpty) {
        this.resetSubModesForNextHead()
      }
      this.onChange?.()
    })
  }

  getCurrentPreview(
    options?: Omit<FormatApprovalPreviewOptions, "position" | "total">
  ): ApprovalPreview | undefined {
    const current = this.queue[0]
    if (!current) return undefined
    return formatApprovalPreview(current.request, {
      ...options,
      position: 1,
      total: this.queue.length
    })
  }

  getCurrentExplainerLines(): ReadonlyArray<string> {
    const current = this.queue[0]
    const preview = this.getCurrentPreview()
    if (!current || !preview) return []
    if (this.explainRequest) {
      return this.explainRequest(current.request, preview)
    }
    return buildApprovalExplainerLines(current.request, preview)
  }

  getCurrentDebugLines(options?: {
    readonly nowMs?: number | undefined
    readonly composerText?: string | undefined
  }): ReadonlyArray<string> {
    const current = this.queue[0]
    const preview = this.getCurrentPreview()
    if (!current || !preview) return []
    return buildApprovalDebugLines(current.request, preview, {
      queueSize: this.queue.length,
      activeRules: this.resolveActiveRules(),
      typingGuardActive: this.isTypingGuardActive(options?.nowMs, options?.composerText),
      ruleScope: this.ruleScope
    })
  }

  /**
   * Enter inline editable prefix-rule mode for the head approval request.
   */
  startRuleEditMode(initialScope?: PermissionUpdateScope): boolean {
    const current = this.queue[0]
    if (!current) return false
    if (extractDangerouslyDisableSandbox(current.request.toolName, current.request.rawArgs)) {
      this.lastNotice = "Pattern rules are disabled for sandbox override requests."
      this.onChange?.()
      return false
    }
    this.ruleEditMode = true
    this.feedbackMode = false
    this.ruleEditBuffer =
      suggestPatternRuleSpec(current.request) ?? `${current.request.toolName}:*`
    this.ruleScope = initialScope ?? "localSettings"
    this.lastNotice = undefined
    this.onChange?.()
    return true
  }

  /**
   * Resolve the head-of-queue approval entry with the given structured action.
   */
  decideCurrent(
    action: ApprovalChoiceAction,
    options?: {
      readonly feedback?: string | undefined
      readonly patternSpec?: string | undefined
      readonly ruleScope?: PermissionUpdateScope | undefined
      readonly switchToMode?: AgentPermissionMode | undefined
      readonly updatedInput?: Readonly<Record<string, unknown>> | undefined
    }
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
    let effectiveRuleScope: PermissionUpdateScope | undefined
    const permissionUpdates: Array<PermissionUpdate> = []

    if (action === "allow-once") {
      decision = "allow"
    } else if (action === "allow-session") {
      if (sandboxBypass) {
        // Never silently grant session-wide approval for sandbox override
        effectiveAction = "allow-once"
        decision = "allow"
      } else {
        decision = "allow-session"
        permissionUpdates.push({
          action: "addRule",
          scope: "session",
          rule: {
            toolName: current.request.toolName,
            behavior: "allow",
            source: "session"
          }
        })
      }
    } else if (action === "allow-pattern") {
      const candidateSpec = options?.patternSpec ?? suggestPatternRuleSpec(current.request)
      const targetScope: PermissionUpdateScope = options?.ruleScope ?? "session"
      const parsed =
        candidateSpec && !sandboxBypass
          ? parsePermissionRuleSpec(candidateSpec, "allow", targetScope)
          : undefined
      if (parsed && candidateSpec) {
        patternSpec = candidateSpec
        patternRule = parsed
        effectiveRuleScope = targetScope
        permissionUpdates.push({
          action: "addRule",
          scope: targetScope,
          rule: parsed
        })
        if (targetScope === "session") {
          this.onAllowPatternRule?.(parsed, candidateSpec, current.request)
        } else {
          this.onPersistRule?.(parsed, targetScope, candidateSpec, current.request)
          if (this.persistRulesInternally && this.cwd) {
            try {
              persistPermissionRuleToSettings({
                cwd: this.cwd,
                homeDir: this.homeDir,
                scope: targetScope,
                rule: parsed
              })
            } catch {
              // Non-fatal: still apply rule in memory and report via permissionUpdates
            }
          }
        }
        decision = "allow"
      } else {
        // Fallback safely to one-time allow if no pattern can be derived
        effectiveAction = "allow-once"
        decision = "allow"
      }
    } else {
      decision = "deny"
    }

    if (options?.switchToMode && decision !== "deny") {
      permissionUpdates.push({
        action: "setMode",
        mode: options.switchToMode
      })
      this.onSwitchPermissionMode?.(options.switchToMode, current.request)
    }

    const trimmedFeedback = options?.feedback?.trim()
    const feedback = trimmedFeedback && trimmedFeedback.length > 0 ? trimmedFeedback : undefined

    const structuredDecision: StructuredToolApprovalDecision = {
      kind: decision,
      ...(feedback !== undefined ? { feedback } : {}),
      ...(permissionUpdates.length > 0 ? { permissionUpdates } : {}),
      ...(options?.updatedInput !== undefined ? { updatedInput: options.updatedInput } : {}),
      ...(options?.switchToMode !== undefined ? { switchToMode: options.switchToMode } : {})
    }

    // Pop head entry BEFORE resolving so re-entrant listeners observe updated queue
    this.queue.shift()
    this.resetSubModesForNextHead()

    const resolution: ApprovalDecisionResolution = {
      entryId: current.id,
      request: current.request,
      action: effectiveAction,
      decision,
      structuredDecision,
      ...(patternSpec !== undefined ? { patternSpec } : {}),
      ...(patternRule !== undefined ? { patternRule } : {}),
      ...(effectiveRuleScope !== undefined ? { ruleScope: effectiveRuleScope } : {}),
      ...(permissionUpdates.length > 0 ? { permissionUpdates } : {}),
      ...(options?.switchToMode !== undefined ? { switchToMode: options.switchToMode } : {}),
      ...(feedback !== undefined ? { feedback } : {})
    }
    this.lastResolution = resolution

    current.resolve(decision)
    current.resolveStructured?.(structuredDecision)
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
    this.resetSubModesForNextHead()

    const trimmed = feedback?.trim()
    const effectiveFeedback = trimmed && trimmed.length > 0 ? trimmed : undefined

    for (const entry of pending) {
      const structuredDecision: StructuredToolApprovalDecision = {
        kind: "deny",
        ...(effectiveFeedback !== undefined ? { feedback: effectiveFeedback } : {})
      }
      const resolution: ApprovalDecisionResolution = {
        entryId: entry.id,
        request: entry.request,
        action: "deny",
        decision: "deny",
        structuredDecision,
        ...(effectiveFeedback !== undefined ? { feedback: effectiveFeedback } : {})
      }
      this.lastResolution = resolution
      entry.resolve("deny")
      entry.resolveStructured?.(structuredDecision)
      this.onDecision?.(resolution)
    }
    this.onChange?.()
    return pending.length
  }

  /**
   * Handle a TUI keypress while an approval request is active.
   *
   * - Always allows `1`-`4`, `Enter`, `Esc`, `Up`/`Down`, `Tab` (amend feedback on Yes & No),
   *   `Shift+Tab` (auto-accept edits on edit/write), `Ctrl+E` (explainer), and `Ctrl+D` (debug).
   * - Blocks single-letter `y`/`a`/`n`/`f`/`e` shortcuts while the typing guard is active,
   *   returning `{ handled: true, blockedByTypingGuard: true }`.
   * - Leaves `Ctrl+C` unhandled (`handled: false`) so the outer shell can abort/exit.
   */
  handleKey(
    key: ApprovalKeyInput,
    options?: ApprovalKeyOptions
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
    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    // Global modal toggles (`Ctrl+E` explainer, `Ctrl+D` debug) work even from sub-modes
    if (key.ctrl && !key.meta && name.toLowerCase() === "e") {
      this.explainerOpen = !this.explainerOpen
      this.onChange?.()
      return {
        handled: true,
        blockedByTypingGuard: false,
        notice: this.explainerOpen ? "Risk explainer shown (Ctrl+E to hide)" : undefined
      }
    }
    if (key.ctrl && !key.meta && name.toLowerCase() === "d") {
      this.debugOpen = !this.debugOpen
      this.onChange?.()
      return {
        handled: true,
        blockedByTypingGuard: false,
        notice: this.debugOpen ? "Permission debug shown (Ctrl+D to hide)" : undefined
      }
    }

    // Editable persistent prefix-rule sub-mode
    if (this.ruleEditMode) {
      if (name === "escape") {
        this.ruleEditMode = false
        this.ruleEditBuffer = ""
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (name === "tab" || name === "right" || name === "left") {
        const dir = name === "left" || (name === "tab" && key.shift) ? -1 : 1
        const idx = PERSISTENT_RULE_SCOPES.indexOf(this.ruleScope)
        const nextIdx =
          (idx + dir + PERSISTENT_RULE_SCOPES.length) % PERSISTENT_RULE_SCOPES.length
        this.ruleScope = PERSISTENT_RULE_SCOPES[nextIdx] ?? "session"
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (name === "return" || name === "kpenter") {
        const spec = this.ruleEditBuffer.trim()
        const parsed =
          spec.length > 0 ? parsePermissionRuleSpec(spec, "allow", this.ruleScope) : undefined
        if (!parsed) {
          this.lastNotice = "Enter a valid rule spec (e.g. bash:git status * or edit:src/*)."
          this.onChange?.()
          return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
        }
        const resolved = this.decideCurrent("allow-pattern", {
          patternSpec: spec,
          ruleScope: this.ruleScope
        })
        return { handled: true, blockedByTypingGuard: false, resolved }
      }
      if (name === "backspace") {
        this.ruleEditBuffer = this.ruleEditBuffer.slice(0, -1)
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.ruleEditBuffer += seq
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      return { handled: true, blockedByTypingGuard: false }
    }

    // Inline feedback sub-mode (works for BOTH Yes/allow and No/deny!)
    if (this.feedbackMode) {
      if (name === "escape" || (name === "tab" && !key.shift)) {
        this.feedbackMode = false
        this.feedbackBuffer = ""
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (name === "return" || name === "kpenter") {
        const fb = this.feedbackBuffer.trim()
        const resolved = this.decideCurrent(
          this.feedbackTarget,
          fb.length > 0 ? { feedback: fb } : undefined
        )
        return { handled: true, blockedByTypingGuard: false, resolved }
      }
      if (name === "backspace") {
        this.feedbackBuffer = this.feedbackBuffer.slice(0, -1)
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.feedbackBuffer += seq
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      return { handled: true, blockedByTypingGuard: false }
    }

    // `Shift+Tab`: Auto-accept edits for edit/write/patch requests
    if (name === "tab" && key.shift && !key.ctrl && !key.meta) {
      if (!preview?.supportsAutoAcceptEdits) {
        this.lastNotice = "Shift+Tab auto-accept edits applies only to file edit/write requests."
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
      }
      const resolved = this.decideCurrent("allow-once", {
        switchToMode: "acceptEdits"
      })
      return { handled: true, blockedByTypingGuard: false, resolved }
    }

    // `Tab`: Amend inline feedback on BOTH Yes (`allow-*`) and No (`deny`)
    if (name === "tab" && !key.shift && !key.ctrl && !key.meta) {
      const highlighted = choices[this.selectedChoiceIndex] ?? choices[0]
      if (highlighted?.disabled) {
        this.lastNotice = "Selected option is unavailable for this request."
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
      }
      this.panelFocusedOverride = true
      this.feedbackTarget = highlighted ? highlighted.action : "allow-once"
      this.feedbackMode = true
      this.feedbackBuffer = ""
      this.lastNotice = undefined
      this.onChange?.()
      return { handled: true, blockedByTypingGuard: false }
    }

    // Explicit `Esc` denies immediately even while typing guard is active
    if (name === "escape") {
      const resolved = this.decideCurrent("deny")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }

    // Composer typing-guard arbitration:
    // - When `passthroughComposerOnTypingGuard` is enabled (or the user is actively mid-sentence
    //   within the typing-guard window with non-empty composer text), yield `handled: false`
    //   without executing `1`-`4` or `Enter` so `chatApp.ts` routes keystrokes safely to the composer.
    const withinGuardWindow = this.getTypingGuardRemainingMs(options?.nowMs) > 0
    const hasUnsentComposerText =
      options?.composerText !== undefined
        ? options.composerText.trim().length > 0
        : this.composerHasUnsentText
    const guardActive = this.isTypingGuardActive(options?.nowMs, options?.composerText)
    const passthrough =
      options?.passthroughComposerOnTypingGuard ?? this.passthroughComposerOnTypingGuard

    if (guardActive && (passthrough || (withinGuardWindow && hasUnsentComposerText))) {
      this.lastNotice = TYPING_GUARD_HINT_TEXT
      this.onChange?.()
      return {
        handled: false,
        blockedByTypingGuard: true,
        notice: TYPING_GUARD_HINT_TEXT
      }
    }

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

    // Explicit number keys `1`-`4`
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

    // Single-letter shortcuts (`y`, `a`, `n`, `f`, `e`) are protected by the composer typing guard
    const lowerChar = !key.ctrl && !key.meta ? (name.length === 1 ? name : seq).toLowerCase() : ""
    if (
      lowerChar === "y" ||
      lowerChar === "a" ||
      lowerChar === "n" ||
      lowerChar === "f" ||
      lowerChar === "e"
    ) {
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
        this.feedbackTarget = "deny"
        this.feedbackMode = true
        this.feedbackBuffer = ""
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (lowerChar === "e") {
        this.startRuleEditMode()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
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
  const hasHighSeverityWarning =
    Boolean(preview.sandboxBypassWarning) ||
    preview.destructiveWarnings.some((w) => w.severity === "high")

  container.border = true
  container.borderStyle = "single"
  container.borderColor = hasHighSeverityWarning ? theme.feedback.error : theme.feedback.warning
  container.paddingLeft = 1
  container.paddingRight = 1

  const renderStructuredDiff =
    preview.structuredDiff !== undefined && preview.structuredDiff.lines.length > 0

  for (const line of preview.lines) {
    // When rendering a syntax-tinted Myers diff block below, skip raw duplicate diff lines
    if (
      renderStructuredDiff &&
      (line.kind === "diff-add" ||
        line.kind === "diff-del" ||
        line.kind === "diff-hunk" ||
        line.kind === "diff-context")
    ) {
      continue
    }

    if (line.kind === "header") {
      container.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(hasHighSeverityWarning ? theme.feedback.error : theme.feedback.warning)(line.text))}`,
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
          flexShrink: 0,
          wrapMode: "word"
        })
      )
    } else if (line.kind === "subcommand") {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.syntax.code,
          width: "100%",
          height: 1,
          flexShrink: 0,
          truncate: true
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

  if (renderStructuredDiff && preview.structuredDiff) {
    container.add(
      createDiffBlockRenderable(renderer, theme, preview.structuredDiff.lines, {
        indentLeft: 1,
        showLineNumbers: true,
        showSummary: false,
        language: preview.structuredDiff.language,
        filePath: preview.structuredDiff.filePath
      })
    )
  }

  if (controller.isExplainerOpen()) {
    const explainerBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      flexShrink: 0,
      border: true,
      borderStyle: "single",
      borderColor: theme.feedback.info,
      paddingLeft: 1,
      paddingRight: 1
    })
    explainerBox.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.feedback.info)("Risk Explainer (Ctrl+E to hide)"))}`,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
    for (const line of controller.getCurrentExplainerLines()) {
      explainerBox.add(
        new TextRenderable(renderer, {
          content: line,
          fg: theme.text.secondary,
          width: "100%",
          height: 1,
          flexShrink: 0,
          truncate: true
        })
      )
    }
    container.add(explainerBox)
  }

  if (controller.isDebugOpen()) {
    const debugBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      border: true,
      borderStyle: "single",
      borderColor: theme.border.subtle,
      paddingLeft: 1,
      paddingRight: 1
    })
    debugBox.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.muted)("Permission Debug (Ctrl+D to hide)"))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    for (const line of controller.getCurrentDebugLines(options)) {
      debugBox.add(
        new TextRenderable(renderer, {
          content: line,
          fg: theme.text.muted,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
    container.add(debugBox)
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

  if (controller.isRuleEditMode()) {
    const scopeLabel = formatRuleScopeLabel(controller.getRuleScope())
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)("Allow rule: "))}${fg(theme.text.primary)(`${controller.getRuleEditBuffer()}▌`)} ${fg(theme.text.muted)(`[${scopeLabel}] (Tab scope · Enter save · Esc cancel)`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  } else if (controller.isFeedbackMode()) {
    const target = controller.getFeedbackTarget()
    const isDeny = target === "deny"
    const promptTitle = isDeny ? "Deny feedback: " : "Approve with feedback: "
    const confirmLabel = isDeny ? "Enter to deny" : "Enter to approve"
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)(promptTitle))}${fg(theme.text.primary)(`${controller.getFeedbackBuffer()}▌`)} ${fg(theme.text.muted)(`(${confirmLabel} · Esc cancel)`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  } else {
    const defaultHint = preview.supportsAutoAcceptEdits
      ? "1-4/Enter confirm · Tab amend · Shift+Tab auto-edits · e rule · ^E explain · ^D debug · Esc deny"
      : "1-4/Enter confirm · Tab amend · e rule · ^E explain · ^D debug · Esc deny"
    const hintText = guardActive ? TYPING_GUARD_HINT_TEXT : (controller.getLastNotice() ?? defaultHint)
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
