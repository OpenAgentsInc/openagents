/**
 * Shared destructive-git policy detector and checkout-protection inspector.
 *
 * Single source of truth consumed by:
 * - Layer 4 permission evaluation (`contracts/permission.ts`)
 * - Session hook permission bridge (`chat/sessionHooksBridge.ts`)
 * - TUI approval panel destructive-command warnings (`tui/approvalPanel.ts`)
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { ParsedShellAst, ParsedShellCommand } from "./permission.ts"

export type DestructiveGitCategory =
  | "discardWorkingTree"
  | "forcePushProtectedBranch"
  | "forcePush"
  | "gitInternals"
  | "forceDeleteBranch"

export interface DestructiveGitMatch {
  readonly category: DestructiveGitCategory
  readonly severity: "high" | "medium"
  /**
   * True when this operation is eligible for bypass-immune `SafetyCheck` enforcement
   * even under `bypassPermissions` (e.g. discarding working-tree state on a dirty or
   * primary repo checkout, force-pushing `main`/`master`, or mutating `.git/` internals).
   */
  readonly bypassImmune: boolean
  /**
   * True when this operation must trigger a Layer 4 `SafetyCheck` in `manual`,
   * `acceptEdits`, `auto`, and `dontAsk` modes unless matched by a specific user allow rule.
   */
  readonly enforceSafetyCheck: boolean
  readonly message: string
  readonly subcommand: string
  /** Optional `-C <dir>` directory argument extracted from the `git` invocation. */
  readonly targetDir?: string | undefined
}

export interface GitCheckoutProtectionState {
  /** True when the checkout has staged, unstaged, or untracked changes (or check failed closed). */
  readonly isDirty: boolean
  /** True when the checkout is the primary git repository (not a linked worktree), or check failed closed. */
  readonly isPrimaryCheckout: boolean
  /** True when git inspection could not complete and failed closed. */
  readonly failClosed: boolean
  /** Human-readable explanation of why the checkout is protected. */
  readonly reason?: string | undefined
}

const WRAPPER_EXECUTABLES = new Set(["sudo", "doas", "command", "exec", "nohup", "nice", "time"])

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env"
])

const GIT_PUSH_VALUE_FLAGS = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
  "--signed"
])

const PROTECTED_BRANCH_NAMES = new Set(["main", "master", "head"])

const GIT_INTERNAL_MUTATING_CMDS = new Set([
  "rm",
  "unlink",
  "mv",
  "cp",
  "chmod",
  "chown",
  "truncate",
  "dd",
  "tee",
  "ln",
  "shred",
  "install",
  "touch",
  "mkdir",
  "rmdir"
])

const BROAD_DANGEROUS_BASH_PREFIXES = new Set([
  "",
  "*",
  "git",
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "env",
  "sudo",
  "doas",
  "eval",
  "exec",
  "xargs",
  "ssh",
  "python",
  "python3",
  "python2",
  "node",
  "deno",
  "tsx",
  "bun",
  "ruby",
  "perl",
  "php",
  "lua",
  "npx",
  "bunx"
])

function baseExecutableName(token: string): string {
  const lower = token.trim().toLowerCase()
  const slashIdx = lower.lastIndexOf("/")
  return slashIdx >= 0 ? lower.slice(slashIdx + 1) : lower
}

/**
 * Unwrap leading `VAR=val` assignments and common command wrappers (`env`, `sudo`,
 * `command`, `exec`, `nohup`, `nice`, `time`) to recover the underlying executable + args.
 */
function unwrapCommandArgv(argv: ReadonlyArray<string>): ReadonlyArray<string> {
  let idx = 0
  while (idx < argv.length) {
    const tok = argv[idx]!
    // Leading env var assignment (`FOO=bar`)
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx += 1
      continue
    }
    const base = baseExecutableName(tok)
    if (base === "env") {
      idx += 1
      while (idx < argv.length) {
        const next = argv[idx]!
        if (next === "--") {
          idx += 1
          break
        }
        if (next === "-u" || next === "--unset" || next === "-C" || next === "--chdir" || next === "-S") {
          idx += 2
          continue
        }
        if (next.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(next)) {
          idx += 1
          continue
        }
        break
      }
      continue
    }
    if (WRAPPER_EXECUTABLES.has(base)) {
      idx += 1
      while (idx < argv.length) {
        const next = argv[idx]!
        if (next === "--") {
          idx += 1
          break
        }
        if (base === "sudo" && (next === "-u" || next === "-g" || next === "-C" || next === "-p")) {
          idx += 2
          continue
        }
        if (base === "nice" && next === "-n") {
          idx += 2
          continue
        }
        if (next.startsWith("-")) {
          idx += 1
          continue
        }
        break
      }
      continue
    }
    break
  }
  return argv.slice(idx)
}

function isGitInternalsPath(rawPath: string): boolean {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return false
  const norm = trimmed.replaceAll("\\", "/").replace(/\/+/g, "/").replace(/\/+$/, "")
  if (norm === ".git") return true
  if (norm.startsWith(".git/")) return true
  if (norm.endsWith("/.git")) return true
  if (norm.includes("/.git/")) return true
  return false
}

function hasShortFlag(arg: string, flagChar: string): boolean {
  return arg.length >= 2 && arg.startsWith("-") && !arg.startsWith("--") && arg.slice(1).includes(flagChar)
}

interface ParsedGitInvocation {
  readonly subcommand: string
  readonly subArgs: ReadonlyArray<string>
  readonly targetDir?: string | undefined
}

function parseGitInvocation(argv: ReadonlyArray<string>): ParsedGitInvocation | undefined {
  if (argv.length === 0) return undefined
  if (baseExecutableName(argv[0]!) !== "git") return undefined

  let targetDir: string | undefined
  let idx = 1
  while (idx < argv.length) {
    const arg = argv[idx]!
    if (arg === "--") {
      idx += 1
      break
    }
    if (arg === "-C") {
      if (idx + 1 < argv.length) {
        targetDir = argv[idx + 1]
        idx += 2
        continue
      }
      idx += 1
      continue
    }
    if (arg.startsWith("-C") && arg.length > 2) {
      targetDir = arg.slice(2)
      idx += 1
      continue
    }
    if (arg.startsWith("--git-dir=") || arg.startsWith("--work-tree=")) {
      idx += 1
      continue
    }
    if (GIT_GLOBAL_VALUE_FLAGS.has(arg)) {
      idx += 2
      continue
    }
    if (arg.startsWith("-")) {
      idx += 1
      continue
    }
    return {
      subcommand: arg.toLowerCase(),
      subArgs: argv.slice(idx + 1),
      ...(targetDir !== undefined ? { targetDir } : {})
    }
  }
  return undefined
}

function isProtectedPushTarget(subArgs: ReadonlyArray<string>): boolean {
  const positionals: Array<string> = []
  let idx = 0
  let afterDoubleDash = false
  while (idx < subArgs.length) {
    const arg = subArgs[idx]!
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true
      idx += 1
      continue
    }
    if (!afterDoubleDash && GIT_PUSH_VALUE_FLAGS.has(arg)) {
      idx += 2
      continue
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      idx += 1
      continue
    }
    positionals.push(arg)
    idx += 1
  }

  // `git push --force` or `git push --force origin` (default remote ref — could be main/master)
  if (positionals.length <= 1) {
    return true
  }

  const refspecs = positionals.slice(1)
  for (const rawRef of refspecs) {
    const ref = rawRef.startsWith("+") ? rawRef.slice(1) : rawRef
    const colonIdx = ref.indexOf(":")
    const targetRef = (colonIdx >= 0 ? ref.slice(colonIdx + 1) : ref).trim()
    const normalized = targetRef
      .replace(/^refs\/heads\//i, "")
      .replace(/^refs\/remotes\/[^/]+\//i, "")
      .toLowerCase()
    if (normalized.length === 0 || PROTECTED_BRANCH_NAMES.has(normalized)) {
      return true
    }
  }

  return false
}

function inspectSingleSubcommand(sub: ParsedShellCommand): ReadonlyArray<DestructiveGitMatch> {
  const matches: Array<DestructiveGitMatch> = []
  const cmdText = sub.command
  const unwrapped = unwrapCommandArgv(sub.argv)

  // 1. Check write redirects targeting `.git/` internals
  for (const redir of sub.redirects) {
    if (redir.isWrite && isGitInternalsPath(redir.target)) {
      matches.push({
        category: "gitInternals",
        severity: "high",
        bypassImmune: true,
        enforceSafetyCheck: true,
        message: `Direct write redirection targeting '.git/' internals ('${redir.target}')`,
        subcommand: cmdText
      })
    }
  }

  if (unwrapped.length === 0) {
    return matches
  }

  const baseExe = baseExecutableName(unwrapped[0]!)
  const rest = unwrapped.slice(1)

  // 2. Check direct destructive mutations targeting `.git/` internals (`rm -rf .git/...`, `mv ... .git/...`, `sed -i ... .git/...`)
  const isSedInPlace =
    baseExe === "sed" && rest.some((a) => a === "-i" || a.startsWith("-i") || a === "--in-place")
  const isPerlInPlace =
    baseExe === "perl" && rest.some((a) => a === "-i" || a.startsWith("-i"))
  if (GIT_INTERNAL_MUTATING_CMDS.has(baseExe) || isSedInPlace || isPerlInPlace) {
    const gitTarget = rest.find((a) => {
      if (a.startsWith("-")) return false
      if (baseExe === "dd" && a.startsWith("of=")) {
        return isGitInternalsPath(a.slice(3))
      }
      return isGitInternalsPath(a)
    })
    if (gitTarget !== undefined) {
      matches.push({
        category: "gitInternals",
        severity: "high",
        bypassImmune: true,
        enforceSafetyCheck: true,
        message: `Direct mutation targeting '.git/' internals ('${gitTarget}')`,
        subcommand: cmdText
      })
    }
  }

  // 3. Check `git` invocations
  const git = parseGitInvocation(unwrapped)
  if (!git) {
    return matches
  }

  const { subcommand, subArgs, targetDir } = git
  const doubleDashIdx = subArgs.indexOf("--")
  const flagsBeforeDash = doubleDashIdx >= 0 ? subArgs.slice(0, doubleDashIdx) : subArgs

  if (subcommand === "reset") {
    if (flagsBeforeDash.includes("--hard")) {
      matches.push({
        category: "discardWorkingTree",
        severity: "high",
        bypassImmune: true,
        enforceSafetyCheck: true,
        message: "`git reset --hard` discards uncommitted working-tree changes",
        subcommand: cmdText,
        ...(targetDir !== undefined ? { targetDir } : {})
      })
    }
  } else if (subcommand === "checkout") {
    const hasDoubleDash = doubleDashIdx >= 0
    const hasForce = flagsBeforeDash.some(
      (a) => a === "--force" || hasShortFlag(a, "f")
    )
    const isBranchCreation = flagsBeforeDash.some(
      (a) => a === "-b" || a === "-B" || a === "--orphan"
    )
    const nonFlagArgs = flagsBeforeDash.filter((a) => !a.startsWith("-"))
    const discardsDot =
      !isBranchCreation &&
      nonFlagArgs.some((a) => a === "." || a === "./" || a === "*" || a === ":/")

    if (hasDoubleDash || discardsDot || hasForce) {
      matches.push({
        category: "discardWorkingTree",
        severity: "high",
        bypassImmune: true,
        enforceSafetyCheck: true,
        message: hasForce
          ? "`git checkout --force` discards uncommitted local changes"
          : "`git checkout --` discards local working-tree edits",
        subcommand: cmdText,
        ...(targetDir !== undefined ? { targetDir } : {})
      })
    }
  } else if (subcommand === "restore") {
    const hasStaged = flagsBeforeDash.some(
      (a) => a === "--staged" || hasShortFlag(a, "S")
    )
    const hasWorktree = flagsBeforeDash.some(
      (a) => a === "--worktree" || hasShortFlag(a, "W")
    )
    // `git restore --staged <file>` only unstages index changes without touching the working tree.
    // All other `git restore` invocations (including `git restore .` or `--worktree`) discard working-tree edits.
    if (hasWorktree || !hasStaged) {
      matches.push({
        category: "discardWorkingTree",
        severity: "high",
        bypassImmune: true,
        enforceSafetyCheck: true,
        message: "`git restore` discards uncommitted working-tree edits",
        subcommand: cmdText,
        ...(targetDir !== undefined ? { targetDir } : {})
      })
    }
  } else if (subcommand === "clean") {
    const hasDryRun = flagsBeforeDash.some(
      (a) => a === "--dry-run" || hasShortFlag(a, "n")
    )
    const hasForce = flagsBeforeDash.some(
      (a) => a === "--force" || hasShortFlag(a, "f")
    )
    if (!hasDryRun && hasForce) {
      matches.push({
        category: "discardWorkingTree",
        severity: "high",
        bypassImmune: true,
        enforceSafetyCheck: true,
        message: "`git clean -f` permanently deletes untracked files",
        subcommand: cmdText,
        ...(targetDir !== undefined ? { targetDir } : {})
      })
    }
  } else if (subcommand === "push") {
    const hasForceFlag = flagsBeforeDash.some(
      (a) =>
        a === "--force" ||
        a === "--force-with-lease" ||
        a.startsWith("--force-with-lease=") ||
        a === "--force-if-includes" ||
        hasShortFlag(a, "f")
    )
    const hasPlusRefspec = subArgs.some((a) => a.startsWith("+") && a.length > 1)
    if (hasForceFlag || hasPlusRefspec) {
      const protectedTarget = isProtectedPushTarget(subArgs)
      matches.push({
        category: protectedTarget ? "forcePushProtectedBranch" : "forcePush",
        severity: "high",
        bypassImmune: protectedTarget,
        enforceSafetyCheck: true,
        message: protectedTarget
          ? "Force push targeting protected/default branch rewrites remote git history"
          : "Force push rewrites remote git history",
        subcommand: cmdText,
        ...(targetDir !== undefined ? { targetDir } : {})
      })
    }
  } else if (subcommand === "branch") {
    if (flagsBeforeDash.includes("-D")) {
      matches.push({
        category: "forceDeleteBranch",
        severity: "medium",
        bypassImmune: false,
        enforceSafetyCheck: false,
        message: "`git branch -D` force-deletes a branch regardless of merge status",
        subcommand: cmdText,
        ...(targetDir !== undefined ? { targetDir } : {})
      })
    }
  }

  return matches
}

/**
 * Detect all destructive git operations across every subcommand in a parsed shell AST
 * (including `&&`, `||`, `;`, `|`, subshells, substitutions, `git -C <dir> ...`, and env/sudo wrappers).
 */
export function detectDestructiveGitOperationsFromAst(
  ast: ParsedShellAst
): ReadonlyArray<DestructiveGitMatch> {
  const results: Array<DestructiveGitMatch> = []
  const seen = new Set<string>()
  for (const sub of ast.commands) {
    for (const match of inspectSingleSubcommand(sub)) {
      const key = `${match.category}:${match.message}:${match.subcommand}`
      if (!seen.has(key)) {
        seen.add(key)
        results.push(match)
      }
    }
  }
  return results
}

export interface GitRebaseMatch {
  readonly subcommand: string
  readonly targetDir?: string | undefined
}

/**
 * Detect `git rebase` invocations across a parsed shell AST (excluding in-progress
 * `--continue` / `--abort` / `--skip` / `--quit` flags) for TTSR dirty-tree interception.
 */
export function detectGitRebaseFromAst(ast: ParsedShellAst): ReadonlyArray<GitRebaseMatch> {
  const matches: Array<GitRebaseMatch> = []
  for (const sub of ast.commands) {
    const unwrapped = unwrapCommandArgv(sub.argv)
    const gitInv = parseGitInvocation(unwrapped)
    if (!gitInv || gitInv.subcommand !== "rebase") continue
    const isControlFlag = gitInv.subArgs.some(
      (a) =>
        a === "--continue" ||
        a === "--abort" ||
        a === "--skip" ||
        a === "--quit" ||
        a === "--edit-todo" ||
        a === "--show-current-patch"
    )
    if (isControlFlag) continue
    matches.push({
      subcommand: sub.command,
      ...(gitInv.targetDir !== undefined ? { targetDir: gitInv.targetDir } : {})
    })
  }
  return matches
}

/**
 * Returns true if a bash allow rule pattern is overly broad (e.g. `undefined`, `*`,
 * `git *`, `git*`, `git:*`, `git -C *`, `sh*`, `bash*`, `env*`, `sudo*`, etc.) and therefore
 * MUST NOT silently override destructive-git `SafetyCheck` protections.
 */
export function isBroadDangerousBashPattern(effectivePattern: string | undefined): boolean {
  if (effectivePattern === undefined) return true
  let pat = effectivePattern.trim()
  if (pat.startsWith("command=")) {
    pat = pat.slice("command=".length).trim()
  }
  if (pat.length === 0 || pat === "*") return true

  const lower = pat.toLowerCase()
  // Strip trailing glob / colon-glob suffixes (`:*`, ` *`, `*`, ` -*`)
  const stripped = lower
    .replace(/(?::\*|\s+\*|\*)+$/g, "")
    .trim()

  if (BROAD_DANGEROUS_BASH_PREFIXES.has(stripped)) {
    return true
  }

  // Broad `git` with only global flags and a wildcard (e.g. `git -C *`, `git --no-pager *`)
  if (stripped.startsWith("git ")) {
    const tokens = stripped.split(/\s+/).slice(1)
    let idx = 0
    while (idx < tokens.length) {
      const tok = tokens[idx]!
      if (tok === "*" || tok === "**") {
        idx += 1
        continue
      }
      if (tok === "-c" || tok === "--git-dir" || tok === "--work-tree") {
        idx += 2
        continue
      }
      if (tok.startsWith("-")) {
        idx += 1
        continue
      }
      // Found a concrete git subcommand token (e.g. `reset`, `push`, `clean`, `checkout`, `restore`)
      return false
    }
    return true
  }

  return false
}

/**
 * Returns true ONLY when an allow-rule pattern explicitly authorizes the specific
 * destructive git operation (e.g. `git reset --hard*`, `git push --force*`, `git clean -fd*`,
 * `git checkout -- *`, `git restore *`, or explicit `.git` target) — rejecting both
 * broad wildcards (`*`, `git *`, `git:*`, `sh*`) and benign subcommand wildcards
 * (`git checkout*`, `git push*`, `git reset*`, `git clean*`).
 */
export function isPatternSpecificToDestructiveGitMatch(
  effectivePattern: string | undefined,
  match: DestructiveGitMatch
): boolean {
  if (isBroadDangerousBashPattern(effectivePattern)) {
    return false
  }
  let pat = (effectivePattern ?? "").trim()
  if (pat.startsWith("command=")) {
    pat = pat.slice("command=".length).trim()
  }
  const lower = pat.toLowerCase()

  switch (match.category) {
    case "gitInternals":
      return lower.includes(".git")
    case "forcePushProtectedBranch":
    case "forcePush":
      return (
        lower.includes("--force") ||
        /(?:^|\s)-[a-z]*f[a-z]*(?:\s|\*|$)/.test(lower) ||
        /\s\+/.test(lower)
      )
    case "discardWorkingTree": {
      if (match.message.includes("git reset --hard")) {
        return lower.includes("--hard")
      }
      if (match.message.includes("git clean -f")) {
        return lower.includes("--force") || /(?:^|\s)-[a-z]*f[a-z]*(?:\s|\*|$)/.test(lower)
      }
      if (match.message.includes("git checkout")) {
        return (
          lower.includes(" --") ||
          lower.includes("--force") ||
          /(?:^|\s)-[a-z]*f[a-z]*(?:\s|\*|$)/.test(lower) ||
          /(?:^|\s)\.(?:\s|\*|$)/.test(lower)
        )
      }
      if (match.message.includes("git restore")) {
        return lower.includes("restore")
      }
      return false
    }
    case "forceDeleteBranch":
      return lower.includes("-d") || lower.includes("--delete")
  }
}

function canonicalizeExistingPath(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

/**
 * Inspect whether the target directory is a dirty git checkout or the primary repository
 * checkout (non-worktree). Uses bounded synchronous `git` calls and **fails closed**
 * (`isDirty: true, isPrimaryCheckout: true, failClosed: true`) if the directory cannot
 * be verified as a clean linked worktree.
 */
export function inspectGitCheckoutProtection(
  cwd: string | undefined,
  targetDir?: string | undefined
): GitCheckoutProtectionState {
  if (!cwd && !targetDir) {
    return {
      isDirty: true,
      isPrimaryCheckout: true,
      failClosed: true,
      reason: "no verified clean disposable worktree context"
    }
  }

  const resolvedDir = targetDir
    ? path.isAbsolute(targetDir)
      ? path.resolve(targetDir)
      : path.resolve(cwd ?? process.cwd(), targetDir)
    : path.resolve(cwd!)

  try {
    const revParseOut = execFileSync(
      "git",
      ["rev-parse", "--git-dir", "--git-common-dir", "--show-toplevel"],
      {
        cwd: resolvedDir,
        timeout: 1500,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      }
    )
    const lines = revParseOut
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
    if (lines.length < 3) {
      return {
        isDirty: true,
        isPrimaryCheckout: true,
        failClosed: true,
        reason: "unable to determine git worktree topology"
      }
    }

    const gitDirAbs = canonicalizeExistingPath(path.resolve(resolvedDir, lines[0]!))
    const gitCommonDirAbs = canonicalizeExistingPath(path.resolve(resolvedDir, lines[1]!))
    const isPrimaryCheckout = gitDirAbs === gitCommonDirAbs

    const statusOut = execFileSync("git", ["status", "--porcelain"], {
      cwd: resolvedDir,
      timeout: 1500,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    })
    const isDirty = statusOut.trim().length > 0

    const reasons: Array<string> = []
    if (isDirty) reasons.push("dirty working tree with uncommitted changes")
    if (isPrimaryCheckout) reasons.push("primary repository checkout (non-worktree)")

    return {
      isDirty,
      isPrimaryCheckout,
      failClosed: false,
      ...(reasons.length > 0 ? { reason: reasons.join(" and ") } : {})
    }
  } catch {
    return {
      isDirty: true,
      isPrimaryCheckout: true,
      failClosed: true,
      reason: "unable to verify git checkout state (fail-closed)"
    }
  }
}

export function formatDestructiveGitSafetyCheck(
  matches: ReadonlyArray<DestructiveGitMatch>,
  protectionContext?: string | undefined
): string {
  const uniqueMessages = Array.from(new Set(matches.map((m) => m.message)))
  const base = `Destructive git command requires explicit approval: ${uniqueMessages.join("; ")}`
  return protectionContext ? `${base} (${protectionContext})` : base
}
