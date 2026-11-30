// Firm reason: 6 (Electron main-process Git status, unified diff, and staging service).
import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const GIT_TIMEOUT_MS = 8_000
const MAX_DIFF_CHARS = 180_000

export type GitChangeKind = "modified" | "added" | "deleted" | "renamed" | "untracked"

export interface GitChangedFile {
  readonly path: string
  readonly status: GitChangeKind
  readonly staged: boolean
  readonly unstaged: boolean
  readonly additions: number
  readonly deletions: number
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
  const inside = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"])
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

  const [branchRes, statusRes, unstagedStatRes, stagedStatRes] = await Promise.all([
    runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(cwd, ["status", "--porcelain=v1", "-z", "-uall"]),
    runGit(cwd, ["diff", "--numstat"]),
    runGit(cwd, ["diff", "--cached", "--numstat"])
  ])

  const branch = branchRes.ok ? branchRes.stdout.trim() : ""
  const unstagedStats = unstagedStatRes.ok ? parseNumstat(unstagedStatRes.stdout) : new Map()
  const stagedStats = stagedStatRes.ok ? parseNumstat(stagedStatRes.stdout) : new Map()

  const files: Array<GitChangedFile> = []
  const tokens = statusRes.stdout.split("\0")
  for (let i = 0; i < tokens.length; i++) {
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
    let additions = (u?.add ?? 0) + (s?.add ?? 0)
    const deletions = (u?.del ?? 0) + (s?.del ?? 0)

    if (status === "untracked" && additions === 0) {
      try {
        const full = path.join(cwd, rawPath)
        const stat = fs.statSync(full)
        if (stat.isFile() && stat.size <= 128 * 1024) {
          const text = fs.readFileSync(full, "utf8")
          if (!text.includes("\0")) {
            additions = text.length === 0 ? 0 : text.split("\n").length
          }
        }
      } catch {
        // ignore unreadable untracked files
      }
    }

    files.push({
      path: rawPath,
      status,
      staged,
      unstaged,
      additions,
      deletions
    })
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
    files: files.slice(0, 250)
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
        const canonRoot = fs.realpathSync(path.resolve(cwd))
        const canonFile = fs.realpathSync(full)
        if (canonFile.startsWith(canonRoot + path.sep)) {
          const stat = fs.statSync(canonFile)
          if (stat.isFile() && stat.size <= 128 * 1024) {
            const text = fs.readFileSync(canonFile, "utf8")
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
      } catch {
        // ignore
      }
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
