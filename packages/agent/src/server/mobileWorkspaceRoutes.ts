/**
 * Mobile Workbench Workspace, Confined File Browser, Git Status, and Scoped PTY Routes.
 *
 * Implements:
 * - `GET /api/workspace/recent?limit=20`
 * - `POST /api/workspace/worktree` (`{ repoPath, name?, baseRef? }`)
 * - `GET /api/session/:sessionID/fs/list?path=...&recursive=true` (`fs.realpathSync` confined)
 * - `GET /api/session/:sessionID/fs/read?path=...&maxBytes=262144` (`403` escape, `415` NUL binary)
 * - `GET /api/session/:sessionID/git/status`
 * - `GET /api/session/:sessionID/pty?after=<offset>` & `POST /api/session/:sessionID/pty`
 *
 * Pure Effect handlers (`0` `Effect.run*` / `ManagedRuntime.make` calls, `0` cloud URLs).
 */
import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import type { SessionSummaryInfo } from "../protocol/session.ts"
import type { ExternalHarnessCatalog } from "./externalHarnessCatalog.ts"
import { SessionHost } from "./sessionHost.ts"
import type { SessionHostShape } from "./sessionTypes.ts"

const GIT_TIMEOUT_MS = 8_000
const DEFAULT_FS_READ_MAX_BYTES = 262_144
const MAX_FS_READ_MAX_BYTES = 1_048_576
const MAX_DIR_LIST_ENTRIES = 1_000
const MAX_RECURSIVE_FILE_ENTRIES = 10_000
const MAX_PTY_SESSIONS = 128
const MAX_PTY_BUFFER_CHARS = 524_288
const DEFAULT_PTY_TIMEOUT_MS = 15_000
const MAX_PTY_TIMEOUT_MS = 60_000

const RECURSIVE_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  "target",
  ".gradle",
  "DerivedData"
])

export interface RecentWorkspaceEntry {
  readonly path: string
  readonly name: string
  readonly branch?: string | undefined
  readonly isWorktree: boolean
  readonly updatedAt: string
}

export interface WorkspaceRecentResponse {
  readonly defaultCwd: string
  readonly workspaces: ReadonlyArray<RecentWorkspaceEntry>
}

export interface CreateWorkspaceWorktreeResponse {
  readonly cwd: string
  readonly branch: string
  readonly repoRoot: string
}

export interface SessionFsEntry {
  readonly name: string
  readonly path: string
  readonly kind: "file" | "dir"
  readonly size?: number | undefined
}

export interface SessionFsListResponse {
  readonly sessionID: string
  readonly path: string
  readonly entries: ReadonlyArray<SessionFsEntry>
  readonly files?: ReadonlyArray<string> | undefined
}

export interface SessionFsReadResponse {
  readonly sessionID: string
  readonly path: string
  readonly content: string
  readonly byteLength: number
  readonly totalBytes: number
  readonly truncated: boolean
}

export interface SessionGitStatusEntry {
  readonly path: string
  readonly indexStatus: string
  readonly worktreeStatus: string
}

export interface SessionGitStatusResponse {
  readonly isRepo: boolean
  readonly branch: string
  readonly ahead: number
  readonly behind: number
  readonly entries: ReadonlyArray<SessionGitStatusEntry>
}

export interface SessionPtySnapshotResponse {
  readonly sessionID: string
  readonly output: string
  readonly nextOffset: number
  readonly exitCode?: number | undefined
  readonly running: boolean
}

export interface MobileWorkspaceRoutesContext {
  readonly corsHeaders: Readonly<Record<string, string>>
  readonly catalog?: ExternalHarnessCatalog | undefined
  readonly defaultDirectory?: string | undefined
  readonly allowedWorkspaceRoots?: ReadonlyArray<string> | undefined
}

interface SessionPtyBufferState {
  buffer: string
  baseOffset: number
  nextOffset: number
  exitCode: number | undefined
  running: boolean
  updatedAtMs: number
}

const sessionPtyStates = new Map<string, SessionPtyBufferState>()
const createdWorktreeTimestamps = new Map<string, string>()

function nonInteractiveGitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never"
  }
}

function tryExecGit(cwd: string, args: ReadonlyArray<string>, timeoutMs = GIT_TIMEOUT_MS): string | null {
  try {
    return execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      env: nonInteractiveGitEnv(),
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    })
  } catch {
    return null
  }
}

function safeRealpath(p: string): string | null {
  try {
    const resolved = fs.realpathSync(p)
    return fs.statSync(resolved).isDirectory() ? resolved : null
  } catch {
    return null
  }
}

function isInsideOrEqual(targetReal: string, rootReal: string): boolean {
  return targetReal === rootReal || targetReal.startsWith(`${rootReal}${path.sep}`)
}

function inspectGitDirectoryInfo(realDir: string): {
  readonly repoRoot: string | null
  readonly branch: string | undefined
  readonly isWorktree: boolean
} {
  const topRaw = tryExecGit(realDir, ["rev-parse", "--show-toplevel"])?.trim()
  if (!topRaw) {
    return { repoRoot: null, branch: undefined, isWorktree: false }
  }
  const repoRoot = safeRealpath(topRaw) ?? topRaw
  const branchRaw = tryExecGit(realDir, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim()
  const branch = branchRaw && branchRaw.length > 0 ? branchRaw : undefined
  let isWorktree = false
  try {
    const dotGitStat = fs.lstatSync(path.join(repoRoot, ".git"))
    isWorktree = dotGitStat.isFile()
  } catch {
    isWorktree = false
  }
  return { repoRoot, branch, isWorktree }
}

function listGitWorktreesForRepo(repoRoot: string): ReadonlyArray<{
  readonly path: string
  readonly branch?: string | undefined
  readonly isWorktree: boolean
}> {
  const raw = tryExecGit(repoRoot, ["worktree", "list", "--porcelain"])
  if (!raw) return []
  const results: Array<{ path: string; branch?: string | undefined; isWorktree: boolean }> = []
  let currentPath = ""
  let currentBranch: string | undefined
  let index = 0
  const flush = () => {
    if (!currentPath) return
    const realWt = safeRealpath(currentPath)
    if (realWt) {
      results.push({
        path: realWt,
        ...(currentBranch ? { branch: currentBranch } : {}),
        isWorktree: index > 0
      })
    }
    index += 1
    currentPath = ""
    currentBranch = undefined
  }
  for (const line of raw.split("\n")) {
    const trimmed = line.trim()
    if (trimmed.length === 0) {
      flush()
      continue
    }
    if (trimmed.startsWith("worktree ")) {
      currentPath = trimmed.slice("worktree ".length).trim()
    } else if (trimmed.startsWith("branch refs/heads/")) {
      currentBranch = trimmed.slice("branch refs/heads/".length).trim()
    } else if (trimmed === "detached") {
      currentBranch = "HEAD"
    }
  }
  flush()
  return results
}

function isAdmittedRepoRoot(
  targetRepoRoot: string,
  input: {
    readonly defaultCwd: string
    readonly sessions: ReadonlyArray<SessionSummaryInfo>
    readonly catalog?: ExternalHarnessCatalog | undefined
    readonly allowedWorkspaceRoots?: ReadonlyArray<string> | undefined
  }
): boolean {
  const rawDirs = new Set<string>([input.defaultCwd])
  if (input.allowedWorkspaceRoots) {
    for (const r of input.allowedWorkspaceRoots) rawDirs.add(r)
  }
  for (const s of input.sessions) {
    if (s.cwd) rawDirs.add(s.cwd)
  }
  for (const wtPath of createdWorktreeTimestamps.keys()) {
    rawDirs.add(wtPath)
  }
  const checkCurrentDirs = (): boolean => {
    for (const rawDir of rawDirs) {
      const realDir = safeRealpath(rawDir)
      if (!realDir) continue
      if (isInsideOrEqual(targetRepoRoot, realDir) || isInsideOrEqual(realDir, targetRepoRoot)) {
        return true
      }
      if (
        targetMainRoot &&
        (isInsideOrEqual(targetMainRoot, realDir) || isInsideOrEqual(realDir, targetMainRoot))
      ) {
        return true
      }
    }
    return false
  }

  // Resolve main repository root if targetRepoRoot is itself a linked worktree (1 git call total)
  let targetMainRoot: string | null = null
  const commonGitDir = tryExecGit(targetRepoRoot, ["rev-parse", "--git-common-dir"])?.trim()
  if (commonGitDir) {
    const resolvedCommon = path.resolve(targetRepoRoot, commonGitDir)
    if (path.basename(resolvedCommon) === ".git") {
      targetMainRoot = safeRealpath(path.dirname(resolvedCommon))
    }
  }

  if (checkCurrentDirs()) return true

  if (input.catalog) {
    try {
      for (const cs of input.catalog.listSessions({ harness: "psionic-code", limit: 20 })) {
        if (cs.cwd) rawDirs.add(cs.cwd)
      }
    } catch {
      // Ignore catalog scan errors
    }
  }
  return checkCurrentDirs()
}

export type ConfinedPathResult =
  | {
      readonly ok: true
      readonly realRoot: string
      readonly realTarget: string
      readonly relPosixPath: string
      readonly stat: fs.Stats
    }
  | {
      readonly ok: false
      readonly status: 400 | 403 | 404
      readonly message: string
    }

/**
 * Strictly confines `requestedPath` inside `fs.realpathSync(rootDir)`.
 *
 * Returns `403` on lexical `..` escape, absolute path outside root, interior symlink
 * component escaping root, leaf symlink escaping root, or dangling symlink pointing
 * outside root. Returns `404` only for genuinely non-existent paths confined within root.
 */
export function confineSessionWorkspacePath(
  rootDir: string,
  requestedPath: string
): ConfinedPathResult {
  if (requestedPath.includes("\0")) {
    return { ok: false, status: 400, message: "Path must not contain NUL bytes" }
  }
  let realRoot: string
  try {
    realRoot = fs.realpathSync(rootDir)
  } catch {
    return { ok: false, status: 404, message: "Session workspace directory does not exist" }
  }

  const normalizedRequest = requestedPath.trim() === "" ? "." : requestedPath
  const lexicalCandidate = path.resolve(realRoot, normalizedRequest)
  if (!isInsideOrEqual(lexicalCandidate, realRoot)) {
    return {
      ok: false,
      status: 403,
      message: "Requested path escapes session workspace root"
    }
  }

  const relFromRoot = path.relative(realRoot, lexicalCandidate)
  const segments = relFromRoot === "" ? [] : relFromRoot.split(path.sep)
  let currentReal = realRoot

  for (const segment of segments) {
    const nextPath = path.join(currentReal, segment)
    let lstat: fs.Stats
    try {
      lstat = fs.lstatSync(nextPath)
    } catch {
      return { ok: false, status: 404, message: "Requested path does not exist" }
    }

    if (lstat.isSymbolicLink()) {
      try {
        const resolvedSym = fs.realpathSync(nextPath)
        if (!isInsideOrEqual(resolvedSym, realRoot)) {
          return {
            ok: false,
            status: 403,
            message: "Symlink target escapes session workspace root"
          }
        }
        currentReal = resolvedSym
      } catch {
        // Dangling symlink: inspect link target to distinguish outside escape (403) vs inside missing (404)
        try {
          const linkRaw = fs.readlinkSync(nextPath)
          const linkLexical = path.resolve(path.dirname(nextPath), linkRaw)
          if (!isInsideOrEqual(linkLexical, realRoot)) {
            return {
              ok: false,
              status: 403,
              message: "Dangling symlink target escapes session workspace root"
            }
          }
        } catch {
          return {
            ok: false,
            status: 403,
            message: "Unreadable symlink inside session workspace"
          }
        }
        return { ok: false, status: 404, message: "Symlink target does not exist" }
      }
    } else {
      currentReal = nextPath
    }
  }

  try {
    const finalReal = fs.realpathSync(currentReal)
    if (!isInsideOrEqual(finalReal, realRoot)) {
      return {
        ok: false,
        status: 403,
        message: "Resolved path escapes session workspace root"
      }
    }
    const stat = fs.statSync(finalReal)
    const relPosixPath = path
      .relative(realRoot, finalReal)
      .split(path.sep)
      .filter((part) => part.length > 0)
      .join("/")
    return {
      ok: true,
      realRoot,
      realTarget: finalReal,
      relPosixPath,
      stat
    }
  } catch {
    return { ok: false, status: 404, message: "Requested path does not exist" }
  }
}

function collectConfinedRecursiveFiles(realRoot: string, maxFiles: number): ReadonlyArray<string> {
  const gitNullList = tryExecGit(realRoot, [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z"
  ])
  if (gitNullList !== null) {
    const files: Array<string> = []
    for (const rawRel of gitNullList.split("\0")) {
      if (!rawRel) continue
      if (files.length >= maxFiles) break
      const confined = confineSessionWorkspacePath(realRoot, rawRel)
      if (confined.ok && confined.stat.isFile() && confined.relPosixPath.length > 0) {
        files.push(confined.relPosixPath)
      }
    }
    return files
  }

  const out: Array<string> = []
  const queue: Array<string> = [realRoot]
  while (queue.length > 0 && out.length < maxFiles) {
    const dir = queue.shift()!
    let dirents: Array<fs.Dirent> = []
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name))
    for (const d of dirents) {
      if (out.length >= maxFiles) break
      if (d.name === ".DS_Store") continue
      if (d.isDirectory() && RECURSIVE_SKIP_DIRS.has(d.name)) continue
      const childAbs = path.join(dir, d.name)
      const relReq = path.relative(realRoot, childAbs)
      const confined = confineSessionWorkspacePath(realRoot, relReq)
      if (!confined.ok) continue
      if (confined.stat.isDirectory()) {
        if (!d.isSymbolicLink()) {
          queue.push(confined.realTarget)
        }
      } else if (confined.stat.isFile() && confined.relPosixPath.length > 0) {
        out.push(confined.relPosixPath)
      }
    }
  }
  return out
}

export function parseGitPorcelainV2Status(raw: string): SessionGitStatusResponse {
  let branch = "HEAD"
  let ahead = 0
  let behind = 0
  const entries: Array<SessionGitStatusEntry> = []

  for (const line of raw.split("\n")) {
    if (line.length === 0) continue
    if (line.startsWith("# branch.head ")) {
      const headVal = line.slice("# branch.head ".length).trim()
      branch = headVal === "(detached)" ? "HEAD" : headVal
      continue
    }
    if (line.startsWith("# branch.ab ")) {
      const abParts = line.slice("# branch.ab ".length).trim().split(/\s+/)
      for (const part of abParts) {
        if (part.startsWith("+")) {
          const n = Number.parseInt(part.slice(1), 10)
          if (Number.isInteger(n) && n >= 0) ahead = n
        } else if (part.startsWith("-")) {
          const n = Number.parseInt(part.slice(1), 10)
          if (Number.isInteger(n) && n >= 0) behind = n
        }
      }
      continue
    }
    if (line.startsWith("#")) continue

    if (line.startsWith("? ")) {
      entries.push({
        path: line.slice(2).trim(),
        indexStatus: "?",
        worktreeStatus: "?"
      })
      continue
    }
    if (line.startsWith("1 ") && line.length > 5) {
      const xy = line.slice(2, 4)
      // Format: 1 XY sub mH mI mW hH hI path (8 space-separated header fields before path)
      const parts = line.split(" ")
      if (parts.length >= 9) {
        const filePath = parts.slice(8).join(" ")
        entries.push({
          path: filePath,
          indexStatus: xy[0] ?? ".",
          worktreeStatus: xy[1] ?? "."
        })
      }
      continue
    }
    if (line.startsWith("2 ") && line.length > 5) {
      const xy = line.slice(2, 4)
      const tabIdx = line.indexOf("\t")
      const beforeTab = tabIdx >= 0 ? line.slice(0, tabIdx) : line
      const parts = beforeTab.split(" ")
      if (parts.length >= 10) {
        const filePath = parts.slice(9).join(" ")
        entries.push({
          path: filePath,
          indexStatus: xy[0] ?? "R",
          worktreeStatus: xy[1] ?? "."
        })
      }
      continue
    }
    if (line.startsWith("u ") && line.length > 5) {
      const xy = line.slice(2, 4)
      const parts = line.split(" ")
      if (parts.length >= 11) {
        const filePath = parts.slice(10).join(" ")
        entries.push({
          path: filePath,
          indexStatus: xy[0] ?? "U",
          worktreeStatus: xy[1] ?? "U"
        })
      }
    }
  }

  return {
    isRepo: true,
    branch,
    ahead,
    behind,
    entries
  }
}

function getOrCreatePtyState(sessionId: string): SessionPtyBufferState {
  const existing = sessionPtyStates.get(sessionId)
  if (existing) {
    existing.updatedAtMs = Date.now()
    return existing
  }
  if (sessionPtyStates.size >= MAX_PTY_SESSIONS) {
    let oldestKey: string | undefined
    let oldestTs = Number.POSITIVE_INFINITY
    for (const [k, v] of sessionPtyStates) {
      if (!v.running && v.updatedAtMs < oldestTs) {
        oldestTs = v.updatedAtMs
        oldestKey = k
      }
    }
    if (oldestKey) sessionPtyStates.delete(oldestKey)
  }
  const fresh: SessionPtyBufferState = {
    buffer: "",
    baseOffset: 0,
    nextOffset: 0,
    exitCode: undefined,
    running: false,
    updatedAtMs: Date.now()
  }
  sessionPtyStates.set(sessionId, fresh)
  return fresh
}

function appendPtyChunk(state: SessionPtyBufferState, chunk: string): void {
  if (chunk.length === 0) return
  state.buffer += chunk
  state.nextOffset += chunk.length
  state.updatedAtMs = Date.now()
  if (state.buffer.length > MAX_PTY_BUFFER_CHARS) {
    const overflow = state.buffer.length - MAX_PTY_BUFFER_CHARS
    state.buffer = state.buffer.slice(overflow)
    state.baseOffset += overflow
  }
}

function slicePtyFromOffset(state: SessionPtyBufferState, afterOffset: number): string {
  const clampedStart = Math.max(state.baseOffset, Math.min(state.nextOffset, afterOffset))
  const localIdx = clampedStart - state.baseOffset
  return state.buffer.slice(localIdx)
}

function isPtyAllowedForPermissionMode(rawMode: string | undefined): boolean {
  const normalized = (rawMode ?? "ask").trim().toLowerCase()
  return normalized !== "plan" && normalized !== "dontask" && normalized !== "dont-ask" && normalized !== "dont_ask"
}

const runScopedPtyCommandEffect = (input: {
  readonly sessionID: string
  readonly cwd: string
  readonly command: string
  readonly timeoutMs: number
  readonly afterOffset?: number | undefined
}): Effect.Effect<SessionPtySnapshotResponse> =>
  Effect.callback<SessionPtySnapshotResponse>((resume) => {
    const state = getOrCreatePtyState(input.sessionID)
    const startOffset = input.afterOffset ?? state.nextOffset
    state.running = true
    state.exitCode = undefined
    appendPtyChunk(state, `$ ${input.command}\n`)

    const child = spawn("/bin/sh", ["-c", input.command], {
      cwd: input.cwd,
      env: nonInteractiveGitEnv(),
      stdio: ["ignore", "pipe", "pipe"]
    })

    let finished = false
    const timer = setTimeout(() => {
      if (finished) return
      appendPtyChunk(state, `\n[timed out after ${input.timeoutMs}ms]\n`)
      try {
        child.kill("SIGTERM")
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {
          // ignore
        }
      }, 250).unref?.()
    }, input.timeoutMs)

    const onChunk = (buf: Buffer) => {
      appendPtyChunk(state, buf.toString("utf8"))
    }
    child.stdout?.on("data", onChunk)
    child.stderr?.on("data", onChunk)

    const finalize = (code: number) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      state.running = false
      state.exitCode = code
      resume(
        Effect.succeed({
          sessionID: input.sessionID,
          output: slicePtyFromOffset(state, startOffset),
          nextOffset: state.nextOffset,
          exitCode: code,
          running: false
        })
      )
    }

    child.on("error", (err) => {
      appendPtyChunk(state, `${err.message}\n`)
      finalize(127)
    })
    child.on("close", (code) => {
      finalize(typeof code === "number" ? code : 1)
    })

    return Effect.sync(() => {
      clearTimeout(timer)
      if (!finished) {
        finished = true
        state.running = false
        try {
          child.kill("SIGTERM")
        } catch {
          // ignore
        }
      }
    })
  })

const buildRecentWorkspacesEffect = (input: {
  readonly host: SessionHostShape
  readonly catalog?: ExternalHarnessCatalog | undefined
  readonly defaultCwd: string
  readonly limit: number
}): Effect.Effect<WorkspaceRecentResponse> =>
  Effect.gen(function* () {
    const sessions = yield* input.host.listSessions({ includeCatalog: true })
    const rawTimestamps = new Map<string, string>()

    const recordRaw = (rawPath: string, updatedAt: string) => {
      const trimmed = rawPath.trim()
      if (!trimmed) return
      const prev = rawTimestamps.get(trimmed)
      if (!prev || updatedAt > prev) {
        rawTimestamps.set(trimmed, updatedAt)
      }
    }

    const resolvedDefault = safeRealpath(input.defaultCwd) ?? path.resolve(input.defaultCwd)
    recordRaw(resolvedDefault, "1970-01-01T00:00:00.000Z")
    for (const [wtPath, ts] of createdWorktreeTimestamps) {
      recordRaw(wtPath, ts)
    }
    for (const s of sessions) {
      if (s.cwd) recordRaw(s.cwd, s.updatedAt)
    }
    if (input.catalog) {
      try {
        for (const cs of input.catalog.listSessions({ harness: "psionic-code", limit: 20 })) {
          if (cs.cwd) recordRaw(cs.cwd, cs.updatedAt)
        }
      } catch {
        // Ignore catalog errors
      }
    }

    // Bound git subprocess probes strictly to top unique directories
    const maxProbes = Math.min(24, Math.max(input.limit, 8))
    const rankedRaw = [...rawTimestamps.entries()]
      .sort((a, b) => b[1].localeCompare(a[1]) || a[0].localeCompare(b[0]))
      .slice(0, maxProbes)

    const byRealPath = new Map<
      string,
      {
        path: string
        updatedAt: string
        branch?: string | undefined
        isWorktree: boolean
      }
    >()
    const inspectedRepoRoots = new Set<string>()

    for (const [rawPath, updatedAt] of rankedRaw) {
      const realDir = safeRealpath(rawPath)
      if (!realDir) continue
      const existing = byRealPath.get(realDir)
      if (existing && existing.updatedAt >= updatedAt) continue
      const gitInfo = inspectGitDirectoryInfo(realDir)
      byRealPath.set(realDir, {
        path: realDir,
        updatedAt,
        branch: gitInfo.branch,
        isWorktree: gitInfo.isWorktree
      })
      if (gitInfo.repoRoot && !inspectedRepoRoots.has(gitInfo.repoRoot)) {
        inspectedRepoRoots.add(gitInfo.repoRoot)
        for (const wt of listGitWorktreesForRepo(gitInfo.repoRoot)) {
          if (!byRealPath.has(wt.path)) {
            byRealPath.set(wt.path, {
              path: wt.path,
              updatedAt: createdWorktreeTimestamps.get(wt.path) ?? updatedAt,
              branch: wt.branch,
              isWorktree: wt.isWorktree
            })
          }
        }
      }
    }

    const sorted = [...byRealPath.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.path.localeCompare(b.path))
      .slice(0, input.limit)
      .map(
        (entry): RecentWorkspaceEntry => ({
          path: entry.path,
          name: path.basename(entry.path) || entry.path,
          ...(entry.branch ? { branch: entry.branch } : {}),
          isWorktree: entry.isWorktree,
          updatedAt: entry.updatedAt
        })
      )

    return {
      defaultCwd: resolvedDefault,
      workspaces: sorted
    }
  })

function sanitizeWorktreeSlug(rawName: string | undefined): string {
  const cleaned = (rawName ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
  const suffix = crypto.randomBytes(3).toString("hex")
  return cleaned.length > 0 ? `${cleaned}-${suffix}` : `mobile-${suffix}`
}

export const handleAuthenticatedMobileWorkspaceRoutesEffect = (
  ctx: MobileWorkspaceRoutesContext
): Effect.Effect<
  HttpServerResponse.HttpServerResponse | null,
  never,
  HttpServerRequest.HttpServerRequest | SessionHost
> =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const host = yield* SessionHost
    const cors = ctx.corsHeaders
    const urlObj = new URL(req.url, "http://127.0.0.1")
    const pathname = urlObj.pathname
    const defaultCwd = ctx.defaultDirectory ?? process.cwd()

    // 1. GET /api/workspace/recent?limit=20
    if (/^\/(?:api\/)?workspace\/recent$/.test(pathname) && req.method === "GET") {
      const rawLimit = urlObj.searchParams.get("limit")?.trim()
      let limit = 20
      if (rawLimit !== undefined && rawLimit.length > 0) {
        const parsed = Number.parseInt(rawLimit, 10)
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
          return HttpServerResponse.jsonUnsafe(
            {
              _tag: "InvalidRequestError",
              field: "limit",
              message: "Query parameter 'limit' must be an integer between 1 and 100"
            },
            { status: 400, headers: cors }
          )
        }
        limit = parsed
      }
      const payload = yield* buildRecentWorkspacesEffect({
        host,
        catalog: ctx.catalog,
        defaultCwd,
        limit
      })
      return HttpServerResponse.jsonUnsafe(payload, {
        status: 200,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    // 2. POST /api/workspace/worktree ({ repoPath, name?, baseRef? })
    if (/^\/(?:api\/)?workspace\/worktree$/.test(pathname) && req.method === "POST") {
      const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
      let body: Record<string, unknown> = {}
      if (abOpt._tag === "Some" && abOpt.value.byteLength > 0) {
        try {
          const parsed = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as unknown
          if (typeof parsed === "object" && parsed !== null) {
            body = parsed as Record<string, unknown>
          }
        } catch {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Malformed JSON request body" },
            { status: 400, headers: cors }
          )
        }
      }
      const repoPathRaw = typeof body["repoPath"] === "string" ? body["repoPath"].trim() : ""
      if (!repoPathRaw || repoPathRaw.includes("\0")) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            field: "repoPath",
            message: "Field 'repoPath' is required"
          },
          { status: 400, headers: cors }
        )
      }
      const realInputDir = safeRealpath(repoPathRaw)
      if (!realInputDir) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            field: "repoPath",
            message: "Workspace directory does not exist"
          },
          { status: 404, headers: cors }
        )
      }
      const gitInfo = inspectGitDirectoryInfo(realInputDir)
      if (!gitInfo.repoRoot) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            field: "repoPath",
            message: "Directory is not inside a git repository"
          },
          { status: 400, headers: cors }
        )
      }

      const sessions = yield* host.listSessions({ includeCatalog: true })
      const admitted = isAdmittedRepoRoot(gitInfo.repoRoot, {
        defaultCwd,
        sessions,
        catalog: ctx.catalog,
        allowedWorkspaceRoots: ctx.allowedWorkspaceRoots
      })
      if (!admitted) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "ForbiddenError",
            message: "Repository is outside known workspace roots on this host"
          },
          { status: 403, headers: cors }
        )
      }

      const baseRefRaw =
        typeof body["baseRef"] === "string" && body["baseRef"].trim().length > 0
          ? body["baseRef"].trim()
          : "HEAD"
      if (baseRefRaw.startsWith("-") || /[\s\0]/.test(baseRefRaw)) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            field: "baseRef",
            message: "Invalid git baseRef"
          },
          { status: 400, headers: cors }
        )
      }
      const verifiedCommit = tryExecGit(gitInfo.repoRoot, [
        "rev-parse",
        "--verify",
        `${baseRefRaw}^{commit}`
      ])?.trim()
      if (!verifiedCommit) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            field: "baseRef",
            message: `Unknown git revision '${baseRefRaw}'`
          },
          { status: 400, headers: cors }
        )
      }

      const slug = sanitizeWorktreeSlug(
        typeof body["name"] === "string" ? body["name"] : undefined
      )
      const branch = `psi/${slug}`
      const repoLabel =
        (path.basename(gitInfo.repoRoot) || "repo")
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, "-")
          .slice(0, 32) || "repo"
      const worktreeRoot =
        process.env["PSIONIC_WORKTREE_ROOT"]?.trim() ||
        path.join(os.homedir(), ".openagents", "psionic-code", "worktrees")
      fs.mkdirSync(worktreeRoot, { recursive: true, mode: 0o700 })
      const targetWorktreeDir = path.join(worktreeRoot, `${repoLabel}-${slug}`)

      const added = tryExecGit(gitInfo.repoRoot, [
        "worktree",
        "add",
        "-b",
        branch,
        targetWorktreeDir,
        verifiedCommit
      ])
      if (added === null) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            message: "Failed to create git worktree"
          },
          { status: 500, headers: cors }
        )
      }
      const realWorktreePath = safeRealpath(targetWorktreeDir) ?? targetWorktreeDir
      createdWorktreeTimestamps.set(realWorktreePath, new Date().toISOString())
      const responsePayload: CreateWorkspaceWorktreeResponse = {
        cwd: realWorktreePath,
        branch,
        repoRoot: gitInfo.repoRoot
      }
      return HttpServerResponse.jsonUnsafe(responsePayload, {
        status: 200,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    // 3. GET /api/session/:id/fs/list?path=...&recursive=true
    const fsListMatch = /^\/(?:api\/)?session\/([^/]+)\/fs\/list$/.exec(pathname)
    if (fsListMatch && req.method === "GET") {
      const sessionId = decodeURIComponent(fsListMatch[1] ?? "")
      const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
      if (sessionOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
          { status: 404, headers: cors }
        )
      }
      const reqPath = urlObj.searchParams.get("path") ?? ""
      const confined = confineSessionWorkspacePath(sessionOpt.value.cwd, reqPath)
      if (!confined.ok) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: confined.status === 403 ? "ForbiddenError" : "InvalidRequestError",
            message: confined.message
          },
          { status: confined.status, headers: cors }
        )
      }
      if (!confined.stat.isDirectory()) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Requested path is not a directory" },
          { status: 400, headers: cors }
        )
      }

      let dirents: Array<fs.Dirent> = []
      try {
        dirents = fs.readdirSync(confined.realTarget, { withFileTypes: true })
      } catch {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Unable to read directory" },
          { status: 500, headers: cors }
        )
      }

      const entries: Array<SessionFsEntry> = []
      for (const d of dirents) {
        if (entries.length >= MAX_DIR_LIST_ENTRIES) break
        if (d.name === ".DS_Store" || d.name === ".git") continue
        const childRel =
          confined.relPosixPath.length > 0 ? `${confined.relPosixPath}/${d.name}` : d.name
        const childConfined = confineSessionWorkspacePath(confined.realRoot, childRel)
        if (!childConfined.ok) continue
        if (childConfined.stat.isDirectory()) {
          entries.push({
            name: d.name,
            path: childConfined.relPosixPath,
            kind: "dir"
          })
        } else if (childConfined.stat.isFile()) {
          entries.push({
            name: d.name,
            path: childConfined.relPosixPath,
            kind: "file",
            size: childConfined.stat.size
          })
        }
      }

      entries.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      })

      const wantRecursive =
        urlObj.searchParams.get("recursive") === "true" ||
        urlObj.searchParams.get("recursive") === "1"
      const payload: SessionFsListResponse = {
        sessionID: sessionId,
        path: confined.relPosixPath,
        entries,
        ...(wantRecursive
          ? { files: collectConfinedRecursiveFiles(confined.realRoot, MAX_RECURSIVE_FILE_ENTRIES) }
          : {})
      }
      return HttpServerResponse.jsonUnsafe(payload, {
        status: 200,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    // 4. GET /api/session/:id/fs/read?path=...&maxBytes=262144
    const fsReadMatch = /^\/(?:api\/)?session\/([^/]+)\/fs\/read$/.exec(pathname)
    if (fsReadMatch && req.method === "GET") {
      const sessionId = decodeURIComponent(fsReadMatch[1] ?? "")
      const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
      if (sessionOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
          { status: 404, headers: cors }
        )
      }
      const reqPath = urlObj.searchParams.get("path") ?? ""
      if (reqPath.trim().length === 0) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            field: "path",
            message: "Query parameter 'path' is required"
          },
          { status: 400, headers: cors }
        )
      }
      let maxBytes = DEFAULT_FS_READ_MAX_BYTES
      const rawMaxBytes = urlObj.searchParams.get("maxBytes")?.trim()
      if (rawMaxBytes !== undefined && rawMaxBytes.length > 0) {
        const parsed = Number.parseInt(rawMaxBytes, 10)
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_FS_READ_MAX_BYTES) {
          return HttpServerResponse.jsonUnsafe(
            {
              _tag: "InvalidRequestError",
              field: "maxBytes",
              message: `Query parameter 'maxBytes' must be between 1 and ${MAX_FS_READ_MAX_BYTES}`
            },
            { status: 400, headers: cors }
          )
        }
        maxBytes = parsed
      }

      const confined = confineSessionWorkspacePath(sessionOpt.value.cwd, reqPath)
      if (!confined.ok) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: confined.status === 403 ? "ForbiddenError" : "InvalidRequestError",
            message: confined.message
          },
          { status: confined.status, headers: cors }
        )
      }
      if (!confined.stat.isFile()) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Requested path is not a regular file" },
          { status: 400, headers: cors }
        )
      }

      const toRead = Math.min(confined.stat.size, maxBytes)
      const buf = Buffer.allocUnsafe(toRead)
      let bytesRead = 0
      let fd: number | undefined
      try {
        fd = fs.openSync(confined.realTarget, "r")
        bytesRead = toRead > 0 ? fs.readSync(fd, buf, 0, toRead, 0) : 0
      } catch {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Failed to read file" },
          { status: 500, headers: cors }
        )
      } finally {
        if (fd !== undefined) {
          try {
            fs.closeSync(fd)
          } catch {
            // ignore
          }
        }
      }

      const slice = buf.subarray(0, bytesRead)
      if (slice.includes(0)) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "UnsupportedMediaTypeError",
            message: "Binary files containing NUL bytes cannot be viewed as UTF-8 text"
          },
          { status: 415, headers: cors }
        )
      }

      const payload: SessionFsReadResponse = {
        sessionID: sessionId,
        path: confined.relPosixPath,
        content: slice.toString("utf8"),
        byteLength: bytesRead,
        totalBytes: confined.stat.size,
        truncated: confined.stat.size > maxBytes
      }
      return HttpServerResponse.jsonUnsafe(payload, {
        status: 200,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    // 5. GET /api/session/:id/git/status
    const gitStatusMatch = /^\/(?:api\/)?session\/([^/]+)\/git\/status$/.exec(pathname)
    if (gitStatusMatch && req.method === "GET") {
      const sessionId = decodeURIComponent(gitStatusMatch[1] ?? "")
      const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
      if (sessionOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
          { status: 404, headers: cors }
        )
      }
      const realCwd = safeRealpath(sessionOpt.value.cwd)
      if (!realCwd) {
        return HttpServerResponse.jsonUnsafe(
          {
            isRepo: false,
            branch: "",
            ahead: 0,
            behind: 0,
            entries: []
          } satisfies SessionGitStatusResponse,
          { status: 200, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const rawPorcelain = tryExecGit(realCwd, ["status", "--porcelain=v2", "--branch", "-uall"])
      const statusPayload: SessionGitStatusResponse =
        rawPorcelain === null
          ? { isRepo: false, branch: "", ahead: 0, behind: 0, entries: [] }
          : parseGitPorcelainV2Status(rawPorcelain)
      return HttpServerResponse.jsonUnsafe(statusPayload, {
        status: 200,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    // 6. GET|POST /api/session/:id/pty
    const ptyMatch = /^\/(?:api\/)?session\/([^/]+)\/pty$/.exec(pathname)
    if (ptyMatch && (req.method === "GET" || req.method === "POST")) {
      const sessionId = decodeURIComponent(ptyMatch[1] ?? "")
      const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
      if (sessionOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
          { status: 404, headers: cors }
        )
      }
      const session = sessionOpt.value

      if (req.method === "GET") {
        const rawAfter = urlObj.searchParams.get("after")?.trim()
        let afterOffset = 0
        if (rawAfter !== undefined && rawAfter.length > 0) {
          const parsed = Number.parseInt(rawAfter, 10)
          if (!Number.isInteger(parsed) || parsed < 0) {
            return HttpServerResponse.jsonUnsafe(
              {
                _tag: "InvalidRequestError",
                field: "after",
                message: "Query parameter 'after' must be a non-negative integer"
              },
              { status: 400, headers: cors }
            )
          }
          afterOffset = parsed
        }
        const state = getOrCreatePtyState(sessionId)
        const payload: SessionPtySnapshotResponse = {
          sessionID: sessionId,
          output: slicePtyFromOffset(state, afterOffset),
          nextOffset: state.nextOffset,
          ...(state.exitCode !== undefined ? { exitCode: state.exitCode } : {}),
          running: state.running
        }
        return HttpServerResponse.jsonUnsafe(payload, {
          status: 200,
          headers: { "cache-control": "no-store", ...cors }
        })
      }

      // POST /api/session/:id/pty
      if (!isPtyAllowedForPermissionMode(session.permissionMode)) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "ForbiddenError",
            message: `Terminal execution is disabled when permission mode is '${session.permissionMode}'`
          },
          { status: 403, headers: cors }
        )
      }

      const realCwd = safeRealpath(session.cwd)
      if (!realCwd) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Session workspace directory does not exist" },
          { status: 404, headers: cors }
        )
      }

      const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
      let body: Record<string, unknown> = {}
      if (abOpt._tag === "Some" && abOpt.value.byteLength > 0) {
        try {
          const parsed = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as unknown
          if (typeof parsed === "object" && parsed !== null) {
            body = parsed as Record<string, unknown>
          }
        } catch {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "InvalidRequestError", message: "Malformed JSON request body" },
            { status: 400, headers: cors }
          )
        }
      }

      const command = typeof body["command"] === "string" ? body["command"].trim() : ""
      if (!command || command.length > 8192 || command.includes("\0")) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            field: "command",
            message: "Field 'command' must be a non-empty string (<= 8192 chars)"
          },
          { status: 400, headers: cors }
        )
      }

      const state = getOrCreatePtyState(sessionId)
      if (state.running) {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "SessionBusyError",
            sessionID: sessionId,
            message: "A terminal command is already running in this session"
          },
          { status: 409, headers: cors }
        )
      }

      const rawTimeout = typeof body["timeoutMs"] === "number" ? body["timeoutMs"] : DEFAULT_PTY_TIMEOUT_MS
      const timeoutMs = Math.max(250, Math.min(MAX_PTY_TIMEOUT_MS, Math.trunc(rawTimeout)))
      const afterOffset =
        typeof body["after"] === "number" && Number.isInteger(body["after"]) && body["after"] >= 0
          ? body["after"]
          : undefined

      const result = yield* runScopedPtyCommandEffect({
        sessionID: sessionId,
        cwd: realCwd,
        command,
        timeoutMs,
        afterOffset
      })
      return HttpServerResponse.jsonUnsafe(result, {
        status: 200,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    return null
  })
