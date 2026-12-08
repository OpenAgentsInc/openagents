/**
 * Zero-`effect` Cloud Sandbox Git Branch & Working-Tree Patch Handoff Handlers (#30).
 *
 * Exposes:
 *   - `captureSandboxGitHandoff(sessionCwd, opts)`
 *   - `applySandboxGitHandoff(sessionCwd, snapshot, opts)`
 *   - `handleSandboxHandoffRequest(req, res, opts)` for:
 *       POST /sessions/:id/handoff/snapshot
 *       POST /sessions/:id/handoff/apply
 *
 * IMPORTANT: Zero `effect` imports! Runs natively under `node --experimental-strip-types`
 * inside `Dockerfile.sandbox`.
 */
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import type http from "node:http"
import os from "node:os"
import path from "node:path"
import {
  GIT_HANDOFF_MAX_PATCH_BYTES,
  GIT_HANDOFF_MAX_TOTAL_BYTES,
  GIT_HANDOFF_MAX_UNTRACKED_FILE_BYTES,
  GIT_HANDOFF_MAX_UNTRACKED_FILES,
  isSafeHandoffRelativePath,
  isSafeHandoffRepoDir,
  isValidHandoffBranchName,
  type GitHandoffAppliedRepo,
  type GitHandoffApplyResult,
  type GitHandoffFailedRepo,
  type GitHandoffRepoSnapshot,
  type GitHandoffSnapshot,
  type GitHandoffUntrackedFile
} from "@openagentsinc/shared/git-handoff.ts"
import { buildSanitizedChildEnv } from "@openagentsinc/shared/provider-security.ts"
import { isValidWorkspaceSessionId } from "@openagentsinc/shared/workspace-core.ts"
import {
  buildSessionIsolationEnv,
  chownSessionPath,
  type SessionIsolationContext
} from "./session-isolation.ts"

export const SANDBOX_HANDOFF_ROUTE_RE =
  /^\/sessions\/([^/]+)\/handoff\/(snapshot|apply)$/

const GIT_TIMEOUT_MS = 12_000
const GIT_PUSH_TIMEOUT_MS = 20_000
const GIT_MAX_BUFFER_BYTES = 4 * 1024 * 1024

const buildGitEnv = (
  extraEnv?: Readonly<Record<string, string | undefined>> | undefined
): NodeJS.ProcessEnv =>
  buildSanitizedChildEnv(process.env, {
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    GCM_INTERACTIVE: "never",
    SSH_ASKPASS: "",
    SSH_ASKPASS_REQUIRE: "never",
    SSH_CONNECTION: "1",
    ...(extraEnv ?? {})
  })

const execGit = (
  cwd: string,
  args: ReadonlyArray<string>,
  opts?: {
    readonly timeoutMs?: number | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly uid?: number | undefined
    readonly gid?: number | undefined
  }
): Promise<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string }> =>
  new Promise((resolve) => {
    execFile(
      "git",
      [...args],
      {
        cwd,
        timeout: opts?.timeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER_BYTES,
        env: opts?.env ?? buildGitEnv(),
        ...(opts?.uid !== undefined ? { uid: opts.uid } : {}),
        ...(opts?.gid !== undefined ? { gid: opts.gid } : {})
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: typeof stdout === "string" ? stdout : String(stdout ?? ""),
          stderr: typeof stderr === "string" ? stderr : String(stderr ?? "")
        })
      }
    )
  })

const parseGitHubSlugFromUrl = (rawUrl: string): string | undefined => {
  const m = /(?:https?:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(
    rawUrl.trim()
  )
  return m && m[1] ? m[1] : undefined
}

const isInsideRoot = (realRoot: string, realTarget: string, allowEqual = false): boolean => {
  const rel = path.relative(realRoot, realTarget)
  if (rel === "") return allowEqual
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

const discoverGitRepos = (
  sessionCwd: string,
  preferredRepoDirs?: ReadonlyArray<string> | undefined
): ReadonlyArray<{ readonly repoDir: string; readonly repoPath: string }> => {
  if (!sessionCwd || !fs.existsSync(sessionCwd)) return []
  const realRoot = fs.realpathSync(sessionCwd)
  const out: Array<{ readonly repoDir: string; readonly repoPath: string }> = []
  const seen = new Set<string>()

  const addCandidate = (repoDir: string, repoPath: string) => {
    if (!isSafeHandoffRepoDir(repoDir)) return
    if (!fs.existsSync(path.join(repoPath, ".git"))) return
    let realRepo: string
    try {
      realRepo = fs.realpathSync(repoPath)
    } catch {
      return
    }
    if (!isInsideRoot(realRoot, realRepo, true)) return
    if (seen.has(realRepo)) return
    seen.add(realRepo)
    out.push({ repoDir, repoPath: realRepo })
  }

  // Direct single-repo workspace root (e.g., local checkout or single worktree)
  if (fs.existsSync(path.join(realRoot, ".git"))) {
    addCandidate(".", realRoot)
    return out
  }

  if (preferredRepoDirs) {
    for (const dir of preferredRepoDirs) {
      if (!isSafeHandoffRepoDir(dir) || dir === ".") continue
      addCandidate(dir, path.join(realRoot, dir))
    }
  }

  try {
    for (const entry of fs.readdirSync(realRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (!isSafeHandoffRepoDir(entry.name)) continue
      addCandidate(entry.name, path.join(realRoot, entry.name))
    }
  } catch {
    // ignore scan errors
  }

  return out.slice(0, 8)
}

export const captureSandboxGitHandoff = async (
  sessionCwd: string,
  opts: {
    readonly sessionId: string
    readonly source?: "cloud" | "desktop" | undefined
    readonly preferredRepoDirs?: ReadonlyArray<string> | undefined
    readonly branchName?: string | undefined
    readonly pushBranch?: boolean | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly isolation?: SessionIsolationContext | undefined
  }
): Promise<GitHandoffSnapshot> => {
  const iso = opts.isolation
  const env = opts.env ?? buildGitEnv(iso ? buildSessionIsolationEnv(iso) : undefined)
  const gitIdentity = { env, uid: iso?.uid, gid: iso?.gid }
  const reposList = discoverGitRepos(sessionCwd, opts.preferredRepoDirs)
  const repoSnapshots: Array<GitHandoffRepoSnapshot> = []
  let totalBytes = 0

  for (const { repoDir, repoPath } of reposList) {
    const [branchRes, headRes, remoteRes, diffRes, untrackedRes, statusNamesRes] = await Promise.all([
      execGit(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"], gitIdentity),
      execGit(repoPath, ["rev-parse", "HEAD"], gitIdentity),
      execGit(repoPath, ["remote", "get-url", "origin"], gitIdentity),
      execGit(
        repoPath,
        [
          "-c",
          "core.quotepath=false",
          "diff",
          "--no-color",
          "--no-ext-diff",
          "--binary",
          "HEAD"
        ],
        gitIdentity
      ),
      execGit(repoPath, ["ls-files", "--others", "--exclude-standard"], gitIdentity),
      execGit(repoPath, ["diff", "--name-only", "HEAD"], gitIdentity)
    ])

    const rawBranch = branchRes.ok ? branchRes.stdout.trim() : ""
    const effectiveBranch =
      rawBranch && rawBranch !== "HEAD" && isValidHandoffBranchName(rawBranch)
        ? rawBranch
        : opts.branchName && isValidHandoffBranchName(opts.branchName)
          ? opts.branchName
          : "main"
    const headSha = headRes.ok ? headRes.stdout.trim() : ""
    const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() : ""
    const repoSlug = remoteUrl.length > 0 ? parseGitHubSlugFromUrl(remoteUrl) : undefined

    let pushed = false
    let pushError: string | undefined
    if (opts.pushBranch !== false && remoteUrl.length > 0 && headSha.length > 0 && isValidHandoffBranchName(effectiveBranch)) {
      const pushRes = await execGit(
        repoPath,
        ["push", "-u", "origin", `HEAD:refs/heads/${effectiveBranch}`],
        { ...gitIdentity, timeoutMs: GIT_PUSH_TIMEOUT_MS }
      )
      if (pushRes.ok) {
        pushed = true
      } else {
        pushError = (pushRes.stderr || pushRes.stdout).trim().slice(0, 240) || "git push failed"
      }
    }

    let patch = diffRes.ok ? diffRes.stdout : ""
    let truncated = false
    const patchBytes = Buffer.byteLength(patch, "utf8")
    if (
      patchBytes > GIT_HANDOFF_MAX_PATCH_BYTES ||
      totalBytes + patchBytes > GIT_HANDOFF_MAX_TOTAL_BYTES
    ) {
      patch = ""
      truncated = true
    } else {
      totalBytes += patchBytes
    }

    const dirtyFilesSet = new Set<string>()
    if (statusNamesRes.ok) {
      for (const line of statusNamesRes.stdout.split("\n")) {
        const clean = line.trim()
        if (clean.length > 0) dirtyFilesSet.add(clean)
      }
    }

    const untrackedFiles: Array<GitHandoffUntrackedFile> = []
    if (untrackedRes.ok && untrackedRes.stdout.trim().length > 0) {
      const relPaths = untrackedRes.stdout
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .slice(0, GIT_HANDOFF_MAX_UNTRACKED_FILES)
      for (const relPath of relPaths) {
        if (!isSafeHandoffRelativePath(relPath)) continue
        dirtyFilesSet.add(relPath)
        const absPath = path.join(repoPath, relPath)
        try {
          const st = fs.lstatSync(absPath)
          if (!st.isFile() || st.isSymbolicLink()) continue
          if (st.size > GIT_HANDOFF_MAX_UNTRACKED_FILE_BYTES) {
            truncated = true
            continue
          }
          const raw = fs.readFileSync(absPath)
          if (raw.includes(0)) continue
          const content = raw.toString("utf8")
          const bytes = Buffer.byteLength(content, "utf8")
          if (totalBytes + bytes > GIT_HANDOFF_MAX_TOTAL_BYTES) {
            truncated = true
            break
          }
          totalBytes += bytes
          untrackedFiles.push({ path: relPath, content })
        } catch {
          // ignore transient unreadable file
        }
      }
    }

    repoSnapshots.push({
      repoDir,
      ...(repoSlug !== undefined ? { repoSlug } : {}),
      branch: effectiveBranch,
      headSha,
      pushed,
      ...(pushError !== undefined ? { pushError } : {}),
      patch,
      untrackedFiles,
      dirtyFiles: Array.from(dirtyFilesSet),
      ...(truncated ? { truncated: true } : {})
    })
  }

  const primary = repoSnapshots[0]
  return {
    version: 1,
    capturedAtMs: Date.now(),
    sessionId: opts.sessionId,
    source: opts.source ?? "cloud",
    branchName:
      primary?.branch ||
      (opts.branchName && isValidHandoffBranchName(opts.branchName) ? opts.branchName : "main"),
    headSha: primary?.headSha ?? "",
    repos: repoSnapshots
  }
}

export const applySandboxGitHandoff = async (
  sessionCwd: string,
  snapshot: GitHandoffSnapshot,
  opts?: {
    readonly target?: "cloud" | "desktop" | undefined
    readonly branchName?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly isolation?: SessionIsolationContext | undefined
  }
): Promise<GitHandoffApplyResult> => {
  const iso = opts?.isolation
  const env = opts?.env ?? buildGitEnv(iso ? buildSessionIsolationEnv(iso) : undefined)
  const gitIdentity = { env, uid: iso?.uid, gid: iso?.gid }
  const appliedRepos: Array<GitHandoffAppliedRepo> = []
  const failedRepos: Array<GitHandoffFailedRepo> = []

  if (!sessionCwd || !fs.existsSync(sessionCwd)) {
    return {
      ok: snapshot.repos.length === 0,
      target: opts?.target ?? "cloud",
      branchName: opts?.branchName || snapshot.branchName,
      headSha: snapshot.headSha,
      appliedRepos: [],
      failedRepos: snapshot.repos.map((r) => ({
        repoDir: r.repoDir,
        error: "Target session workspace directory does not exist."
      }))
    }
  }

  const realRoot = fs.realpathSync(sessionCwd)
  const existingRepos = discoverGitRepos(realRoot)

  for (const repo of snapshot.repos) {
    if (!isSafeHandoffRepoDir(repo.repoDir)) {
      failedRepos.push({ repoDir: String(repo.repoDir), error: "Unsafe repoDir in handoff snapshot." })
      continue
    }

    let repoPath =
      repo.repoDir === "."
        ? realRoot
        : path.resolve(realRoot, repo.repoDir)
    if (!fs.existsSync(path.join(repoPath, ".git")) && existingRepos.length === 1) {
      // Single-repo target workspace fallback (e.g. desktop worktree "." <-> sandbox repo subdir)
      repoPath = existingRepos[0]!.repoPath
    }

    let realRepo: string
    try {
      realRepo = fs.realpathSync(repoPath)
    } catch {
      failedRepos.push({ repoDir: repo.repoDir, error: `Repository directory "${repo.repoDir}" not found.` })
      continue
    }
    if (!isInsideRoot(realRoot, realRepo, true) || !fs.existsSync(path.join(realRepo, ".git"))) {
      failedRepos.push({ repoDir: repo.repoDir, error: `Not a valid git repository inside workspace.` })
      continue
    }

    const desiredBranch =
      opts?.branchName && isValidHandoffBranchName(opts.branchName)
        ? opts.branchName
        : isValidHandoffBranchName(repo.branch)
          ? repo.branch
          : isValidHandoffBranchName(snapshot.branchName)
            ? snapshot.branchName
            : "main"

    let fetched = false
    const remoteRes = await execGit(realRepo, ["remote", "get-url", "origin"], gitIdentity)
    if (remoteRes.ok && remoteRes.stdout.trim().length > 0) {
      const fetchRes = await execGit(realRepo, ["fetch", "origin", desiredBranch], {
        ...gitIdentity,
        timeoutMs: GIT_PUSH_TIMEOUT_MS
      })
      fetched = fetchRes.ok
    }

    // Checkout/create branch cleanly at fetched remote tip if present, else matching commit/HEAD.
    let checkoutRes: { readonly ok: boolean; readonly stdout: string; readonly stderr: string }
    if (fetched) {
      checkoutRes = await execGit(realRepo, ["checkout", "-B", desiredBranch, "FETCH_HEAD"], gitIdentity)
    } else if (repo.headSha && /^[0-9a-f]{7,40}$/i.test(repo.headSha)) {
      const hasSha = await execGit(realRepo, ["cat-file", "-e", `${repo.headSha}^{commit}`], gitIdentity)
      checkoutRes = hasSha.ok
        ? await execGit(realRepo, ["checkout", "-B", desiredBranch, repo.headSha], gitIdentity)
        : await execGit(realRepo, ["checkout", "-B", desiredBranch], gitIdentity)
    } else {
      checkoutRes = await execGit(realRepo, ["checkout", "-B", desiredBranch], gitIdentity)
    }

    if (!checkoutRes.ok) {
      failedRepos.push({
        repoDir: repo.repoDir,
        error: `git checkout -B ${desiredBranch} failed: ${(checkoutRes.stderr || checkoutRes.stdout).trim()}`
      })
      continue
    }

    let patchApplied = false
    let patchError: string | null = null
    if (repo.patch.length > 0) {
      const patchDir = iso?.tmpDir ?? os.tmpdir()
      const patchFile = path.join(patchDir, `oa-handoff-${randomBytes(8).toString("hex")}.patch`)
      try {
        await fsp.writeFile(patchFile, repo.patch, { encoding: "utf8", mode: 0o600 })
        await chownSessionPath(iso, patchFile, 0o600)
        let applyRes = await execGit(
          realRepo,
          ["apply", "--whitespace=nowarn", "--3way", patchFile],
          gitIdentity
        )
        if (!applyRes.ok) {
          applyRes = await execGit(
            realRepo,
            ["apply", "--whitespace=nowarn", patchFile],
            gitIdentity
          )
        }
        if (applyRes.ok) {
          patchApplied = true
        } else {
          patchError = (applyRes.stderr || applyRes.stdout).trim() || "git apply failed"
        }
      } catch (err) {
        patchError = err instanceof Error ? err.message : String(err)
      } finally {
        await fsp.rm(patchFile, { force: true }).catch(() => undefined)
      }
    }

    let untrackedWritten = 0
    for (const uf of repo.untrackedFiles) {
      if (!isSafeHandoffRelativePath(uf.path)) continue
      const targetPath = path.resolve(realRepo, uf.path)
      if (!isInsideRoot(realRepo, targetPath, false)) continue
      try {
        const parentDir = path.dirname(targetPath)
        await fsp.mkdir(parentDir, { recursive: true })
        await chownSessionPath(iso, parentDir)
        const realParent = fs.realpathSync(parentDir)
        if (!isInsideRoot(realRepo, realParent, true)) continue
        const existingStat = await fsp.lstat(targetPath).catch(() => null)
        if (existingStat && existingStat.isSymbolicLink()) continue
        await fsp.writeFile(targetPath, uf.content, "utf8")
        await chownSessionPath(iso, targetPath)
        untrackedWritten += 1
      } catch {
        // ignore individual untracked write error
      }
    }

    if (patchError !== null) {
      failedRepos.push({ repoDir: repo.repoDir, error: patchError })
      continue
    }

    const [finalBranchRes, finalHeadRes] = await Promise.all([
      execGit(realRepo, ["rev-parse", "--abbrev-ref", "HEAD"], gitIdentity),
      execGit(realRepo, ["rev-parse", "HEAD"], gitIdentity)
    ])

    appliedRepos.push({
      repoDir: repo.repoDir,
      branch: finalBranchRes.ok ? finalBranchRes.stdout.trim() : desiredBranch,
      headSha: finalHeadRes.ok ? finalHeadRes.stdout.trim() : repo.headSha,
      fetched,
      patchApplied,
      untrackedWritten,
      worktreePath: realRepo
    })
  }

  const primaryApplied = appliedRepos[0]
  return {
    ok: failedRepos.length === 0,
    target: opts?.target ?? "cloud",
    branchName: primaryApplied?.branch || opts?.branchName || snapshot.branchName,
    headSha: primaryApplied?.headSha || snapshot.headSha,
    appliedRepos,
    failedRepos
  }
}

const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  })
  res.end(JSON.stringify(body))
}

const readJsonBody = async (req: http.IncomingMessage, maxBytes = 4 * 1024 * 1024): Promise<Record<string, unknown>> => {
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > maxBytes) {
      throw new Error("Request body too large.")
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim()
  if (raw.length === 0) return {}
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected JSON object body.")
  }
  return parsed as Record<string, unknown>
}

export const handleSandboxHandoffRequest = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts: {
    readonly workspaceRoot: string
    readonly getLiveSession?: ((sessionId: string) => {
      readonly cwd: string
      readonly activeRepos?: ReadonlyArray<{ readonly dir: string }> | undefined
      readonly resetRecall?: (() => void) | undefined
      readonly gitEnv?: NodeJS.ProcessEnv | undefined
    } | undefined) | undefined
    readonly getSessionIsolation?: ((sessionId: string) => SessionIsolationContext | undefined | Promise<SessionIsolationContext | undefined>) | undefined
    readonly assertSessionAccount?: ((req: http.IncomingMessage, sessionId: string) => { readonly ok: boolean; readonly error?: string } | Promise<{ readonly ok: boolean; readonly error?: string }>) | undefined
  }
): Promise<boolean> => {
  if (req.method !== "POST") return false
  let pathname: string
  try {
    pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname
  } catch {
    return false
  }
  const match = SANDBOX_HANDOFF_ROUTE_RE.exec(pathname)
  if (!match) return false

  const sessionId = decodeURIComponent(match[1] ?? "")
  const action = match[2] as "snapshot" | "apply"
  if (!isValidWorkspaceSessionId(sessionId)) {
    sendJson(res, 400, { ok: false, error: "Invalid sessionId" })
    return true
  }
  if (opts.assertSessionAccount) {
    const check = await opts.assertSessionAccount(req, sessionId)
    if (!check.ok) {
      sendJson(res, 403, { ok: false, error: check.error ?? "Session belongs to a different account" })
      return true
    }
  }

  let body: Record<string, unknown>
  try {
    body = await readJsonBody(req)
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Invalid JSON body" })
    return true
  }

  const live = opts.getLiveSession?.(sessionId)
  const iso = await opts.getSessionIsolation?.(sessionId)
  const sessionCwd = live?.cwd || iso?.cwd || path.join(opts.workspaceRoot, sessionId)

  if (action === "snapshot") {
    const branchName = typeof body["branchName"] === "string" ? body["branchName"].trim() : undefined
    const pushBranch = body["pushBranch"] !== false
    const snapshot = await captureSandboxGitHandoff(sessionCwd, {
      sessionId,
      source: "cloud",
      preferredRepoDirs: live?.activeRepos?.map((r) => r.dir),
      ...(branchName ? { branchName } : {}),
      pushBranch,
      ...(live?.gitEnv ? { env: live.gitEnv } : {}),
      ...(iso ? { isolation: iso } : {})
    })
    sendJson(res, 200, { ok: true, snapshot })
    return true
  }

  // action === "apply"
  const rawSnapshot = body["snapshot"]
  if (!rawSnapshot || typeof rawSnapshot !== "object" || Array.isArray(rawSnapshot)) {
    sendJson(res, 400, { ok: false, error: "Missing git handoff snapshot payload." })
    return true
  }
  const snapshot = rawSnapshot as GitHandoffSnapshot
  const branchName = typeof body["branchName"] === "string" ? body["branchName"].trim() : undefined
  const result = await applySandboxGitHandoff(sessionCwd, snapshot, {
    target: "cloud",
    ...(branchName ? { branchName } : {}),
    ...(live?.gitEnv ? { env: live.gitEnv } : {}),
    ...(iso ? { isolation: iso } : {})
  })
  // Reset worker recall flag so the next turn primes the new portable context handoff.
  live?.resetRecall?.()
  sendJson(res, result.ok ? 200 : 422, { ok: result.ok, result })
  return true
}
