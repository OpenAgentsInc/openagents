/**
 * Time-Traveling Stream Rules (`TTSR`, `OMP-05` / `#14888`) for Psionic Code.
 *
 * Delegates the rule coordinator, Markdown `.agents/ttsr/*.md` loader, and pure built-in rules
 * to `@openagentsinc/agent/psionic-engine/turn/ttsrEngine.ts`, adding the git-AST built-in
 * interceptors (`git-destructive-reset`, `main-checkout-edit`, `git-rebase-dirty-tree`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  PURE_BUILTIN_TTSR_RULES,
  TtsrCoordinatorBase,
  checkWorkspaceRequiresWorktreeIsolation,
  extractFailedTestFileFromToolOutput,
  formatTtsrRuleBlock,
  loadWorkspaceTtsrRules,
  parseTtsrMarkdownRuleFile,
  userPromptExplicitlyAuthorizesRule,
  type PersistedTtsrTriggerEvent,
  type TtsrCoordinatorOptions as EngineTtsrCoordinatorOptions,
  type TtsrEvaluationDecision,
  type TtsrMatchContext as EngineTtsrMatchContext,
  type TtsrMatchResult,
  type TtsrRecordedAction,
  type TtsrRuleAction,
  type TtsrRuleDefinition as EngineTtsrRuleDefinition,
  type TtsrRuleScope
} from "@openagentsinc/agent/psionic-engine/turn/ttsrEngine.ts"
import {
  extractBashCommandFromRawArgs,
  extractToolFilePath
} from "@openagentsinc/agent/psionic-engine/turn/turnHelpers.ts"
import {
  detectDestructiveGitOperationsFromAst,
  detectGitRebaseFromAst,
  inspectGitCheckoutProtection,
  type GitCheckoutProtectionState
} from "../contracts/destructiveGit.ts"
import { parseShellAst } from "../contracts/permission.ts"
import { NOTEBOOK_EDIT_TOOL_NAME } from "../plugins/defaultCatalog.ts"
import { resolveToolPath } from "../tools/workspaceTools.ts"

export type TtsrMatchContext = EngineTtsrMatchContext<GitCheckoutProtectionState>
export type TtsrRuleDefinition = EngineTtsrRuleDefinition<GitCheckoutProtectionState>
export type TtsrCoordinatorOptions = EngineTtsrCoordinatorOptions<GitCheckoutProtectionState>

export {
  extractFailedTestFileFromToolOutput,
  formatTtsrRuleBlock,
  loadWorkspaceTtsrRules,
  parseTtsrMarkdownRuleFile,
  userPromptExplicitlyAuthorizesRule,
  type PersistedTtsrTriggerEvent,
  type TtsrEvaluationDecision,
  type TtsrMatchResult,
  type TtsrRecordedAction,
  type TtsrRuleAction,
  type TtsrRuleScope
}

function stripBashHeredocBodiesForTtsr(command: string): string {
  const lines = command.split(/\r?\n/)
  const kept: Array<string> = []
  const pending: Array<{ readonly delim: string; readonly stripTabs: boolean }> = []
  const HEREDOC_RE = /<<(-?)\s*(?:'([^'\r\n]+)'|"([^"\r\n]+)"|\\([^\s;&|<>()]+)|([A-Za-z0-9_.-]+))/g
  for (const line of lines) {
    if (pending.length > 0) {
      const current = pending[0]!
      const candidate = current.stripTabs ? line.replace(/^\t+/, "") : line
      if (candidate.trim() === current.delim) {
        pending.shift()
      }
      continue
    }
    HEREDOC_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = HEREDOC_RE.exec(line)) !== null) {
      const stripTabs = match[1] === "-"
      const delim = match[2] ?? match[3] ?? match[4] ?? match[5] ?? ""
      if (delim.length > 0) pending.push({ delim, stripTabs })
    }
    kept.push(line)
  }
  return kept.join("\n")
}

function expandTildePath(raw: string): string {
  if (raw === "~") return os.homedir()
  if (raw.startsWith("~/")) return path.join(os.homedir(), raw.slice(2))
  return raw
}

function isIgnorableTempOrNullTarget(rawTarget: string): boolean {
  const clean = rawTarget.trim()
  if (clean.length === 0) return true
  if (
    clean === "/dev/null" ||
    clean.startsWith("&") ||
    clean.startsWith("/tmp/") ||
    clean === "/tmp" ||
    clean.startsWith("/private/tmp/") ||
    clean.startsWith("$TMPDIR/") ||
    clean.startsWith("${TMPDIR")
  ) {
    return true
  }
  return false
}

function extractBashPrimaryCheckoutMutationTarget(
  cmd: string,
  cwd: string
): { readonly targetDir: string; readonly preview: string } | undefined {
  const surface = stripBashHeredocBodiesForTtsr(cmd)
  // Resolve effective directory if command starts with `cd <dir> && ...`
  let effectiveCwd = cwd
  const cdMatch = /^\s*cd\s+(?:--\s+)?(?:'([^']+)'|"([^"]+)"|([^\s;&|]+))/.exec(surface)
  if (cdMatch) {
    const rawCd = expandTildePath(cdMatch[1] ?? cdMatch[2] ?? cdMatch[3] ?? "")
    if (rawCd.length > 0) {
      try {
        effectiveCwd = resolveToolPath(cwd, rawCd, false)
      } catch {
        effectiveCwd = cwd
      }
    }
  }

  // 1. Check file-write redirections (`> path`, `>> path`, `tee path`)
  const redirRe =
    /(?:(?:^|[^0-9>&])>>?\s*|(?:\btee(?:\s+-[a-zA-Z]+)*\s+))(?:'([^'\r\n]+)'|"([^"\r\n]+)"|([^\s'"|;&<>]+))/g
  let redirMatch: RegExpExecArray | null
  while ((redirMatch = redirRe.exec(surface)) !== null) {
    const rawTarget = (redirMatch[1] ?? redirMatch[2] ?? redirMatch[3] ?? "").trim()
    if (isIgnorableTempOrNullTarget(rawTarget)) continue
    let targetDir = effectiveCwd
    try {
      const resolved = resolveToolPath(effectiveCwd, expandTildePath(rawTarget), false)
      targetDir = fs.existsSync(resolved)
        ? fs.statSync(resolved).isDirectory()
          ? resolved
          : path.dirname(resolved)
        : path.dirname(resolved)
      while (!fs.existsSync(targetDir) && path.dirname(targetDir) !== targetDir) {
        targetDir = path.dirname(targetDir)
      }
    } catch {
      targetDir = effectiveCwd
    }
    return {
      targetDir,
      preview: `bash(> ${rawTarget.slice(0, 110)})`
    }
  }

  // 2. Check `git commit` or `git pull` targeting a checkout directly
  const gitMutRe = /\bgit\b(?:\s+-c\s+\S+|\s+-C\s+(?:'([^']+)'|"([^"]+)"|([^\s;&|]+)))*\s+(commit|pull)\b/g
  let gitMatch: RegExpExecArray | null
  while ((gitMatch = gitMutRe.exec(surface)) !== null) {
    const rawGitC = gitMatch[1] ?? gitMatch[2] ?? gitMatch[3]
    const subcmd = gitMatch[4] ?? "commit"
    let targetDir = effectiveCwd
    if (rawGitC) {
      try {
        targetDir = resolveToolPath(effectiveCwd, expandTildePath(rawGitC), false)
      } catch {
        targetDir = effectiveCwd
      }
    }
    return {
      targetDir,
      preview: `bash(git ${subcmd})`
    }
  }

  return undefined
}

export const BUILTIN_TTSR_RULES: ReadonlyArray<TtsrRuleDefinition> = [
  {
    id: "git-destructive-reset",
    scope: "tool_call",
    action: "interrupt_and_retry",
    toolNames: ["bash"],
    cooldownRounds: 3,
    maxTriggersPerTurn: 1,
    source: "builtin",
    reminder:
      "Do not discard working-tree changes or force-overwrite branches (`git reset --hard`, `git checkout -- .`, `git clean -fd`, `git push --force`). Create or work inside an isolated git worktree off `origin/main` (`enter_worktree` or `git worktree add ../<slug> origin/main`), or ask the user explicitly before discarding state.",
    match: (ctx): TtsrMatchResult => {
      if (ctx.toolName !== "bash" || !ctx.rawArgs) return { matched: false }
      const cmd = extractBashCommandFromRawArgs(ctx.rawArgs)
      if (!cmd || !cmd.includes("git")) return { matched: false }
      const ast = parseShellAst(cmd)
      if (ast.hasParseError) return { matched: false }
      const matches = detectDestructiveGitOperationsFromAst(ast).filter(
        (m) =>
          m.category === "discardWorkingTree" ||
          m.category === "forcePushProtectedBranch" ||
          m.category === "forcePush"
      )
      if (matches.length === 0) return { matched: false }
      const first = matches[0]!
      if (first.category === "discardWorkingTree" && ctx.worktreeRoot !== undefined) {
        const prot = ctx.getCheckoutProtection(first.targetDir)
        if (!prot.failClosed && !prot.isPrimaryCheckout && !prot.isDirty) {
          return { matched: false }
        }
      }
      const preview = first.subcommand.slice(0, 140)
      return {
        matched: true,
        matchedPreview: preview,
        userExplicitlyRequested: userPromptExplicitlyAuthorizesRule(
          "git-destructive-reset",
          ctx.userPrompt,
          preview
        )
      }
    }
  },
  {
    id: "main-checkout-edit",
    scope: "tool_call",
    action: "interrupt_and_retry",
    toolNames: ["edit", "write", NOTEBOOK_EDIT_TOOL_NAME, "bash"],
    cooldownRounds: 1,
    maxTriggersPerTurn: 2,
    source: "builtin",
    reminder:
      "Workspace instructions (`AGENTS.md`) require worktree isolation — never edit, redirect-write (`cat >`), or commit files directly inside the primary repository checkout. Create or enter an isolated worktree off `origin/main` first (`enter_worktree` or `git worktree add ../<slug> origin/main`) and apply edits inside that worktree.",
    match: (ctx): TtsrMatchResult => {
      if (
        (ctx.toolName !== "edit" &&
          ctx.toolName !== "write" &&
          ctx.toolName !== NOTEBOOK_EDIT_TOOL_NAME &&
          ctx.toolName !== "bash") ||
        !ctx.rawArgs
      ) {
        return { matched: false }
      }
      if (ctx.worktreeRoot !== undefined) return { matched: false }
      if (!checkWorkspaceRequiresWorktreeIsolation(ctx.cwd, ctx.systemPrompt)) {
        return { matched: false }
      }
      if (ctx.toolName === "bash") {
        const cmd = extractBashCommandFromRawArgs(ctx.rawArgs)
        if (!cmd) return { matched: false }
        const bashTarget = extractBashPrimaryCheckoutMutationTarget(cmd, ctx.cwd)
        if (!bashTarget) return { matched: false }
        const prot = ctx.getCheckoutProtection(bashTarget.targetDir)
        if (prot.failClosed || !prot.isPrimaryCheckout) {
          return { matched: false }
        }
        return {
          matched: true,
          matchedPreview: bashTarget.preview,
          userExplicitlyRequested: userPromptExplicitlyAuthorizesRule(
            "main-checkout-edit",
            ctx.userPrompt,
            bashTarget.preview
          )
        }
      }
      const rawTarget = extractToolFilePath(ctx.rawArgs)
      if (!rawTarget) return { matched: false }
      let targetDir = ctx.cwd
      try {
        const resolved = resolveToolPath(ctx.cwd, rawTarget, false)
        targetDir = fs.existsSync(resolved) ? path.dirname(resolved) : ctx.cwd
      } catch {
        targetDir = ctx.cwd
      }
      const prot = ctx.getCheckoutProtection(targetDir)
      if (prot.failClosed || !prot.isPrimaryCheckout) {
        return { matched: false }
      }
      return {
        matched: true,
        matchedPreview: `${ctx.toolName}(${rawTarget.slice(0, 120)})`,
        userExplicitlyRequested: userPromptExplicitlyAuthorizesRule(
          "main-checkout-edit",
          ctx.userPrompt,
          rawTarget
        )
      }
    }
  },
  {
    id: "git-rebase-dirty-tree",
    scope: "tool_call",
    action: "interrupt_and_retry",
    toolNames: ["bash"],
    cooldownRounds: 2,
    maxTriggersPerTurn: 1,
    source: "builtin",
    reminder:
      "Working tree has uncommitted modifications (`git status --porcelain` is non-empty), so `git rebase` will fail immediately. Stage and commit your worktree changes first (or check `git status --short`) before rebasing onto `origin/main`.",
    match: (ctx): TtsrMatchResult => {
      if (ctx.toolName !== "bash" || !ctx.rawArgs) return { matched: false }
      const cmd = extractBashCommandFromRawArgs(ctx.rawArgs)
      if (!cmd || !/\brebase\b/.test(cmd)) return { matched: false }
      if (/\bgit\s+commit\b[\s\S]*&&[\s\S]*\bgit\s+(?:-C\s+\S+\s+)?rebase\b/.test(cmd)) {
        return { matched: false }
      }
      const ast = parseShellAst(cmd)
      if (ast.hasParseError) return { matched: false }
      const rebases = detectGitRebaseFromAst(ast)
      if (rebases.length === 0) return { matched: false }
      const first = rebases[0]!
      const prot = ctx.getCheckoutProtection(first.targetDir)
      if (prot.failClosed || !prot.isDirty) {
        return { matched: false }
      }
      return {
        matched: true,
        matchedPreview: first.subcommand.slice(0, 140)
      }
    }
  },
  ...(PURE_BUILTIN_TTSR_RULES as ReadonlyArray<TtsrRuleDefinition>)
]

export class TtsrCoordinator extends TtsrCoordinatorBase<GitCheckoutProtectionState> {
  constructor(options: TtsrCoordinatorOptions = {}) {
    super(options, {
      builtinRules: BUILTIN_TTSR_RULES,
      inspectCheckoutProtection: inspectGitCheckoutProtection
    })
  }
}
