/**
 * Layer 2 — Workspace Trust Gate, 2-Phase Env Loading, and atomic `O_EXCL` lockfile primitives.
 *
 * Persists canonicalized (`realpathSync`) trusted workspace roots in
 * `~/.openagents/psionic-code/trusted-workspaces.json`. Before a workspace is trusted,
 * repo-local `.mcp.json`, repo-local settings (`.openagents/settings.json` / `.psionic/settings.json`),
 * and repo hooks remain inactive and only `SAFE_ENV_VARS` are exposed in Phase 1.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"

export const SAFE_ENV_VARS: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "COLORTERM",
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",
  "NO_COLOR",
  "FORCE_COLOR",
  "CLICOLOR",
  "CLICOLOR_FORCE",
  "COLUMNS",
  "LINES",
  "EDITOR",
  "VISUAL",
  "PAGER",
  "PWD",
  "OLDPWD",
  "SHLVL",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "PSIONIC_CA_CERT",
  "PSIONIC_CLIENT_CERT",
  "PSIONIC_CLIENT_KEY",
  "OA_TRUST_WORKSPACE",
  "PSIONIC_FEATURE_WORKSPACE_TRUST",
  "CI",
  "SSH_CONNECTION"
])

export type TrustSource = "interactive" | "cli" | "command" | "api"

export const TrustedWorkspaceEntry = Schema.Struct({
  path: Schema.NonEmptyString,
  trustedAt: Schema.NonEmptyString,
  source: Schema.optionalKey(Schema.Literals(["interactive", "cli", "command", "api"]))
})
export type TrustedWorkspaceEntry = typeof TrustedWorkspaceEntry.Type

const TrustedWorkspacesStoreSchema = Schema.Struct({
  schemaVersion: Schema.optionalKey(Schema.Number),
  workspaces: Schema.Array(TrustedWorkspaceEntry)
})

const TrustedWorkspacesStoreFromJson = Schema.fromJsonString(TrustedWorkspacesStoreSchema)

export interface FileLockOptions {
  /** Max time to wait to acquire the lockfile before failing (default: 5000 ms). */
  readonly timeoutMs?: number | undefined
  /** Age after which an existing lockfile is treated as stale and reclaimed (default: 10000 ms). */
  readonly staleLockMs?: number | undefined
  /** Base retry delay in milliseconds (default: 10 ms). */
  readonly retryDelayMs?: number | undefined
}

const DEFAULT_LOCK_TIMEOUT_MS = 5_000
const DEFAULT_STALE_LOCK_MS = 10_000
const DEFAULT_LOCK_RETRY_MS = 10

const syncWaitArray = new Int32Array(new SharedArrayBuffer(4))

function sleepSyncMs(ms: number): void {
  if (ms <= 0) return
  try {
    Atomics.wait(syncWaitArray, 0, 0, ms)
  } catch {
    // Fallback if Atomics.wait is disallowed on a main thread variant
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      // bounded spin
    }
  }
}

function sleepAsyncMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

function tryReclaimStaleLock(lockPath: string, staleLockMs: number): boolean {
  try {
    const stat = fs.statSync(lockPath)
    if (Date.now() - stat.mtimeMs >= staleLockMs) {
      fs.unlinkSync(lockPath)
      return true
    }
  } catch {
    // Lock disappeared concurrently
    return true
  }
  return false
}

function acquireLockOnce(lockPath: string): { readonly acquired: true; readonly token: string } | { readonly acquired: false } {
  const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`
  try {
    const fd = fs.openSync(
      lockPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
      0o600
    )
    try {
      fs.writeFileSync(
        fd,
        `${JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() })}\n`,
        "utf8"
      )
    } finally {
      fs.closeSync(fd)
    }
    return { acquired: true, token }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "EEXIST") {
      return { acquired: false }
    }
    throw err
  }
}

function releaseLock(lockPath: string, token: string): void {
  try {
    const raw = fs.readFileSync(lockPath, "utf8")
    if (!raw.includes(token)) return
  } catch {
    return
  }
  try {
    fs.unlinkSync(lockPath)
  } catch {
    // Already removed
  }
}

/**
 * Execute `fn` while holding an atomic `O_EXCL` lockfile next to `targetPath`
 * (with stale-lock recovery and bounded retry).
 */
export function withFileLockSync<T>(
  targetPath: string,
  fn: () => T,
  options: FileLockOptions = {}
): T {
  const lockPath = `${targetPath}.lock`
  const timeoutMs = Math.max(50, options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS)
  const staleLockMs = Math.max(100, options.staleLockMs ?? DEFAULT_STALE_LOCK_MS)
  const retryDelayMs = Math.max(2, options.retryDelayMs ?? DEFAULT_LOCK_RETRY_MS)

  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + timeoutMs
  let token: string | undefined

  while (token === undefined) {
    const attempt = acquireLockOnce(lockPath)
    if (attempt.acquired) {
      token = attempt.token
      break
    }
    if (tryReclaimStaleLock(lockPath, staleLockMs)) {
      continue
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out acquiring file lock '${lockPath}' after ${timeoutMs}ms.`)
    }
    sleepSyncMs(retryDelayMs)
  }

  try {
    return fn()
  } finally {
    releaseLock(lockPath, token)
  }
}

/**
 * Async variant of `withFileLockSync` so concurrent `Promise.all` writers on the
 * same event loop serialize cleanly without blocking timers or I/O.
 */
export async function withFileLock<T>(
  targetPath: string,
  fn: () => Promise<T> | T,
  options: FileLockOptions = {}
): Promise<T> {
  const lockPath = `${targetPath}.lock`
  const timeoutMs = Math.max(50, options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS)
  const staleLockMs = Math.max(100, options.staleLockMs ?? DEFAULT_STALE_LOCK_MS)
  const retryDelayMs = Math.max(2, options.retryDelayMs ?? DEFAULT_LOCK_RETRY_MS)

  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + timeoutMs
  let token: string | undefined

  while (token === undefined) {
    const attempt = acquireLockOnce(lockPath)
    if (attempt.acquired) {
      token = attempt.token
      break
    }
    if (tryReclaimStaleLock(lockPath, staleLockMs)) {
      continue
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out acquiring file lock '${lockPath}' after ${timeoutMs}ms.`)
    }
    await sleepAsyncMs(retryDelayMs)
  }

  try {
    return await fn()
  } finally {
    releaseLock(lockPath, token)
  }
}

export interface AtomicWriteWithBackupResult {
  readonly filePath: string
  readonly backupPath?: string | undefined
  readonly contentHash: string
}

/**
 * Rotate existing file into `${filePath}.bak` (and `${filePath}.bak.1` if a prior backup exists)
 * and atomically write `serialized` via a unique temp file + `renameSync`.
 */
export function atomicWriteFileWithBackup(
  filePath: string,
  serialized: string,
  options: { readonly mode?: number | undefined; readonly preserveBackup?: boolean | undefined } = {}
): AtomicWriteWithBackupResult {
  const mode = options.mode ?? 0o600
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

  let backupPath: string | undefined
  if (options.preserveBackup !== false && fs.existsSync(filePath)) {
    const bak1 = `${filePath}.bak`
    const bak2 = `${filePath}.bak.1`
    try {
      if (fs.existsSync(bak1)) {
        fs.copyFileSync(bak1, bak2)
      }
      fs.copyFileSync(filePath, bak1)
      try {
        fs.chmodSync(bak1, mode)
      } catch {
        // Best-effort POSIX chmod
      }
      backupPath = bak1
    } catch {
      // Best-effort backup rotation
    }
  }

  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
  fs.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode })
  fs.renameSync(tmpPath, filePath)
  try {
    fs.chmodSync(filePath, mode)
  } catch {
    // Best-effort POSIX chmod
  }

  const contentHash = crypto.createHash("sha256").update(serialized, "utf8").digest("hex")
  return {
    filePath,
    ...(backupPath !== undefined ? { backupPath } : {}),
    contentHash
  }
}

export function resolveTrustedWorkspacesFilePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "trusted-workspaces.json")
}

export function canonicalizeWorkspacePath(cwd: string): string {
  const resolved = path.resolve(cwd)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

/**
 * Phase 1 pre-trust environment filter: exposes ONLY `SAFE_ENV_VARS` before a
 * workspace has passed the trust gate.
 */
export function filterSafePreTrustEnv(
  env: Readonly<Record<string, string | undefined>> = process.env
): Record<string, string> {
  const safe: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && SAFE_ENV_VARS.has(key)) {
      safe[key] = value
    }
  }
  return safe
}

export interface ReadTrustedWorkspacesResult {
  readonly entries: ReadonlyArray<TrustedWorkspaceEntry>
  readonly warning?: string | undefined
}

export function readTrustedWorkspaces(options: {
  readonly homeDir?: string | undefined
} = {}): ReadTrustedWorkspacesResult {
  const filePath = resolveTrustedWorkspacesFilePath(options.homeDir)
  if (!fs.existsSync(filePath)) {
    return { entries: [] }
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(TrustedWorkspacesStoreFromJson)(raw)
    if (Option.isNone(decoded)) {
      return {
        entries: [],
        warning: `Malformed trusted workspaces store at '${filePath}'; ignoring invalid entries.`
      }
    }
    return { entries: decoded.value.workspaces }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return {
      entries: [],
      warning: `Failed to read trusted workspaces store '${filePath}': ${detail}`
    }
  }
}

function isSameOrChildPath(candidate: string, root: string): boolean {
  if (candidate === root) return true
  const normalizedRoot = root.endsWith(path.sep) ? root : `${root}${path.sep}`
  return candidate.startsWith(normalizedRoot)
}

function isTrustEnvFlagEnabled(
  env: Readonly<Record<string, string | undefined>>
): boolean {
  const raw = env["OA_TRUST_WORKSPACE"]?.trim().toLowerCase()
  return raw === "1" || raw === "true" || raw === "yes"
}

export interface WorkspaceTrustCheckOptions {
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly trustWorkspaceFlag?: boolean | undefined
  readonly workspaceTrustEnabled?: boolean | undefined
}

/**
 * Returns `true` when `cwd` (canonicalized via `realpathSync`) is trusted via:
 * 0. workspace trust feature flag disabled (default `false`),
 * 1. explicit `--trust-workspace` CLI flag (`trustWorkspaceFlag: true`),
 * 2. `OA_TRUST_WORKSPACE=1`, or
 * 3. a persisted trusted workspace root (exact match or parent directory) in
 *    `~/.openagents/psionic-code/trusted-workspaces.json`.
 */
export function isWorkspaceTrusted(
  cwd: string,
  options: WorkspaceTrustCheckOptions = {}
): boolean {
  const env = options.env ?? process.env
  const featureEnabled =
    options.workspaceTrustEnabled ?? isWorkspaceTrustFeatureEnabled(env)
  if (!featureEnabled) return true
  if (options.trustWorkspaceFlag === true) return true
  if (isTrustEnvFlagEnabled(env)) return true

  const canonical = canonicalizeWorkspacePath(cwd)
  const { entries } = readTrustedWorkspaces({ homeDir: options.homeDir })
  for (const entry of entries) {
    const entryCanonical = canonicalizeWorkspacePath(entry.path)
    if (isSameOrChildPath(canonical, entryCanonical)) {
      return true
    }
  }
  return false
}

export interface TrustWorkspaceOptions {
  readonly homeDir?: string | undefined
  readonly source?: TrustSource | undefined
  readonly nowIso?: string | undefined
}

/**
 * Persist `cwd` (canonicalized via `realpathSync`) into `trusted-workspaces.json`
 * under an atomic `O_EXCL` lockfile with `.bak` backup rotation.
 */
export function trustWorkspace(
  cwd: string,
  options: TrustWorkspaceOptions = {}
): TrustedWorkspaceEntry {
  const filePath = resolveTrustedWorkspacesFilePath(options.homeDir)
  const canonical = canonicalizeWorkspacePath(cwd)
  const entry: TrustedWorkspaceEntry = {
    path: canonical,
    trustedAt: options.nowIso ?? new Date().toISOString(),
    source: options.source ?? "api"
  }

  return withFileLockSync(filePath, () => {
    const existing = readTrustedWorkspaces({ homeDir: options.homeDir }).entries
    const filtered = existing.filter((e) => canonicalizeWorkspacePath(e.path) !== canonical)
    const next = [...filtered, entry].sort((a, b) => a.path.localeCompare(b.path))
    const serialized = `${JSON.stringify({ schemaVersion: 1, workspaces: next }, null, 2)}\n`
    atomicWriteFileWithBackup(filePath, serialized)
    return entry
  })
}

/**
 * Revoke persisted workspace trust for `cwd` (canonicalized via `realpathSync`).
 * Returns `true` if a persisted entry was removed.
 */
export function revokeWorkspaceTrust(
  cwd: string,
  options: { readonly homeDir?: string | undefined } = {}
): boolean {
  const filePath = resolveTrustedWorkspacesFilePath(options.homeDir)
  if (!fs.existsSync(filePath)) return false
  const canonical = canonicalizeWorkspacePath(cwd)

  return withFileLockSync(filePath, () => {
    const existing = readTrustedWorkspaces({ homeDir: options.homeDir }).entries
    const remaining = existing.filter((e) => canonicalizeWorkspacePath(e.path) !== canonical)
    if (remaining.length === existing.length) return false
    const serialized = `${JSON.stringify({ schemaVersion: 1, workspaces: remaining }, null, 2)}\n`
    atomicWriteFileWithBackup(filePath, serialized)
    return true
  })
}

export interface WorkspaceUntrustedArtifacts {
  readonly hasRepoMcpConfig: boolean
  readonly hasRepoSettings: boolean
  readonly hasRepoHooks: boolean
  readonly detectedPaths: ReadonlyArray<string>
}

export function inspectWorkspaceUntrustedArtifacts(cwd: string): WorkspaceUntrustedArtifacts {
  const root = canonicalizeWorkspacePath(cwd)
  const mcpCandidates = [
    path.join(root, ".mcp.json"),
    path.join(root, ".cursor", "mcp.json")
  ]
  const settingsCandidates = [
    path.join(root, ".openagents", "settings.json"),
    path.join(root, ".psionic", "settings.json")
  ]
  const hookCandidates = [
    path.join(root, ".openagents", "hooks"),
    path.join(root, ".psionic", "hooks"),
    path.join(root, ".openagents", "hooks.json"),
    path.join(root, ".psionic", "hooks.json")
  ]

  const detectedPaths: Array<string> = []
  let hasRepoMcpConfig = false
  let hasRepoSettings = false
  let hasRepoHooks = false

  for (const p of mcpCandidates) {
    if (fs.existsSync(p)) {
      hasRepoMcpConfig = true
      detectedPaths.push(p)
    }
  }
  for (const p of settingsCandidates) {
    if (fs.existsSync(p)) {
      hasRepoSettings = true
      detectedPaths.push(p)
    }
  }
  for (const p of hookCandidates) {
    if (fs.existsSync(p)) {
      hasRepoHooks = true
      detectedPaths.push(p)
    }
  }

  return {
    hasRepoMcpConfig,
    hasRepoSettings,
    hasRepoHooks,
    detectedPaths
  }
}

export interface WorkspaceTrustPromptRequest {
  readonly cwd: string
  readonly canonicalPath: string
  readonly artifacts: WorkspaceUntrustedArtifacts
}

export interface ResolveWorkspaceTrustGateOptions {
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly trustWorkspaceFlag?: boolean | undefined
  readonly headless?: boolean | undefined
  readonly promptForTrust?: ((request: WorkspaceTrustPromptRequest) => Promise<boolean>) | undefined
  readonly persistInteractiveTrust?: boolean | undefined
  readonly workspaceTrustEnabled?: boolean | undefined
}

export interface WorkspaceTrustGateResult {
  readonly trusted: boolean
  readonly canonicalPath: string
  readonly source: "cli-flag" | "env" | "persisted" | "interactive" | "untrusted" | "disabled"
  /** Phase 1 = pre-trust (`SAFE_ENV_VARS` only); Phase 2 = trusted (full env + repo settings/MCP). */
  readonly phase: 1 | 2
  readonly activeEnv: Readonly<Record<string, string | undefined>>
  readonly artifacts: WorkspaceUntrustedArtifacts
  readonly warning?: string | undefined
}

/**
 * Resolve the 2-phase workspace trust gate for `cwd`:
 * - When the workspace trust feature flag is disabled (default `false`), returns
 *   trusted Phase 2 immediately with full env and zero prompts.
 * - Phase 1 (untrusted): exposes only `SAFE_ENV_VARS` and blocks repo `.mcp.json`,
 *   repo `project` settings, and repo hooks.
 * - Phase 2 (trusted): unlocks repo-local settings, `.mcp.json`, and full env loading.
 */
export async function resolveWorkspaceTrustGate(
  cwd: string,
  options: ResolveWorkspaceTrustGateOptions = {}
): Promise<WorkspaceTrustGateResult> {
  const env = options.env ?? process.env
  const canonicalPath = canonicalizeWorkspacePath(cwd)
  const featureEnabled =
    options.workspaceTrustEnabled ?? isWorkspaceTrustFeatureEnabled(env)
  if (!featureEnabled) {
    return {
      trusted: true,
      canonicalPath,
      source: "disabled",
      phase: 2,
      activeEnv: { ...env },
      artifacts: {
        hasRepoMcpConfig: false,
        hasRepoSettings: false,
        hasRepoHooks: false,
        detectedPaths: []
      }
    }
  }
  const artifacts = inspectWorkspaceUntrustedArtifacts(canonicalPath)

  if (options.trustWorkspaceFlag === true) {
    return {
      trusted: true,
      canonicalPath,
      source: "cli-flag",
      phase: 2,
      activeEnv: { ...env },
      artifacts
    }
  }

  if (isTrustEnvFlagEnabled(env)) {
    return {
      trusted: true,
      canonicalPath,
      source: "env",
      phase: 2,
      activeEnv: { ...env },
      artifacts
    }
  }

  if (
    isWorkspaceTrusted(canonicalPath, {
      homeDir: options.homeDir,
      env: {},
      workspaceTrustEnabled: true
    })
  ) {
    return {
      trusted: true,
      canonicalPath,
      source: "persisted",
      phase: 2,
      activeEnv: { ...env },
      artifacts
    }
  }

  if (!options.headless && options.promptForTrust) {
    const approved = await options.promptForTrust({
      cwd,
      canonicalPath,
      artifacts
    })
    if (approved) {
      if (options.persistInteractiveTrust !== false) {
        trustWorkspace(canonicalPath, {
          homeDir: options.homeDir,
          source: "interactive"
        })
      }
      return {
        trusted: true,
        canonicalPath,
        source: "interactive",
        phase: 2,
        activeEnv: { ...env },
        artifacts
      }
    }
  }

  const skippedItems: Array<string> = []
  if (artifacts.hasRepoMcpConfig) skippedItems.push("repo .mcp.json")
  if (artifacts.hasRepoSettings) skippedItems.push("repo project settings")
  if (artifacts.hasRepoHooks) skippedItems.push("repo hooks")

  const warning =
    skippedItems.length > 0
      ? `Workspace '${canonicalPath}' is untrusted (Phase 1 safe env only); skipped ${skippedItems.join(", ")}. Run '/trust grant' or pass '--trust-workspace' to enable.`
      : undefined

  return {
    trusted: false,
    canonicalPath,
    source: "untrusted",
    phase: 1,
    activeEnv: filterSafePreTrustEnv(env),
    artifacts,
    ...(warning !== undefined ? { warning } : {})
  }
}
