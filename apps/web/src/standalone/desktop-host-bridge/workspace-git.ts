// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: workspace-git, #14322).
import { execFile, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Duration, Effect, Fiber } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { desktopBridgeRuntime } from "./bridge-runtime.ts"
import { buildSanitizedDesktopChildEnv } from "./constants-and-env.ts"

export const wsLstatSafe = async (target: string): Promise<fs.Stats | null> => {
  try {
    return await fs.promises.lstat(target)
  } catch {
    return null
  }
}

export const wsDiscoverGitRepos = async (realRoot: string): Promise<string[]> => {
  const rootGit = await wsLstatSafe(path.join(realRoot, ".git"))
  if (rootGit !== null && !rootGit.isSymbolicLink()) return [""]
  const repos: string[] = []
  try {
    const dirents = await fs.promises.readdir(realRoot, { withFileTypes: true })
    for (const entry of dirents) {
      if (repos.length >= WS_MAX_REPOS) break
      if (
        !entry.isDirectory() ||
        entry.name.startsWith(".") ||
        WS_SKIP_DIRS.has(entry.name) ||
        wsIsGitMetadataName(entry.name) ||
        entry.name.startsWith(".oa-trash-")
      ) {
        continue
      }
      const childPath = path.join(realRoot, entry.name)
      const lst = await wsLstatSafe(childPath)
      if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) continue
      let realChild: string
      try {
        realChild = await fs.promises.realpath(childPath)
      } catch {
        continue
      }
      if (!wsIsInsideRealRoot(realRoot, realChild)) continue
      const gitEntry = await wsLstatSafe(path.join(realChild, ".git"))
      if (gitEntry !== null && !gitEntry.isSymbolicLink()) {
        repos.push(entry.name)
      }
    }
  } catch (err) {
    recordNonFatalError("desktop-workspace-git", err, `wsDiscoverGitRepos:${realRoot}`)
  }
  return repos.sort((a, b) => a.localeCompare(b))
}

export interface WorkspaceErrorResponse {
  ok: false
  status: number
  code: string
  error: string
}

export type WorkspaceRelativePathResult =
  | { ok: true; path: string }
  | WorkspaceErrorResponse

export type WorkspaceDiffFileStatus =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked"

export interface WorkspaceDiffFile {
  path: string
  status: WorkspaceDiffFileStatus
  additions: number
  deletions: number
  patch: string
}

export interface WorkspaceGitNumstatEntry {
  path: string
  status: WorkspaceDiffFileStatus
  additions: number
  deletions: number
}

export interface WsRunGitOptions {
  readonly timeoutMs?: number | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
}

export interface WsRunGitResult {
  ok: boolean
  stdout: string
  stderr: string
  exitCode: number
}

export type WorkspaceGitOutputStream = "stdout" | "stderr" | "status"

export interface WorkspaceGitOutputLine {
  stream: WorkspaceGitOutputStream
  text: string
  hookName?: string
  timestampMs: number
}

export interface WsRunGitStreamingOptions {
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly timeoutMs?: number | undefined
  readonly defaultHookName?: string | undefined
}

export interface WsRunGitStreamingResult {
  ok: boolean
  exitCode: number
  stdout: string
  stderr: string
  lines: WorkspaceGitOutputLine[]
}

export interface WorkspaceHeadAndBranch {
  branch: string
  headSha: string
  hasHead: boolean
}

export interface WorkspaceRepoCommit {
  sha: string
  shortSha: string
  subject: string
  authorName: string
  authoredAtMs: number
}

export interface WorkspaceDetectedBaseRefs {
  defaultBranch: string
  availableBaseRefs: string[]
}

export interface WorkspaceCheckpointCaptureRepo {
  dir: string
  ref: string
  commitSha: string
  headSha: string
  branch: string
  baselineRef?: string
  fileCount: number
  additions: number
  deletions: number
}

export interface WorkspaceCheckpointCaptureData {
  threadId: string
  turnId: string
  ref: string
  baselineRef?: string
  capturedAtMs: number
  status: "ready" | "missing"
  source: "desktop_host"
  repos: WorkspaceCheckpointCaptureRepo[]
}

export interface WorkspaceCheckpointCaptureResponse {
  ok: true
  action: "checkpoint_capture"
  data: WorkspaceCheckpointCaptureData
}

export interface WorkspaceCheckpointListRepo {
  dir: string
  ref: string
  commitSha: string
  headSha: string
  branch: string
}

export interface WorkspaceCheckpointSummary {
  turnId: string
  ordinal: number
  ref: string
  baselineRef?: string
  status: "ready"
  capturedAtMs: number
  branch?: string
  headSha?: string
  repos: WorkspaceCheckpointListRepo[]
}

export interface WorkspaceGitBranchInfo {
  name: string
  current: boolean
  isRemote: boolean
  isDefault: boolean
  upstream?: string
}

export interface WorkspaceGitRepoSummary {
  dir: string
  branch: string
  clean: boolean
  fileCount: number
}

export interface WorkspaceGitStatusData {
  cwd: string
  isGitRepo: boolean
  branch: string
  defaultBranch: string
  upstream?: string
  ahead: number
  behind: number
  aheadOfDefault: number
  clean: boolean
  hasWorkingTreeChanges: boolean
  hasPrimaryRemote: boolean
  isDefaultBranch: boolean
  isWorktree: boolean
  worktreePath?: string
  openPrState?: "none"
  branches: WorkspaceGitBranchInfo[]
  repos: WorkspaceGitRepoSummary[]
  source: "desktop_host"
}

export interface WsRunGitBoundedResult {
  ok: boolean
  stdout: string
  overflowed: boolean
}

export const WS_SKIP_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  ".vercel",
  ".vite",
  "dist",
  ".next",
  "target"
])

export const WS_MAX_TREE_ENTRIES = 200

export const WS_MAX_FILE_BYTES = 160 * 1024

export const WS_MAX_WRITE_BYTES = 160 * 1024

export const WS_MAX_DIFF_BYTES = 192 * 1024

export const WS_MAX_COMMITS = 100

const WS_CHECKPOINT_REF_PREFIX = "refs/openagents/checkpoints/"

export const WS_CHECKPOINT_BASELINE_TURN = "baseline"

const WS_CHECKPOINT_SEG_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,95}$/

const WS_BRANCH_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/

export const WS_COMMIT_SHA_RE = /^[0-9a-f]{7,64}$/i

export const WS_MAX_UNTRACKED_FILES = 100

export const WS_MAX_UNTRACKED_FILE_BYTES = 48 * 1024

const WS_MAX_RESPONSE_JSON_BYTES = 240 * 1024

export const WS_INLINE_JSON_TARGET_BYTES = WS_MAX_RESPONSE_JSON_BYTES - 1

export const WS_MAX_REPOS = 16

const WS_GIT_TIMEOUT_MS = 8_000

export const WS_GIT_MAX_BUFFER_BYTES = 2 * 1024 * 1024

export const WS_GIT_EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

const WS_SESSION_ID_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,63}$/

const WS_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

const WS_DRIVE_PREFIX_RE = /^[a-zA-Z]:/

export const WS_CANONICAL_GIT_DIFF_FLAGS: readonly string[] = [
  "-c",
  "core.quotepath=false",
  "-c",
  "diff.suppressBlankEmpty=false",
  "-c",
  "core.fsmonitor=false",
  "diff",
  "--find-renames",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--submodule=short",
  "--src-prefix=a/",
  "--dst-prefix=b/"
]

export const wsIsGitMetadataName = (segment: string): boolean => {
  const name = (String(segment || "").split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase()
  return name === ".GIT" || name === "GIT~1"
}

export const wsHasGitMetadataSegment = (posixRel: string): boolean => {
  if (!posixRel) return false
  for (const seg of posixRel.split("/")) {
    if (seg.length > 0 && wsIsGitMetadataName(seg)) return true
  }
  return false
}

export const wsIsValidSessionId = (raw: unknown): raw is string =>
  typeof raw === "string" && WS_SESSION_ID_RE.test(raw) && !raw.includes("..")

const wsTryDecodeUriOnce = (value: string): string | null => {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

const wsCheckRawPathViolations = (candidate: string): WorkspaceErrorResponse | null => {
  if (candidate.includes("\0") || WS_CONTROL_CHAR_RE.test(candidate)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Path contains invalid control characters"
    }
  }
  if (candidate.includes("\\")) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Backslashes are not permitted in workspace paths"
    }
  }
  if (
    candidate.startsWith("/") ||
    WS_DRIVE_PREFIX_RE.test(candidate) ||
    candidate === "~" ||
    candidate.startsWith("~/")
  ) {
    return {
      ok: false,
      status: 403,
      code: "path_forbidden",
      error: "Absolute or home-relative paths are forbidden"
    }
  }
  for (const seg of candidate.split("/")) {
    if (seg === "..") {
      return {
        ok: false,
        status: 403,
        code: "path_forbidden",
        error: "Path traversal ('..') is forbidden"
      }
    }
    if (seg.length > 0 && wsIsGitMetadataName(seg)) {
      return {
        ok: false,
        status: 403,
        code: "path_forbidden",
        error: "Access to .git metadata is forbidden"
      }
    }
  }
  return null
}

export const wsValidateRelativePath = (
  raw: unknown,
  { allowEmpty = false }: { readonly allowEmpty?: boolean | undefined } = {}
): WorkspaceRelativePathResult => {
  if (typeof raw !== "string") {
    return { ok: false, status: 400, code: "invalid_path", error: "Path must be a string" }
  }
  if (raw.includes("\0") || WS_CONTROL_CHAR_RE.test(raw)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Path contains invalid control characters"
    }
  }
  if (raw.includes("\\")) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Backslashes are not permitted in workspace paths"
    }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    if (allowEmpty) return { ok: true, path: "" }
    return { ok: false, status: 400, code: "invalid_path", error: "File path is required" }
  }
  const directErr = wsCheckRawPathViolations(trimmed)
  if (directErr) return directErr
  if (trimmed.includes("%")) {
    const decoded = wsTryDecodeUriOnce(trimmed)
    if (decoded !== null && decoded !== trimmed) {
      const decodedErr = wsCheckRawPathViolations(decoded)
      if (decodedErr) return decodedErr
    }
  }
  const segments = trimmed.split("/").filter((s) => s.length > 0 && s !== ".")
  if (segments.length === 0) {
    if (allowEmpty) return { ok: true, path: "" }
    return { ok: false, status: 400, code: "invalid_path", error: "File path is required" }
  }
  return { ok: true, path: segments.join("/") }
}

export const wsIsInsideRealRoot = (
  realRoot: string,
  realPath: string,
  { allowEqual = false }: { readonly allowEqual?: boolean | undefined } = {}
): boolean => {
  const rel = path.relative(realRoot, realPath)
  if (rel === "") return allowEqual
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

export const wsInferLanguage = (filePath: string): string => {
  const ext = path.extname(filePath).toLowerCase().replace(/^\./, "")
  switch (ext) {
    case "ts":
    case "mts":
    case "cts":
      return "typescript"
    case "js":
    case "mjs":
    case "cjs":
      return "javascript"
    case "json":
      return "json"
    case "css":
      return "css"
    case "html":
      return "html"
    case "md":
    case "mdx":
      return "markdown"
    case "sql":
      return "sql"
    case "sh":
    case "zsh":
      return "bash"
    case "coax":
      return "coax"
    case "yml":
    case "yaml":
      return "yaml"
    case "toml":
      return "toml"
    default:
      return ext || "text"
  }
}

export const wsParseGitUnifiedDiff = (raw: string): WorkspaceDiffFile[] => {
  const files: WorkspaceDiffFile[] = []
  const chunks = String(raw || "")
    .split(/^diff --git /m)
    .filter((c) => c.trim().length > 0)
  for (const chunk of chunks) {
    const fullPatch = `diff --git ${chunk}`.trimEnd()
    const lines = fullPatch.split("\n")
    const header = lines[0] ?? ""
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(header)
    let filePath = m?.[2] ?? "unknown"
    let status: WorkspaceDiffFileStatus = "modified"
    if (fullPatch.includes("\nnew file mode ")) status = "added"
    else if (fullPatch.includes("\ndeleted file mode ")) status = "deleted"
    else if (fullPatch.includes("\nrename from ")) status = "renamed"

    let plusPath: string | null = null
    let minusPath: string | null = null
    let renameToPath: string | null = null
    let additions = 0
    let deletions = 0
    for (const line of lines) {
      if (line.startsWith("+++ b/")) plusPath = line.slice(6)
      else if (line.startsWith("--- a/")) minusPath = line.slice(6)
      else if (line.startsWith("rename to ")) renameToPath = line.slice(10)
      else if (line.startsWith("+") && !line.startsWith("+++")) additions += 1
      else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1
    }
    if (status === "renamed" && renameToPath) filePath = renameToPath
    else if (status === "deleted" && minusPath) filePath = minusPath
    else if (plusPath) filePath = plusPath
    files.push({ path: filePath, status, additions, deletions, patch: fullPatch })
  }
  return files
}

export const wsParseGitNameStatusZ = (
  raw: string,
  truncated = false
): Map<string, WorkspaceDiffFileStatus> => {
  const out = new Map<string, WorkspaceDiffFileStatus>()
  if (!raw) return out
  const tokens = String(raw).split("\0")
  if (tokens.length > 0) tokens.pop()
  if (truncated && tokens.length > 0) tokens.pop()
  let i = 0
  while (i < tokens.length) {
    const code = tokens[i] ?? ""
    i += 1
    if (!code) continue
    if (code.startsWith("R") || code.startsWith("C")) {
      const oldPath = tokens[i]
      const newPath = tokens[i + 1]
      i += 2
      if (oldPath !== undefined && newPath) {
        out.set(newPath, code.startsWith("R") ? "renamed" : "added")
      }
    } else {
      const filePath = tokens[i]
      i += 1
      if (filePath) {
        if (code === "A") out.set(filePath, "added")
        else if (code === "D") out.set(filePath, "deleted")
        else out.set(filePath, "modified")
      }
    }
  }
  return out
}

export const wsParseGitNumstatZ = (
  raw: string,
  {
    truncated = false,
    statusByPath = null
  }: {
    readonly truncated?: boolean | undefined
    readonly statusByPath?: ReadonlyMap<string, WorkspaceDiffFileStatus> | null | undefined
  } = {}
): WorkspaceGitNumstatEntry[] => {
  const out: WorkspaceGitNumstatEntry[] = []
  if (!raw) return out
  const tokens = String(raw).split("\0")
  if (tokens.length > 0) tokens.pop()
  if (truncated && tokens.length > 0) tokens.pop()
  let i = 0
  while (i < tokens.length) {
    const token = tokens[i] ?? ""
    i += 1
    const firstTab = token.indexOf("\t")
    if (firstTab < 0) continue
    const secondTab = token.indexOf("\t", firstTab + 1)
    if (secondTab < 0) continue
    const addRaw = token.slice(0, firstTab)
    const delRaw = token.slice(firstTab + 1, secondTab)
    const rest = token.slice(secondTab + 1)
    const additions = addRaw === "-" ? 0 : Number.parseInt(addRaw, 10) || 0
    const deletions = delRaw === "-" ? 0 : Number.parseInt(delRaw, 10) || 0
    if (rest.length > 0) {
      const status = statusByPath?.get(rest) ?? "modified"
      out.push({ path: rest, status, additions, deletions })
    } else {
      const oldPath = tokens[i]
      const newPath = tokens[i + 1]
      i += 2
      if (oldPath !== undefined && newPath) {
        const status = statusByPath?.get(newPath) ?? "renamed"
        out.push({ path: newPath, status, additions, deletions })
      }
    }
  }
  return out
}

export const wsBuildSyntheticUntrackedPatch = (
  relPath: string,
  content: string,
  truncated = false
): { additions: number; patch: string } => {
  const normalized = content.replace(/\r\n/g, "\n")
  if (normalized.length === 0) {
    return {
      additions: 0,
      patch: [
        `diff --git a/${relPath} b/${relPath}`,
        "new file mode 100644",
        "--- /dev/null",
        `+++ b/${relPath}`
      ].join("\n")
    }
  }
  const hasTrailingNewline = normalized.endsWith("\n")
  const rawLines = hasTrailingNewline
    ? normalized.slice(0, -1).split("\n")
    : normalized.split("\n")
  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${rawLines.length} @@`
  ]
  const body = rawLines.map((line) => `+${line}`)
  if (!hasTrailingNewline && !truncated) {
    body.push("\\ No newline at end of file")
  }
  return { additions: rawLines.length, patch: [...header, ...body].join("\n") }
}

export const wsBuildBinaryUntrackedPatch = (relPath: string): string =>
  [
    `diff --git a/${relPath} b/${relPath}`,
    "new file mode 100644",
    `Binary files /dev/null and b/${relPath} differ`
  ].join("\n")

export const wsPrefixDiffPatch = (repoDir: string, patch: string): string => {
  if (!repoDir) return patch
  const prefix = `${repoDir}/`
  return patch
    .split("\n")
    .map((line) => {
      if (line.startsWith("diff --git a/")) {
        const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
        return m && m[1] !== undefined && m[2] !== undefined
          ? `diff --git a/${prefix}${m[1]} b/${prefix}${m[2]}`
          : line
      }
      if (line.startsWith("--- a/")) return `--- a/${prefix}${line.slice(6)}`
      if (line.startsWith("+++ b/")) return `+++ b/${prefix}${line.slice(6)}`
      if (line.startsWith("rename from ")) return `rename from ${prefix}${line.slice(12)}`
      if (line.startsWith("rename to ")) return `rename to ${prefix}${line.slice(10)}`
      if (line.startsWith("Binary files ")) {
        const m = /^Binary files (\/dev\/null|a\/.+?) and (\/dev\/null|b\/.+?) differ$/.exec(line)
        if (m && m[1] !== undefined && m[2] !== undefined) {
          const left = m[1].startsWith("a/") ? `a/${prefix}${m[1].slice(2)}` : m[1]
          const right = m[2].startsWith("b/") ? `b/${prefix}${m[2].slice(2)}` : m[2]
          return `Binary files ${left} and ${right} differ`
        }
      }
      return line
    })
    .join("\n")
}

const wsGitEnv = (): NodeJS.ProcessEnv =>
  buildSanitizedDesktopChildEnv(process.env, {
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    GCM_INTERACTIVE: "never",
    SSH_ASKPASS: "",
    SSH_ASKPASS_REQUIRE: "never",
    SSH_CONNECTION: "1"
  })

export const wsRunGitEffect = (
  cwd: string,
  args: readonly string[],
  opts: WsRunGitOptions = {}
): Effect.Effect<WsRunGitResult> =>
  Effect.callback<WsRunGitResult>((resume) => {
    let settled = false
    const child = execFile(
      "git",
      [...args],
      {
        cwd,
        timeout: opts.timeoutMs ?? WS_GIT_TIMEOUT_MS,
        maxBuffer: WS_GIT_MAX_BUFFER_BYTES,
        env: opts.env ?? wsGitEnv()
      },
      (err, stdout, stderr) => {
        if (settled) return
        settled = true
        const out = typeof stdout === "string" ? stdout : String(stdout ?? "")
        const errOut = typeof stderr === "string" ? stderr : String(stderr ?? "")
        if (err) {
          resume(Effect.succeed({ ok: false, stdout: out, stderr: errOut || err.message, exitCode: 1 }))
        } else {
          resume(Effect.succeed({ ok: true, stdout: out, stderr: errOut, exitCode: 0 }))
        }
      }
    )
    return Effect.sync(() => {
      settled = true
    }).pipe(
      Effect.andThen(
        Effect.try({
          try: () => {
            child.kill("SIGTERM")
          },
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(
          Effect.catch((reason) =>
            Effect.logDebug(`[desktop-bridge] wsRunGit interrupt kill ignored: ${reason}`)
          )
        )
      )
    )
  })

export const wsRunGit = (
  cwd: string,
  args: readonly string[],
  opts: WsRunGitOptions = {}
): Promise<WsRunGitResult> => desktopBridgeRuntime.runPromise(wsRunGitEffect(cwd, args, opts))

const wsIsValidCheckpointSeg = (raw: unknown): raw is string =>
  typeof raw === "string" &&
  WS_CHECKPOINT_SEG_RE.test(raw) &&
  !raw.includes("..") &&
  !raw.endsWith(".") &&
  !raw.endsWith(".lock")

export const wsBuildCheckpointRef = (threadId: string, turnId: string): string | null =>
  wsIsValidSessionId(threadId) && wsIsValidCheckpointSeg(turnId)
    ? `${WS_CHECKPOINT_REF_PREFIX}${threadId}/${turnId}`
    : null

export const wsParseCheckpointRef = (
  ref: unknown
): { threadId: string; turnId: string } | null => {
  if (typeof ref !== "string" || !ref.startsWith(WS_CHECKPOINT_REF_PREFIX)) return null
  const parts = ref.slice(WS_CHECKPOINT_REF_PREFIX.length).split("/")
  if (parts.length !== 2) return null
  const [partThreadId, partTurnId] = parts
  if (!wsIsValidSessionId(partThreadId) || !wsIsValidCheckpointSeg(partTurnId)) return null
  return { threadId: partThreadId, turnId: partTurnId }
}

export const wsIsValidGitBranchOrRef = (raw: unknown): raw is string => {
  if (typeof raw !== "string" || raw !== raw.trim()) return false
  if (raw === "HEAD") return true
  if (raw.startsWith(WS_CHECKPOINT_REF_PREFIX)) return wsParseCheckpointRef(raw) !== null
  if (!WS_BRANCH_REF_RE.test(raw)) return false
  if (raw.includes("..") || raw.includes("//") || raw.includes("@{")) return false
  if (raw.endsWith("/") || raw.endsWith(".") || raw.endsWith(".lock")) return false
  for (const part of raw.split("/")) {
    if (!part || part.startsWith(".") || part.startsWith("-") || part.endsWith(".lock")) return false
  }
  return true
}

export const wsRunGitStreamingEffect = (
  cwd: string,
  args: readonly string[],
  opts: WsRunGitStreamingOptions = {}
): Effect.Effect<WsRunGitStreamingResult> =>
  Effect.gen(function* () {
    const child = spawn("git", [...args], {
      cwd,
      env: opts.env ?? wsGitEnv(),
      stdio: ["ignore", "pipe", "pipe"]
    })
    const lines: WorkspaceGitOutputLine[] = []
    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    let stdoutBuf = ""
    let stderrBuf = ""
    let timedOut = false

    const killChildSafeEffect = (sig: NodeJS.Signals): Effect.Effect<void> =>
      Effect.try({
        try: () => {
          child.kill(sig)
        },
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.catch((reason) =>
          Effect.logDebug(`[desktop-bridge] wsRunGitStreaming kill(${sig}) ignored: ${reason}`)
        )
      )

    const pushLine = (stream: "stdout" | "stderr", rawText: string): void => {
      const text = String(rawText || "").replace(/\r$/, "")
      if (!text) return
      const m = /\b(pre-commit|prepare-commit-msg|commit-msg|post-commit|pre-push|pre-rebase|husky)\b/i.exec(text)
      const hookName = m?.[1]?.toLowerCase() ?? opts.defaultHookName
      if (lines.length < 300) {
        lines.push({ stream, text, ...(hookName ? { hookName } : {}), timestampMs: Date.now() })
      }
    }

    const drain = (stream: "stdout" | "stderr", incoming: string, buf: string): string => {
      const parts = (buf + incoming).split("\n")
      const rem = parts.pop() ?? ""
      for (const p of parts) pushLine(stream, p)
      return rem
    }

    const timeoutFiber = yield* Effect.forkChild(
      Effect.sleep(Duration.millis(Math.max(1, opts.timeoutMs ?? 60_000))).pipe(
        Effect.andThen(
          Effect.sync(() => {
            timedOut = true
          })
        ),
        Effect.andThen(killChildSafeEffect("SIGTERM"))
      )
    )

    return yield* Effect.callback<WsRunGitStreamingResult>((resume) => {
      let settled = false
      const cleanup = (): void => {
        child.stdout.off("data", onStdout)
        child.stderr.off("data", onStderr)
        child.off("error", onError)
        child.off("close", onClose)
      }

      const finish = (code: number): void => {
        if (settled) return
        settled = true
        cleanup()
        if (stdoutBuf) pushLine("stdout", stdoutBuf)
        if (stderrBuf) pushLine("stderr", stderrBuf)
        resume(
          Effect.succeed({
            ok: !timedOut && code === 0,
            exitCode: timedOut ? 124 : code,
            stdout: stdoutChunks.join(""),
            stderr: timedOut
              ? `${stderrChunks.join("")}\nGit command timed out.`
              : stderrChunks.join(""),
            lines
          })
        )
      }

      const onStdout = (chunk: Buffer): void => {
        const s = chunk.toString("utf8")
        stdoutChunks.push(s)
        stdoutBuf = drain("stdout", s, stdoutBuf)
      }
      const onStderr = (chunk: Buffer): void => {
        const s = chunk.toString("utf8")
        stderrChunks.push(s)
        stderrBuf = drain("stderr", s, stderrBuf)
      }
      const onError = (err: Error): void => {
        pushLine("stderr", err.message)
        finish(1)
      }
      const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
        finish(signal !== null ? 1 : (code ?? 1))
      }

      child.stdout.on("data", onStdout)
      child.stderr.on("data", onStderr)
      child.on("error", onError)
      child.on("close", onClose)

      return Effect.sync(() => {
        settled = true
        cleanup()
      }).pipe(Effect.andThen(killChildSafeEffect("SIGTERM")))
    }).pipe(Effect.ensuring(Fiber.interrupt(timeoutFiber)))
  })

export const wsRunGitStreaming = (
  cwd: string,
  args: readonly string[],
  opts: WsRunGitStreamingOptions = {}
): Promise<WsRunGitStreamingResult> =>
  desktopBridgeRuntime.runPromise(wsRunGitStreamingEffect(cwd, args, opts))

export const wsGetHeadAndBranch = async (realRepoRoot: string): Promise<WorkspaceHeadAndBranch> => {
  const symBranch = await wsRunGit(realRepoRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"])
  let branch = symBranch.ok ? symBranch.stdout.trim() : ""
  if (!branch) {
    const revBranch = await wsRunGit(realRepoRoot, ["rev-parse", "--abbrev-ref", "HEAD"])
    branch = revBranch.ok ? revBranch.stdout.trim() : ""
  }
  const headRes = await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", "HEAD"])
  const hasHead = headRes.ok && headRes.stdout.trim().length > 0
  return { branch, headSha: hasHead ? headRes.stdout.trim() : "", hasHead }
}

export const wsListRepoCommits = async (
  realRepoRoot: string,
  limit = WS_MAX_COMMITS
): Promise<WorkspaceRepoCommit[]> => {
  const capped = Math.max(1, Math.min(WS_MAX_COMMITS, limit))
  const res = await wsRunGit(realRepoRoot, [
    "-c", "core.quotepath=false", "log", "-n", String(capped),
    "--format=%H%x1f%h%x1f%s%x1f%an%x1f%at"
  ])
  if (!res.ok || !res.stdout.trim()) return []
  const commits: WorkspaceRepoCommit[] = []
  for (const line of res.stdout.split("\n")) {
    if (!line.trim()) continue
    const parts = line.split("\x1f")
    const sha = (parts[0] || "").trim()
    if (!sha) continue
    commits.push({
      sha,
      shortSha: (parts[1] || sha.slice(0, 7)).trim(),
      subject: (parts[2] || "").trim(),
      authorName: (parts[3] || "").trim(),
      authoredAtMs: (Number.parseInt(parts[4] || "0", 10) || 0) * 1000
    })
  }
  return commits
}

export const wsDetectBaseRefs = async (realRepoRoot: string): Promise<WorkspaceDetectedBaseRefs> => {
  const candidates: string[] = []
  const seen = new Set<string>()
  const push = (r: string): void => {
    const c = String(r || "").trim()
    if (c && !seen.has(c)) {
      seen.add(c)
      candidates.push(c)
    }
  }
  let defaultBranch = ""
  const originHead = await wsRunGit(realRepoRoot, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])
  if (originHead.ok && originHead.stdout.trim()) {
    const full = originHead.stdout.trim()
    push(full)
    defaultBranch = full.startsWith("origin/") ? full.slice(7) : full
    push(defaultBranch)
  }
  for (const probe of ["origin/main", "main", "origin/master", "master", "origin/develop", "develop"]) {
    const exists = await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${probe}^{commit}`])
    if (exists.ok) {
      push(probe)
      if (!defaultBranch) defaultBranch = probe.startsWith("origin/") ? probe.slice(7) : probe
    }
  }
  const refs = await wsRunGit(realRepoRoot, [
    "for-each-ref", "--count=20", "--sort=-committerdate", "--format=%(refname:short)",
    "refs/heads", "refs/remotes/origin"
  ])
  if (refs.ok) {
    for (const line of refs.stdout.split("\n")) {
      const r = line.trim()
      if (!r || r === "origin/HEAD" || r === "origin") continue
      push(r)
    }
  }
  if (!defaultBranch) {
    const info = await wsGetHeadAndBranch(realRepoRoot)
    defaultBranch = info.branch || "main"
  }
  return { defaultBranch, availableBaseRefs: candidates.slice(0, 20) }
}

export const wsCaptureGitCheckpointAtRoot = async (
  realRoot: string,
  {
    threadId,
    turnId,
    isBaseline = false
  }: {
    readonly threadId: string
    readonly turnId: string
    readonly isBaseline?: boolean | undefined
  }
): Promise<WorkspaceCheckpointCaptureResponse | WorkspaceErrorResponse> => {
  const effectiveTurnId = isBaseline ? WS_CHECKPOINT_BASELINE_TURN : turnId
  const ref = wsBuildCheckpointRef(threadId, effectiveTurnId)
  if (!ref) {
    return { ok: false, status: 400, code: "invalid_path", error: "Invalid threadId or turnId for checkpoint." }
  }
  const baselineRef = wsBuildCheckpointRef(threadId, WS_CHECKPOINT_BASELINE_TURN)
  const repoDirs = await wsDiscoverGitRepos(realRoot)
  const capturedAtMs = Date.now()
  if (repoDirs.length === 0) {
    return {
      ok: true,
      action: "checkpoint_capture",
      data: {
        threadId,
        turnId: effectiveTurnId,
        ref,
        ...(!isBaseline && baselineRef ? { baselineRef } : {}),
        capturedAtMs,
        status: "missing",
        source: "desktop_host",
        repos: []
      }
    }
  }
  const repos: WorkspaceCheckpointCaptureRepo[] = []
  for (const repoDir of repoDirs) {
    const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
    let realRepoRoot: string
    try { realRepoRoot = await fs.promises.realpath(repoPath) } catch { continue }
    if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue
    const { branch, headSha, hasHead } = await wsGetHeadAndBranch(realRepoRoot)
    const tmpIndex = path.join(os.tmpdir(), `oa-dckpt-${randomBytes(10).toString("hex")}.idx`)
    const idxEnv = buildSanitizedDesktopChildEnv(process.env, {
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
      GCM_INTERACTIVE: "never",
      SSH_CONNECTION: "1",
      GIT_AUTHOR_NAME: "OpenAgents Checkpoint",
      GIT_AUTHOR_EMAIL: "checkpoint@openagents.com",
      GIT_COMMITTER_NAME: "OpenAgents Checkpoint",
      GIT_COMMITTER_EMAIL: "checkpoint@openagents.com",
      GIT_INDEX_FILE: tmpIndex
    })
    try {
      const addRes = await wsRunGit(realRepoRoot, ["-c", "core.fsmonitor=false", "add", "-A"], { env: idxEnv })
      if (!addRes.ok) continue
      const treeRes = await wsRunGit(realRepoRoot, ["write-tree"], { env: idxEnv })
      if (!treeRes.ok || !treeRes.stdout.trim()) continue
      const treeSha = treeRes.stdout.trim()
      const commitArgs = hasHead
        ? ["commit-tree", treeSha, "-p", headSha, "-m", `OpenAgents checkpoint ${threadId}/${effectiveTurnId}`]
        : ["commit-tree", treeSha, "-m", `OpenAgents checkpoint ${threadId}/${effectiveTurnId}`]
      const commitRes = await wsRunGit(realRepoRoot, commitArgs, { env: idxEnv })
      if (!commitRes.ok || !commitRes.stdout.trim()) continue
      const commitSha = commitRes.stdout.trim()
      const upd = await wsRunGit(realRepoRoot, ["update-ref", ref, commitSha])
      if (!upd.ok) continue

      let statBase = hasHead ? headSha : WS_GIT_EMPTY_TREE_HASH
      let repoBaselineRef: string | undefined
      if (!isBaseline && baselineRef) {
        const hasBase = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${baselineRef}^{commit}`])).ok
        if (hasBase) {
          statBase = baselineRef
          repoBaselineRef = baselineRef
        }
      }
      const numstat = await wsRunGit(realRepoRoot, [
        "-c", "core.quotepath=false", "-c", "core.fsmonitor=false",
        "diff", "--numstat", "-z", statBase, commitSha, "--"
      ])
      const entries = numstat.ok ? wsParseGitNumstatZ(numstat.stdout) : []
      let additions = 0
      let deletions = 0
      for (const e of entries) {
        additions += e.additions
        deletions += e.deletions
      }
      repos.push({
        dir: repoDir || ".",
        ref,
        commitSha,
        headSha,
        branch,
        ...(repoBaselineRef ? { baselineRef: repoBaselineRef } : {}),
        fileCount: entries.length,
        additions,
        deletions
      })
    } finally {
      await fs.promises.rm(tmpIndex, { force: true }).catch(() => undefined)
    }
  }
  return {
    ok: true,
    action: "checkpoint_capture",
    data: {
      threadId,
      turnId: effectiveTurnId,
      ref,
      ...(!isBaseline && baselineRef ? { baselineRef } : {}),
      capturedAtMs,
      status: repos.length > 0 ? "ready" : "missing",
      source: "desktop_host",
      repos
    }
  }
}

export const wsListGitCheckpointsAtRoot = async (
  realRoot: string,
  threadId: string
): Promise<WorkspaceCheckpointSummary[]> => {
  const repoDirs = await wsDiscoverGitRepos(realRoot)
  if (repoDirs.length === 0) return []
  const prefix = `${WS_CHECKPOINT_REF_PREFIX}${threadId}/`
  const byRef = new Map<string, { turnId: string; capturedAtMs: number; repos: WorkspaceCheckpointListRepo[] }>()
  for (const repoDir of repoDirs) {
    const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
    let realRepoRoot: string
    try { realRepoRoot = await fs.promises.realpath(repoPath) } catch { continue }
    if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue
    const { branch, headSha } = await wsGetHeadAndBranch(realRepoRoot)
    const listRes = await wsRunGit(realRepoRoot, [
      "for-each-ref", "--sort=committerdate",
      "--format=%(refname)%09%(objectname)%09%(committerdate:unix)",
      prefix
    ])
    if (!listRes.ok || !listRes.stdout.trim()) continue
    for (const line of listRes.stdout.split("\n")) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const [refName, commitSha, unixStr] = trimmed.split("\t")
      if (!refName || !commitSha) continue
      const parsed = wsParseCheckpointRef(refName)
      if (!parsed || parsed.threadId !== threadId) continue
      const tsMs = (Number.parseInt(unixStr || "0", 10) || 0) * 1000
      let bucket = byRef.get(refName)
      if (!bucket) {
        bucket = { turnId: parsed.turnId, capturedAtMs: tsMs, repos: [] }
        byRef.set(refName, bucket)
      }
      if (tsMs > bucket.capturedAtMs) bucket.capturedAtMs = tsMs
      bucket.repos.push({ dir: repoDir || ".", ref: refName, commitSha, headSha, branch })
    }
  }
  const sorted = Array.from(byRef.entries()).sort((a, b) => {
    if (a[1].turnId === WS_CHECKPOINT_BASELINE_TURN) return -1
    if (b[1].turnId === WS_CHECKPOINT_BASELINE_TURN) return 1
    return a[1].capturedAtMs - b[1].capturedAtMs
  })
  const baseRef = wsBuildCheckpointRef(threadId, WS_CHECKPOINT_BASELINE_TURN)
  const hasBase = baseRef ? byRef.has(baseRef) : false
  let ord = 0
  return sorted.map(([ref, item]) => {
    const isBase = item.turnId === WS_CHECKPOINT_BASELINE_TURN
    const first = item.repos[0]
    return {
      turnId: item.turnId,
      ordinal: isBase ? 0 : ++ord,
      ref,
      ...(hasBase && !isBase && baseRef ? { baselineRef: baseRef } : {}),
      status: "ready",
      capturedAtMs: item.capturedAtMs,
      ...(first?.branch ? { branch: first.branch } : {}),
      ...(first?.headSha ? { headSha: first.headSha } : {}),
      repos: item.repos
    }
  })
}

export const wsGetGitStatusAtRoot = async (
  realRoot: string,
  repoDir?: string | undefined
): Promise<WorkspaceGitStatusData> => {
  const allRepoDirs = await wsDiscoverGitRepos(realRoot)
  if (allRepoDirs.length === 0) {
    return {
      cwd: realRoot,
      isGitRepo: false,
      branch: "",
      defaultBranch: "main",
      ahead: 0,
      behind: 0,
      aheadOfDefault: 0,
      clean: true,
      hasWorkingTreeChanges: false,
      hasPrimaryRemote: false,
      isDefaultBranch: false,
      isWorktree: false,
      branches: [],
      repos: [],
      source: "desktop_host"
    }
  }
  let targetDir = allRepoDirs[0] ?? ""
  if (repoDir && repoDir.trim() && repoDir.trim() !== ".") {
    const v = wsValidateRelativePath(repoDir, { allowEmpty: false })
    if (v.ok && allRepoDirs.includes(v.path)) targetDir = v.path
  }
  const repoPath = targetDir ? path.join(realRoot, targetDir) : realRoot
  const realRepoRoot = await fs.promises.realpath(repoPath)
  const { branch, hasHead } = await wsGetHeadAndBranch(realRepoRoot)
  const { defaultBranch } = await wsDetectBaseRefs(realRepoRoot)
  const stRes = await wsRunGit(realRepoRoot, ["-c", "core.quotepath=false", "status", "--porcelain"])
  const hasWorkingTreeChanges = stRes.ok && stRes.stdout.split("\n").some((l) => l.trim().length > 0)
  const upRes = await wsRunGit(realRepoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])
  const upstream = upRes.ok && upRes.stdout.trim() ? upRes.stdout.trim() : undefined
  let ahead = 0
  let behind = 0
  if (upstream && hasHead) {
    const ab = await wsRunGit(realRepoRoot, ["rev-list", "--left-right", "--count", `${upstream}...HEAD`])
    if (ab.ok) {
      const parts = ab.stdout.trim().split(/\s+/)
      behind = Number.parseInt(parts[0] || "0", 10) || 0
      ahead = Number.parseInt(parts[1] || "0", 10) || 0
    }
  }
  let aheadOfDefault = 0
  if (hasHead && defaultBranch && branch !== defaultBranch) {
    const baseProbe = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `origin/${defaultBranch}^{commit}`])).ok
      ? `origin/${defaultBranch}`
      : (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${defaultBranch}^{commit}`])).ok
        ? defaultBranch
        : ""
    if (baseProbe) {
      const cnt = await wsRunGit(realRepoRoot, ["rev-list", "--count", `${baseProbe}..HEAD`])
      if (cnt.ok) aheadOfDefault = Number.parseInt(cnt.stdout.trim(), 10) || 0
    }
  }
  const remRes = await wsRunGit(realRepoRoot, ["remote"])
  const remotes = remRes.ok ? remRes.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : []
  const gitEntry = await wsLstatSafe(path.join(realRepoRoot, ".git"))
  const isWorktree = gitEntry !== null && gitEntry.isFile()

  const branches: WorkspaceGitBranchInfo[] = []
  const seen = new Set<string>()
  const refRes = await wsRunGit(realRepoRoot, [
    "for-each-ref", "--sort=-committerdate",
    "--format=%(refname:short)%x1f%(refname)%x1f%(HEAD)%x1f%(upstream:short)",
    "refs/heads", "refs/remotes"
  ])
  if (refRes.ok) {
    for (const line of refRes.stdout.split("\n")) {
      if (!line.trim()) continue
      const [shortName, fullName, headMark, up] = line.split("\x1f")
      const name = (shortName || "").trim()
      if (!name || name === "origin/HEAD" || name.endsWith("/HEAD") || seen.has(name)) continue
      seen.add(name)
      const isRemote = (fullName || "").startsWith("refs/remotes/")
      branches.push({
        name,
        current: headMark?.trim() === "*" || (!isRemote && name === branch),
        isRemote,
        isDefault: name === defaultBranch || name === `origin/${defaultBranch}`,
        ...(up && up.trim() ? { upstream: up.trim() } : {})
      })
    }
  }

  const repoSummaries: WorkspaceGitRepoSummary[] = []
  for (const dir of allRepoDirs) {
    const rPath = dir ? path.join(realRoot, dir) : realRoot
    const rReal = await fs.promises.realpath(rPath).catch(() => null)
    if (!rReal || !wsIsInsideRealRoot(realRoot, rReal, { allowEqual: dir === "" })) continue
    const info = await wsGetHeadAndBranch(rReal)
    const st = await wsRunGit(rReal, ["status", "--porcelain"])
    const count = st.ok ? st.stdout.split("\n").filter((l) => l.trim().length > 0).length : 0
    repoSummaries.push({ dir: dir || ".", branch: info.branch, clean: count === 0, fileCount: count })
  }

  return {
    cwd: realRepoRoot,
    isGitRepo: true,
    branch,
    defaultBranch,
    ...(upstream ? { upstream } : {}),
    ahead,
    behind,
    aheadOfDefault,
    clean: !hasWorkingTreeChanges,
    hasWorkingTreeChanges,
    hasPrimaryRemote: remotes.includes("origin") || remotes.length > 0,
    isDefaultBranch: branch === defaultBranch,
    isWorktree,
    ...(isWorktree ? { worktreePath: realRepoRoot } : {}),
    openPrState: "none",
    branches,
    repos: repoSummaries,
    source: "desktop_host"
  }
}

export const wsRunGitBoundedEffect = (
  cwd: string,
  args: readonly string[],
  maxCaptureBytes: number
): Effect.Effect<WsRunGitBoundedResult> =>
  Effect.gen(function* () {
    const ctx = yield* Effect.context<never>()
    const runFork = Effect.runForkWith(ctx)

    const child = spawn("git", [...args], {
      cwd,
      env: wsGitEnv(),
      stdio: ["ignore", "pipe", "pipe"]
    })

    const chunks: Buffer[] = []
    let capturedBytes = 0
    let overflowed = false
    let timedOut = false
    let killFiber: Fiber.Fiber<void> | null = null

    const killChildSafeEffect = (sig: NodeJS.Signals): Effect.Effect<void> =>
      Effect.try({
        try: () => {
          child.kill(sig)
        },
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.catch((reason) =>
          Effect.logDebug(`[desktop-bridge] wsRunGitBounded kill(${sig}) ignored: ${reason}`)
        )
      )

    const terminateChild = (): void => {
      if (killFiber !== null) return
      killFiber = runFork(
        killChildSafeEffect("SIGTERM").pipe(
          Effect.andThen(Effect.sleep(Duration.millis(500))),
          Effect.andThen(killChildSafeEffect("SIGKILL"))
        )
      )
    }

    let timeoutFinish: (() => void) | null = null
    const timeoutFiber = yield* Effect.forkChild(
      Effect.sleep(Duration.millis(WS_GIT_TIMEOUT_MS)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            timedOut = true
            terminateChild()
            timeoutFinish?.()
          })
        )
      )
    )

    return yield* Effect.callback<WsRunGitBoundedResult>((resume) => {
      let settled = false
      const onIgnoreStreamError = (): void => undefined
      const cleanup = (): void => {
        timeoutFinish = null
        child.stdout.off("error", onIgnoreStreamError)
        child.stderr.off("error", onIgnoreStreamError)
        child.stdout.off("data", onStdout)
        child.off("error", onError)
        child.off("close", onClose)
      }

      const finish = (res: WsRunGitBoundedResult): void => {
        if (settled) return
        settled = true
        cleanup()
        resume(Effect.succeed(res))
      }

      timeoutFinish = () => finish({ ok: false, stdout: "", overflowed: false })

      const onStdout = (chunk: Buffer): void => {
        if (settled || overflowed) return
        const remaining = maxCaptureBytes - capturedBytes
        if (chunk.length <= remaining) {
          chunks.push(chunk)
          capturedBytes += chunk.length
        } else {
          if (remaining > 0) {
            chunks.push(chunk.subarray(0, remaining))
            capturedBytes += remaining
          }
          overflowed = true
          child.stdout.destroy()
          terminateChild()
        }
      }

      const onError = (): void => {
        finish({ ok: false, stdout: "", overflowed: false })
      }

      const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (timedOut) {
          finish({ ok: false, stdout: "", overflowed: false })
          return
        }
        const buf = chunks.length > 0 ? Buffer.concat(chunks, capturedBytes) : Buffer.alloc(0)
        const stdout = new TextDecoder("utf-8").decode(buf, { stream: overflowed })
        if (overflowed) {
          finish({ ok: true, stdout, overflowed: true })
          return
        }
        finish({ ok: code === 0 && signal === null, stdout, overflowed: false })
      }

      child.stdout.on("error", onIgnoreStreamError)
      child.stderr.on("error", onIgnoreStreamError)
      child.stderr.resume()
      child.stdout.on("data", onStdout)
      child.on("error", onError)
      child.on("close", onClose)

      return Effect.sync(() => {
        settled = true
        cleanup()
        child.stdout.destroy()
        terminateChild()
      })
    }).pipe(
      Effect.ensuring(
        Fiber.interrupt(timeoutFiber).pipe(
          Effect.andThen(
            Effect.suspend(() => (killFiber !== null ? Fiber.interrupt(killFiber) : Effect.void))
          )
        )
      )
    )
  })

export const wsRunGitBounded = (
  cwd: string,
  args: readonly string[],
  maxCaptureBytes: number
): Promise<WsRunGitBoundedResult> =>
  desktopBridgeRuntime.runPromise(wsRunGitBoundedEffect(cwd, args, maxCaptureBytes))
