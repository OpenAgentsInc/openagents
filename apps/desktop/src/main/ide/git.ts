// Firm reason: 6 (Electron main-process Git status, unified diff, and staging service).
import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

const GIT_TIMEOUT_MS = 8_000
const MAX_DIFF_CHARS = 180_000
const MAX_REVIEW_FILES = 250
const MAX_UNTRACKED_LINECOUNT_FILES = 50
const MAX_UNTRACKED_LINECOUNT_BYTES = 128 * 1024

export type GitChangeKind = "modified" | "added" | "deleted" | "renamed" | "untracked"

export interface GitChangedFile {
  readonly path: string
  readonly status: GitChangeKind
  readonly staged: boolean
  readonly unstaged: boolean
  readonly additions: number
  readonly deletions: number
  readonly isDirectory?: boolean | undefined
}

export interface GitReviewSnapshot {
  readonly isGitRepo: boolean
  readonly cwd: string
  readonly branch: string
  readonly totalAdditions: number
  readonly totalDeletions: number
  readonly files: ReadonlyArray<GitChangedFile>
  readonly error?: string | undefined
}

function runGit(
  cwd: string,
  args: ReadonlyArray<string>
): Promise<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      "git",
      [...args],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, stdout: String(stdout ?? ""), stderr: String(stderr ?? err.message) })
          return
        }
        resolve({ ok: true, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") })
      }
    )
  })
}

function parseNumstat(raw: string): Map<string, { readonly add: number; readonly del: number }> {
  const map = new Map<string, { readonly add: number; readonly del: number }>()
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue
    const parts = line.split("\t")
    if (parts.length < 3) continue
    const add = parts[0] === "-" ? 0 : Number.parseInt(parts[0]!, 10) || 0
    const del = parts[1] === "-" ? 0 : Number.parseInt(parts[1]!, 10) || 0
    const file = parts.slice(2).join("\t")
    const prev = map.get(file)
    map.set(file, {
      add: (prev?.add ?? 0) + add,
      del: (prev?.del ?? 0) + del
    })
  }
  return map
}

function classifyStatus(x: string, y: string): GitChangeKind {
  if (x === "?" && y === "?") return "untracked"
  if (x === "R" || y === "R") return "renamed"
  if (x === "A" || y === "A") return "added"
  if (x === "D" || y === "D") return "deleted"
  return "modified"
}

export async function getGitReviewSnapshot(cwd: string): Promise<GitReviewSnapshot> {
  const inside = await runGit(cwd, ["--no-optional-locks", "rev-parse", "--is-inside-work-tree"])
  if (!inside.ok || inside.stdout.trim() !== "true") {
    return {
      isGitRepo: false,
      cwd,
      branch: "",
      totalAdditions: 0,
      totalDeletions: 0,
      files: []
    }
  }

  // Use `-unormal` so large untracked directories (e.g. build/ or leftover
  // workspace trees with tens of thousands of files) collapse to directory entries instead
  // of enumerating every nested file.
  const [branchRes, statusRes, unstagedStatRes, stagedStatRes] = await Promise.all([
    runGit(cwd, ["--no-optional-locks", "rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(cwd, ["--no-optional-locks", "status", "--porcelain=v1", "-z", "-unormal"]),
    runGit(cwd, ["--no-optional-locks", "diff", "--numstat"]),
    runGit(cwd, ["--no-optional-locks", "diff", "--cached", "--numstat"])
  ])

  const branch = branchRes.ok ? branchRes.stdout.trim() : ""
  const unstagedStats = unstagedStatRes.ok ? parseNumstat(unstagedStatRes.stdout) : new Map()
  const stagedStats = stagedStatRes.ok ? parseNumstat(stagedStatRes.stdout) : new Map()

  const files: Array<GitChangedFile> = []
  const untrackedToCount: Array<{ readonly index: number; readonly full: string }> = []
  const tokens = statusRes.stdout.split("\0")
  for (let i = 0; i < tokens.length; i++) {
    if (files.length >= MAX_REVIEW_FILES) break
    const entry = tokens[i]
    if (!entry || entry.length < 3) continue
    const x = entry[0]!
    const y = entry[1]!
    const rawPath = entry.slice(3)
    // For renames in -z porcelain, the next NUL token is the original path.
    if (x === "R" || x === "C") {
      i += 1
    }
    const status = classifyStatus(x, y)
    const staged = x !== " " && x !== "?"
    const unstaged = y !== " " || status === "untracked"
    const u = unstagedStats.get(rawPath)
    const s = stagedStats.get(rawPath)
    const additions = (u?.add ?? 0) + (s?.add ?? 0)
    const deletions = (u?.del ?? 0) + (s?.del ?? 0)

    const idx = files.length
    files.push({
      path: rawPath,
      status,
      staged,
      unstaged,
      additions,
      deletions,
      ...(rawPath.endsWith("/") ? { isDirectory: true } : {})
    })

    if (
      status === "untracked" &&
      additions === 0 &&
      !rawPath.endsWith("/") &&
      untrackedToCount.length < MAX_UNTRACKED_LINECOUNT_FILES
    ) {
      untrackedToCount.push({ index: idx, full: path.join(cwd, rawPath) })
    }
  }

  // Flag directories and git submodules (gitlinks) so UI file lists skip non-regular files
  // while preserving collapsed untracked directory entries for IDE git status.
  await Promise.all(
    files.map(async (f, index) => {
      if (f.isDirectory || f.status === "deleted") return
      try {
        const st = await fs.promises.lstat(path.join(cwd, f.path))
        if (st.isDirectory()) {
          files[index] = { ...files[index]!, isDirectory: true }
        }
      } catch {
        // leave unchanged
      }
    })
  )

  // Count lines asynchronously (never blocking the Electron main thread with sync I/O)
  // and only for the bounded set of visible untracked files.
  if (untrackedToCount.length > 0) {
    await Promise.all(
      untrackedToCount.map(async ({ index, full }) => {
        if (files[index]?.isDirectory) return
        try {
          const stat = await fs.promises.stat(full)
          if (stat.isFile() && stat.size <= MAX_UNTRACKED_LINECOUNT_BYTES) {
            const text = await fs.promises.readFile(full, "utf8")
            if (!text.includes("\0")) {
              const additions = text.length === 0 ? 0 : text.split("\n").length
              const cur = files[index]!
              files[index] = { ...cur, additions }
            }
          }
        } catch (err) { recordNonFatalError("desktop/git", err, "read-untracked-file") }
      })
    )
  }

  let totalAdditions = 0
  let totalDeletions = 0
  for (const f of files) {
    totalAdditions += f.additions
    totalDeletions += f.deletions
  }

  return {
    isGitRepo: true,
    cwd,
    branch,
    totalAdditions,
    totalDeletions,
    files
  }
}

export async function getGitFileDiff(
  cwd: string,
  relPath: string,
  mode: "working" | "staged" = "working"
): Promise<{ readonly ok: boolean; readonly path: string; readonly patch: string; readonly truncated: boolean; readonly error?: string }> {
  const clean = relPath.trim()
  if (!clean) {
    return { ok: false, path: relPath, patch: "", truncated: false, error: "Empty file path." }
  }

  const args =
    mode === "staged"
      ? ["diff", "--cached", "--no-color", "--", clean]
      : ["diff", "--no-color", "--", clean]

  const res = await runGit(cwd, args)
  let patch = res.stdout

  // If working diff is empty, check cached diff or synthesize unified diff for untracked file.
  if (!patch.trim() && mode === "working") {
    const cached = await runGit(cwd, ["diff", "--cached", "--no-color", "--", clean])
    if (cached.ok && cached.stdout.trim()) {
      patch = cached.stdout
    } else {
      try {
        const full = path.resolve(cwd, clean)
        const [canonRoot, canonFile] = await Promise.all([
          fs.promises.realpath(path.resolve(cwd)),
          fs.promises.realpath(full)
        ])
        if (canonFile.startsWith(canonRoot + path.sep)) {
          const stat = await fs.promises.stat(canonFile)
          if (stat.isFile() && stat.size <= MAX_UNTRACKED_LINECOUNT_BYTES) {
            const text = await fs.promises.readFile(canonFile, "utf8")
            if (!text.includes("\0")) {
              const lines = text.split("\n")
              patch = [
                `diff --git a/${clean} b/${clean}`,
                `new file mode 100644`,
                `--- /dev/null`,
                `+++ b/${clean}`,
                `@@ -0,0 +1,${lines.length} @@`,
                ...lines.map((l) => `+${l}`)
              ].join("\n")
            }
          }
        }
      } catch (err) { recordNonFatalError("desktop/git", err, "read-untracked-diff") }
    }
  }

  const truncated = patch.length > MAX_DIFF_CHARS
  return {
    ok: true,
    path: clean,
    patch: truncated ? `${patch.slice(0, MAX_DIFF_CHARS)}\n... (diff truncated)` : patch,
    truncated
  }
}

export async function stageGitFile(cwd: string, relPath: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const res = await runGit(cwd, ["add", "--", relPath])
  return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() || "git add failed" }
}

export async function unstageGitFile(cwd: string, relPath: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const res = await runGit(cwd, ["reset", "HEAD", "--", relPath])
  return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() || "git reset failed" }
}

export async function stageAllGitFiles(cwd: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const res = await runGit(cwd, ["add", "-A"])
  return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() || "git add -A failed" }
}

export async function unstageAllGitFiles(cwd: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const res = await runGit(cwd, ["reset", "HEAD"])
  return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() || "git reset HEAD failed" }
}

export async function discardGitFile(
  cwd: string,
  relPath: string,
  status: string
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const clean = relPath.trim()
  if (!clean) return { ok: false, error: "Empty file path." }
  if (status === "untracked") {
    try {
      const canonRoot = fs.realpathSync(path.resolve(cwd))
      const candidate = fs.realpathSync(path.resolve(canonRoot, clean))
      if (!candidate.startsWith(canonRoot + path.sep)) {
        return { ok: false, error: "File outside workspace." }
      }
      fs.rmSync(candidate, { force: true })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
  const res = await runGit(cwd, ["checkout", "--", clean])
  return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() || "git checkout failed" }
}

export async function commitGitChanges(
  cwd: string,
  message: string
): Promise<{ readonly ok: boolean; readonly output?: string; readonly error?: string }> {
  const cleanMsg = message.trim()
  if (!cleanMsg) return { ok: false, error: "Commit message is required." }
  const res = await runGit(cwd, ["commit", "-m", cleanMsg])
  return res.ok
    ? { ok: true, output: res.stdout.trim() }
    : { ok: false, error: res.stderr.trim() || res.stdout.trim() || "git commit failed" }
}

export async function initGitRepository(cwd: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const res = await runGit(cwd, ["init"])
  return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() || "git init failed" }
}

export interface GitWorktreeEntry {
  readonly path: string
  readonly branch: string
  readonly head: string
  readonly isCurrent: boolean
}

export async function listGitWorktreesAndBranches(cwd: string): Promise<{
  readonly isGitRepo: boolean
  readonly currentBranch: string
  readonly branches: ReadonlyArray<string>
  readonly worktrees: ReadonlyArray<GitWorktreeEntry>
}> {
  const inside = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"])
  if (!inside.ok || inside.stdout.trim() !== "true") {
    return { isGitRepo: false, currentBranch: "", branches: [], worktrees: [] }
  }
  const [branchRes, allBranchesRes, wtRes] = await Promise.all([
    runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(cwd, ["branch", "--format=%(refname:short)"]),
    runGit(cwd, ["worktree", "list", "--porcelain"])
  ])
  const canonCwd = (() => {
    try {
      return fs.realpathSync(path.resolve(cwd))
    } catch {
      return path.resolve(cwd)
    }
  })()
  const branches = allBranchesRes.ok
    ? allBranchesRes.stdout
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 60)
    : []

  const worktrees: Array<GitWorktreeEntry> = []
  if (wtRes.ok) {
    let curPath = ""
    let curHead = ""
    let curBranch = ""
    const flush = () => {
      if (!curPath) return
      let resolved = curPath
      try {
        resolved = fs.realpathSync(curPath)
      } catch (err) { recordNonFatalError("desktop/git", err, "realpath-worktree") }
      worktrees.push({
        path: resolved,
        branch: curBranch || "(detached)",
        head: curHead.slice(0, 8),
        isCurrent: resolved === canonCwd
      })
      curPath = ""
      curHead = ""
      curBranch = ""
    }
    for (const line of wtRes.stdout.split("\n")) {
      if (!line.trim()) {
        flush()
        continue
      }
      if (line.startsWith("worktree ")) curPath = line.slice(9).trim()
      else if (line.startsWith("HEAD ")) curHead = line.slice(5).trim()
      else if (line.startsWith("branch ")) curBranch = line.slice(7).trim().replace(/^refs\/heads\//, "")
    }
    flush()
  }

  return {
    isGitRepo: true,
    currentBranch: branchRes.ok ? branchRes.stdout.trim() : "",
    branches,
    worktrees: worktrees.slice(0, 30)
  }
}

export async function switchGitBranch(
  cwd: string,
  branch: string
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const clean = branch.trim()
  if (!clean) return { ok: false, error: "Branch name is required." }
  if (clean.startsWith("-")) {
    return { ok: false, error: "Invalid branch name: cannot start with '-'." }
  }
  const res = await runGit(cwd, ["switch", "--", clean])
  return res.ok ? { ok: true } : { ok: false, error: res.stderr.trim() || "git switch failed" }
}

export async function createGitWorktree(
  cwd: string,
  branchName: string
): Promise<{ readonly ok: boolean; readonly path?: string; readonly branch?: string; readonly error?: string }> {
  const rawTrimmed = branchName.trim()
  if (!rawTrimmed) return { ok: false, error: "Worktree branch name is required." }
  if (rawTrimmed.startsWith("-")) {
    return { ok: false, error: "Invalid worktree branch name: cannot start with '-'." }
  }
  const clean = rawTrimmed.replace(/[^a-zA-Z0-9._/-]/g, "-")
  if (!clean || clean.startsWith("-")) {
    return { ok: false, error: "Invalid worktree branch name: cannot start with '-'." }
  }
  const slug = clean.replace(/[/]+/g, "-").slice(0, 48)
  const canonRoot = (() => {
    try {
      return fs.realpathSync(path.resolve(cwd))
    } catch {
      return path.resolve(cwd)
    }
  })()
  const parent = path.dirname(canonRoot)
  const base = path.basename(canonRoot)
  const targetDir = path.join(parent, `${base}-wt-${slug}`)
  if (fs.existsSync(targetDir)) {
    return { ok: false, error: `Worktree directory already exists: ${targetDir}` }
  }
  const res = await runGit(canonRoot, ["worktree", "add", "-b", clean, "--", targetDir])
  if (!res.ok) {
    return { ok: false, error: res.stderr.trim() || "git worktree add failed" }
  }
  return { ok: true, path: targetDir, branch: clean }
}
