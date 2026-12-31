import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  CreateWorktreeResult,
  GitChangedFile,
  GitDiffSnapshot,
  GitWorktreeEntry,
  WorkspaceDirectoryEntry,
  WorkspaceDirectoryListResult,
  WorkspaceGitInfo,
} from "@openagentsinc/app-contracts";

function runGit(cwd: string, args: readonly string[], timeoutMs = 4000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd, timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr || err.message || "git command failed").trim()));
        return;
      }
      resolve(String(stdout ?? ""));
    });
  });
}

export function isValidGitRefName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.startsWith("-") || trimmed.includes("..") || trimmed.includes("\0")) {
    return false;
  }
  return /^[a-zA-Z0-9._/@-]+$/.test(trimmed);
}

export function normalizeGitRemoteToHttps(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const sshMatch = s.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
  if (sshMatch) {
    return `https://${sshMatch[1]}/${sshMatch[2]}`;
  }
  const sshProtoMatch = s.match(/^ssh:\/\/git@([^/]+)\/(.+?)(?:\.git)?$/);
  if (sshProtoMatch) {
    return `https://${sshProtoMatch[1]}/${sshProtoMatch[2]}`;
  }
  if (/^https?:\/\//i.test(s)) {
    return s.replace(/\.git$/i, "");
  }
  return null;
}

export async function inspectWorkspace(cwd: string): Promise<WorkspaceGitInfo> {
  const fallback: WorkspaceGitInfo = {
    cwd,
    isGitRepo: false,
    repoRoot: null,
    branch: null,
    branches: [],
    dirtyCount: 0,
    isWorktree: false,
    remoteUrl: null,
  };

  if (!cwd || !fs.existsSync(cwd)) {
    return fallback;
  }

  let repoRoot: string;
  try {
    repoRoot = (await runGit(cwd, ["rev-parse", "--show-toplevel"])).trim();
    if (!repoRoot) return fallback;
  } catch {
    return fallback;
  }

  let isWorktree = false;
  try {
    const dotGit = path.join(repoRoot, ".git");
    isWorktree = fs.statSync(dotGit).isFile();
  } catch {
    isWorktree = false;
  }

  const [branchRes, branchesRes, statusRes, remoteRes] = await Promise.allSettled([
    runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(cwd, ["branch", "--format=%(refname:short)"]),
    runGit(cwd, ["status", "--porcelain"]),
    runGit(cwd, ["remote", "get-url", "origin"]),
  ]);

  const branch =
    branchRes.status === "fulfilled" ? branchRes.value.trim() || null : null;
  const branches =
    branchesRes.status === "fulfilled"
      ? branchesRes.value
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
  const dirtyCount =
    statusRes.status === "fulfilled"
      ? statusRes.value
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean).length
      : 0;
  const remoteUrl =
    remoteRes.status === "fulfilled"
      ? normalizeGitRemoteToHttps(remoteRes.value)
      : null;

  return {
    cwd,
    isGitRepo: true,
    repoRoot,
    branch,
    branches,
    dirtyCount,
    isWorktree,
    remoteUrl,
  };
}

export async function switchGitBranch(
  cwd: string,
  branch: string,
  create = false,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  if (!cwd || !fs.existsSync(cwd)) {
    return { ok: false, error: "Working directory does not exist" };
  }
  const trimmed = branch.trim();
  if (!isValidGitRefName(trimmed)) {
    return { ok: false, error: "Invalid git branch name" };
  }
  try {
    await runGit(cwd, create ? ["checkout", "-b", trimmed] : ["checkout", trimmed], 8000);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : create
            ? "Failed to create git branch"
            : "Failed to switch git branch",
    };
  }
}

export async function createGitWorktree(
  cwd: string,
  baseBranch?: string,
): Promise<CreateWorktreeResult> {
  if (!cwd || !fs.existsSync(cwd)) {
    return { ok: false, error: "Working directory does not exist" };
  }
  let repoRoot: string;
  try {
    repoRoot = (await runGit(cwd, ["rev-parse", "--show-toplevel"])).trim();
  } catch {
    return { ok: false, error: "Not a git repository" };
  }

  const repoName = path.basename(repoRoot).replace(/[^a-zA-Z0-9._-]/g, "-") || "repo";
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const rand = Math.random().toString(36).slice(2, 6);
  const branch = `oa/${stamp}-${rand}`;
  const worktreesRoot = path.join(os.homedir(), ".openagents", "worktrees", repoName);
  fs.mkdirSync(worktreesRoot, { recursive: true });
  const worktreePath = path.join(worktreesRoot, `${stamp}-${rand}`);

  const args = ["worktree", "add", "-b", branch, worktreePath];
  if (baseBranch && isValidGitRefName(baseBranch)) {
    args.push(baseBranch.trim());
  }

  try {
    await runGit(repoRoot, args, 15_000);
    return { ok: true, worktreePath, branch };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to create git worktree",
    };
  }
}

const IGNORED_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  "target",
  ".cache",
  "Pods",
  "DerivedData",
]);

/**
 * Lists relative workspace file paths for `@file` composer autocomplete.
 * Uses `git ls-files` when inside a repo for speed, falling back to a bounded directory walk.
 */
export async function listWorkspaceFiles(
  cwd: string,
  query = "",
  limit = 60,
): Promise<readonly string[]> {
  if (!cwd || !fs.existsSync(cwd)) return [];
  const cap = Math.max(1, Math.min(limit, 200));
  const needle = query.trim().toLowerCase();

  let candidates: string[] = [];
  try {
    const out = await runGit(cwd, ["ls-files", "--cached", "--others", "--exclude-standard"], 4000);
    candidates = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  } catch {
    // Non-git fallback: bounded BFS walk.
    const queue: string[] = [""];
    while (queue.length > 0 && candidates.length < 2500) {
      const rel = queue.shift()!;
      const abs = rel ? path.join(cwd, rel) : cwd;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(abs, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (IGNORED_SCAN_DIRS.has(entry.name)) continue;
        const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          queue.push(nextRel);
        } else {
          candidates.push(nextRel);
        }
      }
    }
  }

  if (!needle) return candidates.slice(0, cap);

  const scored: Array<{ path: string; score: number }> = [];
  for (const p of candidates) {
    const lower = p.toLowerCase();
    const base = path.basename(lower);
    if (base.startsWith(needle)) {
      scored.push({ path: p, score: 3 });
    } else if (base.includes(needle)) {
      scored.push({ path: p, score: 2 });
    } else if (lower.includes(needle)) {
      scored.push({ path: p, score: 1 });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length);
  return scored.slice(0, cap).map((s) => s.path);
}

const MAX_DIRECTORY_ENTRIES = 500;

/**
 * Lists immediate children of a workspace directory for the file viewer
 * breadcrumb folder browser. Directories sort first, followed by files,
 * both case-insensitively.
 */
export function listWorkspaceDirectory(dirPath: string): WorkspaceDirectoryListResult {
  if (typeof dirPath !== "string" || !dirPath.trim()) {
    return { ok: false, resolvedPath: "", entries: [], error: "Directory path is empty." };
  }
  const resolved = path.resolve(dirPath.trim().replace(/^~(?=\/|$)/, os.homedir()));
  if (!fs.existsSync(resolved)) {
    return { ok: false, resolvedPath: resolved, entries: [], error: "Directory does not exist." };
  }
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return {
        ok: false,
        resolvedPath: resolved,
        entries: [],
        error: "Path is not a directory.",
      };
    }
    const rawEntries = fs.readdirSync(resolved, { withFileTypes: true });
    const entries: WorkspaceDirectoryEntry[] = [];
    for (const entry of rawEntries) {
      if (entry.name === ".git") continue;
      const fullPath = path.join(resolved, entry.name);
      let isDirectory = entry.isDirectory();
      if (!isDirectory && entry.isSymbolicLink()) {
        try {
          isDirectory = fs.statSync(fullPath).isDirectory();
        } catch {
          isDirectory = false;
        }
      }
      entries.push({
        name: entry.name,
        path: fullPath,
        isDirectory,
      });
    }
    entries.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
    const truncated = entries.length > MAX_DIRECTORY_ENTRIES;
    return {
      ok: true,
      resolvedPath: resolved,
      entries: truncated ? entries.slice(0, MAX_DIRECTORY_ENTRIES) : entries,
      truncated: truncated || undefined,
    };
  } catch (err) {
    return {
      ok: false,
      resolvedPath: resolved,
      entries: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function assertSafeRelativePath(cwd: string, filePath: string): string {
  const clean = filePath.trim();
  if (!clean || clean.includes("\0") || path.isAbsolute(clean)) {
    throw new Error("Invalid relative file path");
  }
  const resolvedRoot = path.resolve(cwd);
  const resolvedTarget = path.resolve(resolvedRoot, clean);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error("Path escapes workspace root");
  }
  return clean;
}

function parseNumstatMap(raw: string): Map<string, { additions: number; deletions: number }> {
  const map = new Map<string, { additions: number; deletions: number }>();
  for (const line of raw.split(/\r?\n/)) {
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const adds = Number.parseInt(parts[0]!, 10);
    const dels = Number.parseInt(parts[1]!, 10);
    const file = parts.slice(2).join("\t").trim();
    if (!file) continue;
    const prev = map.get(file) ?? { additions: 0, deletions: 0 };
    map.set(file, {
      additions: prev.additions + (Number.isFinite(adds) ? adds : 0),
      deletions: prev.deletions + (Number.isFinite(dels) ? dels : 0),
    });
  }
  return map;
}

/**
 * Returns changed files + per-file unified diffs for the desktop `Changes` drawer.
 */
export async function getGitDiffSnapshot(cwd: string): Promise<GitDiffSnapshot> {
  if (!cwd || !fs.existsSync(cwd)) {
    return { cwd, isGitRepo: false, branch: null, files: [], diffsByPath: {} };
  }
  let repoRoot: string;
  try {
    repoRoot = (await runGit(cwd, ["rev-parse", "--show-toplevel"])).trim();
  } catch {
    return { cwd, isGitRepo: false, branch: null, files: [], diffsByPath: {} };
  }

  const [branchRes, statusRes, unstagedStatRes, stagedStatRes] = await Promise.allSettled([
    runGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(repoRoot, ["status", "--porcelain=v1", "-uall"]),
    runGit(repoRoot, ["diff", "--numstat"]),
    runGit(repoRoot, ["diff", "--cached", "--numstat"]),
  ]);

  const branch = branchRes.status === "fulfilled" ? branchRes.value.trim() || null : null;
  const stats = new Map<string, { additions: number; deletions: number }>();
  for (const res of [unstagedStatRes, stagedStatRes]) {
    if (res.status !== "fulfilled") continue;
    for (const [k, v] of parseNumstatMap(res.value)) {
      const prev = stats.get(k) ?? { additions: 0, deletions: 0 };
      stats.set(k, { additions: prev.additions + v.additions, deletions: prev.deletions + v.deletions });
    }
  }

  const files: GitChangedFile[] = [];
  if (statusRes.status === "fulfilled") {
    for (const rawLine of statusRes.value.split(/\r?\n/)) {
      if (rawLine.length < 4) continue;
      const x = rawLine[0]!;
      const y = rawLine[1]!;
      let filePath = rawLine.slice(3).trim();
      const arrowIdx = filePath.indexOf(" -> ");
      if (arrowIdx >= 0) filePath = filePath.slice(arrowIdx + 4);
      if (filePath.startsWith('"') && filePath.endsWith('"')) {
        filePath = filePath.slice(1, -1);
      }
      const staged = x !== " " && x !== "?";
      const unstaged = y !== " " || x === "?";
      const code = x === "?" ? "?" : x !== " " ? x : y;
      const status: GitChangedFile["status"] =
        code === "A" || code === "D" || code === "R" || code === "?" ? code : "M";
      const st = stats.get(filePath) ?? { additions: 0, deletions: 0 };
      files.push({
        path: filePath,
        status,
        staged,
        unstaged,
        additions: st.additions,
        deletions: st.deletions,
      });
    }
  }

  const diffsByPath: Record<string, string> = {};
  const maxFiles = files.slice(0, 40);
  await Promise.all(
    maxFiles.map(async (file) => {
      try {
        if (file.status === "?") {
          const abs = path.join(repoRoot, file.path);
          const stat = fs.statSync(abs);
          if (stat.size <= 128_000) {
            const content = fs.readFileSync(abs, "utf8");
            const lines = content.split(/\r?\n/).slice(0, 400);
            diffsByPath[file.path] = `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}`;
          } else {
            diffsByPath[file.path] = `@@ -0,0 +1,1 @@\n+(Untracked file: ${Math.round(stat.size / 1024)} KB)`;
          }
          return;
        }
        const diff = await runGit(repoRoot, ["diff", "HEAD", "--", file.path], 6000).catch(() =>
          runGit(repoRoot, ["diff", "--", file.path], 6000),
        );
        diffsByPath[file.path] = diff.length > 120_000 ? `${diff.slice(0, 120_000)}\n…(diff truncated)` : diff;
      } catch {
        diffsByPath[file.path] = "";
      }
    }),
  );

  return { cwd: repoRoot, isGitRepo: true, branch, files, diffsByPath };
}

export async function stageGitFile(
  cwd: string,
  filePath: string,
  unstage = false,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  try {
    const safe = assertSafeRelativePath(cwd, filePath);
    if (unstage) {
      await runGit(cwd, ["reset", "HEAD", "--", safe], 6000);
    } else {
      await runGit(cwd, ["add", "--", safe], 6000);
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to update git index" };
  }
}

export async function discardGitFile(
  cwd: string,
  filePath: string,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  try {
    const safe = assertSafeRelativePath(cwd, filePath);
    const status = await runGit(cwd, ["status", "--porcelain", "--", safe], 4000);
    if (status.trimStart().startsWith("??")) {
      const abs = path.resolve(cwd, safe);
      fs.rmSync(abs, { force: true, recursive: true });
    } else {
      await runGit(cwd, ["checkout", "HEAD", "--", safe], 6000);
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to discard changes" };
  }
}

export async function commitGitChanges(
  cwd: string,
  message: string,
  stageAll = false,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const cleanMsg = message.trim();
  if (!cleanMsg) return { ok: false, error: "Commit message cannot be empty" };
  try {
    if (stageAll) {
      await runGit(cwd, ["add", "-A"], 8000);
    }
    await runGit(cwd, ["commit", "-m", cleanMsg], 12_000);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Git commit failed" };
  }
}

export async function pushGitBranch(
  cwd: string,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  try {
    await runGit(cwd, ["push"], 25_000);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Git push failed" };
  }
}

export async function listGitWorktrees(cwd: string): Promise<readonly GitWorktreeEntry[]> {
  if (!cwd || !fs.existsSync(cwd)) return [];
  try {
    const raw = await runGit(cwd, ["worktree", "list", "--porcelain"], 5000);
    const entries: GitWorktreeEntry[] = [];
    let curPath = "";
    let curHead = "";
    let curBranch: string | null = null;
    const flush = () => {
      if (!curPath) return;
      entries.push({
        path: curPath,
        head: curHead,
        branch: curBranch,
        isMain: entries.length === 0,
      });
      curPath = "";
      curHead = "";
      curBranch = null;
    };
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) {
        flush();
        continue;
      }
      if (line.startsWith("worktree ")) curPath = line.slice(9).trim();
      else if (line.startsWith("HEAD ")) curHead = line.slice(5).trim();
      else if (line.startsWith("branch ")) curBranch = line.slice(7).trim().replace(/^refs\/heads\//, "");
    }
    flush();
    return entries;
  } catch {
    return [];
  }
}

export async function removeGitWorktree(
  cwd: string,
  worktreePath: string,
  force = false,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  if (!worktreePath || !path.isAbsolute(worktreePath)) {
    return { ok: false, error: "Invalid worktree path" };
  }
  try {
    const args = force ? ["worktree", "remove", "--force", worktreePath] : ["worktree", "remove", worktreePath];
    await runGit(cwd, args, 12_000);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to remove worktree" };
  }
}
