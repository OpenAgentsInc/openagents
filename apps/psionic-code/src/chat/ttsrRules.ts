/**
 * Time-Traveling Stream Rules (`TTSR`, `OMP-05` / `#14888`) for Psionic Code.
 *
 * Delegates the rule coordinator, Markdown `.agents/ttsr/*.md` loader, and pure built-in rules
 * to `@openagentsinc/agent/psionic-engine/turn/ttsrEngine.ts`, adding the git-AST built-in
 * interceptors (`git-destructive-reset`, `main-checkout-edit`, `git-rebase-dirty-tree`).
 */
import fs from "node:fs"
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
    toolNames: ["edit", "write", NOTEBOOK_EDIT_TOOL_NAME],
    cooldownRounds: 3,
    maxTriggersPerTurn: 1,
    source: "builtin",
    reminder:
      "Workspace instructions (`AGENTS.md`) require worktree isolation — never edit files directly inside the primary repository checkout. Create or enter an isolated worktree off `origin/main` first (`enter_worktree` or `git worktree add ../<slug> origin/main`) and apply edits inside that worktree.",
    match: (ctx): TtsrMatchResult => {
      if (
        (ctx.toolName !== "edit" &&
          ctx.toolName !== "write" &&
          ctx.toolName !== NOTEBOOK_EDIT_TOOL_NAME) ||
        !ctx.rawArgs
      ) {
        return { matched: false }
      }
      if (ctx.worktreeRoot !== undefined) return { matched: false }
      if (!checkWorkspaceRequiresWorktreeIsolation(ctx.cwd, ctx.systemPrompt)) {
        return { matched: false }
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
