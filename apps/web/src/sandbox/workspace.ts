import { Data, Duration, Effect, Fiber, Option } from "effect"
import { sandboxRuntime } from "./sandbox-runtime.ts"
/**
 * Modular workspace inspection handlers for Cloud Run Sandbox Bridge
 * (`src/sandbox/bridge-server.ts`) and local `WorkspaceService` (`src/server/WorkspaceService.ts`).
 *
 * Runs natively under `node --experimental-strip-types`.
 */
import { AsyncLocalStorage } from "node:async_hooks"
import { execFile, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { constants as fsConstants } from "node:fs"
import fs from "node:fs/promises"
import type http from "node:http"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { buildSanitizedChildEnv } from "@openagentsinc/shared/provider-security.ts"
import {
  buildSessionIsolationEnv,
  type SessionIsolationContext
} from "./session-isolation.ts"
import {
  buildBaselineCheckpointRef,
  buildBinaryUntrackedPatch,
  buildCheckpointRef,
  buildCheckpointRefSafe,
  buildSyntheticUntrackedPatch,
  CHECKPOINT_BASELINE_TURN,
  CHECKPOINT_REF_PREFIX,
  generateDeterministicCommitMessage,
  generateDeterministicPrDraft,
  GIT_EMPTY_TREE_HASH,
  hasGitMetadataPathSegment,
  inferLanguage,
  isGitMetadataName,
  isValidCheckpointSegment,
  isValidGitBranchOrRef,
  isValidGitCommitSha,
  isValidWorkspaceSessionId,
  isWorkspaceDiffSource,
  isWorkspaceGitActionKind,
  parseCheckpointRef,
  parseGitNameStatusZ,
  parseGitNumstatZ,
  parseGitUnifiedDiff,
  prefixDiffPatch,
  validateWorkspaceRelativePath,
  WORKSPACE_MAX_COMMITS,
  WORKSPACE_MAX_DIFF_BYTES,
  WORKSPACE_MAX_FILE_BYTES,
  WORKSPACE_MAX_REPOS,
  WORKSPACE_MAX_TREE_ENTRIES,
  WORKSPACE_MAX_UNTRACKED_FILE_BYTES,
  WORKSPACE_MAX_UNTRACKED_FILES,
  WORKSPACE_MAX_WRITE_BYTES,
  WORKSPACE_SKIP_DIRS,
  type WorkspaceCheckpointCaptureResultCore,
  type WorkspaceCheckpointRestoreResultCore,
  type WorkspaceCommitSummaryCore,
  type WorkspaceDiffFileCore,
  type WorkspaceDiffQueryOptionsCore,
  type WorkspaceDiffRepoSummaryCore,
  type WorkspaceDiffResponseCore,
  type WorkspaceDiffSource,
  type WorkspaceErrorCode,
  type WorkspaceFileResponseCore,
  type WorkspaceGenerateGitTextResultCore,
  type WorkspaceGitActionRequestCore,
  type WorkspaceGitActionResultCore,
  type WorkspaceGitBranchCore,
  type WorkspaceGitHookLineCore,
  type WorkspaceGitStatusCore,
  type WorkspaceSource,
  type WorkspaceTreeEntryCore,
  type WorkspaceTreeResponseCore,
  type WorkspaceTurnCheckpointRepoCore,
  type WorkspaceTurnCheckpointSummaryCore,
  type WorkspaceWriteFileResultCore
} from "@openagentsinc/shared/workspace-core.ts"

export class SandboxWorkspaceError extends Data.TaggedError("SandboxWorkspaceError")<{ readonly message: string; readonly status: number; readonly code: WorkspaceErrorCode }> {
  constructor(message: string, status: number, code: WorkspaceErrorCode) {
    super({ message, status, code })
  }
}

export const SANDBOX_WORKSPACE_ROUTE_RE =
  /^\/sessions\/([^/]+)\/workspace\/(tree|file|diff|git\/status|git\/action|git\/generate-text|checkpoints|checkpoints\/capture|checkpoints\/restore)$/

const GIT_TIMEOUT_MS = 8_000
const GIT_ACTION_TIMEOUT_MS = 60_000
const GIT_MAX_BUFFER_BYTES = 2 * 1024 * 1024
const MAX_HOOK_OUTPUT_LINES = 400
const MAX_REQUEST_BODY_BYTES = 1024 * 1024

export interface WorkspaceExecContext {
  readonly uid?: number | undefined
  readonly gid?: number | undefined
  readonly isolationEnv?: Readonly<Record<string, string>> | undefined
}

const workspaceExecStorage = new AsyncLocalStorage<WorkspaceExecContext>()

/**
 * Runs a workspace git/file operation under a session's unprivileged OS UID/GID and
 * isolated `HOME`/`TMPDIR` so git hooks never execute as root and written files match
 * the session owner's UID/GID.
 */
export const runWithWorkspaceExecContext = <T>(
  ctx: WorkspaceExecContext | SessionIsolationContext | undefined,
  fn: () => Promise<T>
): Promise<T> => {
  if (!ctx) return fn()
  const execCtx: WorkspaceExecContext =
    "homeDir" in ctx
      ? {
          uid: ctx.uid,
          gid: ctx.gid,
          isolationEnv: buildSessionIsolationEnv(ctx)
        }
      : ctx
  return workspaceExecStorage.run(execCtx, fn)
}

const buildNonInteractiveGitEnv = (extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const ctx = workspaceExecStorage.getStore()
  return buildSanitizedChildEnv(process.env, {
    ...(ctx?.isolationEnv ?? {}),
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    GCM_INTERACTIVE: "never",
    SSH_ASKPASS: "",
    SSH_ASKPASS_REQUIRE: "never",
    SSH_CONNECTION: "1",
    ...(extra ?? {})
  })
}

const CANONICAL_GIT_DIFF_FLAGS = [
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
] as const

const errnoCodeOf = (err: unknown): string => {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { readonly code?: unknown }).code
    return typeof code === "string" ? code : ""
  }
  return ""
}

const lstatSafe = async (targetPath: string) => {
  try {
    return await fs.lstat(targetPath)
  } catch {
    return null
  }
}

export const isInsideRealRoot = (
  realRoot: string,
  realPath: string,
  opts?: { readonly allowEqual?: boolean | undefined }
): boolean => {
  const rel = path.relative(realRoot, realPath)
  if (rel === "") return opts?.allowEqual === true
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

const logVoid = (ctx: string) => (err: unknown): undefined => { recordNonFatalError("workspace", err, ctx); return undefined }
const logNull = (ctx: string) => (err: unknown): null => { recordNonFatalError("workspace", err, ctx); return null }

const runGit = (
  cwd: string,
  args: ReadonlyArray<string>,
  opts?: {
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly timeoutMs?: number | undefined
    readonly uid?: number | undefined
    readonly gid?: number | undefined
  }
): Promise<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string; readonly exitCode: number }> =>
  sandboxRuntime.runPromise(
    Effect.callback<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string; readonly exitCode: number }>((resume) => {
      let settled = false
      const ctx = workspaceExecStorage.getStore()
      const uid = opts?.uid ?? ctx?.uid
      const gid = opts?.gid ?? ctx?.gid
      const child = execFile(
        "git",
        [...args],
        {
          cwd,
          timeout: opts?.timeoutMs ?? GIT_TIMEOUT_MS,
          maxBuffer: GIT_MAX_BUFFER_BYTES,
          env: opts?.env ?? buildNonInteractiveGitEnv(),
          ...(uid !== undefined ? { uid } : {}),
          ...(gid !== undefined ? { gid } : {})
        },
        (err, stdout, stderr) => {
          if (settled) return
          settled = true
          const out = typeof stdout === "string" ? stdout : String(stdout ?? "")
          const errText = typeof stderr === "string" ? stderr : String(stderr ?? "")
          if (err) {
            const code = typeof (err as { readonly code?: unknown }).code === "number" ? (err as { readonly code: number }).code : 1
            resume(Effect.succeed({ ok: false, stdout: out, stderr: errText || err.message, exitCode: code }))
          } else {
            resume(Effect.succeed({ ok: true, stdout: out, stderr: errText, exitCode: 0 }))
          }
        }
      )
      return Effect.sync(() => {
        if (settled) return
        settled = true
        try { child.kill("SIGTERM") } catch (err) { recordNonFatalError("workspace", err, "runGit.kill") }
      })
    })
  )

const inferGitHookName = (line: string, fallback?: string): string | undefined => {
  const m = /\b(pre-commit|prepare-commit-msg|commit-msg|post-commit|pre-push|pre-rebase|husky)\b/i.exec(line)
  if (m && m[1]) return m[1].toLowerCase()
  return fallback
}

const runGitStreaming = (
  cwd: string,
  args: ReadonlyArray<string>,
  opts?: {
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly timeoutMs?: number | undefined
    readonly defaultHookName?: string | undefined
    readonly onLine?: ((line: WorkspaceGitHookLineCore) => void) | undefined
    readonly uid?: number | undefined
    readonly gid?: number | undefined
  }
): Promise<{
  readonly ok: boolean
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly lines: ReadonlyArray<WorkspaceGitHookLineCore>
}> => {
  const lines: Array<WorkspaceGitHookLineCore> = []
  const stdoutChunks: Array<string> = []
  const stderrChunks: Array<string> = []
  let stdoutBuf = ""
  let stderrBuf = ""
  const pushLine = (stream: "stdout" | "stderr", rawText: string) => {
    const text = rawText.replace(/\r$/, "")
    if (text.length === 0) return
    const hookName = inferGitHookName(text, opts?.defaultHookName)
    const entry: WorkspaceGitHookLineCore = { stream, text, ...(hookName !== undefined ? { hookName } : {}), timestampMs: Date.now() }
    if (lines.length < MAX_HOOK_OUTPUT_LINES) lines.push(entry)
    opts?.onLine?.(entry)
  }
  const drainBuffer = (stream: "stdout" | "stderr", incoming: string, currentBuf: string): string => {
    const parts = (currentBuf + incoming).split("\n")
    const remainder = parts.pop() ?? ""
    for (const part of parts) pushLine(stream, part)
    return remainder
  }
  const ctx = workspaceExecStorage.getStore()
  const uid = opts?.uid ?? ctx?.uid
  const gid = opts?.gid ?? ctx?.gid
  return sandboxRuntime.runPromise(
    Effect.callback<number>((resume) => {
      let settled = false
      const child = spawn("git", [...args], {
        cwd,
        env: opts?.env ?? buildNonInteractiveGitEnv(),
        ...(uid !== undefined ? { uid } : {}),
        ...(gid !== undefined ? { gid } : {}),
        stdio: ["ignore", "pipe", "pipe"]
      })
      const finish = (code: number) => {
        if (settled) return
        settled = true
        if (stdoutBuf.length > 0) { pushLine("stdout", stdoutBuf); stdoutBuf = "" }
        if (stderrBuf.length > 0) { pushLine("stderr", stderrBuf); stderrBuf = "" }
        resume(Effect.succeed(code))
      }
      child.stdout.on("data", (chunk: Buffer) => {
        const str = chunk.toString("utf8")
        stdoutChunks.push(str)
        stdoutBuf = drainBuffer("stdout", str, stdoutBuf)
      })
      child.stderr.on("data", (chunk: Buffer) => {
        const str = chunk.toString("utf8")
        stderrChunks.push(str)
        stderrBuf = drainBuffer("stderr", str, stderrBuf)
      })
      child.on("error", (err) => { pushLine("stderr", err.message); finish(1) })
      child.on("close", (code, signal) => finish(signal !== null ? 1 : (code ?? 1)))
      return Effect.sync(() => {
        if (settled) return
        settled = true
        try { child.kill("SIGTERM") } catch (err) { recordNonFatalError("workspace", err, "runGitStreaming.kill") }
      })
    }).pipe(
      Effect.timeoutOption(Duration.millis(Math.max(1, opts?.timeoutMs ?? GIT_ACTION_TIMEOUT_MS))),
      Effect.map(
        Option.match({
          onNone: () => {
            if (stdoutBuf.length > 0) pushLine("stdout", stdoutBuf)
            if (stderrBuf.length > 0) pushLine("stderr", stderrBuf)
            return { ok: false, exitCode: 124, stdout: stdoutChunks.join(""), stderr: `${stderrChunks.join("")}\nGit command timed out.`, lines }
          },
          onSome: (code) => ({ ok: code === 0, exitCode: code, stdout: stdoutChunks.join(""), stderr: stderrChunks.join(""), lines })
        })
      )
    )
  )
}

/**
 * Bounded streaming `git` invocation that captures up to `maxCaptureBytes` of stdout
 * without throwing `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`. When stdout exceeds
 * `maxCaptureBytes`, terminates `git` cleanly and returns `{ ok: true, stdout, overflowed: true }`
 * with UTF-8 boundary-safe decoding.
 */
const runGitBounded = (
  cwd: string,
  args: ReadonlyArray<string>,
  maxCaptureBytes: number
): Promise<{ readonly ok: boolean; readonly stdout: string; readonly overflowed: boolean }> => {
  const ctx = workspaceExecStorage.getStore()
  return sandboxRuntime.runPromise(
    Effect.callback<{ readonly ok: boolean; readonly stdout: string; readonly overflowed: boolean }>((resume) => {
      let settled = false
      let killFiber: Fiber.Fiber<void, never> | null = null
      const child = spawn("git", [...args], {
        cwd,
        env: buildNonInteractiveGitEnv(),
        ...(ctx?.uid !== undefined ? { uid: ctx.uid } : {}),
        ...(ctx?.gid !== undefined ? { gid: ctx.gid } : {}),
        stdio: ["ignore", "pipe", "pipe"]
      })
      const chunks: Array<Buffer> = []
      let capturedBytes = 0
      let overflowed = false
      const stopKillFiber = () => {
        if (killFiber !== null) {
          const f = killFiber
          killFiber = null
          sandboxRuntime.runFork(Fiber.interrupt(f))
        }
      }
      const finish = (res: { readonly ok: boolean; readonly stdout: string; readonly overflowed: boolean }) => {
        if (settled) return
        settled = true
        stopKillFiber()
        resume(Effect.succeed(res))
      }
      const terminateChild = () => {
        try { child.kill("SIGTERM") } catch (err) { recordNonFatalError("workspace", err, "runGitBounded.sigterm") }
        if (killFiber === null) {
          killFiber = sandboxRuntime.runFork(
            Effect.sleep(Duration.millis(500)).pipe(
              Effect.andThen(Effect.sync(() => {
                try { child.kill("SIGKILL") } catch (err) { recordNonFatalError("workspace", err, "runGitBounded.sigkill") }
              }))
            )
          )
        }
      }
      child.stdout.on("error", () => undefined)
      child.stderr.on("error", () => undefined)
      child.stderr.resume()
      child.stdout.on("data", (chunk: Buffer) => {
        if (settled || overflowed) return
        const remaining = maxCaptureBytes - capturedBytes
        if (chunk.length <= remaining) {
          chunks.push(chunk)
          capturedBytes += chunk.length
        } else {
          if (remaining > 0) { chunks.push(chunk.subarray(0, remaining)); capturedBytes += remaining }
          overflowed = true
          child.stdout.destroy()
          terminateChild()
        }
      })
      child.on("error", () => finish({ ok: false, stdout: "", overflowed: false }))
      child.on("close", (code, signal) => {
        const buf = chunks.length > 0 ? Buffer.concat(chunks, capturedBytes) : Buffer.alloc(0)
        const stdout = new TextDecoder("utf-8").decode(buf, { stream: overflowed })
        finish(overflowed ? { ok: true, stdout, overflowed: true } : { ok: code === 0 && signal === null, stdout, overflowed: false })
      })
      return Effect.sync(() => {
        if (settled) return
        settled = true
        terminateChild()
      })
    }).pipe(
      Effect.timeoutOption(Duration.millis(GIT_TIMEOUT_MS)),
      Effect.map(Option.getOrElse(() => ({ ok: false, stdout: "", overflowed: false })))
    )
  )
}

const MAX_SYMLINK_EXPANSIONS = 32
const MAX_SYMLINK_WALK_STEPS = 512

const splitSymlinkTargetSegments = (target: string): Array<string> => {
  const parts = path.sep === "\\" ? target.split(/[\\/]+/) : target.split("/")
  return parts.filter((s) => s.length > 0 && s !== ".")
}

/**
 * Walks a missing/unresolved path under `realRoot` using a POSIX segment-by-segment
 * symlink resolver (never lexical `path.resolve(base, linkTarget)`, which collapses
 * `<symlink>/..` before dereferencing `<symlink>`). Guarantees that any symlink
 * escaping `realRoot`, looping, or targeting `.git` always fails `403` instead of
 * leaking external filesystem existence via `403` vs `404`.
 */
const inspectMissingPathForSymlinkEscape = async (
  realRoot: string,
  relPath: string
): Promise<void> => {
  if (!relPath) return
  const rootPrefix = path.parse(realRoot).root
  const queue: Array<string> = relPath.split("/").filter((s) => s.length > 0 && s !== ".")
  let cur = realRoot
  let existsOnDisk = true
  let expansions = 0
  let steps = 0

  while (queue.length > 0) {
    steps += 1
    if (steps > MAX_SYMLINK_WALK_STEPS) {
      throw new SandboxWorkspaceError("Symlink loop escapes workspace bounds", 403, "symlink_escape")
    }
    const seg = queue.shift()!
    if (seg === "" || seg === ".") continue
    if (seg === "..") {
      if (!isInsideRealRoot(realRoot, cur, { allowEqual: true })) {
        throw new SandboxWorkspaceError("Symlink escapes workspace root", 403, "symlink_escape")
      }
      cur = path.dirname(cur)
      if (!isInsideRealRoot(realRoot, cur, { allowEqual: true })) {
        throw new SandboxWorkspaceError("Symlink escapes workspace root", 403, "symlink_escape")
      }
      continue
    }

    const next = path.join(cur, seg)
    const inRoot = isInsideRealRoot(realRoot, next, { allowEqual: true })
    const isRootAncestor = !inRoot && isInsideRealRoot(next, realRoot, { allowEqual: false })

    if (inRoot && isInsideRealRoot(realRoot, next, { allowEqual: false }) && isGitMetadataName(seg)) {
      throw new SandboxWorkspaceError("Access to .git metadata is forbidden", 403, "path_forbidden")
    }

    if (!existsOnDisk) {
      if (!inRoot) {
        throw new SandboxWorkspaceError("Symlink escapes workspace root", 403, "symlink_escape")
      }
      cur = next
      continue
    }

    const lst = await lstatSafe(next)
    if (lst === null) {
      if (!inRoot) {
        throw new SandboxWorkspaceError("Symlink escapes workspace root", 403, "symlink_escape")
      }
      existsOnDisk = false
      cur = next
      continue
    }

    if (lst.isSymbolicLink()) {
      expansions += 1
      if (expansions > MAX_SYMLINK_EXPANSIONS) {
        throw new SandboxWorkspaceError("Symlink loop escapes workspace bounds", 403, "symlink_escape")
      }
      let linkTarget: string
      try {
        linkTarget = await fs.readlink(next)
      } catch {
        throw new SandboxWorkspaceError("Symlink escapes workspace root", 403, "symlink_escape")
      }
      if (path.isAbsolute(linkTarget)) {
        const targetRoot = path.parse(linkTarget).root
        if (targetRoot.toLowerCase() !== rootPrefix.toLowerCase()) {
          throw new SandboxWorkspaceError("Symlink escapes workspace root", 403, "symlink_escape")
        }
        cur = targetRoot
        queue.unshift(...splitSymlinkTargetSegments(linkTarget.slice(targetRoot.length)))
      } else {
        // Relative symlink resolves against its parent directory (`cur`), NOT `next`.
        queue.unshift(...splitSymlinkTargetSegments(linkTarget))
      }
      continue
    }

    if (!inRoot && !isRootAncestor) {
      throw new SandboxWorkspaceError("Symlink escapes workspace root", 403, "symlink_escape")
    }

    if (lst.isDirectory()) {
      cur = next
    } else {
      if (!inRoot) {
        throw new SandboxWorkspaceError("Symlink escapes workspace root", 403, "symlink_escape")
      }
      existsOnDisk = false
      cur = next
    }
  }

  if (!isInsideRealRoot(realRoot, cur, { allowEqual: true })) {
    throw new SandboxWorkspaceError("Symlink escapes workspace root", 403, "symlink_escape")
  }
}

/**
 * Resolves a workspace-relative path safely under `root`, enforcing:
 * - Lexical path validation (no NUL/control, no `\`, no leading `/`, no `..`, no `.git`)
 * - `realpath` containment strictly inside `realRoot` (catching symlink escapes & `ELOOP` loops)
 * - Post-`realpath` `.git` metadata check (blocking internal symlinks pointing into `.git/`)
 */
export const resolveSafeWorkspacePath = async (
  root: string,
  relInput: string,
  opts?: { readonly allowEmpty?: boolean | undefined }
): Promise<{ readonly realRoot: string; readonly abs: string; readonly rel: string }> => {
  const allowEmpty = opts?.allowEmpty === true
  const validated = validateWorkspaceRelativePath(relInput, { allowEmpty })
  if (!validated.ok) {
    throw new SandboxWorkspaceError(validated.error, validated.status, validated.code)
  }

  let realRoot: string
  try {
    realRoot = await fs.realpath(root)
  } catch {
    throw new SandboxWorkspaceError("Workspace root directory is unavailable", 404, "workspace_not_ready")
  }

  const candidate = validated.path.length > 0 ? path.resolve(realRoot, validated.path) : realRoot
  if (!isInsideRealRoot(realRoot, candidate, { allowEqual: allowEmpty })) {
    throw new SandboxWorkspaceError("Path escapes workspace root", 403, "path_forbidden")
  }

  let resolved: string
  try {
    resolved = await fs.realpath(candidate)
  } catch (err) {
    const code = errnoCodeOf(err)
    if (code === "ELOOP") {
      throw new SandboxWorkspaceError("Symlink loop escapes workspace bounds", 403, "symlink_escape")
    }
    // Walk every ancestor prefix from realRoot down to candidate so intermediate
    // escaping/dangling/.git symlinks always fail 403 instead of leaking 403 vs 404.
    await inspectMissingPathForSymlinkEscape(realRoot, validated.path)
    throw new SandboxWorkspaceError(
      `Path not found: ${validated.path || "."}`,
      404,
      "not_found"
    )
  }

  if (!isInsideRealRoot(realRoot, resolved, { allowEqual: allowEmpty })) {
    throw new SandboxWorkspaceError("Symlink escapes workspace root", 403, "symlink_escape")
  }

  const rel = path.relative(realRoot, resolved).split(path.sep).join("/")
  if (hasGitMetadataPathSegment(rel)) {
    throw new SandboxWorkspaceError("Access to .git metadata is forbidden", 403, "path_forbidden")
  }

  return { realRoot, abs: resolved, rel }
}

/**
 * Opens a regular file non-blockingly (`O_RDONLY | O_NONBLOCK`), verifies `handle.stat().isFile()`,
 * reads at most `maxBytes`, and checks NUL + strict streaming UTF-8 decoding.
 */
const readBoundedTextFile = async (
  absPath: string,
  maxBytes: number
): Promise<{ readonly content: string; readonly truncated: boolean; readonly bytes: number }> => {
  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0)
  let handle: fs.FileHandle | null = null
  try {
    try {
      handle = await fs.open(absPath, openFlags)
    } catch (err) {
      const code = errnoCodeOf(err)
      if (code === "EISDIR" || code === "ENXIO" || code === "EOPNOTSUPP" || code === "ENODEV") {
        throw new SandboxWorkspaceError("Path is not a file", 400, "not_a_file")
      }
      if (code === "ELOOP") {
        throw new SandboxWorkspaceError("Symlink loop detected", 403, "symlink_escape")
      }
      if (code === "ENOENT") {
        throw new SandboxWorkspaceError("File not found", 404, "not_found")
      }
      if (code === "EACCES" || code === "EPERM") {
        throw new SandboxWorkspaceError("Permission denied", 403, "forbidden")
      }
      throw err
    }

    const st = await handle.stat()
    if (!st.isFile()) {
      throw new SandboxWorkspaceError("Path is not a file", 400, "not_a_file")
    }

    const bytes = st.size
    const toRead = Math.min(bytes, maxBytes)
    const buf = Buffer.allocUnsafe(toRead)
    let offset = 0
    while (offset < toRead) {
      const res = await handle.read(buf, offset, toRead - offset, offset)
      if (res.bytesRead <= 0) break
      offset += res.bytesRead
    }

    const slice = buf.subarray(0, offset)
    const truncated = bytes > maxBytes
    if (slice.includes(0)) {
      throw new SandboxWorkspaceError("Binary file preview is not supported", 415, "binary_file")
    }

    let content: string
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(slice, { stream: truncated })
    } catch {
      throw new SandboxWorkspaceError("Binary file preview is not supported", 415, "binary_file")
    }

    return { content, truncated, bytes }
  } finally {
    if (handle !== null) {
      await handle.close().catch(logVoid("readFile.handleClose"))
    }
  }
}

export const discoverGitReposAtRoot = async (
  realRoot: string,
  knownRepos?: ReadonlyArray<string> | undefined
): Promise<ReadonlyArray<string>> => {
  const rootGit = await lstatSafe(path.join(realRoot, ".git"))
  if (rootGit !== null && !rootGit.isSymbolicLink()) {
    return [""]
  }

  const found = new Set<string>()
  const tryAddChild = async (name: string) => {
    if (found.size >= WORKSPACE_MAX_REPOS) return
    if (
      !name ||
      name.startsWith(".") ||
      WORKSPACE_SKIP_DIRS.has(name) ||
      isGitMetadataName(name) ||
      name.startsWith(".oa-trash-")
    ) {
      return
    }
    const validated = validateWorkspaceRelativePath(name, { allowEmpty: false })
    if (!validated.ok || validated.path.includes("/")) return
    const childPath = path.join(realRoot, validated.path)
    const lst = await lstatSafe(childPath)
    if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) return
    let realChild: string
    try {
      realChild = await fs.realpath(childPath)
    } catch {
      return
    }
    if (!isInsideRealRoot(realRoot, realChild)) return
    const gitEntry = await lstatSafe(path.join(realChild, ".git"))
    if (gitEntry !== null && !gitEntry.isSymbolicLink()) {
      found.add(validated.path)
    }
  }

  if (knownRepos) {
    for (const candidate of knownRepos) {
      await tryAddChild(candidate)
    }
  }

  try {
    const dirents = await fs.readdir(realRoot, { withFileTypes: true })
    for (const entry of dirents) {
      if (!entry.isDirectory()) continue
      await tryAddChild(entry.name)
    }
  } catch (err) {
    recordNonFatalError("workspace", err, "discoverGitRepos.readdir")
  }

  return Array.from(found).sort((a, b) => a.localeCompare(b)).slice(0, WORKSPACE_MAX_REPOS)
}

export const listWorkspaceTreeAtRoot = async (
  root: string,
  dir = "",
  opts?: {
    readonly source?: WorkspaceSource | undefined
    readonly maxEntries?: number | undefined
    readonly knownRepos?: ReadonlyArray<string> | undefined
  }
): Promise<WorkspaceTreeResponseCore> => {
  const maxEntries = opts?.maxEntries ?? WORKSPACE_MAX_TREE_ENTRIES
  const { realRoot, abs, rel } = await resolveSafeWorkspacePath(root, dir, { allowEmpty: true })
  const stat = await fs.stat(abs)
  if (!stat.isDirectory()) {
    throw new SandboxWorkspaceError("Target path is not a directory", 400, "not_a_directory")
  }

  const dirents = await fs.readdir(abs, { withFileTypes: true })
  const entries: Array<WorkspaceTreeEntryCore> = []
  for (const entry of dirents) {
    if (
      WORKSPACE_SKIP_DIRS.has(entry.name) ||
      isGitMetadataName(entry.name) ||
      entry.name.startsWith(".oa-trash-")
    ) {
      continue
    }
    // Skip symlinks, FIFOs, sockets, and device nodes
    if (!entry.isDirectory() && !entry.isFile()) continue
    const entryRel = rel ? `${rel}/${entry.name}` : entry.name
    let size = 0
    if (entry.isFile()) {
      const st = await lstatSafe(path.join(abs, entry.name))
      if (!st || st.isSymbolicLink() || !st.isFile()) continue
      size = st.size
    }
    entries.push({
      name: entry.name,
      path: entryRel,
      kind: entry.isDirectory() ? "dir" : "file",
      size
    })
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1
    return a.name.localeCompare(b.name)
  })

  const truncated = entries.length > maxEntries
  const sliced = truncated ? entries.slice(0, maxEntries) : entries
  const repos =
    rel === ""
      ? (await discoverGitReposAtRoot(realRoot, opts?.knownRepos)).filter((r) => r.length > 0)
      : undefined

  return {
    cwd: realRoot,
    dir: rel,
    entries: sliced,
    ...(truncated ? { truncated: true } : {}),
    ...(repos !== undefined ? { repos } : {}),
    ...(opts?.source !== undefined ? { source: opts.source } : {})
  }
}

export const readWorkspaceFileAtRoot = async (
  root: string,
  relPath: string,
  opts?: {
    readonly source?: WorkspaceSource | undefined
    readonly maxBytes?: number | undefined
  }
): Promise<WorkspaceFileResponseCore> => {
  const maxBytes = opts?.maxBytes ?? WORKSPACE_MAX_FILE_BYTES
  const { abs, rel } = await resolveSafeWorkspacePath(root, relPath, { allowEmpty: false })
  const { content, truncated, bytes } = await readBoundedTextFile(abs, maxBytes)
  return {
    path: rel,
    content,
    truncated,
    bytes,
    language: inferLanguage(rel),
    ...(opts?.source !== undefined ? { source: opts.source } : {})
  }
}

/**
 * Safely writes a UTF-8 text file strictly inside `root` with lexical path checks,
 * symlink/parent realpath containment, `.git` metadata blocking, size cap, and atomic rename.
 */
export const writeWorkspaceFileAtRoot = async (
  root: string,
  relPath: string,
  content: string,
  opts?: {
    readonly source?: WorkspaceSource | undefined
    readonly maxBytes?: number | undefined
    readonly createParents?: boolean | undefined
  }
): Promise<WorkspaceWriteFileResultCore> => {
  const maxBytes = opts?.maxBytes ?? WORKSPACE_MAX_WRITE_BYTES
  if (typeof content !== "string") {
    throw new SandboxWorkspaceError("File content must be a string", 400, "invalid_path")
  }
  const byteLength = Buffer.byteLength(content, "utf8")
  if (byteLength > maxBytes) {
    throw new SandboxWorkspaceError(
      `File exceeds maximum writable size (${maxBytes} bytes)`,
      413,
      "file_too_large"
    )
  }

  const validated = validateWorkspaceRelativePath(relPath, { allowEmpty: false })
  if (!validated.ok) {
    throw new SandboxWorkspaceError(validated.error, validated.status, validated.code)
  }

  let realRoot: string
  try {
    realRoot = await fs.realpath(root)
  } catch {
    throw new SandboxWorkspaceError("Workspace root directory is unavailable", 404, "workspace_not_ready")
  }

  // Always check every segment for symlink escape or .git targeting BEFORE touching disk.
  await inspectMissingPathForSymlinkEscape(realRoot, validated.path)

  const candidate = path.resolve(realRoot, validated.path)
  if (!isInsideRealRoot(realRoot, candidate, { allowEqual: false })) {
    throw new SandboxWorkspaceError("Path escapes workspace root", 403, "path_forbidden")
  }

  const parentDir = path.dirname(candidate)
  let realParent: string
  try {
    realParent = await fs.realpath(parentDir)
  } catch (err) {
    const code = errnoCodeOf(err)
    if (code === "ENOENT" && opts?.createParents === true) {
      await fs.mkdir(parentDir, { recursive: true })
      realParent = await fs.realpath(parentDir)
    } else if (code === "ELOOP") {
      throw new SandboxWorkspaceError("Symlink loop escapes workspace bounds", 403, "symlink_escape")
    } else {
      throw new SandboxWorkspaceError(`Parent directory not found for ${validated.path}`, 404, "not_found")
    }
  }

  if (!isInsideRealRoot(realRoot, realParent, { allowEqual: true })) {
    throw new SandboxWorkspaceError("Symlink escapes workspace root", 403, "symlink_escape")
  }
  const relParent = path.relative(realRoot, realParent).split(path.sep).join("/")
  if (hasGitMetadataPathSegment(relParent)) {
    throw new SandboxWorkspaceError("Access to .git metadata is forbidden", 403, "path_forbidden")
  }

  const baseName = path.basename(validated.path)
  if (isGitMetadataName(baseName)) {
    throw new SandboxWorkspaceError("Access to .git metadata is forbidden", 403, "path_forbidden")
  }

  const absTarget = path.join(realParent, baseName)
  if (!isInsideRealRoot(realRoot, absTarget, { allowEqual: false })) {
    throw new SandboxWorkspaceError("Path escapes workspace root", 403, "path_forbidden")
  }

  const existingStat = await lstatSafe(absTarget)
  if (existingStat !== null) {
    if (existingStat.isSymbolicLink()) {
      throw new SandboxWorkspaceError("Refusing to write through symbolic link", 403, "symlink_escape")
    }
    if (!existingStat.isFile()) {
      throw new SandboxWorkspaceError("Target path is not a regular file", 400, "not_a_file")
    }
  }

  const tmpPath = path.join(realParent, `.oa-edit-${randomBytes(8).toString("hex")}.tmp`)
  const execCtx = workspaceExecStorage.getStore()
  try {
    await fs.writeFile(tmpPath, content, { encoding: "utf8", mode: existingStat ? existingStat.mode & 0o777 : 0o644 })
    if (execCtx?.uid !== undefined && execCtx?.gid !== undefined) {
      await fs.chown(tmpPath, execCtx.uid, execCtx.gid).catch(logVoid("writeFile.chown"))
    }
    await fs.rename(tmpPath, absTarget)
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(logVoid("writeFile.rmTmp"))
    const code = errnoCodeOf(err)
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
      throw new SandboxWorkspaceError("Workspace file is read-only", 403, "read_only")
    }
    throw err
  }

  const finalRel = path.relative(realRoot, absTarget).split(path.sep).join("/")
  return {
    ok: true,
    path: finalRel,
    bytes: byteLength,
    language: inferLanguage(finalRel),
    ...(opts?.source !== undefined ? { source: opts.source } : {})
  }
}

// ---- Per-Turn Hidden Git Ref Checkpoints (refs/openagents/checkpoints/<threadId>/<turnId>) ----

const CHECKPOINT_COMMITTER_ENV: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: "OpenAgents Checkpoint",
  GIT_AUTHOR_EMAIL: "checkpoint@openagents.com",
  GIT_COMMITTER_NAME: "OpenAgents Checkpoint",
  GIT_COMMITTER_EMAIL: "checkpoint@openagents.com"
}

const getRepoHeadAndBranch = async (
  realRepoRoot: string
): Promise<{ readonly branch: string; readonly headSha: string; readonly hasHead: boolean }> => {
  const symBranch = await runGit(realRepoRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"])
  let branch = symBranch.ok ? symBranch.stdout.trim() : ""
  if (!branch) {
    const revBranch = await runGit(realRepoRoot, ["rev-parse", "--abbrev-ref", "HEAD"])
    branch = revBranch.ok ? revBranch.stdout.trim() : ""
  }
  const headRes = await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", "HEAD"])
  const hasHead = headRes.ok && headRes.stdout.trim().length > 0
  return {
    branch,
    headSha: hasHead ? headRes.stdout.trim() : "",
    hasHead
  }
}

const computeDiffStatBetweenRefs = async (
  realRepoRoot: string,
  fromRef: string,
  toRef: string
): Promise<{ readonly fileCount: number; readonly additions: number; readonly deletions: number }> => {
  const numstat = await runGit(realRepoRoot, [
    "-c",
    "core.quotepath=false",
    "-c",
    "core.fsmonitor=false",
    "diff",
    "--numstat",
    "-z",
    fromRef,
    toRef,
    "--"
  ])
  if (!numstat.ok) return { fileCount: 0, additions: 0, deletions: 0 }
  const entries = parseGitNumstatZ(numstat.stdout)
  let additions = 0
  let deletions = 0
  for (const e of entries) {
    additions += e.additions
    deletions += e.deletions
  }
  return { fileCount: entries.length, additions, deletions }
}

const isRepoIsolatedWorktree = async (
  realRepoRoot: string,
  admittedWorktreeRoots?: ReadonlyArray<string> | undefined
): Promise<boolean> => {
  // In a linked `git worktree`, `.git` is a regular file (`gitdir: ...`), not a directory.
  const gitEntry = await lstatSafe(path.join(realRepoRoot, ".git"))
  if (gitEntry !== null && gitEntry.isFile()) {
    return true
  }
  if (admittedWorktreeRoots && admittedWorktreeRoots.length > 0) {
    for (const allowed of admittedWorktreeRoots) {
      let realAllowed: string
      try {
        realAllowed = await fs.realpath(allowed)
      } catch {
        continue
      }
      if (isInsideRealRoot(realAllowed, realRepoRoot, { allowEqual: true })) {
        return true
      }
    }
  }
  return false
}

/**
 * Captures a per-turn hidden Git ref snapshot (`refs/openagents/checkpoints/<threadId>/<turnId>`)
 * using an isolated temporary `GIT_INDEX_FILE` so the user's real `.git/index` and `HEAD`
 * are NEVER mutated.
 */
export const captureGitCheckpointAtRoot = async (
  root: string,
  opts: {
    readonly threadId: string
    readonly turnId: string
    readonly isBaseline?: boolean | undefined
    readonly source?: WorkspaceSource | undefined
    readonly knownRepos?: ReadonlyArray<string> | undefined
  }
): Promise<WorkspaceCheckpointCaptureResultCore> => {
  const source: WorkspaceSource = opts.source ?? "local"
  if (!isValidWorkspaceSessionId(opts.threadId)) {
    throw new SandboxWorkspaceError("Invalid threadId for checkpoint capture", 400, "invalid_path")
  }
  const effectiveTurnId = opts.isBaseline ? CHECKPOINT_BASELINE_TURN : opts.turnId
  if (!isValidCheckpointSegment(effectiveTurnId)) {
    throw new SandboxWorkspaceError("Invalid turnId for checkpoint capture", 400, "invalid_path")
  }
  const ref = buildCheckpointRef(opts.threadId, effectiveTurnId)
  const baselineRef = buildBaselineCheckpointRef(opts.threadId)

  let realRoot: string
  try {
    realRoot = await fs.realpath(root)
  } catch {
    throw new SandboxWorkspaceError("Workspace root directory is unavailable", 404, "workspace_not_ready")
  }

  const repoDirs = await discoverGitReposAtRoot(realRoot, opts.knownRepos)
  const capturedAtMs = Date.now()
  if (repoDirs.length === 0) {
    return {
      threadId: opts.threadId,
      turnId: effectiveTurnId,
      ref,
      ...(opts.isBaseline ? {} : { baselineRef }),
      capturedAtMs,
      status: "missing",
      source,
      repos: []
    }
  }

  const capturedRepos: Array<WorkspaceTurnCheckpointRepoCore> = []

  for (const repoDir of repoDirs) {
    const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
    let realRepoRoot: string
    try {
      realRepoRoot = await fs.realpath(repoPath)
    } catch {
      continue
    }
    if (!isInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) {
      continue
    }

    const { branch, headSha, hasHead } = await getRepoHeadAndBranch(realRepoRoot)
    const tmpIndex = path.join(os.tmpdir(), `oa-ckpt-${randomBytes(10).toString("hex")}.idx`)
    const idxEnv = buildNonInteractiveGitEnv({
      ...CHECKPOINT_COMMITTER_ENV,
      GIT_INDEX_FILE: tmpIndex
    })

    try {
      // Populate isolated temp index with complete working tree (respecting .gitignore)
      const addRes = await runGit(realRepoRoot, ["-c", "core.fsmonitor=false", "add", "-A"], {
        env: idxEnv
      })
      if (!addRes.ok) {
        continue
      }
      const treeRes = await runGit(realRepoRoot, ["write-tree"], { env: idxEnv })
      if (!treeRes.ok) {
        continue
      }
      const treeSha = treeRes.stdout.trim()
      if (!treeSha) continue

      const commitArgs = hasHead
        ? ["commit-tree", treeSha, "-p", headSha, "-m", `OpenAgents checkpoint ${opts.threadId}/${effectiveTurnId}`]
        : ["commit-tree", treeSha, "-m", `OpenAgents checkpoint ${opts.threadId}/${effectiveTurnId}`]
      const commitRes = await runGit(realRepoRoot, commitArgs, { env: idxEnv })
      if (!commitRes.ok) continue
      const commitSha = commitRes.stdout.trim()
      if (!commitSha) continue

      const updateRes = await runGit(realRepoRoot, ["update-ref", ref, commitSha])
      if (!updateRes.ok) continue

      // Determine diff baseline for summary stats
      let statBaseRef = hasHead ? headSha : GIT_EMPTY_TREE_HASH
      let repoBaselineRef: string | undefined = undefined
      if (!opts.isBaseline) {
        const hasBaseline = (await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${baselineRef}^{commit}`])).ok
        if (hasBaseline) {
          statBaseRef = baselineRef
          repoBaselineRef = baselineRef
        }
      }
      const stats = await computeDiffStatBetweenRefs(realRepoRoot, statBaseRef, commitSha)

      capturedRepos.push({
        dir: repoDir || ".",
        ref,
        commitSha,
        headSha,
        branch,
        ...(repoBaselineRef !== undefined ? { baselineRef: repoBaselineRef } : {}),
        fileCount: stats.fileCount,
        additions: stats.additions,
        deletions: stats.deletions
      })
    } finally {
      await fs.rm(tmpIndex, { force: true }).catch(logVoid("captureCheckpoint.rmTmpIndex"))
    }
  }

  return {
    threadId: opts.threadId,
    turnId: effectiveTurnId,
    ref,
    ...(opts.isBaseline ? {} : { baselineRef }),
    capturedAtMs,
    status: capturedRepos.length > 0 ? "ready" : "missing",
    source,
    repos: capturedRepos
  }
}

export const listGitCheckpointsAtRoot = async (
  root: string,
  opts: {
    readonly threadId: string
    readonly knownRepos?: ReadonlyArray<string> | undefined
  }
): Promise<ReadonlyArray<WorkspaceTurnCheckpointSummaryCore>> => {
  if (!isValidWorkspaceSessionId(opts.threadId)) {
    throw new SandboxWorkspaceError("Invalid threadId for checkpoint listing", 400, "invalid_path")
  }
  let realRoot: string
  try {
    realRoot = await fs.realpath(root)
  } catch {
    return []
  }

  const repoDirs = await discoverGitReposAtRoot(realRoot, opts.knownRepos)
  if (repoDirs.length === 0) return []

  const prefix = `${CHECKPOINT_REF_PREFIX}${opts.threadId}/`
  const byRef = new Map<
    string,
    {
      readonly turnId: string
      capturedAtMs: number
      readonly repos: Array<WorkspaceTurnCheckpointRepoCore>
    }
  >()

  for (const repoDir of repoDirs) {
    const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
    let realRepoRoot: string
    try {
      realRepoRoot = await fs.realpath(repoPath)
    } catch {
      continue
    }
    if (!isInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) {
      continue
    }
    const { branch, headSha } = await getRepoHeadAndBranch(realRepoRoot)
    const listRes = await runGit(realRepoRoot, [
      "for-each-ref",
      "--sort=committerdate",
      "--format=%(refname)%09%(objectname)%09%(committerdate:unix)",
      prefix
    ])
    if (!listRes.ok || !listRes.stdout.trim()) continue

    for (const line of listRes.stdout.split("\n")) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const [refName, commitSha, unixStr] = trimmed.split("\t")
      if (!refName || !commitSha) continue
      const parsedRef = parseCheckpointRef(refName)
      if (!parsedRef || parsedRef.threadId !== opts.threadId) continue
      const tsMs = (Number.parseInt(unixStr ?? "0", 10) || 0) * 1000
      let bucket = byRef.get(refName)
      if (!bucket) {
        bucket = { turnId: parsedRef.turnId, capturedAtMs: tsMs, repos: [] }
        byRef.set(refName, bucket)
      }
      if (tsMs > bucket.capturedAtMs) bucket.capturedAtMs = tsMs
      bucket.repos.push({
        dir: repoDir || ".",
        ref: refName,
        commitSha,
        headSha,
        branch
      })
    }
  }

  const sorted = Array.from(byRef.entries()).sort((a, b) => {
    if (a[1].turnId === CHECKPOINT_BASELINE_TURN) return -1
    if (b[1].turnId === CHECKPOINT_BASELINE_TURN) return 1
    return a[1].capturedAtMs - b[1].capturedAtMs
  })

  const baselineRef = buildBaselineCheckpointRef(opts.threadId)
  const hasBaseline = byRef.has(baselineRef)
  let ordinal = 0

  return sorted.map(([ref, item]) => {
    const isBase = item.turnId === CHECKPOINT_BASELINE_TURN
    const assignedOrdinal = isBase ? 0 : ++ordinal
    const firstRepo = item.repos[0]
    return {
      turnId: item.turnId,
      ordinal: assignedOrdinal,
      ref,
      ...(hasBaseline && !isBase ? { baselineRef } : {}),
      status: "ready" as const,
      capturedAtMs: item.capturedAtMs,
      ...(firstRepo?.branch ? { branch: firstRepo.branch } : {}),
      ...(firstRepo?.headSha ? { headSha: firstRepo.headSha } : {}),
      repos: item.repos
    }
  })
}

/**
 * Restores workspace working trees to a previously captured hidden Git ref checkpoint.
 * Performs ALL safety validations (ref ownership, existence, worktree isolation) BEFORE
 * mutating any file on disk.
 */
export const restoreGitCheckpointAtRoot = async (
  root: string,
  opts: {
    readonly threadId: string
    readonly turnId: string
    readonly ref: string
    readonly pruneRefs?: ReadonlyArray<string> | undefined
    readonly requireIsolatedWorktree?: boolean | undefined
    readonly admittedWorktreeRoots?: ReadonlyArray<string> | undefined
    readonly source?: WorkspaceSource | undefined
    readonly knownRepos?: ReadonlyArray<string> | undefined
  }
): Promise<WorkspaceCheckpointRestoreResultCore> => {
  const source: WorkspaceSource = opts.source ?? "local"
  if (!isValidWorkspaceSessionId(opts.threadId)) {
    throw new SandboxWorkspaceError("Invalid threadId for checkpoint restore", 400, "invalid_path")
  }
  const parsedRef = parseCheckpointRef(opts.ref)
  if (!parsedRef || parsedRef.threadId !== opts.threadId) {
    throw new SandboxWorkspaceError("Checkpoint ref does not belong to this session", 403, "path_forbidden")
  }

  let realRoot: string
  try {
    realRoot = await fs.realpath(root)
  } catch {
    throw new SandboxWorkspaceError("Workspace root directory is unavailable", 404, "workspace_not_ready")
  }

  const repoDirs = await discoverGitReposAtRoot(realRoot, opts.knownRepos)
  if (repoDirs.length === 0) {
    throw new SandboxWorkspaceError("No git repositories found in workspace", 404, "checkpoint_not_found")
  }

  // Phase 1: Read-only pre-flight checks BEFORE touching a single file on disk
  const eligibleRepos: Array<{ readonly dir: string; readonly realRepoRoot: string }> = []
  for (const repoDir of repoDirs) {
    const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
    let realRepoRoot: string
    try {
      realRepoRoot = await fs.realpath(repoPath)
    } catch {
      continue
    }
    if (!isInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) {
      continue
    }
    if (opts.requireIsolatedWorktree === true) {
      const isolated = await isRepoIsolatedWorktree(realRepoRoot, opts.admittedWorktreeRoots)
      if (!isolated) {
        throw new SandboxWorkspaceError(
          "Workspace file rollback requires an isolated worktree so shared local checkouts are never overwritten.",
          409,
          "shared_workspace"
        )
      }
    }
    const verifyRes = await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${opts.ref}^{commit}`])
    if (verifyRes.ok) {
      eligibleRepos.push({ dir: repoDir || ".", realRepoRoot })
    }
  }

  if (eligibleRepos.length === 0) {
    throw new SandboxWorkspaceError(
      `Checkpoint ref "${opts.ref}" was not found in any workspace repository.`,
      404,
      "checkpoint_not_found"
    )
  }

  // Validate pruneRefs upfront so only refs scoped to this threadId can ever be deleted
  const safePruneRefs = (opts.pruneRefs ?? []).filter((r) => {
    const p = parseCheckpointRef(r)
    return p !== null && p.threadId === opts.threadId && r !== opts.ref
  })

  // Phase 2: Restore tree + clean untracked files created after checkpoint
  const restoredRepos: Array<string> = []
  const prunedSet = new Set<string>()

  for (const repo of eligibleRepos) {
    const resetRes = await runGit(repo.realRepoRoot, ["read-tree", "--reset", "-u", opts.ref])
    if (!resetRes.ok) {
      throw new SandboxWorkspaceError(
        `Failed to restore checkpoint in ${repo.dir}: ${resetRes.stderr.trim() || "git read-tree failed"}`,
        500,
        "git_error"
      )
    }
    // Remove untracked non-ignored files that did not exist at the checkpoint
    await runGit(repo.realRepoRoot, ["clean", "-fd"])
    restoredRepos.push(repo.dir)

    for (const pruneRef of safePruneRefs) {
      const delRes = await runGit(repo.realRepoRoot, ["update-ref", "-d", pruneRef])
      if (delRes.ok) prunedSet.add(pruneRef)
    }
  }

  return {
    ok: true,
    threadId: opts.threadId,
    turnId: opts.turnId || parsedRef.turnId,
    ref: opts.ref,
    restoredRepos,
    prunedRefs: Array.from(prunedSet),
    source
  }
}

const listRepoCommits = async (
  realRepoRoot: string,
  limit = WORKSPACE_MAX_COMMITS
): Promise<ReadonlyArray<WorkspaceCommitSummaryCore>> => {
  const capped = Math.max(1, Math.min(WORKSPACE_MAX_COMMITS, limit))
  const res = await runGit(realRepoRoot, [
    "-c",
    "core.quotepath=false",
    "log",
    `-n`,
    String(capped),
    "--format=%H%x1f%h%x1f%s%x1f%an%x1f%at"
  ])
  if (!res.ok || !res.stdout.trim()) return []
  const commits: Array<WorkspaceCommitSummaryCore> = []
  for (const line of res.stdout.split("\n")) {
    if (!line.trim()) continue
    const parts = line.split("\x1f")
    const sha = (parts[0] ?? "").trim()
    if (!sha) continue
    commits.push({
      sha,
      shortSha: (parts[1] ?? sha.slice(0, 7)).trim(),
      subject: (parts[2] ?? "").trim(),
      authorName: (parts[3] ?? "").trim(),
      authoredAtMs: (Number.parseInt(parts[4] ?? "0", 10) || 0) * 1000
    })
  }
  return commits
}

const detectRepoDefaultAndBaseRefs = async (
  realRepoRoot: string
): Promise<{ readonly defaultBranch: string; readonly availableBaseRefs: ReadonlyArray<string> }> => {
  const candidates: Array<string> = []
  const seen = new Set<string>()
  const push = (ref: string) => {
    const clean = ref.trim()
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      candidates.push(clean)
    }
  }

  let defaultBranch = ""
  const originHead = await runGit(realRepoRoot, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD"
  ])
  if (originHead.ok && originHead.stdout.trim()) {
    const full = originHead.stdout.trim()
    push(full)
    defaultBranch = full.startsWith("origin/") ? full.slice("origin/".length) : full
    push(defaultBranch)
  }

  for (const probe of ["origin/main", "main", "origin/master", "master", "origin/develop", "develop"]) {
    const exists = await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${probe}^{commit}`])
    if (exists.ok) {
      push(probe)
      if (!defaultBranch) {
        defaultBranch = probe.startsWith("origin/") ? probe.slice("origin/".length) : probe
      }
    }
  }

  const branchRefs = await runGit(realRepoRoot, [
    "for-each-ref",
    "--count=25",
    "--sort=-committerdate",
    "--format=%(refname:short)",
    "refs/heads",
    "refs/remotes/origin"
  ])
  if (branchRefs.ok) {
    for (const line of branchRefs.stdout.split("\n")) {
      const ref = line.trim()
      if (!ref || ref === "origin/HEAD" || ref === "origin") continue
      push(ref)
    }
  }

  if (!defaultBranch) {
    const { branch } = await getRepoHeadAndBranch(realRepoRoot)
    defaultBranch = branch || "main"
  }

  return {
    defaultBranch,
    availableBaseRefs: candidates.slice(0, 20)
  }
}

const resolveRepoBaseRef = async (
  realRepoRoot: string,
  requestedBaseRef: string | undefined,
  availableBaseRefs: ReadonlyArray<string>
): Promise<string> => {
  if (requestedBaseRef && isValidGitBranchOrRef(requestedBaseRef)) {
    const exists = await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${requestedBaseRef}^{commit}`])
    if (exists.ok) return requestedBaseRef
  }
  return availableBaseRefs[0] ?? "HEAD"
}

const hasIncompleteOverflowHeader = (file: WorkspaceDiffFileCore): boolean => {
  if (file.path === "unknown") return true
  const lines = file.patch.split("\n")
  const hasBody = lines.some(
    (line) =>
      line.startsWith("@@ ") ||
      line.startsWith("Binary files ") ||
      line === "GIT binary patch"
  )
  if (hasBody) return false
  const lastLine = lines[lines.length - 1] ?? ""
  return (
    lastLine.startsWith("diff --git ") ||
    lastLine.startsWith("--- ") ||
    lastLine.startsWith("+++ ") ||
    lastLine.startsWith("rename from ") ||
    lastLine.startsWith("rename to ")
  )
}

export const getWorkspaceDiffAtRoot = async (
  root: string,
  opts?: Omit<WorkspaceDiffQueryOptionsCore, "source"> & {
    readonly workspaceSource?: WorkspaceSource | undefined
    /** Accepts either a `WorkspaceDiffSource` (`turn | uncommitted | branch | commit`) or legacy `WorkspaceSource`. */
    readonly source?: WorkspaceSource | WorkspaceDiffSource | undefined
    readonly threadId?: string | undefined
    readonly maxDiffBytes?: number | undefined
    readonly maxUntrackedFiles?: number | undefined
    readonly maxUntrackedFileBytes?: number | undefined
    readonly knownRepos?: ReadonlyArray<string> | undefined
  }
): Promise<WorkspaceDiffResponseCore> => {
  const maxDiffBytes = opts?.maxDiffBytes ?? WORKSPACE_MAX_DIFF_BYTES
  const maxUntrackedFiles = opts?.maxUntrackedFiles ?? WORKSPACE_MAX_UNTRACKED_FILES
  const maxUntrackedFileBytes = opts?.maxUntrackedFileBytes ?? WORKSPACE_MAX_UNTRACKED_FILE_BYTES

  // Disambiguate WorkspaceSource ("local" | "cloud_sandbox" | "desktop_host") vs WorkspaceDiffSource ("turn" | "uncommitted" | "branch" | "commit")
  let workspaceSource: WorkspaceSource | undefined = opts?.workspaceSource
  let diffSource: WorkspaceDiffSource = "uncommitted"
  if (opts?.source !== undefined) {
    if (isWorkspaceDiffSource(opts.source)) {
      diffSource = opts.source
    } else {
      workspaceSource = opts.source
    }
  }

  let realRoot: string
  try {
    realRoot = await fs.realpath(root)
  } catch {
    throw new SandboxWorkspaceError("Workspace root directory is unavailable", 404, "workspace_not_ready")
  }

  const allRepoDirs = await discoverGitReposAtRoot(realRoot, opts?.knownRepos)
  if (allRepoDirs.length === 0) {
    return {
      cwd: realRoot,
      isGitRepo: false,
      branch: "",
      clean: true,
      files: [],
      rawDiff: "",
      repos: [],
      diffSource,
      ...(opts?.ignoreWhitespace ? { ignoreWhitespace: true } : {}),
      ...(workspaceSource !== undefined ? { source: workspaceSource } : {})
    }
  }

  let activeRepoDir: string | undefined = undefined
  let repoDirs = allRepoDirs
  if (opts?.repoDir && opts.repoDir.trim().length > 0 && opts.repoDir.trim() !== ".") {
    const vRepo = validateWorkspaceRelativePath(opts.repoDir, { allowEmpty: false })
    if (!vRepo.ok) {
      throw new SandboxWorkspaceError(vRepo.error, vRepo.status, vRepo.code)
    }
    if (allRepoDirs.includes(vRepo.path)) {
      repoDirs = [vRepo.path]
      activeRepoDir = vRepo.path
    }
  } else if (opts?.repoDir === "." && allRepoDirs.includes("")) {
    repoDirs = [""]
    activeRepoDir = "."
  }

  const ignoreWhitespace = opts?.ignoreWhitespace === true
  const baseDiffFlags = ignoreWhitespace ? [...CANONICAL_GIT_DIFF_FLAGS, "-w"] : [...CANONICAL_GIT_DIFF_FLAGS]

  const allFiles: Array<WorkspaceDiffFileCore> = []
  const rawDiffParts: Array<string> = []
  const repoSummaries: Array<WorkspaceDiffRepoSummaryCore> = []
  let aggregateCommits: ReadonlyArray<WorkspaceCommitSummaryCore> = []
  let aggregateBaseRefs: ReadonlyArray<string> = []
  let resolvedBaseRef: string | undefined = undefined
  let resolvedCommitSha: string | undefined = undefined
  let resolvedTurnId: string | undefined = opts?.turnId
  let usedBytes = 0
  let truncated = false

  // Pre-load thread checkpoints once if inspecting "turn" diffs
  const threadCheckpoints =
    diffSource === "turn" && opts?.threadId && isValidWorkspaceSessionId(opts.threadId)
      ? await listGitCheckpointsAtRoot(realRoot, {
          threadId: opts.threadId,
          knownRepos: opts.knownRepos
        })
      : []

  for (const repoDir of repoDirs) {
    const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
    let realRepoRoot: string
    try {
      realRepoRoot = await fs.realpath(repoPath)
    } catch {
      continue
    }
    if (!isInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) {
      continue
    }

    const { branch, hasHead } = await getRepoHeadAndBranch(realRepoRoot)
    const { availableBaseRefs } = await detectRepoDefaultAndBaseRefs(realRepoRoot)
    if (aggregateBaseRefs.length === 0 && availableBaseRefs.length > 0) {
      aggregateBaseRefs = availableBaseRefs
    }

    if (aggregateCommits.length === 0 && hasHead) {
      aggregateCommits = await listRepoCommits(realRepoRoot, WORKSPACE_MAX_COMMITS)
    }

    let diffRangeArgs: ReadonlyArray<string> = []
    let includeUntracked = false

    if (diffSource === "uncommitted") {
      const diffTargetRef = hasHead ? "HEAD" : GIT_EMPTY_TREE_HASH
      diffRangeArgs = [diffTargetRef]
      includeUntracked = true
    } else if (diffSource === "branch") {
      const baseRef = await resolveRepoBaseRef(realRepoRoot, opts?.baseRef, availableBaseRefs)
      resolvedBaseRef = baseRef
      if (hasHead && baseRef !== "HEAD") {
        const mb = await runGit(realRepoRoot, ["merge-base", baseRef, "HEAD"])
        const mergeBase = mb.ok && mb.stdout.trim() ? mb.stdout.trim() : baseRef
        diffRangeArgs = [mergeBase]
      } else {
        diffRangeArgs = [hasHead ? "HEAD" : GIT_EMPTY_TREE_HASH]
      }
      includeUntracked = true
    } else if (diffSource === "commit") {
      const repoCommits = aggregateCommits.length > 0 ? aggregateCommits : await listRepoCommits(realRepoRoot, WORKSPACE_MAX_COMMITS)
      if (aggregateCommits.length === 0) aggregateCommits = repoCommits
      let targetSha = opts?.commitSha?.trim() || ""
      if (targetSha.length > 0) {
        if (!isValidGitCommitSha(targetSha)) {
          throw new SandboxWorkspaceError("Invalid commit SHA", 400, "invalid_path")
        }
      } else if (repoCommits.length > 0) {
        targetSha = repoCommits[0]!.sha
      }
      if (targetSha.length > 0) {
        const verifyCommit = await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${targetSha}^{commit}`])
        if (verifyCommit.ok) {
          resolvedCommitSha = verifyCommit.stdout.trim() || targetSha
          const parentCheck = await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${resolvedCommitSha}^`])
          const parentRef = parentCheck.ok ? `${resolvedCommitSha}^` : GIT_EMPTY_TREE_HASH
          diffRangeArgs = [parentRef, resolvedCommitSha]
        }
      }
    } else if (diffSource === "turn") {
      let toRef = opts?.toRef?.trim() || ""
      let fromRef = opts?.fromRef?.trim() || ""

      if (toRef && !isValidGitBranchOrRef(toRef)) {
        throw new SandboxWorkspaceError("Invalid toRef for turn diff", 400, "invalid_path")
      }
      if (fromRef && !isValidGitBranchOrRef(fromRef)) {
        throw new SandboxWorkspaceError("Invalid fromRef for turn diff", 400, "invalid_path")
      }

      if (!toRef && opts?.threadId && isValidWorkspaceSessionId(opts.threadId)) {
        const nonBaseline = threadCheckpoints.filter((c) => c.turnId !== CHECKPOINT_BASELINE_TURN)
        const targetIdx = opts.turnId
          ? nonBaseline.findIndex((c) => c.turnId === opts.turnId)
          : nonBaseline.length - 1
        if (targetIdx >= 0) {
          const target = nonBaseline[targetIdx]!
          toRef = target.ref
          resolvedTurnId = target.turnId
          if (!fromRef) {
            if (targetIdx > 0) {
              fromRef = nonBaseline[targetIdx - 1]!.ref
            } else {
              const base = threadCheckpoints.find((c) => c.turnId === CHECKPOINT_BASELINE_TURN)
              fromRef = base ? base.ref : ""
            }
          }
        } else if (opts.turnId) {
          const candidateRef = buildCheckpointRefSafe(opts.threadId, opts.turnId)
          if (candidateRef) toRef = candidateRef
        }
      }

      if (toRef) {
        const hasTo = (await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${toRef}^{commit}`])).ok
        if (hasTo) {
          let resolvedFrom = fromRef
          if (resolvedFrom) {
            const hasFrom = (await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${resolvedFrom}^{commit}`])).ok
            if (!hasFrom) resolvedFrom = ""
          }
          if (!resolvedFrom) {
            const parentRes = await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${toRef}^`])
            resolvedFrom = parentRes.ok ? `${toRef}^` : GIT_EMPTY_TREE_HASH
          }
          diffRangeArgs = [resolvedFrom, toRef]
        }
      }
    }

    const parsedFiles: Array<WorkspaceDiffFileCore> = []
    if (diffRangeArgs.length > 0) {
      const diffArgs = [...baseDiffFlags, ...diffRangeArgs, "--"]
      const diffCaptureCap = Math.max(maxDiffBytes + 64 * 1024, 512 * 1024)
      const diffRes = await runGitBounded(realRepoRoot, diffArgs, diffCaptureCap)
      if (diffRes.ok) {
        parsedFiles.push(...parseGitUnifiedDiff(diffRes.stdout))
      }
      if (diffRes.overflowed) {
        truncated = true
        let droppedTrailingChunk = false
        while (
          parsedFiles.length > 0 &&
          hasIncompleteOverflowHeader(parsedFiles[parsedFiles.length - 1]!)
        ) {
          parsedFiles.pop()
          droppedTrailingChunk = true
        }
        const [numstatRes, nameStatusRes] = await Promise.all([
          runGitBounded(
            realRepoRoot,
            [
              "-c",
              "core.quotepath=false",
              "-c",
              "core.fsmonitor=false",
              "diff",
              "--find-renames",
              ...(ignoreWhitespace ? ["-w"] : []),
              "--numstat",
              "-z",
              ...diffRangeArgs,
              "--"
            ],
            GIT_MAX_BUFFER_BYTES
          ),
          runGitBounded(
            realRepoRoot,
            [
              "-c",
              "core.quotepath=false",
              "-c",
              "core.fsmonitor=false",
              "diff",
              "--find-renames",
              ...(ignoreWhitespace ? ["-w"] : []),
              "--name-status",
              "-z",
              ...diffRangeArgs,
              "--"
            ],
            GIT_MAX_BUFFER_BYTES
          )
        ])
        if (numstatRes.ok) {
          const statusByPath = nameStatusRes.ok
            ? parseGitNameStatusZ(nameStatusRes.stdout, nameStatusRes.overflowed)
            : new Map<string, WorkspaceDiffFileCore["status"]>()
          const numstatEntries = parseGitNumstatZ(numstatRes.stdout, {
            truncated: numstatRes.overflowed,
            statusByPath
          })
          if (numstatEntries.length > 0) {
            const validNumstatPaths = new Set(numstatEntries.map((e) => e.path))
            while (
              parsedFiles.length > 0 &&
              !validNumstatPaths.has(parsedFiles[parsedFiles.length - 1]!.path)
            ) {
              parsedFiles.pop()
              droppedTrailingChunk = true
            }
          }
          if (!droppedTrailingChunk && parsedFiles.length > 0) {
            const last = parsedFiles[parsedFiles.length - 1]!
            if (!last.patch.includes("diff truncated")) {
              parsedFiles[parsedFiles.length - 1] = {
                ...last,
                patch: `${last.patch}\n... (diff truncated at ${maxDiffBytes} byte budget)`
              }
            }
          }
          const indexByPath = new Map<string, number>()
          for (let idx = 0; idx < parsedFiles.length; idx++) {
            indexByPath.set(parsedFiles[idx]!.path, idx)
          }
          for (const entry of numstatEntries) {
            const existingIdx = indexByPath.get(entry.path)
            if (existingIdx !== undefined) {
              const existing = parsedFiles[existingIdx]!
              parsedFiles[existingIdx] = {
                ...existing,
                status: entry.status,
                additions: entry.additions,
                deletions: entry.deletions
              }
            } else {
              indexByPath.set(entry.path, parsedFiles.length)
              parsedFiles.push({
                path: entry.path,
                status: entry.status,
                additions: entry.additions,
                deletions: entry.deletions,
                patch: `diff --git a/${entry.path} b/${entry.path}\n... (diff omitted: byte budget reached)`
              })
            }
          }
        } else if (!droppedTrailingChunk && parsedFiles.length > 0) {
          const last = parsedFiles[parsedFiles.length - 1]!
          if (!last.patch.includes("diff truncated")) {
            parsedFiles[parsedFiles.length - 1] = {
              ...last,
              patch: `${last.patch}\n... (diff truncated at ${maxDiffBytes} byte budget)`
            }
          }
        }
      }
    }

    const repoFiles: Array<WorkspaceDiffFileCore> = parsedFiles

    if (includeUntracked) {
      const seen = new Set(repoFiles.map((f) => f.path))
      const untrackedRes = await runGitBounded(
        realRepoRoot,
        [
          "-c",
          "core.quotepath=false",
          "-c",
          "core.fsmonitor=false",
          "ls-files",
          "--others",
          "--exclude-standard",
          "-z"
        ],
        GIT_MAX_BUFFER_BYTES
      )

      if (untrackedRes.ok && untrackedRes.stdout.length > 0) {
        const rawTokens = untrackedRes.stdout.split("\0")
        if (untrackedRes.overflowed) {
          truncated = true
          rawTokens.pop()
        }
        const untrackedPaths = rawTokens.filter((p) => p.length > 0)
        if (untrackedPaths.length > maxUntrackedFiles) {
          truncated = true
        }
        for (const rawRel of untrackedPaths.slice(0, maxUntrackedFiles)) {
          const validated = validateWorkspaceRelativePath(rawRel, { allowEmpty: false })
          if (!validated.ok) continue
          const relUntracked = validated.path
          if (seen.has(relUntracked) || hasGitMetadataPathSegment(relUntracked)) continue

          const absUntracked = path.resolve(realRepoRoot, relUntracked)
          if (!isInsideRealRoot(realRepoRoot, absUntracked)) continue

          // Security invariant: NEVER follow untracked symlinks (blocks `/etc/passwd` leak via diff)
          const lst = await lstatSafe(absUntracked)
          if (!lst || lst.isSymbolicLink() || !lst.isFile()) continue

          let realFile: string
          try {
            realFile = await fs.realpath(absUntracked)
          } catch {
            continue
          }
          if (!isInsideRealRoot(realRepoRoot, realFile)) continue
          const resolvedRel = path.relative(realRepoRoot, realFile).split(path.sep).join("/")
          if (hasGitMetadataPathSegment(resolvedRel)) continue

          seen.add(relUntracked)
          try {
            const read = await readBoundedTextFile(realFile, maxUntrackedFileBytes)
            const synth = buildSyntheticUntrackedPatch(relUntracked, read.content, read.truncated)
            if (read.truncated) truncated = true
            repoFiles.push({
              path: relUntracked,
              status: "untracked",
              additions: synth.additions,
              deletions: 0,
              patch: synth.patch
            })
          } catch (err) {
            if (err instanceof SandboxWorkspaceError && err.code === "binary_file") {
              repoFiles.push({
                path: relUntracked,
                status: "untracked",
                additions: 0,
                deletions: 0,
                patch: buildBinaryUntrackedPatch(relUntracked)
              })
            }
          }
        }
      }
    }

    repoSummaries.push({
      dir: repoDir || ".",
      branch,
      clean: repoFiles.length === 0,
      fileCount: repoFiles.length
    })

    for (const file of repoFiles) {
      const prefixedPath = repoDir ? `${repoDir}/${file.path}` : file.path
      const prefixedPatch = repoDir ? prefixDiffPatch(repoDir, file.patch) : file.patch
      const patchBytes = Buffer.byteLength(prefixedPatch, "utf8")

      if (usedBytes + patchBytes <= maxDiffBytes) {
        usedBytes += patchBytes + 1
        rawDiffParts.push(prefixedPatch)
        allFiles.push({
          ...file,
          path: prefixedPath,
          patch: prefixedPatch
        })
      } else {
        truncated = true
        const remaining = maxDiffBytes - usedBytes
        if (remaining > 128) {
          const clipped = new TextDecoder("utf-8").decode(
            Buffer.from(prefixedPatch, "utf8").subarray(0, remaining),
            { stream: true }
          )
          const notice = `${clipped}\n... (diff truncated at ${maxDiffBytes} byte budget)`
          usedBytes = maxDiffBytes
          rawDiffParts.push(notice)
          allFiles.push({
            ...file,
            path: prefixedPath,
            patch: notice
          })
        } else {
          allFiles.push({
            ...file,
            path: prefixedPath,
            patch: `diff --git a/${prefixedPath} b/${prefixedPath}\n... (diff omitted: byte budget reached)`
          })
        }
      }
    }
  }

  let aggregateBranch = ""
  if (repoSummaries.length === 1) {
    aggregateBranch = repoSummaries[0]!.branch
  } else if (repoSummaries.length > 1) {
    const nonEmptyBranches = repoSummaries.map((r) => r.branch).filter((b) => b.length > 0)
    const uniqueBranches = new Set(nonEmptyBranches)
    if (uniqueBranches.size === 1) {
      aggregateBranch = nonEmptyBranches[0]!
    } else {
      aggregateBranch = repoSummaries.map((r) => `${r.dir}:${r.branch || "HEAD"}`).join(", ")
    }
  }

  const nonBaselineTurns = threadCheckpoints.filter((c) => c.turnId !== CHECKPOINT_BASELINE_TURN)

  return {
    cwd: realRoot,
    isGitRepo: true,
    branch: aggregateBranch,
    clean: allFiles.length === 0,
    files: allFiles,
    rawDiff: rawDiffParts.join("\n"),
    ...(truncated ? { truncated: true } : {}),
    repos: repoSummaries,
    diffSource,
    ...(resolvedBaseRef !== undefined ? { baseRef: resolvedBaseRef } : {}),
    ...(aggregateBaseRefs.length > 0 ? { availableBaseRefs: aggregateBaseRefs } : {}),
    ...(resolvedCommitSha !== undefined ? { commitSha: resolvedCommitSha } : {}),
    ...(aggregateCommits.length > 0 ? { commits: aggregateCommits } : {}),
    ...(resolvedTurnId !== undefined ? { turnId: resolvedTurnId } : {}),
    ...(nonBaselineTurns.length > 0 ? { turns: nonBaselineTurns } : {}),
    ...(ignoreWhitespace ? { ignoreWhitespace: true } : {}),
    ...(activeRepoDir !== undefined ? { activeRepoDir } : {}),
    ...(workspaceSource !== undefined ? { source: workspaceSource } : {})
  }
}

// ---- Interactive Git Status, Stacked Actions & Commit/PR Text Generation ----

const resolveTargetRepoRoot = async (
  realRoot: string,
  repoDir?: string | undefined,
  knownRepos?: ReadonlyArray<string> | undefined
): Promise<{
  readonly realRepoRoot: string
  readonly selectedDir: string
  readonly allRepoDirs: ReadonlyArray<string>
}> => {
  const allRepoDirs = await discoverGitReposAtRoot(realRoot, knownRepos)
  if (allRepoDirs.length === 0) {
    throw new SandboxWorkspaceError("Workspace is not a git repository", 400, "git_error")
  }
  let targetDir = allRepoDirs[0]!
  if (repoDir && repoDir.trim().length > 0) {
    if (repoDir.trim() === ".") {
      targetDir = allRepoDirs.includes("") ? "" : allRepoDirs[0]!
    } else {
      const v = validateWorkspaceRelativePath(repoDir, { allowEmpty: false })
      if (!v.ok) throw new SandboxWorkspaceError(v.error, v.status, v.code)
      if (!allRepoDirs.includes(v.path)) {
        throw new SandboxWorkspaceError(`Repository "${v.path}" not found in workspace`, 404, "not_found")
      }
      targetDir = v.path
    }
  }
  const candidate = targetDir ? path.join(realRoot, targetDir) : realRoot
  const realRepoRoot = await fs.realpath(candidate)
  if (!isInsideRealRoot(realRoot, realRepoRoot, { allowEqual: targetDir === "" })) {
    throw new SandboxWorkspaceError("Repository escapes workspace root", 403, "symlink_escape")
  }
  return { realRepoRoot, selectedDir: targetDir || ".", allRepoDirs }
}

export const getWorkspaceGitStatusAtRoot = async (
  root: string,
  opts?: {
    readonly repoDir?: string | undefined
    readonly source?: WorkspaceSource | undefined
    readonly knownRepos?: ReadonlyArray<string> | undefined
  }
): Promise<WorkspaceGitStatusCore> => {
  let realRoot: string
  try {
    realRoot = await fs.realpath(root)
  } catch {
    throw new SandboxWorkspaceError("Workspace root directory is unavailable", 404, "workspace_not_ready")
  }

  const allRepoDirs = await discoverGitReposAtRoot(realRoot, opts?.knownRepos)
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
      ...(opts?.source !== undefined ? { source: opts.source } : {})
    }
  }

  const { realRepoRoot } = await resolveTargetRepoRoot(realRoot, opts?.repoDir, opts?.knownRepos)
  const { branch, hasHead } = await getRepoHeadAndBranch(realRepoRoot)
  const { defaultBranch } = await detectRepoDefaultAndBaseRefs(realRepoRoot)

  const statusRes = await runGit(realRepoRoot, ["-c", "core.quotepath=false", "status", "--porcelain"])
  const statusLines = statusRes.ok
    ? statusRes.stdout.split("\n").filter((l) => l.trim().length > 0)
    : []
  const hasWorkingTreeChanges = statusLines.length > 0

  const upstreamRes = await runGit(realRepoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])
  const upstream = upstreamRes.ok && upstreamRes.stdout.trim() ? upstreamRes.stdout.trim() : undefined

  let ahead = 0
  let behind = 0
  if (upstream && hasHead) {
    const abRes = await runGit(realRepoRoot, ["rev-list", "--left-right", "--count", `${upstream}...HEAD`])
    if (abRes.ok) {
      const parts = abRes.stdout.trim().split(/\s+/)
      behind = Number.parseInt(parts[0] ?? "0", 10) || 0
      ahead = Number.parseInt(parts[1] ?? "0", 10) || 0
    }
  }

  let aheadOfDefault = 0
  if (hasHead && defaultBranch && branch !== defaultBranch) {
    const baseProbe = (await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `origin/${defaultBranch}^{commit}`])).ok
      ? `origin/${defaultBranch}`
      : (await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${defaultBranch}^{commit}`])).ok
        ? defaultBranch
        : ""
    if (baseProbe) {
      const cntRes = await runGit(realRepoRoot, ["rev-list", "--count", `${baseProbe}..HEAD`])
      if (cntRes.ok) aheadOfDefault = Number.parseInt(cntRes.stdout.trim(), 10) || 0
    }
  }

  const remotesRes = await runGit(realRepoRoot, ["remote"])
  const remotes = remotesRes.ok
    ? remotesRes.stdout.split("\n").map((r) => r.trim()).filter((r) => r.length > 0)
    : []
  const hasPrimaryRemote = remotes.includes("origin") || remotes.length > 0

  const isWorktree = await isRepoIsolatedWorktree(realRepoRoot)

  // Map worktree paths per branch
  const branchWorktreeMap = new Map<string, string>()
  const wtListRes = await runGit(realRepoRoot, ["worktree", "list", "--porcelain"])
  if (wtListRes.ok) {
    let curPath = ""
    for (const line of wtListRes.stdout.split("\n")) {
      if (line.startsWith("worktree ")) {
        curPath = line.slice("worktree ".length).trim()
      } else if (line.startsWith("branch refs/heads/") && curPath) {
        branchWorktreeMap.set(line.slice("branch refs/heads/".length).trim(), curPath)
      }
    }
  }

  const branches: Array<WorkspaceGitBranchCore> = []
  const seenBranches = new Set<string>()
  const refRes = await runGit(realRepoRoot, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname:short)%x1f%(refname)%x1f%(HEAD)%x1f%(upstream:short)",
    "refs/heads",
    "refs/remotes"
  ])
  if (refRes.ok) {
    for (const line of refRes.stdout.split("\n")) {
      if (!line.trim()) continue
      const [shortName, fullName, headMark, up] = line.split("\x1f")
      const name = (shortName ?? "").trim()
      if (!name || name === "origin/HEAD" || name.endsWith("/HEAD")) continue
      const isRemote = (fullName ?? "").startsWith("refs/remotes/")
      if (seenBranches.has(name)) continue
      seenBranches.add(name)
      const wtPath = !isRemote ? branchWorktreeMap.get(name) : undefined
      branches.push({
        name,
        current: headMark?.trim() === "*" || (!isRemote && name === branch),
        isRemote,
        isDefault: name === defaultBranch || name === `origin/${defaultBranch}`,
        ...(up && up.trim().length > 0 ? { upstream: up.trim() } : {}),
        ...(wtPath !== undefined ? { worktreePath: wtPath } : {})
      })
    }
  }

  // Multi-repo summaries
  const repoSummaries: Array<WorkspaceDiffRepoSummaryCore> = []
  for (const dir of allRepoDirs) {
    const rPath = dir ? path.join(realRoot, dir) : realRoot
    const rReal = await fs.realpath(rPath).catch(logNull("gitStatus.realpath"))
    if (!rReal || !isInsideRealRoot(realRoot, rReal, { allowEqual: dir === "" })) continue
    const info = await getRepoHeadAndBranch(rReal)
    const st = await runGit(rReal, ["status", "--porcelain"])
    const count = st.ok ? st.stdout.split("\n").filter((l) => l.trim().length > 0).length : 0
    repoSummaries.push({
      dir: dir || ".",
      branch: info.branch,
      clean: count === 0,
      fileCount: count
    })
  }

  return {
    cwd: realRepoRoot,
    isGitRepo: true,
    branch,
    defaultBranch,
    ...(upstream !== undefined ? { upstream } : {}),
    ahead,
    behind,
    aheadOfDefault,
    clean: !hasWorkingTreeChanges,
    hasWorkingTreeChanges,
    hasPrimaryRemote,
    isDefaultBranch: branch === defaultBranch,
    isWorktree,
    ...(isWorktree ? { worktreePath: realRepoRoot } : {}),
    openPrState: "none",
    branches,
    repos: repoSummaries,
    ...(opts?.source !== undefined ? { source: opts.source } : {})
  }
}

export const generateGitTextAtRoot = async (
  root: string,
  opts?: {
    readonly repoDir?: string | undefined
    readonly baseRef?: string | undefined
    readonly knownRepos?: ReadonlyArray<string> | undefined
  }
): Promise<WorkspaceGenerateGitTextResultCore> => {
  const uncommitted = await getWorkspaceDiffAtRoot(root, {
    source: "uncommitted",
    repoDir: opts?.repoDir,
    knownRepos: opts?.knownRepos
  })
  const branchDiff =
    uncommitted.files.length > 0
      ? uncommitted
      : await getWorkspaceDiffAtRoot(root, {
          source: "branch",
          baseRef: opts?.baseRef,
          repoDir: opts?.repoDir,
          knownRepos: opts?.knownRepos
        })
  return generateDeterministicPrDraft(
    branchDiff.files,
    branchDiff.commits ?? [],
    branchDiff.branch
  )
}

export const runWorkspaceGitActionAtRoot = async (
  root: string,
  req: WorkspaceGitActionRequestCore,
  opts?: {
    readonly threadId?: string | undefined
    readonly gitEnv?: NodeJS.ProcessEnv | undefined
    readonly worktreeRoot?: string | undefined
    readonly onOutputLine?: ((line: WorkspaceGitHookLineCore) => void) | undefined
    readonly source?: WorkspaceSource | undefined
    readonly knownRepos?: ReadonlyArray<string> | undefined
  }
): Promise<WorkspaceGitActionResultCore> => {
  if (!isWorkspaceGitActionKind(req.action)) {
    throw new SandboxWorkspaceError(`Unsupported git action: ${String(req.action)}`, 400, "invalid_path")
  }

  let realRoot: string
  try {
    realRoot = await fs.realpath(root)
  } catch {
    throw new SandboxWorkspaceError("Workspace root directory is unavailable", 404, "workspace_not_ready")
  }

  const { realRepoRoot } = await resolveTargetRepoRoot(realRoot, req.repoDir, opts?.knownRepos)
  const env = opts?.gitEnv ?? buildNonInteractiveGitEnv()
  const outputLines: Array<WorkspaceGitHookLineCore> = []

  const emitStatus = (text: string, hookName?: string) => {
    const entry: WorkspaceGitHookLineCore = {
      stream: "status",
      text,
      ...(hookName !== undefined ? { hookName } : {}),
      timestampMs: Date.now()
    }
    if (outputLines.length < MAX_HOOK_OUTPUT_LINES) outputLines.push(entry)
    opts?.onOutputLine?.(entry)
  }

  const forwardLine = (line: WorkspaceGitHookLineCore) => {
    if (outputLines.length < MAX_HOOK_OUTPUT_LINES) outputLines.push(line)
    opts?.onOutputLine?.(line)
  }

  if (req.action === "switch_branch") {
    const target = (req.branch ?? "").trim()
    if (!target || !isValidGitBranchOrRef(target)) {
      throw new SandboxWorkspaceError("Invalid target branch name", 400, "invalid_path")
    }
    emitStatus(`Switching to branch ${target}…`)
    const localExists = (await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${target}`])).ok
    let res
    if (localExists) {
      res = await runGitStreaming(realRepoRoot, ["checkout", target], { env, onLine: forwardLine })
    } else if (target.startsWith("origin/")) {
      const localName = target.slice("origin/".length)
      res = await runGitStreaming(realRepoRoot, ["checkout", "-b", localName, "--track", target], {
        env,
        onLine: forwardLine
      })
    } else {
      res = await runGitStreaming(realRepoRoot, ["checkout", target], { env, onLine: forwardLine })
    }
    const status = await getWorkspaceGitStatusAtRoot(realRoot, {
      repoDir: req.repoDir,
      source: opts?.source,
      knownRepos: opts?.knownRepos
    })
    return {
      ok: res.ok,
      action: req.action,
      branch: status.branch,
      outputLines,
      status,
      ...(!res.ok ? { error: res.stderr.trim() || `Failed to switch to ${target}`, code: "git_error" as const } : {})
    }
  }

  if (req.action === "create_branch") {
    const newBranch = (req.branch ?? "").trim()
    if (!newBranch || !isValidGitBranchOrRef(newBranch)) {
      throw new SandboxWorkspaceError("Invalid branch name", 400, "invalid_path")
    }
    const baseRef = req.baseRef?.trim()
    if (baseRef && !isValidGitBranchOrRef(baseRef)) {
      throw new SandboxWorkspaceError("Invalid base ref", 400, "invalid_path")
    }
    emitStatus(`Creating branch ${newBranch}…`)
    const args = baseRef ? ["checkout", "-b", newBranch, baseRef] : ["checkout", "-b", newBranch]
    const res = await runGitStreaming(realRepoRoot, args, { env, onLine: forwardLine })
    const status = await getWorkspaceGitStatusAtRoot(realRoot, {
      repoDir: req.repoDir,
      source: opts?.source,
      knownRepos: opts?.knownRepos
    })
    return {
      ok: res.ok,
      action: req.action,
      branch: status.branch,
      createdBranch: res.ok,
      outputLines,
      status,
      ...(!res.ok ? { error: res.stderr.trim() || `Failed to create branch ${newBranch}`, code: "git_error" as const } : {})
    }
  }

  if (req.action === "toggle_worktree") {
    const currentlyIsolated = await isRepoIsolatedWorktree(realRepoRoot)
    const wantIsolated = req.useWorktree !== undefined ? req.useWorktree : !currentlyIsolated
    if (!wantIsolated) {
      const commonDirRes = await runGit(realRepoRoot, ["rev-parse", "--git-common-dir"])
      const primaryRoot = commonDirRes.ok
        ? path.dirname(path.resolve(realRepoRoot, commonDirRes.stdout.trim()))
        : realRepoRoot
      emitStatus("Switched worktree mode to shared local checkout.")
      const status = await getWorkspaceGitStatusAtRoot(realRoot, {
        repoDir: req.repoDir,
        source: opts?.source,
        knownRepos: opts?.knownRepos
      })
      return {
        ok: true,
        action: req.action,
        branch: status.branch,
        isWorktree: false,
        worktreePath: primaryRoot,
        outputLines,
        status
      }
    }

    const threadId = (req.threadId ?? opts?.threadId ?? `wt_${randomBytes(4).toString("hex")}`).trim()
    const safeThread = isValidWorkspaceSessionId(threadId) ? threadId : `wt_${randomBytes(4).toString("hex")}`
    const wtBaseRoot = opts?.worktreeRoot ?? path.join(os.tmpdir(), "openagents-worktrees")
    const repoName = path.basename(realRepoRoot).replace(/[^a-zA-Z0-9._-]/g, "_") || "repo"
    const wtPath = path.join(wtBaseRoot, safeThread, repoName)
    await fs.mkdir(path.dirname(wtPath), { recursive: true })
    const execCtx = workspaceExecStorage.getStore()
    if (execCtx?.uid !== undefined && execCtx?.gid !== undefined) {
      await fs.chown(wtBaseRoot, execCtx.uid, execCtx.gid).catch(logVoid("worktree.chownBase"))
      await fs.chown(path.dirname(wtPath), execCtx.uid, execCtx.gid).catch(logVoid("worktree.chownDir"))
    }

    const targetBranch =
      req.branch && isValidGitBranchOrRef(req.branch.trim())
        ? req.branch.trim()
        : `oa/${safeThread}`

    let created = false
    const existingWt = await lstatSafe(wtPath)
    if (!existingWt) {
      emitStatus(`Creating isolated worktree on ${targetBranch}…`)
      const branchExists = (await runGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${targetBranch}`])).ok
      const addArgs = branchExists
        ? ["worktree", "add", wtPath, targetBranch]
        : ["worktree", "add", "-b", targetBranch, wtPath]
      const addRes = await runGitStreaming(realRepoRoot, addArgs, { env, onLine: forwardLine })
      if (!addRes.ok) {
        return {
          ok: false,
          action: req.action,
          isWorktree: currentlyIsolated,
          outputLines,
          error: addRes.stderr.trim() || "Failed to create isolated worktree",
          code: "git_error"
        }
      }
      created = true
    } else {
      emitStatus(`Reusing isolated worktree at ${wtPath}.`)
    }

    const realWtPath = await fs.realpath(wtPath).catch((err) => {
      recordNonFatalError("workspace", err, "worktree.realpath")
      return wtPath
    })
    const status = await getWorkspaceGitStatusAtRoot(realWtPath, {
      source: opts?.source
    })
    return {
      ok: true,
      action: req.action,
      branch: status.branch,
      createdBranch: created,
      isWorktree: true,
      worktreePath: realWtPath,
      outputLines,
      status
    }
  }

  if (req.action === "pull") {
    emitStatus("Pulling latest changes (--ff-only)…")
    const pullRes = await runGitStreaming(realRepoRoot, ["pull", "--ff-only"], {
      env,
      defaultHookName: "post-merge",
      onLine: forwardLine
    })
    const status = await getWorkspaceGitStatusAtRoot(realRoot, {
      repoDir: req.repoDir,
      source: opts?.source,
      knownRepos: opts?.knownRepos
    })
    return {
      ok: pullRes.ok,
      action: req.action,
      branch: status.branch,
      outputLines,
      status,
      ...(!pullRes.ok ? { error: pullRes.stderr.trim() || "git pull failed", code: "git_error" as const } : {})
    }
  }

  // Stacked workflow actions: commit | push | create_pr | commit_push | commit_push_pr
  let createdBranch = false
  let currentStatus = await getWorkspaceGitStatusAtRoot(realRoot, {
    repoDir: req.repoDir,
    source: opts?.source,
    knownRepos: opts?.knownRepos
  })

  if (req.featureBranch === true) {
    const desiredBranch =
      req.branch && isValidGitBranchOrRef(req.branch.trim())
        ? req.branch.trim()
        : `oa/changes-${Date.now().toString(36)}`
    emitStatus(`Creating feature branch ${desiredBranch}…`)
    const brRes = await runGitStreaming(realRepoRoot, ["checkout", "-b", desiredBranch], {
      env,
      onLine: forwardLine
    })
    if (!brRes.ok) {
      return {
        ok: false,
        action: req.action,
        branch: currentStatus.branch,
        outputLines,
        status: currentStatus,
        error: brRes.stderr.trim() || `Failed to create feature branch ${desiredBranch}`,
        code: "git_error"
      }
    }
    createdBranch = true
    currentStatus = await getWorkspaceGitStatusAtRoot(realRoot, {
      repoDir: req.repoDir,
      source: opts?.source,
      knownRepos: opts?.knownRepos
    })
  }

  const wantsCommit =
    req.action === "commit" || req.action === "commit_push" || req.action === "commit_push_pr"
  const wantsPush =
    req.action === "push" ||
    req.action === "commit_push" ||
    req.action === "commit_push_pr" ||
    (req.action === "create_pr" && (currentStatus.ahead > 0 || !currentStatus.upstream))

  let commitSha: string | undefined = undefined
  let commitMessage: string | undefined = undefined
  let pushed = false

  if (wantsCommit) {
    if (req.filePaths && req.filePaths.length > 0) {
      const safeFiles: Array<string> = []
      for (const rawFile of req.filePaths) {
        const v = validateWorkspaceRelativePath(rawFile, { allowEmpty: false })
        if (!v.ok) throw new SandboxWorkspaceError(v.error, v.status, v.code)
        safeFiles.push(v.path)
      }
      emitStatus(`Staging ${safeFiles.length} file(s)…`)
      const addRes = await runGitStreaming(realRepoRoot, ["add", "--", ...safeFiles], {
        env,
        onLine: forwardLine
      })
      if (!addRes.ok) {
        return {
          ok: false,
          action: req.action,
          branch: currentStatus.branch,
          createdBranch,
          outputLines,
          status: currentStatus,
          error: addRes.stderr.trim() || "git add failed",
          code: "git_error"
        }
      }
    } else {
      emitStatus("Staging workspace changes…")
      const addRes = await runGitStreaming(realRepoRoot, ["add", "-A"], {
        env,
        onLine: forwardLine
      })
      if (!addRes.ok) {
        return {
          ok: false,
          action: req.action,
          branch: currentStatus.branch,
          createdBranch,
          outputLines,
          status: currentStatus,
          error: addRes.stderr.trim() || "git add failed",
          code: "git_error"
        }
      }
    }

    let message = (req.commitMessage ?? "").trim()
    if (!message) {
      const diff = await getWorkspaceDiffAtRoot(realRepoRoot, { source: "uncommitted" })
      message = generateDeterministicCommitMessage(diff.files, currentStatus.branch)
    }
    commitMessage = message

    emitStatus("Running git commit (hooks active)…", "pre-commit")
    const commitEnv = buildNonInteractiveGitEnv({
      ...(env.GIT_AUTHOR_NAME ? {} : { GIT_AUTHOR_NAME: "OpenAgents User" }),
      ...(env.GIT_AUTHOR_EMAIL ? {} : { GIT_AUTHOR_EMAIL: "user@openagents.com" }),
      ...(env.GIT_COMMITTER_NAME ? {} : { GIT_COMMITTER_NAME: "OpenAgents User" }),
      ...(env.GIT_COMMITTER_EMAIL ? {} : { GIT_COMMITTER_EMAIL: "user@openagents.com" }),
      ...env
    })
    const commitRes = await runGitStreaming(realRepoRoot, ["commit", "-m", message], {
      env: commitEnv,
      defaultHookName: "pre-commit",
      onLine: forwardLine
    })
    if (!commitRes.ok) {
      const statusAfter = await getWorkspaceGitStatusAtRoot(realRoot, {
        repoDir: req.repoDir,
        source: opts?.source,
        knownRepos: opts?.knownRepos
      })
      return {
        ok: false,
        action: req.action,
        branch: statusAfter.branch,
        createdBranch,
        commitMessage,
        outputLines,
        status: statusAfter,
        error: commitRes.stderr.trim() || commitRes.stdout.trim() || "git commit failed",
        code: "git_error"
      }
    }
    const shaRes = await runGit(realRepoRoot, ["rev-parse", "HEAD"])
    commitSha = shaRes.ok ? shaRes.stdout.trim() : undefined
    emitStatus(`Committed ${commitSha ? commitSha.slice(0, 7) : "changes"}.`)
  }

  if (wantsPush) {
    const prePushStatus = await getWorkspaceGitStatusAtRoot(realRoot, {
      repoDir: req.repoDir,
      source: opts?.source,
      knownRepos: opts?.knownRepos
    })
    const activeBranch = prePushStatus.branch
    if (!activeBranch || activeBranch === "HEAD") {
      return {
        ok: false,
        action: req.action,
        branch: activeBranch,
        createdBranch,
        ...(commitSha !== undefined ? { commitSha } : {}),
        ...(commitMessage !== undefined ? { commitMessage } : {}),
        outputLines,
        status: prePushStatus,
        error: "Cannot push from detached HEAD",
        code: "git_error"
      }
    }
    const pushArgs = prePushStatus.upstream
      ? ["push"]
      : ["push", "--set-upstream", "origin", activeBranch]
    emitStatus(`Pushing ${activeBranch} to origin…`, "pre-push")
    const pushRes = await runGitStreaming(realRepoRoot, pushArgs, {
      env,
      defaultHookName: "pre-push",
      onLine: forwardLine
    })
    if (!pushRes.ok) {
      const statusAfter = await getWorkspaceGitStatusAtRoot(realRoot, {
        repoDir: req.repoDir,
        source: opts?.source,
        knownRepos: opts?.knownRepos
      })
      return {
        ok: false,
        action: req.action,
        branch: statusAfter.branch,
        createdBranch,
        ...(commitSha !== undefined ? { commitSha } : {}),
        ...(commitMessage !== undefined ? { commitMessage } : {}),
        pushed: false,
        outputLines,
        status: statusAfter,
        error: pushRes.stderr.trim() || pushRes.stdout.trim() || "git push failed",
        code: "git_error"
      }
    }
    pushed = true
    emitStatus(`Pushed ${activeBranch} successfully.`)
  }

  const finalStatus = await getWorkspaceGitStatusAtRoot(realRoot, {
    repoDir: req.repoDir,
    source: opts?.source,
    knownRepos: opts?.knownRepos
  })

  return {
    ok: true,
    action: req.action,
    branch: finalStatus.branch,
    createdBranch,
    ...(commitSha !== undefined ? { commitSha } : {}),
    ...(commitMessage !== undefined ? { commitMessage } : {}),
    pushed,
    ...(finalStatus.upstream !== undefined ? { upstream: finalStatus.upstream } : {}),
    outputLines,
    status: finalStatus
  }
}

export interface LiveSessionWorkspaceHint {
  readonly cwd: string
  readonly knownRepos?: ReadonlyArray<string> | undefined
}

/**
 * Passively resolves an existing hydrated session directory under `workspaceRoot`.
 * NEVER spawns `oa-worker` and NEVER calls `mkdirSync`.
 * Returns `null` when the session directory does not exist yet (`ENOENT`).
 */
export const resolveExistingSessionWorkspaceDir = async (opts: {
  readonly workspaceRoot: string
  readonly sessionId: string
  readonly liveCwd?: string | undefined
}): Promise<string | null> => {
  if (!isValidWorkspaceSessionId(opts.sessionId)) {
    throw new SandboxWorkspaceError("Invalid sessionId", 400, "invalid_path")
  }

  let realWorkspaceRoot: string
  try {
    realWorkspaceRoot = await fs.realpath(opts.workspaceRoot)
  } catch {
    return null
  }

  const candidate =
    opts.liveCwd && opts.liveCwd.trim().length > 0
      ? path.resolve(opts.liveCwd.trim())
      : path.join(realWorkspaceRoot, opts.sessionId)

  // Lexical pre-check: session dir MUST be strictly inside workspaceRoot (never equal)
  if (!isInsideRealRoot(realWorkspaceRoot, candidate, { allowEqual: false })) {
    throw new SandboxWorkspaceError("Session workspace escapes root", 403, "path_forbidden")
  }

  let realSessionDir: string
  try {
    realSessionDir = await fs.realpath(candidate)
  } catch (err) {
    const code = errnoCodeOf(err)
    if (code === "ENOENT") return null
    if (code === "ELOOP") {
      throw new SandboxWorkspaceError("Session workspace symlink loop", 403, "symlink_escape")
    }
    return null
  }

  if (!isInsideRealRoot(realWorkspaceRoot, realSessionDir, { allowEqual: false })) {
    throw new SandboxWorkspaceError("Session workspace escapes root", 403, "symlink_escape")
  }

  const st = await fs.stat(realSessionDir).catch(logNull("resolveSessionDir.stat"))
  if (!st || !st.isDirectory()) {
    throw new SandboxWorkspaceError("Session workspace is not a directory", 400, "not_a_directory")
  }

  return realSessionDir
}

const sendWorkspaceJson = (res: http.ServerResponse, status: number, payload: unknown) => {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": String(Buffer.byteLength(body))
  })
  res.end(body)
}

const RAW_DOT_SEGMENT_RE = /(?:^|\/)\.\.?(?:\/|$)/
const RAW_ENCODED_DOT_SEGMENT_RE = /(?:^|\/)(?:%2e|\.)(?:%2e|\.)?(?:\/|$)/i

/**
 * Inspects the raw un-normalized HTTP request pathname BEFORE `new URL(...)`
 * so dot-segments like `/sessions/attacker/../sess-1/workspace/file` or
 * encoded `%2e%2e` segments cannot be silently normalized into a valid session route.
 */
export const hasRawSessionPathDotSegment = (rawUrl: string): boolean => {
  const rawPathname = (rawUrl || "/").split(/[?#]/, 1)[0] ?? "/"
  const hasBackslash = rawPathname.includes("\\")
  const slashNormalized = rawPathname.replace(/[\t\r\n]/g, "").replace(/\\/g, "/")
  if (slashNormalized.startsWith("/sessions/")) {
    return (
      hasBackslash ||
      RAW_DOT_SEGMENT_RE.test(slashNormalized) ||
      RAW_ENCODED_DOT_SEGMENT_RE.test(slashNormalized) ||
      /%2e%2e/i.test(slashNormalized)
    )
  }
  if (
    hasBackslash ||
    RAW_DOT_SEGMENT_RE.test(slashNormalized) ||
    RAW_ENCODED_DOT_SEGMENT_RE.test(slashNormalized)
  ) {
    if (hasBackslash && slashNormalized.toLowerCase().includes("/sessions/")) {
      return true
    }
    try {
      const normalizedPathname = new URL(rawUrl, "http://localhost").pathname
      if (normalizedPathname.startsWith("/sessions/")) {
        return true
      }
    } catch {
      return true
    }
  }
  return false
}

export const rejectRawSessionPathIfInvalid = (
  req: http.IncomingMessage,
  res: http.ServerResponse
): boolean => {
  const rawUrl = req.url ?? "/"
  if (!hasRawSessionPathDotSegment(rawUrl)) return false
  sendWorkspaceJson(res, 400, { error: "Invalid sessionId", code: "invalid_path" })
  return true
}

const readJsonBodyBounded = async (
  req: http.IncomingMessage,
  maxBytes = MAX_REQUEST_BODY_BYTES
): Promise<Record<string, unknown>> => {
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const raw of req) {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), "utf8")
    total += buf.length
    if (total > maxBytes) {
      throw new SandboxWorkspaceError("Request body too large", 413, "file_too_large")
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks, total).toString("utf8").trim()
  if (!text) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new SandboxWorkspaceError("Invalid JSON request body", 400, "invalid_path")
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new SandboxWorkspaceError("Expected JSON object body", 400, "invalid_path")
  }
  return parsed as Record<string, unknown>
}

/**
 * Handles authenticated `/sessions/:id/workspace/*` requests inside
 * `src/sandbox/bridge-server.ts` (and testable standalone without starting the HTTP server).
 * Returns `true` if the pathname matched a workspace route, `false` otherwise.
 */
export const handleSandboxWorkspaceRequest = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts: {
    readonly workspaceRoot: string
    readonly getLiveSession?: ((sessionId: string) => LiveSessionWorkspaceHint | undefined) | undefined
    readonly getGitEnv?: ((sessionId: string) => NodeJS.ProcessEnv | undefined) | undefined
    readonly worktreeRoot?: string | undefined
    readonly getWorktreeRoot?: ((sessionId: string) => string | undefined) | undefined
    readonly getSessionIsolation?: ((sessionId: string) => SessionIsolationContext | undefined | Promise<SessionIsolationContext | undefined>) | undefined
    readonly assertSessionAccount?: ((req: http.IncomingMessage, sessionId: string) => { readonly ok: boolean; readonly error?: string } | Promise<{ readonly ok: boolean; readonly error?: string }>) | undefined
  }
): Promise<boolean> => {
  if (rejectRawSessionPathIfInvalid(req, res)) {
    return true
  }
  const rawUrl = req.url ?? "/"
  let parsed: URL
  try {
    parsed = new URL(rawUrl, "http://localhost")
  } catch {
    sendWorkspaceJson(res, 400, { error: "Invalid request URL", code: "invalid_path" })
    return true
  }
  const match = SANDBOX_WORKSPACE_ROUTE_RE.exec(parsed.pathname)
  if (!match) return false

  let rawSessionId = match[1]!
  try {
    rawSessionId = decodeURIComponent(rawSessionId)
  } catch {
    sendWorkspaceJson(res, 400, { error: "Invalid sessionId", code: "invalid_path" })
    return true
  }

  const route = match[2] as
    | "tree"
    | "file"
    | "diff"
    | "git/status"
    | "git/action"
    | "git/generate-text"
    | "checkpoints"
    | "checkpoints/capture"
    | "checkpoints/restore"
  const method = (req.method ?? "GET").toUpperCase()

  const methodAllowed =
    (route === "tree" && method === "GET") ||
    (route === "file" && (method === "GET" || method === "PUT")) ||
    (route === "diff" && method === "GET") ||
    (route === "git/status" && method === "GET") ||
    (route === "git/action" && method === "POST") ||
    (route === "git/generate-text" && method === "POST") ||
    (route === "checkpoints" && method === "GET") ||
    (route === "checkpoints/capture" && method === "POST") ||
    (route === "checkpoints/restore" && method === "POST")

  if (!methodAllowed) {
    sendWorkspaceJson(res, 405, { error: "Method not allowed", code: "invalid_path" })
    return true
  }

  try {
    if (!isValidWorkspaceSessionId(rawSessionId)) {
      throw new SandboxWorkspaceError("Invalid sessionId", 400, "invalid_path")
    }
    if (opts.assertSessionAccount) {
      const check = await opts.assertSessionAccount(req, rawSessionId)
      if (!check.ok) {
        sendWorkspaceJson(res, 403, {
          error: check.error ?? "Session belongs to a different account",
          code: "forbidden"
        })
        return true
      }
    }

    // Validate path/dir lexically BEFORE checking session hydration so traversal always gets 400/403
    let validatedDir = ""
    let validatedFilePath = ""
    let bodyObj: Record<string, unknown> = {}
    if (method === "PUT" || method === "POST") {
      bodyObj = await readJsonBodyBounded(req)
    }

    if (route === "tree") {
      const dirParam = parsed.searchParams.get("dir") ?? ""
      const v = validateWorkspaceRelativePath(dirParam, { allowEmpty: true })
      if (!v.ok) throw new SandboxWorkspaceError(v.error, v.status, v.code)
      validatedDir = v.path
    } else if (route === "file") {
      const pathParam =
        method === "PUT"
          ? (typeof bodyObj["path"] === "string" ? bodyObj["path"] : parsed.searchParams.get("path") ?? "")
          : (parsed.searchParams.get("path") ?? "")
      const v = validateWorkspaceRelativePath(pathParam, { allowEmpty: false })
      if (!v.ok) throw new SandboxWorkspaceError(v.error, v.status, v.code)
      validatedFilePath = v.path
    }

    const live = opts.getLiveSession?.(rawSessionId)
    const sessionDir = await resolveExistingSessionWorkspaceDir({
      workspaceRoot: opts.workspaceRoot,
      sessionId: rawSessionId,
      liveCwd: live?.cwd
    })

    if (sessionDir === null) {
      if (route === "tree") {
        sendWorkspaceJson(res, 200, {
          cwd: "",
          dir: validatedDir,
          entries: [],
          repos: [],
          source: "cloud_sandbox",
          unavailableReason: "sandbox_not_hydrated"
        } satisfies WorkspaceTreeResponseCore)
        return true
      }
      if (route === "diff") {
        sendWorkspaceJson(res, 200, {
          cwd: "",
          isGitRepo: false,
          branch: "",
          clean: true,
          files: [],
          rawDiff: "",
          repos: [],
          source: "cloud_sandbox",
          unavailableReason: "sandbox_not_hydrated"
        } satisfies WorkspaceDiffResponseCore)
        return true
      }
      if (route === "checkpoints") {
        sendWorkspaceJson(res, 200, { checkpoints: [] })
        return true
      }
      sendWorkspaceJson(res, 404, {
        error: "Session workspace is not hydrated yet",
        code: "workspace_not_ready"
      })
      return true
    }

    // Allocate/resolve per-session OS UID/GID ONLY after verifying the session workspace exists,
    // keeping passive checks on unhydrated sessions lightweight while ensuring every git/write op
    // drops privileges to the session's UID/GID.
    const iso = await opts.getSessionIsolation?.(rawSessionId)
    const effectiveWorktreeRoot =
      opts.getWorktreeRoot?.(rawSessionId) ??
      (iso ? path.join(iso.homeDir, ".worktrees") : opts.worktreeRoot)

    return await runWithWorkspaceExecContext(iso, async () => {

    if (route === "tree") {
      const data = await listWorkspaceTreeAtRoot(sessionDir, validatedDir, {
        source: "cloud_sandbox",
        knownRepos: live?.knownRepos
      })
      sendWorkspaceJson(res, 200, data)
      return true
    }

    if (route === "file" && method === "GET") {
      const data = await readWorkspaceFileAtRoot(sessionDir, validatedFilePath, {
        source: "cloud_sandbox"
      })
      sendWorkspaceJson(res, 200, data)
      return true
    }

    if (route === "file" && method === "PUT") {
      const content = bodyObj["content"]
      if (typeof content !== "string") {
        throw new SandboxWorkspaceError("File content must be a string", 400, "invalid_path")
      }
      const data = await writeWorkspaceFileAtRoot(sessionDir, validatedFilePath, content, {
        source: "cloud_sandbox"
      })
      sendWorkspaceJson(res, 200, data)
      return true
    }

    if (route === "diff") {
      const rawDiffSource = parsed.searchParams.get("source") ?? ""
      const diffSource: WorkspaceDiffSource = isWorkspaceDiffSource(rawDiffSource)
        ? rawDiffSource
        : "uncommitted"
      const baseRef = parsed.searchParams.get("baseRef") ?? undefined
      const commitSha = parsed.searchParams.get("commitSha") ?? undefined
      const fromRef = parsed.searchParams.get("fromRef") ?? undefined
      const toRef = parsed.searchParams.get("toRef") ?? undefined
      const turnId = parsed.searchParams.get("turnId") ?? undefined
      const repoDir = parsed.searchParams.get("repoDir") ?? undefined
      const ignoreWhitespace = parsed.searchParams.get("ignoreWhitespace") === "true" ||
        parsed.searchParams.get("ignoreWhitespace") === "1"
      const data = await getWorkspaceDiffAtRoot(sessionDir, {
        workspaceSource: "cloud_sandbox",
        source: diffSource,
        threadId: rawSessionId,
        knownRepos: live?.knownRepos,
        ...(baseRef ? { baseRef } : {}),
        ...(commitSha ? { commitSha } : {}),
        ...(fromRef ? { fromRef } : {}),
        ...(toRef ? { toRef } : {}),
        ...(turnId ? { turnId } : {}),
        ...(repoDir ? { repoDir } : {}),
        ...(ignoreWhitespace ? { ignoreWhitespace: true } : {})
      })
      sendWorkspaceJson(res, 200, data)
      return true
    }

    if (route === "git/status") {
      const repoDir = parsed.searchParams.get("repoDir") ?? undefined
      const data = await getWorkspaceGitStatusAtRoot(sessionDir, {
        ...(repoDir ? { repoDir } : {}),
        source: "cloud_sandbox",
        knownRepos: live?.knownRepos
      })
      sendWorkspaceJson(res, 200, data)
      return true
    }

    if (route === "git/generate-text") {
      const repoDir = typeof bodyObj["repoDir"] === "string" ? bodyObj["repoDir"] : undefined
      const baseRef = typeof bodyObj["baseRef"] === "string" ? bodyObj["baseRef"] : undefined
      const data = await generateGitTextAtRoot(sessionDir, {
        ...(repoDir ? { repoDir } : {}),
        ...(baseRef ? { baseRef } : {}),
        knownRepos: live?.knownRepos
      })
      sendWorkspaceJson(res, 200, data)
      return true
    }

    if (route === "git/action") {
      const actionReq = bodyObj as unknown as WorkspaceGitActionRequestCore
      const wantsSse = String(req.headers["accept"] ?? "").includes("text/event-stream")
      if (wantsSse) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          connection: "keep-alive"
        })
        const writeSse = (event: string, payload: unknown) => {
          if (!res.writableEnded) {
            res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
          }
        }
        try {
          const result = await runWorkspaceGitActionAtRoot(sessionDir, actionReq, {
            threadId: rawSessionId,
            gitEnv: opts.getGitEnv?.(rawSessionId),
            worktreeRoot: effectiveWorktreeRoot,
            source: "cloud_sandbox",
            knownRepos: live?.knownRepos,
            onOutputLine: (line) => writeSse("line", line)
          })
          writeSse("result", result)
        } catch (err) {
          const errPayload =
            err instanceof SandboxWorkspaceError
              ? { ok: false, action: actionReq.action, error: err.message, code: err.code, outputLines: [] }
              : {
                  ok: false,
                  action: actionReq.action,
                  error: err instanceof Error ? err.message : String(err),
                  code: "git_error",
                  outputLines: []
                }
          writeSse("result", errPayload)
        } finally {
          if (!res.writableEnded) res.end()
        }
        return true
      }

      const result = await runWorkspaceGitActionAtRoot(sessionDir, actionReq, {
        threadId: rawSessionId,
        gitEnv: opts.getGitEnv?.(rawSessionId),
        worktreeRoot: effectiveWorktreeRoot,
        source: "cloud_sandbox",
        knownRepos: live?.knownRepos
      })
      sendWorkspaceJson(res, result.ok ? 200 : 400, result)
      return true
    }

    if (route === "checkpoints") {
      const checkpoints = await listGitCheckpointsAtRoot(sessionDir, {
        threadId: rawSessionId,
        knownRepos: live?.knownRepos
      })
      sendWorkspaceJson(res, 200, { checkpoints })
      return true
    }

    if (route === "checkpoints/capture") {
      const turnId = typeof bodyObj["turnId"] === "string" ? bodyObj["turnId"].trim() : ""
      const isBaseline = bodyObj["isBaseline"] === true
      const result = await captureGitCheckpointAtRoot(sessionDir, {
        threadId: rawSessionId,
        turnId: isBaseline ? CHECKPOINT_BASELINE_TURN : turnId,
        isBaseline,
        source: "cloud_sandbox",
        knownRepos: live?.knownRepos
      })
      sendWorkspaceJson(res, 200, result)
      return true
    }

    // checkpoints/restore
    const turnId = typeof bodyObj["turnId"] === "string" ? bodyObj["turnId"].trim() : ""
    const ref = typeof bodyObj["ref"] === "string" ? bodyObj["ref"].trim() : ""
    const pruneRefs = Array.isArray(bodyObj["pruneRefs"])
      ? bodyObj["pruneRefs"].filter((r): r is string => typeof r === "string")
      : undefined
    const requireIsolatedWorktree = bodyObj["requireIsolatedWorktree"] === true
    const result = await restoreGitCheckpointAtRoot(sessionDir, {
      threadId: rawSessionId,
      turnId,
      ref,
      pruneRefs,
      requireIsolatedWorktree,
      source: "cloud_sandbox",
      knownRepos: live?.knownRepos
    })
    sendWorkspaceJson(res, 200, result)
    return true
    })
  } catch (err) {
    if (err instanceof SandboxWorkspaceError) {
      sendWorkspaceJson(res, err.status, { error: err.message, code: err.code })
      return true
    }
    sendWorkspaceJson(res, 500, {
      error: err instanceof Error ? err.message : String(err),
      code: "upstream_error"
    })
    return true
  }
}
