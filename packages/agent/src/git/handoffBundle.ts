/**
 * Portable dirty-workspace Git bundle handoff (`HandoffGitBundle`, `#15043`).
 *
 * Packages a repository's `HEAD` commit graph (`git bundle`) alongside:
 *   1. Staged index changes (`git diff --cached --binary --full-index`)
 *   2. Unstaged tracked working-tree changes (`git diff --binary --full-index`)
 *   3. Untracked non-ignored files and safe internal symlinks (`git ls-files --others --exclude-standard`)
 *
 * Enforces:
 *   - Deterministic `PSHB` v1 binary archive framing + `zlib` compression (`0` extra runtime deps)
 *   - Fail-closed `<= 50 MiB` uncompressed & compressed size cap (including zip-bomb guard on apply)
 *   - Fail-closed `scanAtifForSecrets` credential tripwire across packaged workspace state
 *   - Strict path-traversal & `realpathSync` confinement when materializing into `targetDir`
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

export const DEFAULT_MAX_HANDOFF_BUNDLE_BYTES = 50 * 1024 * 1024
export const HANDOFF_BUNDLE_FORMAT_VERSION = 1 as const

const HANDOFF_MAGIC = Buffer.from("PSHB", "ascii")
const GIT_EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
const HERMETIC_GIT_CONFIG_ARGS: ReadonlyArray<string> = [
  "-c",
  "core.autocrlf=false",
  "-c",
  "core.quotepath=false",
  "-c",
  "diff.noprefix=false",
  "-c",
  "diff.mnemonicPrefix=false",
  "-c",
  "color.ui=false"
]

export const HandoffBundleErrorReasonSchema = Schema.Literals([
  "not_git_repo",
  "bundle_too_large",
  "secret_detected",
  "corrupt_bundle",
  "path_traversal",
  "non_empty_target",
  "git_failed"
])
export type HandoffBundleErrorReason = typeof HandoffBundleErrorReasonSchema.Type

export class HandoffBundleError extends Schema.TaggedError<HandoffBundleError>()(
  "HandoffBundleError",
  {
    reason: HandoffBundleErrorReasonSchema,
    message: Schema.String,
    secretRule: Schema.optional(Schema.String),
    secretFile: Schema.optional(Schema.String),
    secretLine: Schema.optional(Schema.Int),
    byteLength: Schema.optional(Schema.Int),
    maxBytes: Schema.optional(Schema.Int)
  }
) {}

export type HandoffUntrackedEntryManifest =
  | {
      readonly kind: "file"
      readonly path: string
      readonly byteLength: number
      readonly executable: boolean
      readonly sha256: string
    }
  | {
      readonly kind: "symlink"
      readonly path: string
      readonly linkTarget: string
    }

export interface HandoffArchiveManifest {
  readonly formatVersion: typeof HANDOFF_BUNDLE_FORMAT_VERSION
  readonly headCommit: string | null
  readonly symbolicRef: string | null
  readonly branch: string | null
  readonly gitBundleLength: number
  readonly stagedPatchLength: number
  readonly unstagedPatchLength: number
  readonly untrackedEntries: ReadonlyArray<HandoffUntrackedEntryManifest>
}

export interface HandoffGitBundle {
  readonly formatVersion: typeof HANDOFF_BUNDLE_FORMAT_VERSION
  readonly headCommit: string | null
  readonly symbolicRef: string | null
  readonly branch: string | null
  readonly archiveBytes: Uint8Array
  readonly sha256: string
  readonly uncompressedBytes: number
  readonly compressedBytes: number
  readonly stagedFilePaths: ReadonlyArray<string>
  readonly unstagedFilePaths: ReadonlyArray<string>
  readonly untrackedFilePaths: ReadonlyArray<string>
}

export interface CreateWorkspaceHandoffBundleOptions {
  readonly maxBytes?: number | undefined
  readonly scanCommittedFiles?: boolean | undefined
  readonly gitTimeoutMs?: number | undefined
}

export interface ApplyWorkspaceHandoffBundleOptions {
  readonly maxBytes?: number | undefined
  readonly allowNonEmptyTarget?: boolean | undefined
  readonly gitTimeoutMs?: number | undefined
}

export interface ApplyWorkspaceHandoffBundleResult {
  readonly targetDir: string
  readonly headCommit: string | null
  readonly branch: string | null
  readonly appliedStagedPatch: boolean
  readonly appliedUnstagedPatch: boolean
  readonly restoredUntrackedFiles: ReadonlyArray<string>
}

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex")
}

function compareUtf8Lexicographic(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"))
}

function runGitBuffer(
  cwd: string,
  args: ReadonlyArray<string>,
  options?: {
    readonly allowNonZero?: boolean | undefined
    readonly timeoutMs?: number | undefined
  }
): { readonly status: number; readonly stdout: Buffer; readonly stderr: string } {
  try {
    const stdout = execFileSync("git", [...HERMETIC_GIT_CONFIG_ARGS, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 128 * 1024 * 1024,
      timeout: options?.timeoutMs ?? 30_000
    })
    return {
      status: 0,
      stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout),
      stderr: ""
    }
  } catch (err) {
    const execErr = err as {
      readonly status?: number | null
      readonly stdout?: Buffer | string
      readonly stderr?: Buffer | string
      readonly message?: string
    }
    const status = typeof execErr.status === "number" ? execErr.status : 1
    const stdoutBuf = Buffer.isBuffer(execErr.stdout)
      ? execErr.stdout
      : typeof execErr.stdout === "string"
        ? Buffer.from(execErr.stdout, "utf8")
        : Buffer.alloc(0)
    const stderrStr = Buffer.isBuffer(execErr.stderr)
      ? execErr.stderr.toString("utf8")
      : typeof execErr.stderr === "string"
        ? execErr.stderr
        : (execErr.message ?? String(err))
    if (options?.allowNonZero) {
      return { status, stdout: stdoutBuf, stderr: stderrStr }
    }
    throw new HandoffBundleError({
      reason: "git_failed",
      message: `git ${args[0] ?? ""} failed (exit ${status}): ${stderrStr.trim() || "unknown git error"}`
    })
  }
}

function splitNullDelimitedPaths(buf: Buffer): Array<string> {
  const out: Array<string> = []
  let start = 0
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0) {
      if (i > start) {
        out.push(buf.subarray(start, i).toString("utf8"))
      }
      start = i + 1
    }
  }
  if (start < buf.length) {
    out.push(buf.subarray(start).toString("utf8"))
  }
  return out
}

function validateSafeRelativeRepoPath(relPath: string): string {
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new HandoffBundleError({
      reason: "path_traversal",
      message: "Archive entry path must be a non-empty relative path."
    })
  }
  if (relPath.includes("\0") || relPath.startsWith("/") || relPath.startsWith("\\")) {
    throw new HandoffBundleError({
      reason: "path_traversal",
      message: `Invalid archive entry path '${relPath}'.`
    })
  }
  const normalized = relPath.replaceAll("\\", "/")
  const segments = normalized.split("/")
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === ".." || seg === ".git") {
      throw new HandoffBundleError({
        reason: "path_traversal",
        message: `Unsafe path segment '${seg}' in archive entry '${relPath}'.`
      })
    }
  }
  return normalized
}

function assertBufferWithinSizeCap(byteLength: number, maxBytes: number, context: string): void {
  if (byteLength > maxBytes) {
    throw new HandoffBundleError({
      reason: "bundle_too_large",
      byteLength,
      maxBytes,
      message: `Workspace handoff bundle exceeds ${maxBytes} byte limit (${context}: ${byteLength} bytes).`
    })
  }
}

function assertCleanSecrets(rawText: string, sourceLabel: string): void {
  if (rawText.length === 0) return
  const verdict = scanAtifForSecrets(rawText)
  if (!verdict.ok) {
    throw new HandoffBundleError({
      reason: "secret_detected",
      secretRule: verdict.rule,
      secretFile: sourceLabel,
      secretLine: verdict.line,
      message: `Refusing to create workspace handoff bundle: unredacted credential (${verdict.rule}) detected in '${sourceLabel}' on line ${verdict.line}.`
    })
  }
}

function resolveRepoRoot(cwd: string, timeoutMs?: number): string {
  if (!fs.existsSync(cwd)) {
    throw new HandoffBundleError({
      reason: "not_git_repo",
      message: `Workspace directory '${cwd}' does not exist.`
    })
  }
  const probe = runGitBuffer(cwd, ["rev-parse", "--show-toplevel"], {
    allowNonZero: true,
    timeoutMs
  })
  if (probe.status !== 0) {
    throw new HandoffBundleError({
      reason: "not_git_repo",
      message: `Directory '${cwd}' is not inside a Git working tree.`
    })
  }
  const rawRoot = probe.stdout.toString("utf8").trim()
  if (rawRoot.length === 0) {
    throw new HandoffBundleError({
      reason: "not_git_repo",
      message: `Unable to resolve Git working tree root for '${cwd}'.`
    })
  }
  return fs.realpathSync(rawRoot)
}

function ensureRealParentConfined(targetRootReal: string, absDest: string): void {
  const parentDir = path.dirname(absDest)
  fs.mkdirSync(parentDir, { recursive: true })
  const parentReal = fs.realpathSync(parentDir)
  const rel = path.relative(targetRootReal, parentReal)
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new HandoffBundleError({
      reason: "path_traversal",
      message: `Archive entry destination '${absDest}' escapes target directory '${targetRootReal}'.`
    })
  }
}

/**
 * Packages `HEAD` commit base (`git bundle`), staged index diff, unstaged tracked diff,
 * and untracked non-ignored files from `cwd` into a deterministic, secret-scanned `HandoffGitBundle`.
 */
export function createWorkspaceHandoffBundle(
  cwd: string,
  options?: CreateWorkspaceHandoffBundleOptions
): HandoffGitBundle {
  const maxBytes =
    options?.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : DEFAULT_MAX_HANDOFF_BUNDLE_BYTES
  const scanCommittedFiles = options?.scanCommittedFiles !== false
  const timeoutMs = options?.gitTimeoutMs

  const repoRoot = resolveRepoRoot(cwd, timeoutMs)

  const headRes = runGitBuffer(repoRoot, ["rev-parse", "--verify", "HEAD"], {
    allowNonZero: true,
    timeoutMs
  })
  const headCommit =
    headRes.status === 0 ? headRes.stdout.toString("utf8").trim() || null : null

  const symRefRes = runGitBuffer(repoRoot, ["symbolic-ref", "--quiet", "HEAD"], {
    allowNonZero: true,
    timeoutMs
  })
  const symbolicRef =
    symRefRes.status === 0 ? symRefRes.stdout.toString("utf8").trim() || null : null
  const branch =
    symbolicRef && symbolicRef.startsWith("refs/heads/")
      ? symbolicRef.slice("refs/heads/".length)
      : null

  let runningUncompressedBytes = 0
  let gitBundleBytes: Buffer = Buffer.alloc(0)

  if (headCommit !== null) {
    if (scanCommittedFiles) {
      const committedPaths = splitNullDelimitedPaths(
        runGitBuffer(repoRoot, ["ls-tree", "-r", "--name-only", "-z", "HEAD"], { timeoutMs }).stdout
      ).sort(compareUtf8Lexicographic)
      for (const relPath of committedPaths) {
        const blob = runGitBuffer(repoRoot, ["cat-file", "blob", `HEAD:${relPath}`], {
          allowNonZero: true,
          timeoutMs
        })
        if (blob.status === 0 && blob.stdout.byteLength > 0) {
          assertCleanSecrets(blob.stdout.toString("utf8"), `HEAD:${relPath}`)
        }
      }
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-handoff-create-"))
    try {
      const bundlePath = path.join(tmpDir, "head.bundle")
      const bundleRefs =
        symbolicRef && symbolicRef.startsWith("refs/heads/")
          ? ["HEAD", symbolicRef]
          : ["HEAD"]
      runGitBuffer(
        repoRoot,
        ["-c", "pack.threads=1", "bundle", "create", bundlePath, ...bundleRefs],
        { timeoutMs }
      )
      const stat = fs.statSync(bundlePath)
      runningUncompressedBytes += stat.size
      assertBufferWithinSizeCap(runningUncompressedBytes, maxBytes, "git bundle")
      gitBundleBytes = fs.readFileSync(bundlePath)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  const diffBaseRef = headCommit ?? GIT_EMPTY_TREE_SHA
  const stagedPatch = runGitBuffer(
    repoRoot,
    [
      "diff",
      "--cached",
      "--binary",
      "--full-index",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      diffBaseRef
    ],
    { timeoutMs }
  ).stdout
  runningUncompressedBytes += stagedPatch.byteLength
  assertBufferWithinSizeCap(runningUncompressedBytes, maxBytes, "staged diff")
  assertCleanSecrets(stagedPatch.toString("utf8"), "staged-diff")

  const stagedFilePaths = splitNullDelimitedPaths(
    runGitBuffer(
      repoRoot,
      ["diff", "--cached", "--name-only", "--no-renames", "-z", diffBaseRef],
      { timeoutMs }
    ).stdout
  ).sort(compareUtf8Lexicographic)

  for (const relPath of stagedFilePaths) {
    validateSafeRelativeRepoPath(relPath)
    const indexBlob = runGitBuffer(repoRoot, ["cat-file", "blob", `:${relPath}`], {
      allowNonZero: true,
      timeoutMs
    })
    if (indexBlob.status === 0 && indexBlob.stdout.byteLength > 0) {
      assertCleanSecrets(indexBlob.stdout.toString("utf8"), `staged:${relPath}`)
    }
  }

  const unstagedPatch = runGitBuffer(
    repoRoot,
    [
      "diff",
      "--binary",
      "--full-index",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv"
    ],
    { timeoutMs }
  ).stdout
  runningUncompressedBytes += unstagedPatch.byteLength
  assertBufferWithinSizeCap(runningUncompressedBytes, maxBytes, "unstaged diff")
  assertCleanSecrets(unstagedPatch.toString("utf8"), "unstaged-diff")

  const unstagedFilePaths = splitNullDelimitedPaths(
    runGitBuffer(repoRoot, ["diff", "--name-only", "--no-renames", "-z"], { timeoutMs }).stdout
  ).sort(compareUtf8Lexicographic)

  for (const relPath of unstagedFilePaths) {
    validateSafeRelativeRepoPath(relPath)
    const absPath = path.join(repoRoot, relPath)
    try {
      const st = fs.lstatSync(absPath)
      if (st.isFile() && st.size > 0 && st.size <= maxBytes) {
        const buf = fs.readFileSync(absPath)
        assertCleanSecrets(buf.toString("utf8"), `worktree:${relPath}`)
      }
    } catch (err) {
      if (err instanceof HandoffBundleError) throw err
    }
  }

  const rawUntrackedPaths = splitNullDelimitedPaths(
    runGitBuffer(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"], { timeoutMs })
      .stdout
  ).sort(compareUtf8Lexicographic)

  const untrackedManifests: Array<HandoffUntrackedEntryManifest> = []
  const untrackedFileBuffers: Array<Buffer> = []
  const untrackedFilePaths: Array<string> = []

  for (const rawRelPath of rawUntrackedPaths) {
    const cleanRel = validateSafeRelativeRepoPath(rawRelPath)
    const absPath = path.join(repoRoot, cleanRel)
    let st: fs.Stats
    try {
      st = fs.lstatSync(absPath)
    } catch {
      continue
    }

    if (st.isSymbolicLink()) {
      const linkTarget = fs.readlinkSync(absPath)
      if (path.isAbsolute(linkTarget)) {
        throw new HandoffBundleError({
          reason: "path_traversal",
          message: `Untracked symlink '${cleanRel}' points to absolute path '${linkTarget}' outside workspace.`
        })
      }
      const resolvedLinkDest = path.resolve(path.dirname(absPath), linkTarget)
      const relToRoot = path.relative(repoRoot, resolvedLinkDest)
      if (relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) {
        throw new HandoffBundleError({
          reason: "path_traversal",
          message: `Untracked symlink '${cleanRel}' -> '${linkTarget}' escapes repository root.`
        })
      }
      assertCleanSecrets(linkTarget, `untracked-symlink:${cleanRel}`)
      untrackedManifests.push({
        kind: "symlink",
        path: cleanRel,
        linkTarget
      })
      untrackedFilePaths.push(cleanRel)
      continue
    }

    if (!st.isFile()) {
      continue
    }

    runningUncompressedBytes += st.size
    assertBufferWithinSizeCap(runningUncompressedBytes, maxBytes, `untracked file '${cleanRel}'`)
    const fileBuf = fs.readFileSync(absPath)
    assertCleanSecrets(fileBuf.toString("utf8"), cleanRel)
    const executable = (st.mode & 0o111) !== 0
    untrackedManifests.push({
      kind: "file",
      path: cleanRel,
      byteLength: fileBuf.byteLength,
      executable,
      sha256: sha256Hex(fileBuf)
    })
    untrackedFileBuffers.push(fileBuf)
    untrackedFilePaths.push(cleanRel)
  }

  const manifest: HandoffArchiveManifest = {
    formatVersion: HANDOFF_BUNDLE_FORMAT_VERSION,
    headCommit,
    symbolicRef,
    branch,
    gitBundleLength: gitBundleBytes.byteLength,
    stagedPatchLength: stagedPatch.byteLength,
    unstagedPatchLength: unstagedPatch.byteLength,
    untrackedEntries: untrackedManifests
  }

  const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8")
  const manifestLenHeader = Buffer.alloc(4)
  manifestLenHeader.writeUInt32BE(manifestBytes.byteLength, 0)

  const innerFrame = Buffer.concat([
    manifestLenHeader,
    manifestBytes,
    gitBundleBytes,
    stagedPatch,
    unstagedPatch,
    ...untrackedFileBuffers
  ])
  assertBufferWithinSizeCap(innerFrame.byteLength, maxBytes, "archive payload")

  const compressedBody = zlib.deflateSync(innerFrame, { level: 9 })
  const outerHeader = Buffer.alloc(9)
  HANDOFF_MAGIC.copy(outerHeader, 0)
  outerHeader.writeUInt8(HANDOFF_BUNDLE_FORMAT_VERSION, 4)
  outerHeader.writeUInt32BE(innerFrame.byteLength, 5)

  const archiveBuffer = Buffer.concat([outerHeader, compressedBody])
  assertBufferWithinSizeCap(archiveBuffer.byteLength, maxBytes, "compressed archive")

  const archiveBytes = new Uint8Array(
    archiveBuffer.buffer,
    archiveBuffer.byteOffset,
    archiveBuffer.byteLength
  )

  return {
    formatVersion: HANDOFF_BUNDLE_FORMAT_VERSION,
    headCommit,
    symbolicRef,
    branch,
    archiveBytes,
    sha256: sha256Hex(archiveBytes),
    uncompressedBytes: innerFrame.byteLength,
    compressedBytes: archiveBytes.byteLength,
    stagedFilePaths,
    unstagedFilePaths,
    untrackedFilePaths
  }
}

interface UnpackedHandoffArchive {
  readonly manifest: HandoffArchiveManifest
  readonly gitBundleBytes: Buffer
  readonly stagedPatch: Buffer
  readonly unstagedPatch: Buffer
  readonly untrackedPayloads: ReadonlyArray<
    | {
        readonly kind: "file"
        readonly path: string
        readonly executable: boolean
        readonly bytes: Buffer
      }
    | {
        readonly kind: "symlink"
        readonly path: string
        readonly linkTarget: string
      }
  >
}

function unpackHandoffArchive(
  rawInput: HandoffGitBundle | Uint8Array,
  maxBytes: number
): UnpackedHandoffArchive {
  const rawBytes = rawInput instanceof Uint8Array ? rawInput : rawInput.archiveBytes
  const archiveBuf = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength)

  if (archiveBuf.byteLength < 9) {
    throw new HandoffBundleError({
      reason: "corrupt_bundle",
      message: "Handoff archive is truncated (< 9 byte header)."
    })
  }
  assertBufferWithinSizeCap(archiveBuf.byteLength, maxBytes, "compressed archive")

  if (!archiveBuf.subarray(0, 4).equals(HANDOFF_MAGIC)) {
    throw new HandoffBundleError({
      reason: "corrupt_bundle",
      message: "Invalid handoff archive magic header (expected 'PSHB')."
    })
  }

  const version = archiveBuf.readUInt8(4)
  if (version !== HANDOFF_BUNDLE_FORMAT_VERSION) {
    throw new HandoffBundleError({
      reason: "corrupt_bundle",
      message: `Unsupported handoff archive format version '${version}'.`
    })
  }

  const declaredUncompressedLen = archiveBuf.readUInt32BE(5)
  assertBufferWithinSizeCap(declaredUncompressedLen, maxBytes, "declared uncompressed payload")

  let innerFrame: Buffer
  try {
    innerFrame = zlib.inflateSync(archiveBuf.subarray(9), {
      maxOutputLength: maxBytes
    })
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "ERR_BUFFER_TOO_LARGE") {
      throw new HandoffBundleError({
        reason: "bundle_too_large",
        maxBytes,
        message: `Inflated handoff archive exceeds ${maxBytes} byte limit.`
      })
    }
    throw new HandoffBundleError({
      reason: "corrupt_bundle",
      message: `Failed to decompress handoff archive: ${err instanceof Error ? err.message : String(err)}`
    })
  }

  if (innerFrame.byteLength !== declaredUncompressedLen || innerFrame.byteLength < 4) {
    throw new HandoffBundleError({
      reason: "corrupt_bundle",
      message: "Handoff archive uncompressed length mismatch."
    })
  }

  const manifestLen = innerFrame.readUInt32BE(0)
  let offset = 4
  if (offset + manifestLen > innerFrame.byteLength) {
    throw new HandoffBundleError({
      reason: "corrupt_bundle",
      message: "Handoff archive manifest exceeds payload bounds."
    })
  }

  let manifest: HandoffArchiveManifest
  try {
    manifest = JSON.parse(
      innerFrame.subarray(offset, offset + manifestLen).toString("utf8")
    ) as HandoffArchiveManifest
  } catch {
    throw new HandoffBundleError({
      reason: "corrupt_bundle",
      message: "Handoff archive manifest is not valid JSON."
    })
  }
  offset += manifestLen

  if (
    typeof manifest !== "object" ||
    manifest === null ||
    manifest.formatVersion !== HANDOFF_BUNDLE_FORMAT_VERSION ||
    typeof manifest.gitBundleLength !== "number" ||
    manifest.gitBundleLength < 0 ||
    typeof manifest.stagedPatchLength !== "number" ||
    manifest.stagedPatchLength < 0 ||
    typeof manifest.unstagedPatchLength !== "number" ||
    manifest.unstagedPatchLength < 0 ||
    !Array.isArray(manifest.untrackedEntries)
  ) {
    throw new HandoffBundleError({
      reason: "corrupt_bundle",
      message: "Handoff archive manifest failed structural validation."
    })
  }

  if (
    manifest.headCommit !== null &&
    (typeof manifest.headCommit !== "string" || !/^[0-9a-f]{40,64}$/i.test(manifest.headCommit))
  ) {
    throw new HandoffBundleError({
      reason: "corrupt_bundle",
      message: "Invalid headCommit SHA in handoff archive manifest."
    })
  }

  if (
    manifest.branch !== null &&
    (typeof manifest.branch !== "string" ||
      manifest.branch.length === 0 ||
      manifest.branch.startsWith("-") ||
      manifest.branch.includes(".."))
  ) {
    throw new HandoffBundleError({
      reason: "corrupt_bundle",
      message: "Invalid branch name in handoff archive manifest."
    })
  }

  const takeSlice = (len: number, label: string): Buffer => {
    if (offset + len > innerFrame.byteLength) {
      throw new HandoffBundleError({
        reason: "corrupt_bundle",
        message: `Handoff archive '${label}' section exceeds payload bounds.`
      })
    }
    const slice = innerFrame.subarray(offset, offset + len)
    offset += len
    return slice
  }

  const gitBundleBytes = takeSlice(manifest.gitBundleLength, "gitBundle")
  const stagedPatch = takeSlice(manifest.stagedPatchLength, "stagedPatch")
  const unstagedPatch = takeSlice(manifest.unstagedPatchLength, "unstagedPatch")

  const untrackedPayloads: Array<UnpackedHandoffArchive["untrackedPayloads"][number]> = []
  for (const entry of manifest.untrackedEntries) {
    const safePath = validateSafeRelativeRepoPath(entry.path)
    if (entry.kind === "symlink") {
      if (typeof entry.linkTarget !== "string" || entry.linkTarget.length === 0) {
        throw new HandoffBundleError({
          reason: "corrupt_bundle",
          message: `Invalid symlink target for '${safePath}'.`
        })
      }
      if (path.isAbsolute(entry.linkTarget)) {
        throw new HandoffBundleError({
          reason: "path_traversal",
          message: `Archive symlink '${safePath}' targets absolute path '${entry.linkTarget}'.`
        })
      }
      untrackedPayloads.push({
        kind: "symlink",
        path: safePath,
        linkTarget: entry.linkTarget
      })
      continue
    }

    if (
      entry.kind !== "file" ||
      typeof entry.byteLength !== "number" ||
      entry.byteLength < 0 ||
      typeof entry.sha256 !== "string"
    ) {
      throw new HandoffBundleError({
        reason: "corrupt_bundle",
        message: `Malformed untracked file entry '${safePath}'.`
      })
    }
    const fileBytes = takeSlice(entry.byteLength, `untracked:${safePath}`)
    if (sha256Hex(fileBytes) !== entry.sha256) {
      throw new HandoffBundleError({
        reason: "corrupt_bundle",
        message: `SHA-256 integrity mismatch for untracked file '${safePath}'.`
      })
    }
    untrackedPayloads.push({
      kind: "file",
      path: safePath,
      executable: entry.executable === true,
      bytes: fileBytes
    })
  }

  if (offset !== innerFrame.byteLength) {
    throw new HandoffBundleError({
      reason: "corrupt_bundle",
      message: "Trailing unexpected bytes in handoff archive payload."
    })
  }

  return {
    manifest,
    gitBundleBytes,
    stagedPatch,
    unstagedPatch,
    untrackedPayloads
  }
}

export function inspectWorkspaceHandoffBundle(
  bundle: HandoffGitBundle | Uint8Array,
  options?: { readonly maxBytes?: number | undefined }
): HandoffArchiveManifest {
  const maxBytes =
    options?.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : DEFAULT_MAX_HANDOFF_BUNDLE_BYTES
  return unpackHandoffArchive(bundle, maxBytes).manifest
}

/**
 * Materializes a `HandoffGitBundle` (or raw `PSHB` archive bytes) into a clean `targetDir`,
 * reproducing the exact `HEAD` commit, branch/detached state, staged index, unstaged tracked
 * edits, and untracked non-ignored files.
 */
export function applyWorkspaceHandoffBundle(
  targetDir: string,
  bundle: HandoffGitBundle | Uint8Array,
  options?: ApplyWorkspaceHandoffBundleOptions
): ApplyWorkspaceHandoffBundleResult {
  const maxBytes =
    options?.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : DEFAULT_MAX_HANDOFF_BUNDLE_BYTES
  const timeoutMs = options?.gitTimeoutMs

  const unpacked = unpackHandoffArchive(bundle, maxBytes)
  const resolvedTarget = path.resolve(targetDir)
  fs.mkdirSync(resolvedTarget, { recursive: true })

  if (options?.allowNonEmptyTarget !== true) {
    const existingEntries = fs.readdirSync(resolvedTarget)
    if (existingEntries.length > 0) {
      throw new HandoffBundleError({
        reason: "non_empty_target",
        message: `Target directory '${resolvedTarget}' is not empty.`
      })
    }
  }

  const targetRootReal = fs.realpathSync(resolvedTarget)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-handoff-apply-"))

  try {
    runGitBuffer(targetRootReal, ["init", "--quiet"], { timeoutMs })

    if (unpacked.manifest.headCommit !== null) {
      if (unpacked.gitBundleBytes.byteLength === 0) {
        throw new HandoffBundleError({
          reason: "corrupt_bundle",
          message: "Handoff archive has headCommit but empty gitBundle section."
        })
      }
      const bundlePath = path.join(tmpDir, "source.bundle")
      fs.writeFileSync(bundlePath, unpacked.gitBundleBytes, { mode: 0o600 })
      runGitBuffer(targetRootReal, ["fetch", "--quiet", bundlePath, "HEAD"], { timeoutMs })
      if (unpacked.manifest.branch !== null) {
        runGitBuffer(
          targetRootReal,
          ["checkout", "--quiet", "-f", "-B", unpacked.manifest.branch, "FETCH_HEAD"],
          { timeoutMs }
        )
      } else {
        runGitBuffer(
          targetRootReal,
          ["checkout", "--quiet", "--detach", "-f", "FETCH_HEAD"],
          { timeoutMs }
        )
      }
      const actualHead = runGitBuffer(targetRootReal, ["rev-parse", "HEAD"], { timeoutMs })
        .stdout.toString("utf8")
        .trim()
      if (actualHead.toLowerCase() !== unpacked.manifest.headCommit.toLowerCase()) {
        throw new HandoffBundleError({
          reason: "corrupt_bundle",
          message: `Restored HEAD '${actualHead}' did not match expected '${unpacked.manifest.headCommit}'.`
        })
      }
    } else if (unpacked.manifest.symbolicRef && unpacked.manifest.symbolicRef.startsWith("refs/heads/")) {
      runGitBuffer(targetRootReal, ["symbolic-ref", "HEAD", unpacked.manifest.symbolicRef], {
        timeoutMs
      })
    }

    let appliedStagedPatch = false
    if (unpacked.stagedPatch.byteLength > 0) {
      const stagedPatchPath = path.join(tmpDir, "staged.patch")
      fs.writeFileSync(stagedPatchPath, unpacked.stagedPatch, { mode: 0o600 })
      runGitBuffer(
        targetRootReal,
        ["apply", "--index", "--binary", "--whitespace=nowarn", stagedPatchPath],
        { timeoutMs }
      )
      appliedStagedPatch = true
    }

    let appliedUnstagedPatch = false
    if (unpacked.unstagedPatch.byteLength > 0) {
      const unstagedPatchPath = path.join(tmpDir, "unstaged.patch")
      fs.writeFileSync(unstagedPatchPath, unpacked.unstagedPatch, { mode: 0o600 })
      runGitBuffer(
        targetRootReal,
        ["apply", "--binary", "--whitespace=nowarn", unstagedPatchPath],
        { timeoutMs }
      )
      appliedUnstagedPatch = true
    }

    const restoredUntrackedFiles: Array<string> = []
    for (const entry of unpacked.untrackedPayloads) {
      const absDest = path.join(targetRootReal, entry.path)
      const relCheck = path.relative(targetRootReal, absDest)
      if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
        throw new HandoffBundleError({
          reason: "path_traversal",
          message: `Untracked entry '${entry.path}' escapes target directory.`
        })
      }
      ensureRealParentConfined(targetRootReal, absDest)

      if (fs.existsSync(absDest)) {
        const existingStat = fs.lstatSync(absDest)
        if (existingStat.isDirectory()) {
          fs.rmdirSync(absDest)
        } else {
          fs.rmSync(absDest, { force: true })
        }
      }

      if (entry.kind === "symlink") {
        const resolvedLinkTarget = path.resolve(path.dirname(absDest), entry.linkTarget)
        const targetRel = path.relative(targetRootReal, resolvedLinkTarget)
        if (targetRel.startsWith("..") || path.isAbsolute(targetRel)) {
          throw new HandoffBundleError({
            reason: "path_traversal",
            message: `Untracked symlink '${entry.path}' -> '${entry.linkTarget}' escapes target directory.`
          })
        }
        fs.symlinkSync(entry.linkTarget, absDest)
        restoredUntrackedFiles.push(entry.path)
        continue
      }

      fs.writeFileSync(absDest, entry.bytes, { mode: entry.executable ? 0o755 : 0o644 })
      try {
        fs.chmodSync(absDest, entry.executable ? 0o755 : 0o644)
      } catch {
        // Best-effort POSIX permission sync
      }
      restoredUntrackedFiles.push(entry.path)
    }

    return {
      targetDir: targetRootReal,
      headCommit: unpacked.manifest.headCommit,
      branch: unpacked.manifest.branch,
      appliedStagedPatch,
      appliedUnstagedPatch,
      restoredUntrackedFiles
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

export const createWorkspaceHandoffBundleEffect = Effect.fn(
  "PsionicAgent.GitHandoff.createWorkspaceHandoffBundle"
)(function* (cwd: string, options?: CreateWorkspaceHandoffBundleOptions) {
  return yield* Effect.try({
    try: () => createWorkspaceHandoffBundle(cwd, options),
    catch: (err) =>
      err instanceof HandoffBundleError
        ? err
        : new HandoffBundleError({
            reason: "git_failed",
            message: err instanceof Error ? err.message : String(err)
          })
  })
})

export const applyWorkspaceHandoffBundleEffect = Effect.fn(
  "PsionicAgent.GitHandoff.applyWorkspaceHandoffBundle"
)(function* (
  targetDir: string,
  bundle: HandoffGitBundle | Uint8Array,
  options?: ApplyWorkspaceHandoffBundleOptions
) {
  return yield* Effect.try({
    try: () => applyWorkspaceHandoffBundle(targetDir, bundle, options),
    catch: (err) =>
      err instanceof HandoffBundleError
        ? err
        : new HandoffBundleError({
            reason: "git_failed",
            message: err instanceof Error ? err.message : String(err)
          })
  })
})
