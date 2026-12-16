/**
 * Layer 3 — Local IDE Companion Lockfile Discovery (`R2-25` / `S6-42`).
 *
 * Discovers running local IDE companion servers (VS Code, Cursor, JetBrains,
 * Antigravity, Windsurf, Zed, OpenAgents Desktop) by scanning loopback lockfiles:
 * - Native Psionic / OpenAgents lockfiles: `~/.openagents/ide/*.lock`
 * - Read-compatible companion lockfiles: `~/.claude/ide/*.lock`
 * - Explicit environment overrides: `PSIONIC_IDE_LOCK_DIR`, `OA_IDE_LOCK_DIR`,
 *   `PSIONIC_CONFIG_DIR/ide`, `CLAUDE_CONFIG_DIR/ide`
 *
 * Enforces:
 * - Strict loopback host & URL validation (`isStrictLoopbackHost` / `isStrictLoopbackUrl`)
 * - Non-empty auth token presence
 * - Live PID validation (`process.kill(pid, 0)`) with stale-lock filtering
 * - Realpath-normalized workspace folder prefix matching against active `cwd`
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isStrictLoopbackHost, isStrictLoopbackUrl } from "../runtime/loopback.ts"

export type IdeKind =
  | "vscode"
  | "cursor"
  | "jetbrains"
  | "antigravity"
  | "windsurf"
  | "zed"
  | "openagents-desktop"
  | "unknown"

export type IdeTransportKind = "ws" | "sse" | "auto"

export type IdeLockfileSource = "openagents" | "claude-compat" | "env" | "custom"

export type WorkspaceMatchKind = "exact" | "descendant" | "ancestor" | "none"

export type IdeLockfileRejectionReason =
  | "unreadable"
  | "invalid_json"
  | "invalid_port"
  | "invalid_pid"
  | "stale_pid"
  | "non_loopback"
  | "missing_auth_token"

export interface IdeLockfileDirectorySpec {
  readonly path: string
  readonly source: IdeLockfileSource
}

export interface WorkspaceMatchResult {
  readonly matched: boolean
  readonly kind: WorkspaceMatchKind
  readonly matchedFolder?: string | undefined
  readonly matchDepth: number
}

export interface DiscoveredIdeCompanion {
  /** Deterministic identifier (`<kind>:<host>:<port>:<pid>`). */
  readonly id: string
  readonly ideName: string
  readonly displayName: string
  readonly kind: IdeKind
  readonly pid: number
  readonly host: string
  readonly port: number
  readonly transport: IdeTransportKind
  /** Canonical loopback HTTP origin (`http://127.0.0.1:<port>`). */
  readonly httpBaseUrl: string
  /** Canonical loopback WS URL (`ws://127.0.0.1:<port><wsPath>`). */
  readonly wsUrl: string
  /** Canonical loopback SSE URL (`http://127.0.0.1:<port><ssePath>`). */
  readonly sseUrl: string
  readonly wsPath: string
  readonly ssePath: string
  readonly messagePath?: string | undefined
  readonly authToken: string
  readonly workspaceFolders: ReadonlyArray<string>
  readonly workspaceMatch: boolean
  readonly workspaceMatchKind: WorkspaceMatchKind
  readonly matchedWorkspaceFolder?: string | undefined
  readonly workspaceMatchDepth: number
  readonly terminalEnvMatch: boolean
  readonly lockfilePath: string
  readonly source: IdeLockfileSource
  readonly lockfileMtimeMs: number
  readonly runningInWindows?: boolean | undefined
  readonly protocolVersion?: string | undefined
  readonly extensionVersion?: string | undefined
}

export interface RejectedIdeLockfile {
  readonly lockfilePath: string
  readonly source: IdeLockfileSource
  readonly reason: IdeLockfileRejectionReason
  readonly detail: string
  readonly pid?: number | undefined
  readonly port?: number | undefined
  readonly pruned?: boolean | undefined
}

export interface IdeDiscoveryResult {
  readonly cwd: string
  readonly scannedDirectories: ReadonlyArray<IdeLockfileDirectorySpec>
  readonly companions: ReadonlyArray<DiscoveredIdeCompanion>
  readonly rejected: ReadonlyArray<RejectedIdeLockfile>
  readonly terminalIdeHint?: IdeKind | undefined
  readonly discoveredAtMs: number
}

export interface DiscoverIdeCompanionsOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  /** Explicit directories override (replaces default/env scan paths when provided). */
  readonly directories?: ReadonlyArray<string | IdeLockfileDirectorySpec> | undefined
  /** Injectable PID liveness probe (defaults to `isProcessAlive`). */
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
  /** Injectable realpath normalizer (defaults to `normalizeFilesystemPath`). */
  readonly resolveRealPath?: ((targetPath: string) => string) | undefined
  /** If true, unlink stale lockfiles (dead PIDs) from writable non-compat directories. Default: `false`. */
  readonly pruneStale?: boolean | undefined
  /** Allow pruning stale lockfiles inside `~/.claude/ide` when `pruneStale` is true. Default: `false`. */
  readonly pruneReadCompat?: boolean | undefined
  /** Only return companions matching `cwd` (exact/descendant/ancestor). Default: `false`. */
  readonly matchingWorkspaceOnly?: boolean | undefined
}

const VALID_PORT_MIN = 1
const VALID_PORT_MAX = 65535

/**
 * Validate whether a bare port value is a valid TCP port (`1..65535`).
 */
export function isValidTcpPort(port: unknown): port is number {
  return (
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= VALID_PORT_MIN &&
    port <= VALID_PORT_MAX
  )
}

/**
 * Validate whether an IDE companion URL is strictly local loopback over plain
 * `http:` or `ws:` with zero userinfo and no octal/hex/shorthand IP tricks.
 *
 * Delegates canonical validation to `isStrictLoopbackUrl()` from `src/runtime/loopback.ts`.
 */
export function isStrictLoopbackIdeUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) return false
  if (/^ws:\/\//i.test(trimmed)) {
    return isStrictLoopbackUrl(`http://${trimmed.slice("ws://".length)}`)
  }
  if (/^http:\/\//i.test(trimmed)) {
    return isStrictLoopbackUrl(trimmed)
  }
  return false
}

/**
 * Format a validated loopback host for inclusion in a URL authority (bracketing IPv6).
 */
export function formatLoopbackHostForUrl(host: string): string {
  const trimmed = host.trim()
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed
  }
  if (trimmed.includes(":")) {
    return `[${trimmed}]`
  }
  return trimmed
}

/**
 * Normalize an IDE name string into a canonical `IdeKind`.
 */
export function normalizeIdeKind(ideName: string): IdeKind {
  const lower = ideName.trim().toLowerCase()
  if (lower.length === 0) return "unknown"
  if (lower.includes("openagents")) return "openagents-desktop"
  if (lower.includes("antigravity")) return "antigravity"
  if (lower.includes("windsurf") || lower.includes("codeium")) return "windsurf"
  if (lower.includes("cursor")) return "cursor"
  if (lower.includes("zed")) return "zed"
  if (
    lower.includes("jetbrains") ||
    lower.includes("intellij") ||
    lower.includes("pycharm") ||
    lower.includes("webstorm") ||
    lower.includes("goland") ||
    lower.includes("rustrover") ||
    lower.includes("clion") ||
    lower.includes("rider") ||
    lower.includes("phpstorm") ||
    lower.includes("rubymine") ||
    lower.includes("datagrip") ||
    lower.includes("android studio")
  ) {
    return "jetbrains"
  }
  if (
    lower.includes("vscode") ||
    lower.includes("vs code") ||
    lower.includes("visual studio code") ||
    lower.includes("vscodium")
  ) {
    return "vscode"
  }
  return "unknown"
}

/**
 * Format a concise human-readable IDE display name.
 */
export function formatIdeDisplayName(ideName: string, kind: IdeKind): string {
  const trimmed = ideName.trim()
  if (trimmed.length > 0 && trimmed.toLowerCase() !== "ide") {
    return trimmed
  }
  switch (kind) {
    case "vscode":
      return "VS Code"
    case "cursor":
      return "Cursor"
    case "jetbrains":
      return "JetBrains IDE"
    case "antigravity":
      return "Antigravity"
    case "windsurf":
      return "Windsurf"
    case "zed":
      return "Zed"
    case "openagents-desktop":
      return "OpenAgents Desktop"
    case "unknown":
      return "Local IDE"
  }
}

/**
 * Detect whether the current terminal session appears to be hosted inside a known IDE.
 */
export function detectTerminalIdeHint(
  env: NodeJS.ProcessEnv = process.env
): IdeKind | undefined {
  if (env.OPENAGENTS_DESKTOP_PID || env.OPENAGENTS_IDE === "desktop") {
    return "openagents-desktop"
  }
  if (env.ANTIGRAVITY_CLI_ALIAS || env.ANTIGRAVITY_AGENT || env.ANTIGRAVITY_PID) {
    return "antigravity"
  }
  if (env.CURSOR_TRACE_ID || env.CURSOR_PID) {
    return "cursor"
  }
  if (env.WINDSURF_PID || env.CODEIUM_IDE === "windsurf") {
    return "windsurf"
  }
  if (
    env.JETBRAINS_IDE ||
    env.IDEA_INITIAL_DIRECTORY ||
    (env.TERMINAL_EMULATOR ?? "").toLowerCase().includes("jetbrains")
  ) {
    return "jetbrains"
  }
  if (env.ZED_TERM === "true") {
    return "zed"
  }
  const termProgram = (env.TERM_PROGRAM ?? "").trim().toLowerCase()
  if (termProgram.includes("antigravity")) return "antigravity"
  if (termProgram.includes("cursor")) return "cursor"
  if (termProgram.includes("windsurf")) return "windsurf"
  if (termProgram.includes("vscode") || env.VSCODE_PID || env.VSCODE_IPC_HOOK_CLI) {
    return "vscode"
  }
  return undefined
}

/**
 * Check whether a local process ID is alive using `process.kill(pid, 0)`.
 * Treats `EPERM` (process exists, owned by another user) as alive.
 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code?: unknown }).code)
        : undefined
    return code === "EPERM"
  }
}

/**
 * Normalize a filesystem path via `fs.realpathSync`, falling back cleanly to `path.resolve`.
 */
export function normalizeFilesystemPath(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

function stripTrailingSeparators(inputPath: string): string {
  const parsedRoot = path.parse(inputPath).root
  if (inputPath === parsedRoot) return inputPath
  let current = inputPath
  while (current.length > parsedRoot.length && (current.endsWith("/") || current.endsWith("\\"))) {
    current = current.slice(0, -1)
  }
  return current
}

function normalizeForComparison(p: string): string {
  const stripped = stripTrailingSeparators(p)
  return process.platform === "win32" ? stripped.toLowerCase() : stripped
}

function isPathPrefix(parentPath: string, childPath: string): boolean {
  const parent = normalizeForComparison(parentPath)
  const child = normalizeForComparison(childPath)
  if (parent === child) return true
  const parentRoot = normalizeForComparison(path.parse(parent).root)
  if (parent === parentRoot) {
    return child.startsWith(parent)
  }
  return child.startsWith(`${parent}${path.sep}`)
}

function pathSegmentDepth(normalizedPath: string): number {
  return normalizedPath.split(/[\\/]+/).filter((seg) => seg.length > 0).length
}

/**
 * Match `cwd` against a companion's `workspaceFolders` using realpath-normalized
 * prefix comparison. Prefers exact matches, then deepest descendant match, then
 * shallowest ancestor match.
 */
export function matchWorkspaceFolders(
  cwd: string,
  workspaceFolders: ReadonlyArray<string>,
  resolveRealPath: (targetPath: string) => string = normalizeFilesystemPath
): WorkspaceMatchResult {
  if (workspaceFolders.length === 0) {
    return { matched: false, kind: "none", matchDepth: 0 }
  }
  const normalizedCwd = resolveRealPath(cwd)
  const comparableCwd = normalizeForComparison(normalizedCwd)

  let best: WorkspaceMatchResult = { matched: false, kind: "none", matchDepth: 0 }

  for (const rawFolder of workspaceFolders) {
    const trimmed = rawFolder.trim()
    if (trimmed.length === 0) continue
    const normalizedFolder = resolveRealPath(trimmed)
    const comparableFolder = normalizeForComparison(normalizedFolder)
    const depth = pathSegmentDepth(normalizedFolder)

    if (comparableCwd === comparableFolder) {
      return {
        matched: true,
        kind: "exact",
        matchedFolder: rawFolder,
        matchDepth: depth + 1_000
      }
    }

    if (isPathPrefix(normalizedFolder, normalizedCwd)) {
      if (best.kind !== "descendant" || depth > best.matchDepth) {
        best = {
          matched: true,
          kind: "descendant",
          matchedFolder: rawFolder,
          matchDepth: depth
        }
      }
      continue
    }

    if (best.kind === "none" && isPathPrefix(normalizedCwd, normalizedFolder)) {
      best = {
        matched: true,
        kind: "ancestor",
        matchedFolder: rawFolder,
        matchDepth: depth
      }
    }
  }

  return best
}

/**
 * Resolve ordered lockfile directories to scan for local IDE companions.
 */
export function resolveIdeLockfileDirectories(options?: {
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly directories?: ReadonlyArray<string | IdeLockfileDirectorySpec> | undefined
}): ReadonlyArray<IdeLockfileDirectorySpec> {
  const env = options?.env ?? process.env
  const homeDir = options?.homeDir ?? os.homedir()
  const specs: Array<IdeLockfileDirectorySpec> = []
  const seen = new Set<string>()

  const pushDir = (dirPath: string, source: IdeLockfileSource): void => {
    const trimmed = dirPath.trim()
    if (trimmed.length === 0) return
    const expanded = trimmed.startsWith("~/")
      ? path.join(homeDir, trimmed.slice(2))
      : trimmed === "~"
        ? homeDir
        : trimmed
    const resolved = path.resolve(expanded)
    const key = normalizeForComparison(resolved)
    if (seen.has(key)) return
    seen.add(key)
    specs.push({ path: resolved, source })
  }

  if (options?.directories && options.directories.length > 0) {
    for (const entry of options.directories) {
      if (typeof entry === "string") {
        pushDir(entry, "custom")
      } else {
        pushDir(entry.path, entry.source)
      }
    }
    return specs
  }

  // 1. Explicit environment directory overrides
  for (const envVar of [env.PSIONIC_IDE_LOCK_DIR, env.OA_IDE_LOCK_DIR]) {
    if (!envVar) continue
    for (const segment of envVar.split(path.delimiter)) {
      pushDir(segment, "env")
    }
  }

  // 2. Native OpenAgents / Psionic lockfile directories
  pushDir(path.join(homeDir, ".openagents", "ide"), "openagents")
  pushDir(path.join(homeDir, ".openagents", "psionic-code", "ide"), "openagents")
  if (env.PSIONIC_CONFIG_DIR) {
    pushDir(path.join(env.PSIONIC_CONFIG_DIR, "ide"), "env")
  }

  // 3. Read-compat lockfile directories (VS Code / Cursor / JetBrains / Antigravity extensions)
  if (env.CLAUDE_CONFIG_DIR) {
    pushDir(path.join(env.CLAUDE_CONFIG_DIR, "ide"), "claude-compat")
  }
  pushDir(path.join(homeDir, ".claude", "ide"), "claude-compat")

  return specs
}

function normalizeUrlPath(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback
  const trimmed = raw.trim()
  if (trimmed.length === 0) return fallback
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`
}

function extractStringArray(raw: unknown): Array<string> {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    return [raw.trim()]
  }
  return []
}

function parsePortFromFilename(fileName: string): number | undefined {
  const match = /^(\d{1,5})\.lock$/i.exec(fileName)
  if (!match) return undefined
  const parsed = Number.parseInt(match[1]!, 10)
  return isValidTcpPort(parsed) ? parsed : undefined
}

function normalizeTransport(raw: unknown): IdeTransportKind {
  if (typeof raw !== "string") return "ws"
  const lower = raw.trim().toLowerCase()
  if (lower === "sse" || lower === "http" || lower === "streamable-http") return "sse"
  if (lower === "auto") return "auto"
  return "ws"
}

function sourcePriority(source: IdeLockfileSource): number {
  switch (source) {
    case "custom":
      return 4
    case "env":
      return 3
    case "openagents":
      return 2
    case "claude-compat":
      return 1
  }
}

function workspaceMatchPriority(kind: WorkspaceMatchKind): number {
  switch (kind) {
    case "exact":
      return 3
    case "descendant":
      return 2
    case "ancestor":
      return 1
    case "none":
      return 0
  }
}

function parseSingleLockfile(
  lockfilePath: string,
  source: IdeLockfileSource,
  cwd: string,
  terminalIdeHint: IdeKind | undefined,
  isPidAliveFn: (pid: number) => boolean,
  resolveRealPathFn: (targetPath: string) => string,
  pruneStale: boolean,
  pruneReadCompat: boolean
): { readonly companion?: DiscoveredIdeCompanion; readonly rejected?: RejectedIdeLockfile } {
  let rawText: string
  let mtimeMs = 0
  try {
    rawText = fs.readFileSync(lockfilePath, "utf8")
    const stat = fs.statSync(lockfilePath)
    mtimeMs = stat.mtimeMs
  } catch (err) {
    return {
      rejected: {
        lockfilePath,
        source,
        reason: "unreadable",
        detail: err instanceof Error ? err.message : String(err)
      }
    }
  }

  let parsedUnknown: unknown
  try {
    parsedUnknown = JSON.parse(rawText)
  } catch (err) {
    return {
      rejected: {
        lockfilePath,
        source,
        reason: "invalid_json",
        detail: err instanceof Error ? err.message : "Invalid JSON"
      }
    }
  }

  if (!parsedUnknown || typeof parsedUnknown !== "object" || Array.isArray(parsedUnknown)) {
    return {
      rejected: {
        lockfilePath,
        source,
        reason: "invalid_json",
        detail: "Lockfile payload must be a JSON object"
      }
    }
  }

  const record = parsedUnknown as Record<string, unknown>

  // 1. Validate explicit URL or host + port strictly for loopback
  let host = typeof record.host === "string" && record.host.trim().length > 0
    ? record.host.trim()
    : "127.0.0.1"
  let port: number | undefined =
    typeof record.port === "number"
      ? record.port
      : typeof record.port === "string" && /^\d+$/.test(record.port.trim())
        ? Number.parseInt(record.port.trim(), 10)
        : parsePortFromFilename(path.basename(lockfilePath))
  let explicitPath: string | undefined

  if (typeof record.url === "string" && record.url.trim().length > 0) {
    const rawUrl = record.url.trim()
    if (!isStrictLoopbackIdeUrl(rawUrl)) {
      return {
        rejected: {
          lockfilePath,
          source,
          reason: "non_loopback",
          detail: `Rejected non-loopback or unsupported IDE URL: ${rawUrl}`
        }
      }
    }
    try {
      const normalized = rawUrl.replace(/^ws:\/\//i, "http://")
      const urlObj = new URL(normalized)
      host = urlObj.hostname
      if (urlObj.port.length > 0) {
        const parsedUrlPort = Number.parseInt(urlObj.port, 10)
        if (isValidTcpPort(parsedUrlPort)) {
          port = parsedUrlPort
        }
      }
      if (urlObj.pathname && urlObj.pathname !== "/") {
        explicitPath = urlObj.pathname
      }
    } catch {
      return {
        rejected: {
          lockfilePath,
          source,
          reason: "non_loopback",
          detail: `Malformed IDE URL: ${rawUrl}`
        }
      }
    }
  }

  if (!isStrictLoopbackHost(host)) {
    return {
      rejected: {
        lockfilePath,
        source,
        reason: "non_loopback",
        detail: `Rejected non-loopback IDE host: ${host}`
      }
    }
  }

  if (!isValidTcpPort(port)) {
    return {
      rejected: {
        lockfilePath,
        source,
        reason: "invalid_port",
        detail: `Invalid or missing TCP port in lockfile`
      }
    }
  }

  // 2. Validate PID and check liveness
  const rawPid =
    typeof record.pid === "number"
      ? record.pid
      : typeof record.pid === "string" && /^\d+$/.test(record.pid.trim())
        ? Number.parseInt(record.pid.trim(), 10)
        : Number.NaN
  if (!Number.isInteger(rawPid) || rawPid <= 0) {
    return {
      rejected: {
        lockfilePath,
        source,
        reason: "invalid_pid",
        detail: "Invalid or missing positive integer PID",
        port
      }
    }
  }

  if (!isPidAliveFn(rawPid)) {
    let pruned = false
    const canPrune =
      pruneStale && (source !== "claude-compat" || pruneReadCompat)
    if (canPrune) {
      try {
        fs.unlinkSync(lockfilePath)
        pruned = true
      } catch {
        // Ignore unlink race or permission errors
      }
    }
    return {
      rejected: {
        lockfilePath,
        source,
        reason: "stale_pid",
        detail: `PID ${rawPid} is no longer running`,
        pid: rawPid,
        port,
        pruned
      }
    }
  }

  // 3. Validate auth token presence
  const rawToken =
    typeof record.authToken === "string"
      ? record.authToken
      : typeof record.token === "string"
        ? record.token
        : typeof record.authorization === "string"
          ? record.authorization
          : ""
  const authToken = rawToken.trim()
  if (authToken.length === 0) {
    return {
      rejected: {
        lockfilePath,
        source,
        reason: "missing_auth_token",
        detail: "Lockfile is missing a non-empty authToken",
        pid: rawPid,
        port
      }
    }
  }

  // 4. Construct and double-check canonical loopback URLs
  const urlHost = formatLoopbackHostForUrl(host)
  const httpBaseUrl = `http://${urlHost}:${port}`
  const wsPath = normalizeUrlPath(record.wsPath ?? explicitPath, "/")
  const ssePath = normalizeUrlPath(record.ssePath ?? explicitPath, "/sse")
  const messagePath =
    typeof record.messagePath === "string" && record.messagePath.trim().length > 0
      ? normalizeUrlPath(record.messagePath, "/message")
      : undefined
  const wsUrl = `ws://${urlHost}:${port}${wsPath}`
  const sseUrl = `${httpBaseUrl}${ssePath}`

  if (!isStrictLoopbackUrl(httpBaseUrl) || !isStrictLoopbackIdeUrl(wsUrl) || !isStrictLoopbackUrl(sseUrl)) {
    return {
      rejected: {
        lockfilePath,
        source,
        reason: "non_loopback",
        detail: `Constructed endpoint failed strict loopback check: ${httpBaseUrl}`,
        pid: rawPid,
        port
      }
    }
  }

  // 5. Parse IDE metadata & workspace matching
  const rawIdeName =
    typeof record.ideName === "string" && record.ideName.trim().length > 0
      ? record.ideName.trim()
      : typeof record.ide === "string" && record.ide.trim().length > 0
        ? record.ide.trim()
        : typeof record.name === "string" && record.name.trim().length > 0
          ? record.name.trim()
          : typeof record.editor === "string" && record.editor.trim().length > 0
            ? record.editor.trim()
            : "Local IDE"
  const kind = normalizeIdeKind(rawIdeName)
  const displayName = formatIdeDisplayName(rawIdeName, kind)
  const workspaceFolders = extractStringArray(
    record.workspaceFolders ?? record.workspaces ?? record.workspace
  )
  const wsMatch = matchWorkspaceFolders(cwd, workspaceFolders, resolveRealPathFn)
  const transport = normalizeTransport(record.transport)
  const terminalEnvMatch = terminalIdeHint !== undefined && terminalIdeHint === kind

  const companion: DiscoveredIdeCompanion = {
    id: `${kind}:${host.toLowerCase()}:${port}:${rawPid}`,
    ideName: rawIdeName,
    displayName,
    kind,
    pid: rawPid,
    host,
    port,
    transport,
    httpBaseUrl,
    wsUrl,
    sseUrl,
    wsPath,
    ssePath,
    messagePath,
    authToken,
    workspaceFolders,
    workspaceMatch: wsMatch.matched,
    workspaceMatchKind: wsMatch.kind,
    matchedWorkspaceFolder: wsMatch.matchedFolder,
    workspaceMatchDepth: wsMatch.matchDepth,
    terminalEnvMatch,
    lockfilePath,
    source,
    lockfileMtimeMs: mtimeMs,
    runningInWindows:
      typeof record.runningInWindows === "boolean" ? record.runningInWindows : undefined,
    protocolVersion:
      typeof record.protocolVersion === "string" ? record.protocolVersion : undefined,
    extensionVersion:
      typeof record.extensionVersion === "string" ? record.extensionVersion : undefined
  }

  return { companion }
}

function compareCompanions(a: DiscoveredIdeCompanion, b: DiscoveredIdeCompanion): number {
  const matchDiff =
    workspaceMatchPriority(b.workspaceMatchKind) - workspaceMatchPriority(a.workspaceMatchKind)
  if (matchDiff !== 0) return matchDiff

  if (a.workspaceMatchDepth !== b.workspaceMatchDepth) {
    return b.workspaceMatchDepth - a.workspaceMatchDepth
  }

  if (a.terminalEnvMatch !== b.terminalEnvMatch) {
    return a.terminalEnvMatch ? -1 : 1
  }

  const sourceDiff = sourcePriority(b.source) - sourcePriority(a.source)
  if (sourceDiff !== 0) return sourceDiff

  if (a.lockfileMtimeMs !== b.lockfileMtimeMs) {
    return b.lockfileMtimeMs - a.lockfileMtimeMs
  }

  return a.port - b.port
}

/**
 * Scan configured local IDE lockfile directories, filter stale/invalid/non-loopback
 * entries, match workspaces against `cwd`, deduplicate by endpoint+PID, and rank
 * candidates best-first.
 */
export function discoverIdeCompanions(
  options: DiscoverIdeCompanionsOptions = {}
): IdeDiscoveryResult {
  const cwd = options.cwd ?? process.cwd()
  const env = options.env ?? process.env
  const isPidAliveFn = options.isPidAlive ?? isProcessAlive
  const resolveRealPathFn = options.resolveRealPath ?? normalizeFilesystemPath
  const pruneStale = options.pruneStale ?? false
  const pruneReadCompat = options.pruneReadCompat ?? false
  const terminalIdeHint = detectTerminalIdeHint(env)

  const scannedDirectories = resolveIdeLockfileDirectories({
    homeDir: options.homeDir,
    env,
    directories: options.directories
  })

  const deduped = new Map<string, DiscoveredIdeCompanion>()
  const rejected: Array<RejectedIdeLockfile> = []

  for (const dirSpec of scannedDirectories) {
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(dirSpec.path, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue
      if (!entry.name.toLowerCase().endsWith(".lock")) continue
      const lockfilePath = path.join(dirSpec.path, entry.name)
      const outcome = parseSingleLockfile(
        lockfilePath,
        dirSpec.source,
        cwd,
        terminalIdeHint,
        isPidAliveFn,
        resolveRealPathFn,
        pruneStale,
        pruneReadCompat
      )

      if (outcome.rejected) {
        rejected.push(outcome.rejected)
        continue
      }

      const companion = outcome.companion
      if (!companion) continue

      const dedupeKey = `${companion.host.toLowerCase()}:${companion.port}:${companion.pid}`
      const existing = deduped.get(dedupeKey)
      if (!existing || sourcePriority(companion.source) > sourcePriority(existing.source)) {
        deduped.set(dedupeKey, companion)
      }
    }
  }

  let companions = [...deduped.values()].sort(compareCompanions)
  if (options.matchingWorkspaceOnly) {
    companions = companions.filter((c) => c.workspaceMatch)
  }

  return {
    cwd,
    scannedDirectories,
    companions,
    rejected,
    terminalIdeHint,
    discoveredAtMs: Date.now()
  }
}

/**
 * Select the single best IDE companion for `--ide` auto-connect.
 * Prefers a workspace-matching companion; optionally falls back to a single
 * unambiguous running companion when `allowFallbackToSingle` is true.
 */
export function selectPreferredIdeCompanion(
  result: IdeDiscoveryResult,
  options?: { readonly allowFallbackToSingle?: boolean | undefined }
): DiscoveredIdeCompanion | undefined {
  const workspaceMatches = result.companions.filter(
    (c) => c.workspaceMatchKind === "exact" || c.workspaceMatchKind === "descendant"
  )
  if (workspaceMatches.length > 0) {
    return workspaceMatches[0]
  }
  const ancestorMatches = result.companions.filter((c) => c.workspaceMatchKind === "ancestor")
  if (ancestorMatches.length > 0) {
    return ancestorMatches[0]
  }
  if (options?.allowFallbackToSingle && result.companions.length === 1) {
    return result.companions[0]
  }
  return undefined
}
