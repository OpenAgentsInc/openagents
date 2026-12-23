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
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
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

export interface GitBranchesResponse {
  readonly defaultBranch: string
  readonly currentBranch: string
  readonly branches: ReadonlyArray<string>
}

export interface SessionPtyTabSummary {
  readonly ptyId: string
  readonly label: string
  readonly cols: number
  readonly rows: number
  readonly running: boolean
  readonly exitCode?: number | undefined
  readonly baseOffset: number
  readonly nextOffset: number
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface SessionPtyTabSnapshotResponse extends SessionPtyTabSummary {
  readonly sessionID: string
  readonly output: string
}

export type SessionGitPrCiRollup = "passing" | "pending" | "failing"

export interface SessionGitPrInfo {
  readonly number: number
  readonly title: string
  readonly url: string
  readonly state: string
  readonly ciRollup: SessionGitPrCiRollup
}

export interface SessionGitPrResponse {
  readonly available: boolean
  readonly pr: SessionGitPrInfo | null
  readonly error?: string | undefined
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

interface InteractivePtyTabState {
  readonly ptyId: string
  readonly sessionID: string
  readonly label: string
  readonly cwd: string
  cols: number
  rows: number
  buffer: string
  baseOffset: number
  nextOffset: number
  running: boolean
  exitCode: number | undefined
  readonly createdAtMs: number
  updatedAtMs: number
  child: ChildProcess | null
  readonly listeners: Set<(ev: { readonly type: "data"; readonly chunk: string; readonly nextOffset: number } | { readonly type: "exit"; readonly exitCode: number }) => void>
}

const MAX_PTY_TABS_PER_SESSION = 8
const GIT_BRANCHES_CACHE_TTL_MS = 5_000
const GIT_BRANCHES_CACHE_MAX_ENTRIES = 64

const sessionPtyStates = new Map<string, SessionPtyBufferState>()
const sessionInteractivePtys = new Map<string, Map<string, InteractivePtyTabState>>()
const sessionPtyCounter = new Map<string, number>()
const gitBranchesCache = new Map<string, { readonly atMs: number; readonly data: GitBranchesResponse }>()
const createdWorktreeTimestamps = new Map<string, string>()

function tryExecGitDetailed(
  cwd: string,
  args: ReadonlyArray<string>,
  timeoutMs = GIT_TIMEOUT_MS
): { readonly ok: true; readonly stdout: string; readonly stderr: string } | { readonly ok: false; readonly stdout: string; readonly stderr: string; readonly status: number } {
  try {
    const stdout = execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      env: nonInteractiveGitEnv(),
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    })
    return { ok: true, stdout, stderr: "" }
  } catch (err) {
    const rec = err as { stdout?: unknown; stderr?: unknown; status?: unknown; message?: unknown }
    return {
      ok: false,
      stdout: typeof rec.stdout === "string" ? rec.stdout : Buffer.isBuffer(rec.stdout) ? rec.stdout.toString("utf8") : "",
      stderr: typeof rec.stderr === "string" ? rec.stderr : Buffer.isBuffer(rec.stderr) ? rec.stderr.toString("utf8") : String(rec.message ?? "git command failed"),
      status: typeof rec.status === "number" ? rec.status : 1
    }
  }
}

function tryExecGhDetailed(
  cwd: string,
  args: ReadonlyArray<string>,
  timeoutMs = GIT_TIMEOUT_MS
): { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly unavailable: boolean; readonly stderr: string } {
  try {
    const stdout = execFileSync("gh", [...args], {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      env: { ...nonInteractiveGitEnv(), GH_PROMPT_DISABLED: "1" },
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    })
    return { ok: true, stdout }
  } catch (err) {
    const rec = err as { code?: unknown; stderr?: unknown; message?: unknown }
    const unavailable = rec.code === "ENOENT"
    const stderr =
      typeof rec.stderr === "string"
        ? rec.stderr
        : Buffer.isBuffer(rec.stderr)
          ? rec.stderr.toString("utf8")
          : String(rec.message ?? "gh command failed")
    return { ok: false, unavailable, stderr }
  }
}

export function isValidGitRefInput(raw: string): boolean {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 256) return false
  if (trimmed.startsWith("-") || trimmed.endsWith("/") || trimmed.endsWith(".lock")) return false
  if (/[\s\0~^:?*[\\]/.test(trimmed) || trimmed.includes("..") || trimmed.includes("@{")) {
    return false
  }
  return true
}

export function resolveRepoDefaultBranchName(repoRoot: string, branches: ReadonlyArray<string>, fallback: string): string {
  const originHead = tryExecGit(repoRoot, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])?.trim()
  if (originHead && originHead.startsWith("refs/remotes/origin/")) {
    const name = originHead.slice("refs/remotes/origin/".length).trim()
    if (name.length > 0) return name
  }
  if (branches.includes("main")) return "main"
  if (branches.includes("master")) return "master"
  return fallback || "main"
}

export function readGitBranchesCached(realDir: string): GitBranchesResponse | null {
  const nowMs = Date.now()
  const cached = gitBranchesCache.get(realDir)
  if (cached && nowMs - cached.atMs < GIT_BRANCHES_CACHE_TTL_MS) {
    return cached.data
  }

  const topRaw = tryExecGit(realDir, ["rev-parse", "--show-toplevel"])?.trim()
  if (!topRaw) return null
  const repoRoot = safeRealpath(topRaw) ?? topRaw

  const currentRaw = tryExecGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim() ?? "HEAD"
  const refsRaw = tryExecGit(repoRoot, [
    "for-each-ref",
    "--format=%(refname:short)",
    "refs/heads",
    "refs/remotes/origin"
  ])
  const seen = new Set<string>()
  const branches: Array<string> = []
  if (refsRaw) {
    for (const line of refsRaw.split("\n")) {
      const ref = line.trim()
      if (!ref || ref === "origin/HEAD" || ref === "origin") continue
      const normalized = ref.startsWith("origin/") ? ref.slice("origin/".length) : ref
      if (!normalized || seen.has(normalized)) continue
      seen.add(normalized)
      branches.push(normalized)
    }
  }
  if (currentRaw && currentRaw !== "HEAD" && !seen.has(currentRaw)) {
    branches.unshift(currentRaw)
  }
  branches.sort((a, b) => {
    if (a === "main") return -1
    if (b === "main") return 1
    if (a === "master") return -1
    if (b === "master") return 1
    return a.localeCompare(b)
  })
  const defaultBranch = resolveRepoDefaultBranchName(repoRoot, branches, currentRaw === "HEAD" ? "" : currentRaw)
  const data: GitBranchesResponse = {
    defaultBranch,
    currentBranch: currentRaw,
    branches
  }
  if (gitBranchesCache.size >= GIT_BRANCHES_CACHE_MAX_ENTRIES) {
    const oldestKey = gitBranchesCache.keys().next().value
    if (oldestKey !== undefined) gitBranchesCache.delete(oldestKey)
  }
  gitBranchesCache.set(realDir, { atMs: nowMs, data })
  return data
}

export function invalidateGitBranchesCache(cwd: string): void {
  const realDir = safeRealpath(cwd)
  if (realDir) gitBranchesCache.delete(realDir)
  gitBranchesCache.delete(cwd)
}

export function computeGhCiRollup(statusCheckRollup: unknown): SessionGitPrCiRollup {
  if (!Array.isArray(statusCheckRollup) || statusCheckRollup.length === 0) {
    return "passing"
  }
  let hasPending = false
  for (const item of statusCheckRollup) {
    if (typeof item !== "object" || item === null) continue
    const rec = item as Record<string, unknown>
    const conclusion = String(rec["conclusion"] ?? "").toUpperCase()
    const status = String(rec["status"] ?? "").toUpperCase()
    const state = String(rec["state"] ?? "").toUpperCase()
    if (
      conclusion === "FAILURE" ||
      conclusion === "ERROR" ||
      conclusion === "TIMED_OUT" ||
      conclusion === "ACTION_REQUIRED" ||
      conclusion === "CANCELLED" ||
      state === "FAILURE" ||
      state === "ERROR"
    ) {
      return "failing"
    }
    if (
      status === "IN_PROGRESS" ||
      status === "QUEUED" ||
      status === "PENDING" ||
      status === "WAITING" ||
      state === "PENDING" ||
      state === "EXPECTED"
    ) {
      hasPending = true
    }
  }
  return hasPending ? "pending" : "passing"
}

export function deriveDeterministicWorktreeSlug(
  clientMessageId: string,
  rawName?: string | undefined
): string {
  const cleaned = (rawName ?? "mobile")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
  const digest = crypto
    .createHash("sha256")
    .update(clientMessageId.trim())
    .digest("hex")
    .slice(0, 12)
  return `${cleaned || "mobile"}-${digest}`
}

function getSessionPtyTabMap(sessionID: string): Map<string, InteractivePtyTabState> {
  let map = sessionInteractivePtys.get(sessionID)
  if (!map) {
    map = new Map<string, InteractivePtyTabState>()
    sessionInteractivePtys.set(sessionID, map)
  }
  return map
}

export function appendPtyRingChunk(
  ring: { buffer: string; baseOffset: number; nextOffset: number; updatedAtMs: number },
  chunk: string,
  maxChars = MAX_PTY_BUFFER_CHARS
): void {
  if (chunk.length === 0) return
  ring.buffer += chunk
  ring.nextOffset += chunk.length
  ring.updatedAtMs = Date.now()
  if (ring.buffer.length > maxChars) {
    const overflow = ring.buffer.length - maxChars
    ring.buffer = ring.buffer.slice(overflow)
    ring.baseOffset += overflow
  }
}

export function slicePtyRingFromOffset(
  ring: { readonly buffer: string; readonly baseOffset: number; readonly nextOffset: number },
  afterOffset: number
): string {
  const clampedStart = Math.max(ring.baseOffset, Math.min(ring.nextOffset, afterOffset))
  return ring.buffer.slice(clampedStart - ring.baseOffset)
}

function toPtyTabSummary(tab: InteractivePtyTabState): SessionPtyTabSummary {
  return {
    ptyId: tab.ptyId,
    label: tab.label,
    cols: tab.cols,
    rows: tab.rows,
    running: tab.running,
    ...(tab.exitCode !== undefined ? { exitCode: tab.exitCode } : {}),
    baseOffset: tab.baseOffset,
    nextOffset: tab.nextOffset,
    createdAtMs: tab.createdAtMs,
    updatedAtMs: tab.updatedAtMs
  }
}

function clampPtyCols(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.trunc(raw) : 80
  return Math.max(20, Math.min(500, n))
}

function clampPtyRows(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.trunc(raw) : 24
  return Math.max(5, Math.min(200, n))
}

function spawnInteractivePtyTab(input: {
  readonly sessionID: string
  readonly cwd: string
  readonly cols: number
  readonly rows: number
  readonly label?: string | undefined
}): InteractivePtyTabState {
  const map = getSessionPtyTabMap(input.sessionID)
  const seq = (sessionPtyCounter.get(input.sessionID) ?? 0) + 1
  sessionPtyCounter.set(input.sessionID, seq)
  const ptyId = `pty_${seq}`
  const label = input.label?.trim() || `Shell ${seq}`
  const nowMs = Date.now()
  const tab: InteractivePtyTabState = {
    ptyId,
    sessionID: input.sessionID,
    label,
    cwd: input.cwd,
    cols: input.cols,
    rows: input.rows,
    buffer: "",
    baseOffset: 0,
    nextOffset: 0,
    running: true,
    exitCode: undefined,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    child: null,
    listeners: new Set()
  }

  const shellBin = process.env["SHELL"]?.trim() || "/bin/sh"
  const child = spawn(shellBin, [], {
    cwd: input.cwd,
    env: {
      ...nonInteractiveGitEnv(),
      TERM: "xterm-256color",
      COLUMNS: String(input.cols),
      LINES: String(input.rows)
    },
    stdio: ["pipe", "pipe", "pipe"]
  })
  tab.child = child

  const onData = (buf: Buffer) => {
    const chunk = buf.toString("utf8")
    appendPtyRingChunk(tab, chunk)
    for (const listener of tab.listeners) {
      listener({ type: "data", chunk, nextOffset: tab.nextOffset })
    }
  }
  child.stdout?.on("data", onData)
  child.stderr?.on("data", onData)

  const finalize = (code: number) => {
    if (!tab.running) return
    tab.running = false
    tab.exitCode = code
    tab.child = null
    tab.updatedAtMs = Date.now()
    for (const listener of tab.listeners) {
      listener({ type: "exit", exitCode: code })
    }
    tab.listeners.clear()
  }

  child.on("error", (err) => {
    const chunk = `${err.message}\r\n`
    appendPtyRingChunk(tab, chunk)
    for (const listener of tab.listeners) {
      listener({ type: "data", chunk, nextOffset: tab.nextOffset })
    }
    finalize(127)
  })
  child.on("close", (code) => {
    finalize(typeof code === "number" ? code : 0)
  })

  map.set(ptyId, tab)
  return tab
}

function buildPtySseResponse(
  tab: InteractivePtyTabState,
  afterOffset: number,
  cors: Readonly<Record<string, string>>
): HttpServerResponse.HttpServerResponse {
  const encoder = new TextEncoder()
  let listener: ((ev: { readonly type: "data"; readonly chunk: string; readonly nextOffset: number } | { readonly type: "exit"; readonly exitCode: number }) => void) | null = null
  let heartbeat: ReturnType<typeof setInterval> | null = null
  let closed = false

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const sendEvent = (event: string, data: unknown) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
        } catch {
          closed = true
        }
      }

      sendEvent("snapshot", {
        ...toPtyTabSummary(tab),
        sessionID: tab.sessionID,
        output: slicePtyRingFromOffset(tab, afterOffset)
      })

      if (!tab.running) {
        sendEvent("exit", { ptyId: tab.ptyId, exitCode: tab.exitCode ?? 0 })
        closed = true
        try {
          controller.close()
        } catch {
          // ignore
        }
        return
      }

      listener = (ev) => {
        if (ev.type === "data") {
          sendEvent("data", { ptyId: tab.ptyId, chunk: ev.chunk, nextOffset: ev.nextOffset })
        } else {
          sendEvent("exit", { ptyId: tab.ptyId, exitCode: ev.exitCode })
          if (heartbeat) clearInterval(heartbeat)
          heartbeat = null
          closed = true
          try {
            controller.close()
          } catch {
            // ignore
          }
        }
      }
      tab.listeners.add(listener)

      heartbeat = setInterval(() => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(": heartbeat\n\n"))
        } catch {
          closed = true
        }
      }, 15_000)
      heartbeat.unref?.()
    },
    cancel() {
      closed = true
      if (heartbeat) {
        clearInterval(heartbeat)
        heartbeat = null
      }
      if (listener) {
        tab.listeners.delete(listener)
        listener = null
      }
    }
  })

  return HttpServerResponse.raw(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      ...cors
    }
  })
}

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

      const clientMessageId =
        typeof body["clientMessageId"] === "string" && body["clientMessageId"].trim().length > 0
          ? body["clientMessageId"].trim()
          : undefined
      const slug = clientMessageId
        ? deriveDeterministicWorktreeSlug(
            clientMessageId,
            typeof body["name"] === "string" ? body["name"] : undefined
          )
        : sanitizeWorktreeSlug(typeof body["name"] === "string" ? body["name"] : undefined)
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

      if (clientMessageId && fs.existsSync(targetWorktreeDir)) {
        const existingReal = safeRealpath(targetWorktreeDir) ?? targetWorktreeDir
        createdWorktreeTimestamps.set(existingReal, new Date().toISOString())
        return HttpServerResponse.jsonUnsafe(
          {
            cwd: existingReal,
            branch,
            repoRoot: gitInfo.repoRoot
          } satisfies CreateWorkspaceWorktreeResponse,
          { status: 200, headers: { "cache-control": "no-store", ...cors } }
        )
      }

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

    // 2b. GET /api/git/branches?cwd=<workspace>
    if (/^\/(?:api\/)?git\/branches$/.test(pathname) && req.method === "GET") {
      const requestedCwd = urlObj.searchParams.get("cwd")?.trim() || defaultCwd
      if (!requestedCwd || requestedCwd.includes("\0")) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", field: "cwd", message: "Invalid 'cwd' parameter" },
          { status: 400, headers: cors }
        )
      }
      const realDir = safeRealpath(requestedCwd)
      if (!realDir) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", field: "cwd", message: "Workspace directory does not exist" },
          { status: 404, headers: cors }
        )
      }
      const gitInfo = inspectGitDirectoryInfo(realDir)
      if (!gitInfo.repoRoot) {
        return HttpServerResponse.jsonUnsafe(
          { defaultBranch: "", currentBranch: "", branches: [] } satisfies GitBranchesResponse,
          { status: 200, headers: { "cache-control": "no-store", ...cors } }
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
          { _tag: "ForbiddenError", message: "Repository is outside known workspace roots on this host" },
          { status: 403, headers: cors }
        )
      }
      const branchesPayload = readGitBranchesCached(realDir) ?? {
        defaultBranch: "",
        currentBranch: "",
        branches: []
      }
      return HttpServerResponse.jsonUnsafe(branchesPayload, {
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

    // 5b. Workspace-confined Git writeback routes under /api/session/:id/git/*
    const gitWriteMatch = /^\/(?:api\/)?session\/([^/]+)\/git\/(commit|push|pull|checkout|pr)$/.exec(pathname)
    if (gitWriteMatch) {
      const sessionId = decodeURIComponent(gitWriteMatch[1] ?? "")
      const gitOp = gitWriteMatch[2]!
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
          { _tag: "InvalidRequestError", message: "Session workspace directory does not exist" },
          { status: 404, headers: cors }
        )
      }
      const gitInfo = inspectGitDirectoryInfo(realCwd)
      if (!gitInfo.repoRoot) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Workspace is not a git repository" },
          { status: 400, headers: cors }
        )
      }
      const repoRoot = gitInfo.repoRoot

      if (gitOp === "pr" && req.method === "GET") {
        const ghRes = tryExecGhDetailed(repoRoot, [
          "pr",
          "view",
          "--json",
          "number,title,url,state,statusCheckRollup"
        ])
        if (!ghRes.ok) {
          return HttpServerResponse.jsonUnsafe(
            {
              available: !ghRes.unavailable,
              pr: null,
              ...(ghRes.unavailable ? { error: "gh CLI not installed" } : {})
            } satisfies SessionGitPrResponse,
            { status: 200, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        try {
          const parsed = JSON.parse(ghRes.stdout) as Record<string, unknown>
          const pr: SessionGitPrInfo = {
            number: typeof parsed["number"] === "number" ? parsed["number"] : 0,
            title: typeof parsed["title"] === "string" ? parsed["title"] : "",
            url: typeof parsed["url"] === "string" ? parsed["url"] : "",
            state: typeof parsed["state"] === "string" ? parsed["state"] : "OPEN",
            ciRollup: computeGhCiRollup(parsed["statusCheckRollup"])
          }
          return HttpServerResponse.jsonUnsafe(
            { available: true, pr } satisfies SessionGitPrResponse,
            { status: 200, headers: { "cache-control": "no-store", ...cors } }
          )
        } catch {
          return HttpServerResponse.jsonUnsafe(
            { available: true, pr: null, error: "Invalid gh PR response" } satisfies SessionGitPrResponse,
            { status: 200, headers: { "cache-control": "no-store", ...cors } }
          )
        }
      }

      if (req.method === "POST") {
        const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
        let body: Record<string, unknown> = {}
        if (abOpt._tag === "Some" && abOpt.value.byteLength > 0) {
          try {
            const parsed = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as unknown
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
              return HttpServerResponse.jsonUnsafe(
                { _tag: "InvalidRequestError", message: "Request body must be a JSON object" },
                { status: 400, headers: cors }
              )
            }
            body = parsed as Record<string, unknown>
          } catch {
            return HttpServerResponse.jsonUnsafe(
              { _tag: "InvalidRequestError", message: "Malformed JSON request body" },
              { status: 400, headers: cors }
            )
          }
        }

        if (gitOp === "commit") {
          const message = typeof body["message"] === "string" ? body["message"].trim() : ""
          if (!message || message.includes("\0")) {
            return HttpServerResponse.jsonUnsafe(
              { _tag: "InvalidRequestError", field: "message", message: "Commit message is required" },
              { status: 400, headers: cors }
            )
          }
          const rawFiles = Array.isArray(body["files"]) ? body["files"] : undefined
          if (rawFiles && rawFiles.length > 0) {
            const confinedPaths: Array<string> = []
            for (const item of rawFiles) {
              if (typeof item !== "string" || !item.trim()) continue
              const confined = confineSessionWorkspacePath(repoRoot, item)
              if (!confined.ok) {
                return HttpServerResponse.jsonUnsafe(
                  { _tag: confined.status === 403 ? "ForbiddenError" : "InvalidRequestError", message: confined.message },
                  { status: confined.status, headers: cors }
                )
              }
              confinedPaths.push(confined.relPosixPath)
            }
            if (confinedPaths.length > 0) {
              const addRes = tryExecGitDetailed(repoRoot, ["add", "--", ...confinedPaths])
              if (!addRes.ok) {
                return HttpServerResponse.jsonUnsafe(
                  { ok: false, error: "Failed to stage selected files", stderr: addRes.stderr.trim() },
                  { status: 409, headers: cors }
                )
              }
            }
          } else {
            const addRes = tryExecGitDetailed(repoRoot, ["add", "-A"])
            if (!addRes.ok) {
              return HttpServerResponse.jsonUnsafe(
                { ok: false, error: "Failed to stage changes", stderr: addRes.stderr.trim() },
                { status: 409, headers: cors }
              )
            }
          }

          // Preserve index on failure: never run `git reset` if commit fails
          const commitRes = tryExecGitDetailed(repoRoot, ["commit", "-m", message])
          if (!commitRes.ok) {
            return HttpServerResponse.jsonUnsafe(
              {
                ok: false,
                error: "Commit failed; staged index preserved",
                stderr: (commitRes.stderr || commitRes.stdout).trim()
              },
              { status: 409, headers: cors }
            )
          }
          const sha = tryExecGit(repoRoot, ["rev-parse", "--short", "HEAD"])?.trim() ?? ""
          const branch = tryExecGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim() ?? ""
          invalidateGitBranchesCache(repoRoot)
          return HttpServerResponse.jsonUnsafe(
            { ok: true, sha, branch, message },
            { status: 200, headers: { "cache-control": "no-store", ...cors } }
          )
        }

        if (gitOp === "push") {
          const remote = typeof body["remote"] === "string" && body["remote"].trim() ? body["remote"].trim() : "origin"
          if (!isValidGitRefInput(remote)) {
            return HttpServerResponse.jsonUnsafe(
              { _tag: "InvalidRequestError", field: "remote", message: "Invalid git remote" },
              { status: 400, headers: cors }
            )
          }
          const currentBranch = tryExecGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim() ?? ""
          const branch = typeof body["branch"] === "string" && body["branch"].trim() ? body["branch"].trim() : currentBranch
          if (!branch || branch === "HEAD" || !isValidGitRefInput(branch)) {
            return HttpServerResponse.jsonUnsafe(
              { _tag: "InvalidRequestError", field: "branch", message: "Invalid target branch for push" },
              { status: 400, headers: cors }
            )
          }
          const branchInfo = readGitBranchesCached(repoRoot)
          const isDefaultTarget =
            branch === "main" ||
            branch === "master" ||
            (branchInfo !== null && branchInfo.defaultBranch.length > 0 && branch === branchInfo.defaultBranch)
          if (isDefaultTarget && body["confirmDefaultBranch"] !== true) {
            return HttpServerResponse.jsonUnsafe(
              {
                ok: false,
                _tag: "DefaultBranchConfirmRequired",
                branch,
                message: `Explicit confirmation required to push '${branch}'`
              },
              { status: 409, headers: cors }
            )
          }
          const pushRes = tryExecGitDetailed(repoRoot, ["push", "--porcelain", remote, branch])
          if (!pushRes.ok) {
            return HttpServerResponse.jsonUnsafe(
              { ok: false, error: "Push failed", stderr: (pushRes.stderr || pushRes.stdout).trim() },
              { status: 409, headers: cors }
            )
          }
          return HttpServerResponse.jsonUnsafe(
            { ok: true, remote, branch, output: pushRes.stdout.trim() },
            { status: 200, headers: { "cache-control": "no-store", ...cors } }
          )
        }

        if (gitOp === "pull") {
          const args = ["pull", "--ff-only"]
          const remote = typeof body["remote"] === "string" && body["remote"].trim() ? body["remote"].trim() : undefined
          const branch = typeof body["branch"] === "string" && body["branch"].trim() ? body["branch"].trim() : undefined
          if (remote) {
            if (!isValidGitRefInput(remote)) {
              return HttpServerResponse.jsonUnsafe(
                { _tag: "InvalidRequestError", field: "remote", message: "Invalid git remote" },
                { status: 400, headers: cors }
              )
            }
            args.push(remote)
          }
          if (branch) {
            if (!isValidGitRefInput(branch)) {
              return HttpServerResponse.jsonUnsafe(
                { _tag: "InvalidRequestError", field: "branch", message: "Invalid git branch" },
                { status: 400, headers: cors }
              )
            }
            args.push(branch)
          }
          const pullRes = tryExecGitDetailed(repoRoot, args)
          if (!pullRes.ok) {
            return HttpServerResponse.jsonUnsafe(
              { ok: false, error: "Fast-forward pull failed", stderr: (pullRes.stderr || pullRes.stdout).trim() },
              { status: 409, headers: cors }
            )
          }
          invalidateGitBranchesCache(repoRoot)
          return HttpServerResponse.jsonUnsafe(
            { ok: true, output: pullRes.stdout.trim() },
            { status: 200, headers: { "cache-control": "no-store", ...cors } }
          )
        }

        if (gitOp === "checkout") {
          const branch = typeof body["branch"] === "string" ? body["branch"].trim() : ""
          const create = body["create"] === true
          if (!isValidGitRefInput(branch)) {
            return HttpServerResponse.jsonUnsafe(
              { _tag: "InvalidRequestError", field: "branch", message: "Invalid branch name" },
              { status: 400, headers: cors }
            )
          }
          const dirtyCheck = tryExecGit(repoRoot, ["status", "--porcelain"])?.trim() ?? ""
          if (dirtyCheck.length > 0) {
            return HttpServerResponse.jsonUnsafe(
              {
                ok: false,
                _tag: "DirtyWorktreeError",
                message: "Working tree has uncommitted changes"
              },
              { status: 409, headers: cors }
            )
          }
          const coArgs = create ? ["checkout", "-b", branch] : ["checkout", branch]
          const coRes = tryExecGitDetailed(repoRoot, coArgs)
          if (!coRes.ok) {
            return HttpServerResponse.jsonUnsafe(
              { ok: false, error: "Checkout failed", stderr: (coRes.stderr || coRes.stdout).trim() },
              { status: 409, headers: cors }
            )
          }
          invalidateGitBranchesCache(repoRoot)
          return HttpServerResponse.jsonUnsafe(
            { ok: true, branch, created: create },
            { status: 200, headers: { "cache-control": "no-store", ...cors } }
          )
        }

        if (gitOp === "pr") {
          const title = typeof body["title"] === "string" ? body["title"].trim() : ""
          if (!title || title.includes("\0")) {
            return HttpServerResponse.jsonUnsafe(
              { _tag: "InvalidRequestError", field: "title", message: "PR title is required" },
              { status: 400, headers: cors }
            )
          }
          const prBody = typeof body["body"] === "string" ? body["body"] : ""
          const base = typeof body["base"] === "string" && body["base"].trim() ? body["base"].trim() : undefined
          if (base && !isValidGitRefInput(base)) {
            return HttpServerResponse.jsonUnsafe(
              { _tag: "InvalidRequestError", field: "base", message: "Invalid base branch" },
              { status: 400, headers: cors }
            )
          }
          const ghArgs = ["pr", "create", "--title", title, "--body", prBody]
          if (base) ghArgs.push("--base", base)
          if (body["draft"] === true) ghArgs.push("--draft")
          const createRes = tryExecGhDetailed(repoRoot, ghArgs)
          if (!createRes.ok) {
            return HttpServerResponse.jsonUnsafe(
              {
                ok: false,
                error: createRes.unavailable ? "gh CLI not installed" : "Failed to create PR",
                stderr: createRes.stderr.trim()
              },
              { status: createRes.unavailable ? 503 : 409, headers: cors }
            )
          }
          const url = createRes.stdout.trim()
          const numMatch = /\/pull\/(\d+)\b/.exec(url)
          return HttpServerResponse.jsonUnsafe(
            {
              ok: true,
              url,
              title,
              ...(numMatch ? { number: Number.parseInt(numMatch[1]!, 10) } : {})
            },
            { status: 200, headers: { "cache-control": "no-store", ...cors } }
          )
        }
      }
    }

    // 6a. Multi-PTY tab actions: POST /api/session/:id/pty/:ptyId/(input|resize) & DELETE /api/session/:id/pty/:ptyId
    const ptyItemMatch = /^\/(?:api\/)?session\/([^/]+)\/pty\/([^/]+)(?:\/(input|resize))?$/.exec(pathname)
    if (ptyItemMatch) {
      const sessionId = decodeURIComponent(ptyItemMatch[1] ?? "")
      const ptyId = decodeURIComponent(ptyItemMatch[2] ?? "")
      const action = ptyItemMatch[3]
      const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
      if (sessionOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "SessionNotFoundError", sessionID: sessionId, message: "Session not found" },
          { status: 404, headers: cors }
        )
      }
      const tabMap = getSessionPtyTabMap(sessionId)
      const tab = tabMap.get(ptyId)
      if (!tab) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "NotFoundError", message: `PTY tab '${ptyId}' not found` },
          { status: 404, headers: cors }
        )
      }

      if (!action && req.method === "DELETE") {
        if (tab.child && tab.running) {
          try {
            tab.child.kill("SIGTERM")
          } catch {
            // ignore
          }
        }
        tab.running = false
        tab.listeners.clear()
        tabMap.delete(ptyId)
        return HttpServerResponse.jsonUnsafe(
          { ok: true, ptyId, deleted: true },
          { status: 200, headers: { "cache-control": "no-store", ...cors } }
        )
      }

      if (action === "input" && req.method === "POST") {
        if (!isPtyAllowedForPermissionMode(sessionOpt.value.permissionMode)) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "ForbiddenError", message: "Terminal input disabled in this permission mode" },
            { status: 403, headers: cors }
          )
        }
        if (!tab.running || !tab.child || !tab.child.stdin || tab.child.stdin.destroyed) {
          return HttpServerResponse.jsonUnsafe(
            { _tag: "ConflictError", message: "PTY tab is no longer running" },
            { status: 409, headers: cors }
          )
        }
        const abOpt = yield* req.arrayBuffer.pipe(Effect.option)
        let data = ""
        if (abOpt._tag === "Some" && abOpt.value.byteLength > 0) {
          try {
            const parsed = JSON.parse(Buffer.from(abOpt.value).toString("utf8")) as Record<string, unknown>
            if (typeof parsed["data"] === "string") data = parsed["data"]
            else if (typeof parsed["text"] === "string") data = parsed["text"]
          } catch {
            return HttpServerResponse.jsonUnsafe(
              { _tag: "InvalidRequestError", message: "Malformed JSON request body" },
              { status: 400, headers: cors }
            )
          }
        }
        if (data === "\x03") {
          try {
            tab.child.kill("SIGINT")
          } catch {
            // ignore
          }
        } else if (data === "\x04") {
          try {
            tab.child.stdin.end()
          } catch {
            // ignore
          }
        } else if (data.length > 0) {
          try {
            tab.child.stdin.write(data)
          } catch {
            return HttpServerResponse.jsonUnsafe(
              { _tag: "ConflictError", message: "Failed to write stdin to PTY" },
              { status: 409, headers: cors }
            )
          }
        }
        tab.updatedAtMs = Date.now()
        return HttpServerResponse.jsonUnsafe(
          { ok: true, ptyId, bytes: Buffer.byteLength(data, "utf8") },
          { status: 200, headers: { "cache-control": "no-store", ...cors } }
        )
      }

      if (action === "resize" && req.method === "POST") {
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
        tab.cols = clampPtyCols(body["cols"])
        tab.rows = clampPtyRows(body["rows"])
        tab.updatedAtMs = Date.now()
        return HttpServerResponse.jsonUnsafe(
          { ok: true, ptyId, cols: tab.cols, rows: tab.rows },
          { status: 200, headers: { "cache-control": "no-store", ...cors } }
        )
      }
    }

    // 6b. GET|POST /api/session/:id/pty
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
        if (rawAfter === undefined) {
          const tabMap = getSessionPtyTabMap(sessionId)
          return HttpServerResponse.jsonUnsafe(
            {
              sessionID: sessionId,
              tabs: [...tabMap.values()].map(toPtyTabSummary)
            },
            { status: 200, headers: { "cache-control": "no-store", ...cors } }
          )
        }
        let afterOffset = 0
        if (rawAfter.length > 0) {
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

      const hasCommandField = typeof body["command"] === "string"
      if (!hasCommandField) {
        // Spawn or attach to an interactive persistent PTY tab
        const tabMap = getSessionPtyTabMap(sessionId)
        const requestedPtyId = typeof body["ptyId"] === "string" ? body["ptyId"].trim() : ""
        let tab = requestedPtyId ? tabMap.get(requestedPtyId) : undefined
        if (!tab) {
          if (tabMap.size >= MAX_PTY_TABS_PER_SESSION) {
            return HttpServerResponse.jsonUnsafe(
              { _tag: "ConflictError", message: `Maximum ${MAX_PTY_TABS_PER_SESSION} PTY tabs per session reached` },
              { status: 409, headers: cors }
            )
          }
          tab = spawnInteractivePtyTab({
            sessionID: sessionId,
            cwd: realCwd,
            cols: clampPtyCols(body["cols"]),
            rows: clampPtyRows(body["rows"]),
            label: typeof body["label"] === "string" ? body["label"] : undefined
          })
        }
        const afterOffset =
          typeof body["after"] === "number" && Number.isInteger(body["after"]) && body["after"] >= 0
            ? body["after"]
            : 0
        const acceptHeader = req.headers["accept"] ?? ""
        const wantStream =
          body["stream"] === true ||
          urlObj.searchParams.get("stream") === "1" ||
          acceptHeader.includes("text/event-stream")
        if (wantStream) {
          return buildPtySseResponse(tab, afterOffset, cors)
        }
        const snap: SessionPtyTabSnapshotResponse = {
          ...toPtyTabSummary(tab),
          sessionID: sessionId,
          output: slicePtyRingFromOffset(tab, afterOffset)
        }
        return HttpServerResponse.jsonUnsafe(snap, {
          status: 200,
          headers: { "cache-control": "no-store", ...cors }
        })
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
