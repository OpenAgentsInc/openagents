import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const GIT_CHECK_TIMEOUT_MS = 1_200
const MAX_EXPANDED_FILES = 64
const MAX_WALK_DEPTH = 6

export interface GitRepositoryState {
  readonly isGitRepo: boolean
  readonly repoRoot?: string | undefined
  readonly reason?: string | undefined
}

export type UnrecoverableFileReason =
  | "not_a_git_repository"
  | "outside_git_repo"
  | "not_committed_in_head"
  | "modified_from_head"
  | "git_check_failed"

export interface UnrecoverableTargetEntry {
  readonly filePath: string
  readonly displayPath: string
  readonly reason: UnrecoverableFileReason
}

export interface FileRecoverabilityReport {
  readonly isGitRepo: boolean
  readonly repoRoot?: string | undefined
  readonly existingFiles: ReadonlyArray<string>
  readonly recoverableFiles: ReadonlyArray<string>
  readonly unrecoverableFiles: ReadonlyArray<UnrecoverableTargetEntry>
  readonly truncated: boolean
}

export interface ShellDeletionAnalysis {
  readonly hasDeletionCommand: boolean
  /** Existing regular files targeted for deletion (candidates for recovery check & pre-deletion snapshot). */
  readonly deletionTargets: ReadonlyArray<string>
  /** Existing regular files that may be overwritten (e.g. `mv` destination) — snapshot before execution. */
  readonly snapshotTargets: ReadonlyArray<string>
  readonly truncated: boolean
}

export interface ShellDeletionRecoveryCheck {
  readonly hasDeletionCommand: boolean
  readonly isGitRepo: boolean
  readonly repoRoot?: string | undefined
  readonly snapshotTargets: ReadonlyArray<string>
  readonly unrecoverableFiles: ReadonlyArray<UnrecoverableTargetEntry>
  readonly summaryReason?: string | undefined
}

function runGitSync(
  cwd: string,
  args: ReadonlyArray<string>
): { readonly ok: boolean; readonly stdout: string; readonly stderr: string } {
  try {
    const stdout = execFileSync("git", ["--no-optional-locks", ...args], {
      cwd,
      encoding: "utf8",
      timeout: GIT_CHECK_TIMEOUT_MS,
      maxBuffer: 256 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    })
    return { ok: true, stdout: stdout.trim(), stderr: "" }
  } catch (err) {
    const stderr =
      err && typeof err === "object" && "stderr" in err
        ? String((err as { readonly stderr?: unknown }).stderr ?? "").trim()
        : err instanceof Error
          ? err.message
          : String(err)
    return { ok: false, stdout: "", stderr }
  }
}

/**
 * Verifies whether `cwd` is genuinely inside a Git work tree.
 *
 * Fail-closed: NEVER treats empty output or a failed `git` invocation as a clean repository.
 */
export function inspectGitRepositoryState(cwd: string): GitRepositoryState {
  if (!cwd || cwd.trim().length === 0) {
    return { isGitRepo: false, reason: "Working directory is empty." }
  }
  const inside = runGitSync(cwd, ["rev-parse", "--is-inside-work-tree"])
  if (!inside.ok || inside.stdout !== "true") {
    return {
      isGitRepo: false,
      reason: inside.stderr || "Not inside a Git repository."
    }
  }
  const top = runGitSync(cwd, ["rev-parse", "--show-toplevel"])
  if (!top.ok || top.stdout.length === 0) {
    return {
      isGitRepo: false,
      reason: top.stderr || "Could not resolve Git repository root."
    }
  }
  let repoRoot = top.stdout
  try {
    repoRoot = fs.realpathSync(top.stdout)
  } catch {
    repoRoot = path.resolve(top.stdout)
  }
  return { isGitRepo: true, repoRoot }
}

const QUICK_DELETION_TOKEN_RE =
  /\b(?:rm|unlink|rmdir|shred|truncate|find|git|del|erase|rd|remove-item|ri|mv)\b/i

function splitShellStatements(command: string): ReadonlyArray<string> {
  const out: Array<string> = []
  let cur = ""
  let quote: "'" | '"' | null = null
  let escaped = false

  const flush = (): void => {
    const trimmed = cur.trim()
    if (trimmed.length > 0) out.push(trimmed)
    cur = ""
  }

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!
    if (escaped) {
      cur += ch
      escaped = false
      continue
    }
    if (quote === "'") {
      cur += ch
      if (ch === "'") quote = null
      continue
    }
    if (ch === "\\") {
      cur += ch
      escaped = true
      continue
    }
    if (quote === '"') {
      cur += ch
      if (ch === '"') quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === "\n" || ch === ";") {
      flush()
      continue
    }
    if (ch === "&" || ch === "|") {
      flush()
      if (command[i + 1] === ch) i += 1
      continue
    }
    cur += ch
  }
  flush()
  return out
}

function tokenizeSimpleShellSegment(segment: string): ReadonlyArray<string> {
  const tokens: Array<string> = []
  let cur = ""
  let quote: "'" | '"' | null = null
  let escaped = false
  let hasToken = false

  const flush = (): void => {
    if (hasToken) {
      tokens.push(cur)
      cur = ""
      hasToken = false
    }
  }

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!
    if (escaped) {
      cur += ch
      hasToken = true
      escaped = false
      continue
    }
    if (quote === "'") {
      if (ch === "'") {
        quote = null
      } else {
        cur += ch
      }
      hasToken = true
      continue
    }
    if (ch === "\\") {
      escaped = true
      hasToken = true
      continue
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null
      } else {
        cur += ch
      }
      hasToken = true
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (/\s/.test(ch)) {
      flush()
      continue
    }
    if (ch === ">" || ch === "<") {
      flush()
      // Skip redirection operator and let the next token be parsed normally
      if (segment[i + 1] === ch) i += 1
      continue
    }
    cur += ch
    hasToken = true
  }
  flush()
  return tokens
}

function stripLeadingWrappers(tokens: ReadonlyArray<string>): ReadonlyArray<string> {
  let idx = 0
  while (idx < tokens.length) {
    const tok = tokens[idx]!
    // Leading env var assignment (`FOO=bar rm ...`)
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx += 1
      continue
    }
    const base = path.basename(tok).toLowerCase().replace(/\.exe$/, "")
    if (base === "env" || base === "command" || base === "builtin" || base === "nohup" || base === "time") {
      idx += 1
      while (idx < tokens.length && (tokens[idx]!.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!))) {
        idx += 1
      }
      continue
    }
    if (base === "sudo") {
      idx += 1
      while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
        const flag = tokens[idx]!
        idx += 1
        if (flag === "-u" || flag === "-g" || flag === "-C") idx += 1
      }
      continue
    }
    break
  }
  return tokens.slice(idx)
}

function globSegmentToRegExp(pattern: string): RegExp {
  let rx = "^"
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!
    if (ch === "*") rx += ".*"
    else if (ch === "?") rx += "."
    else rx += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")
  }
  rx += "$"
  return new RegExp(rx)
}

function expandTargetPaths(
  rawArg: string,
  cwd: string,
  out: Set<string>,
  state: { truncated: boolean }
): void {
  const trimmed = rawArg.trim()
  if (!trimmed || trimmed === "/dev/null" || trimmed.startsWith("$") || trimmed.includes("$(")) {
    return
  }

  const candidates: Array<string> = []
  if (trimmed.includes("*") || trimmed.includes("?")) {
    const resolved = path.resolve(cwd, trimmed)
    const dir = path.dirname(resolved)
    const basePattern = path.basename(resolved)
    if (!dir.includes("*") && !dir.includes("?") && fs.existsSync(dir)) {
      try {
        const rx = globSegmentToRegExp(basePattern)
        for (const entry of fs.readdirSync(dir)) {
          if (rx.test(entry)) {
            candidates.push(path.join(dir, entry))
          }
        }
      } catch {
        // Ignore unreadable dir
      }
    }
  } else {
    candidates.push(path.resolve(cwd, trimmed))
  }

  const walk = (absPath: string, depth: number): void => {
    if (out.size >= MAX_EXPANDED_FILES) {
      state.truncated = true
      return
    }
    let st: fs.Stats
    try {
      st = fs.lstatSync(absPath)
    } catch {
      return
    }
    if (st.isSymbolicLink() || st.isFile()) {
      out.add(absPath)
      return
    }
    if (st.isDirectory()) {
      if (depth >= MAX_WALK_DEPTH) {
        state.truncated = true
        return
      }
      let entries: ReadonlyArray<fs.Dirent>
      try {
        entries = fs.readdirSync(absPath, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (entry.name === ".git") continue
        walk(path.join(absPath, entry.name), depth + 1)
        if (out.size >= MAX_EXPANDED_FILES) {
          state.truncated = true
          return
        }
      }
    }
  }

  for (const cand of candidates) {
    walk(cand, 0)
  }
}

/**
 * Parses a shell command string to identify file-deletion commands and resolve
 * existing regular files targeted for deletion or overwrite.
 */
export function extractShellDeletionTargets(command: string, cwd: string): ShellDeletionAnalysis {
  if (!command || !QUICK_DELETION_TOKEN_RE.test(command)) {
    return {
      hasDeletionCommand: false,
      deletionTargets: [],
      snapshotTargets: [],
      truncated: false
    }
  }

  let hasDeletionCommand = false
  const deletionFiles = new Set<string>()
  const snapshotFiles = new Set<string>()
  const state = { truncated: false }

  const queue: Array<string> = [...splitShellStatements(command)]
  let processed = 0
  while (queue.length > 0 && processed < 64) {
    processed += 1
    const stmt = queue.shift()!
    const rawTokens = tokenizeSimpleShellSegment(stmt)
    const tokens = stripLeadingWrappers(rawTokens)
    if (tokens.length === 0) continue

    const cmdBase = path.basename(tokens[0]!).toLowerCase().replace(/\.exe$/, "")

    // Unwrap nested `sh -c "..."`, `bash -lc "..."`, `zsh -c "..."`, `cmd /c "..."`
    if (cmdBase === "sh" || cmdBase === "bash" || cmdBase === "zsh" || cmdBase === "dash") {
      for (let i = 1; i < tokens.length - 1; i += 1) {
        if (/^-[a-zA-Z]*c$/.test(tokens[i]!)) {
          for (const inner of splitShellStatements(tokens[i + 1]!)) {
            queue.push(inner)
          }
          break
        }
      }
      continue
    }
    if (cmdBase === "cmd") {
      for (let i = 1; i < tokens.length - 1; i += 1) {
        if (tokens[i]!.toLowerCase() === "/c") {
          for (const inner of splitShellStatements(tokens.slice(i + 1).join(" "))) {
            queue.push(inner)
          }
          break
        }
      }
      continue
    }

    if (
      cmdBase === "rm" ||
      cmdBase === "unlink" ||
      cmdBase === "rmdir" ||
      cmdBase === "shred" ||
      cmdBase === "del" ||
      cmdBase === "erase" ||
      cmdBase === "rd" ||
      cmdBase === "remove-item" ||
      cmdBase === "ri"
    ) {
      hasDeletionCommand = true
      let endOfFlags = false
      for (let i = 1; i < tokens.length; i += 1) {
        const arg = tokens[i]!
        if (!endOfFlags && arg === "--") {
          endOfFlags = true
          continue
        }
        if (
          !endOfFlags &&
          (arg.startsWith("-") ||
            ((cmdBase === "del" || cmdBase === "erase" || cmdBase === "rd" || cmdBase === "rmdir") &&
              /^\/[a-zA-Z]$/.test(arg)))
        ) {
          continue
        }
        expandTargetPaths(arg, cwd, deletionFiles, state)
      }
      continue
    }

    if (cmdBase === "truncate") {
      hasDeletionCommand = true
      let endOfFlags = false
      for (let i = 1; i < tokens.length; i += 1) {
        const arg = tokens[i]!
        if (!endOfFlags && arg === "--") {
          endOfFlags = true
          continue
        }
        if (!endOfFlags && (arg === "-s" || arg === "--size" || arg === "-r" || arg === "--reference")) {
          i += 1
          continue
        }
        if (!endOfFlags && arg.startsWith("-")) continue
        expandTargetPaths(arg, cwd, deletionFiles, state)
      }
      continue
    }

    if (cmdBase === "find" && tokens.includes("-delete")) {
      hasDeletionCommand = true
      let foundRoot = false
      for (let i = 1; i < tokens.length; i += 1) {
        const arg = tokens[i]!
        if (arg.startsWith("-") || arg === "(" || arg === "!") break
        foundRoot = true
        expandTargetPaths(arg, cwd, deletionFiles, state)
      }
      if (!foundRoot) {
        expandTargetPaths(".", cwd, deletionFiles, state)
      }
      continue
    }

    if (cmdBase === "git" && tokens.length >= 2) {
      // Skip global git options (`git -C dir clean -fd`)
      let subIdx = 1
      let gitCwd = cwd
      while (subIdx < tokens.length && tokens[subIdx]!.startsWith("-")) {
        const opt = tokens[subIdx]!
        subIdx += 1
        if (opt === "-C" && subIdx < tokens.length) {
          gitCwd = path.resolve(cwd, tokens[subIdx]!)
          subIdx += 1
        } else if (opt === "-c" || opt === "--git-dir" || opt === "--work-tree") {
          subIdx += 1
        }
      }
      const sub = tokens[subIdx]?.toLowerCase()
      const subArgs = tokens.slice(subIdx + 1)
      if (sub === "clean") {
        const isDryRun = subArgs.some((a) => a === "-n" || a === "--dry-run")
        const isForce = subArgs.some((a) => a === "--force" || /^-[a-zA-Z]*f/.test(a))
        if (isForce && !isDryRun) {
          hasDeletionCommand = true
          const pathspecs = subArgs.filter((a) => !a.startsWith("-") && a !== "--")
          if (pathspecs.length > 0) {
            for (const p of pathspecs) expandTargetPaths(p, gitCwd, deletionFiles, state)
          } else {
            expandTargetPaths(".", gitCwd, deletionFiles, state)
          }
        }
      } else if (sub === "reset" && subArgs.includes("--hard")) {
        hasDeletionCommand = true
        expandTargetPaths(".", gitCwd, deletionFiles, state)
      } else if (sub === "checkout" || sub === "restore") {
        const dashDash = subArgs.indexOf("--")
        const pathspecs =
          dashDash >= 0
            ? subArgs.slice(dashDash + 1)
            : sub === "restore"
              ? subArgs.filter((a) => !a.startsWith("-"))
              : []
        if (pathspecs.length > 0) {
          hasDeletionCommand = true
          for (const p of pathspecs) expandTargetPaths(p, gitCwd, deletionFiles, state)
        }
      }
      continue
    }

    if (cmdBase === "mv") {
      // Snapshot an existing destination file if `mv` will overwrite it
      const positional: Array<string> = []
      let endOfFlags = false
      for (let i = 1; i < tokens.length; i += 1) {
        const arg = tokens[i]!
        if (!endOfFlags && arg === "--") {
          endOfFlags = true
          continue
        }
        if (!endOfFlags && arg.startsWith("-")) continue
        positional.push(arg)
      }
      if (positional.length >= 2) {
        const dst = path.resolve(cwd, positional[positional.length - 1]!)
        try {
          if (fs.lstatSync(dst).isFile()) {
            snapshotFiles.add(dst)
          }
        } catch {
          // Destination does not exist yet
        }
      }
    }
  }

  for (const f of deletionFiles) {
    snapshotFiles.add(f)
  }

  return {
    hasDeletionCommand,
    deletionTargets: [...deletionFiles],
    snapshotTargets: [...snapshotFiles],
    truncated: state.truncated
  }
}

/**
 * Checks whether each target file can be recovered cleanly from Git `HEAD`.
 *
 * A file is Git-recoverable ONLY if `cwd` is verified to be inside a Git work tree
 * (`git rev-parse --is-inside-work-tree` === `"true"`), the file lies inside that
 * repository root, the file exists in `HEAD`, AND it has zero staged or unstaged
 * changes relative to `HEAD`.
 */
export function inspectFileGitRecoverability(
  cwd: string,
  targetFiles: ReadonlyArray<string>
): FileRecoverabilityReport {
  const existingFiles: Array<string> = []
  for (const raw of targetFiles) {
    const abs = path.resolve(cwd, raw)
    try {
      const st = fs.lstatSync(abs)
      if (st.isFile() || st.isSymbolicLink()) {
        existingFiles.push(abs)
      }
    } catch {
      // Non-existent target does not need recovery
    }
  }

  if (existingFiles.length === 0) {
    return {
      isGitRepo: false,
      existingFiles: [],
      recoverableFiles: [],
      unrecoverableFiles: [],
      truncated: false
    }
  }

  const repoState = inspectGitRepositoryState(cwd)
  const formatDisplay = (absPath: string): string => {
    const rel = path.relative(cwd, absPath)
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : absPath
  }

  if (!repoState.isGitRepo || !repoState.repoRoot) {
    return {
      isGitRepo: false,
      existingFiles,
      recoverableFiles: [],
      unrecoverableFiles: existingFiles.map((filePath) => ({
        filePath,
        displayPath: formatDisplay(filePath),
        reason: "not_a_git_repository" as const
      })),
      truncated: false
    }
  }

  const repoRoot = repoState.repoRoot
  const recoverableFiles: Array<string> = []
  const unrecoverableFiles: Array<UnrecoverableTargetEntry> = []

  for (const absPath of existingFiles) {
    let realTarget = absPath
    try {
      realTarget = fs.realpathSync(absPath)
    } catch {
      realTarget = absPath
    }
    const relToRepo = path.relative(repoRoot, realTarget)
    if (!relToRepo || relToRepo.startsWith("..") || path.isAbsolute(relToRepo)) {
      unrecoverableFiles.push({
        filePath: absPath,
        displayPath: formatDisplay(absPath),
        reason: "outside_git_repo"
      })
      continue
    }

    const posixRel = relToRepo.split(path.sep).join("/")
    const inHead = runGitSync(repoRoot, ["cat-file", "-e", `HEAD:${posixRel}`])
    if (!inHead.ok) {
      unrecoverableFiles.push({
        filePath: absPath,
        displayPath: formatDisplay(absPath),
        reason: "not_committed_in_head"
      })
      continue
    }

    const worktreeClean = runGitSync(repoRoot, ["diff", "--quiet", "HEAD", "--", posixRel])
    const indexClean = runGitSync(repoRoot, ["diff", "--cached", "--quiet", "HEAD", "--", posixRel])
    if (!worktreeClean.ok || !indexClean.ok) {
      unrecoverableFiles.push({
        filePath: absPath,
        displayPath: formatDisplay(absPath),
        reason: "modified_from_head"
      })
      continue
    }

    recoverableFiles.push(absPath)
  }

  return {
    isGitRepo: true,
    repoRoot,
    existingFiles,
    recoverableFiles,
    unrecoverableFiles,
    truncated: false
  }
}

/**
 * Combined fast check for shell deletion commands: parses deletion targets, checks
 * real Git recoverability (never treating an empty/failing git check as clean), and
 * produces a clear user-facing safety reason when existing files cannot be recovered.
 */
export function checkShellDeletionRecoverability(
  command: string,
  cwd: string
): ShellDeletionRecoveryCheck {
  const analysis = extractShellDeletionTargets(command, cwd)
  if (!analysis.hasDeletionCommand || analysis.deletionTargets.length === 0) {
    return {
      hasDeletionCommand: analysis.hasDeletionCommand,
      isGitRepo: false,
      snapshotTargets: analysis.snapshotTargets,
      unrecoverableFiles: []
    }
  }

  const report = inspectFileGitRecoverability(cwd, analysis.deletionTargets)
  if (report.unrecoverableFiles.length === 0) {
    return {
      hasDeletionCommand: true,
      isGitRepo: report.isGitRepo,
      repoRoot: report.repoRoot,
      snapshotTargets: analysis.snapshotTargets,
      unrecoverableFiles: []
    }
  }

  const previewPaths = report.unrecoverableFiles
    .slice(0, 4)
    .map((u) => `'${u.displayPath}'`)
    .join(", ")
  const moreSuffix =
    report.unrecoverableFiles.length > 4
      ? ` (+${report.unrecoverableFiles.length - 4} more)`
      : ""

  const summaryReason = !report.isGitRepo
    ? `Not a Git repository — deleting ${previewPaths}${moreSuffix} cannot be recovered via Git. Preserve or back up before deleting, or confirm explicitly.`
    : `Unrecoverable file deletion — ${previewPaths}${moreSuffix} cannot be recovered from Git HEAD (untracked, ignored, outside repo, or modified). Confirm explicitly before deleting.`

  return {
    hasDeletionCommand: true,
    isGitRepo: report.isGitRepo,
    repoRoot: report.repoRoot,
    snapshotTargets: analysis.snapshotTargets,
    unrecoverableFiles: report.unrecoverableFiles,
    summaryReason
  }
}
