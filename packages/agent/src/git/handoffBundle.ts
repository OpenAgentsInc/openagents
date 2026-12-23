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
  "core.symlinks=true",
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

function readGitBlobsBatch(
  cwd: string,
  shas: ReadonlyArray<string>,
  timeoutMs?: number
): ReadonlyMap<string, Buffer> {
  const unique = [...new Set(shas.filter((s) => s.length > 0))]
  const out = new Map<string, Buffer>()
  if (unique.length === 0) return out
  const inputBuf = Buffer.from(`${unique.join("\n")}\n`, "utf8")
  let stdout: Buffer
  try {
    const raw = execFileSync("git", [...HERMETIC_GIT_CONFIG_ARGS, "cat-file", "--batch"], {
      cwd,
      input: inputBuf,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 128 * 1024 * 1024,
      timeout: timeoutMs ?? 30_000
    })
    stdout = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
  } catch {
    return out
  }
  let offset = 0
  while (offset < stdout.byteLength) {
    const nlIdx = stdout.indexOf(0x0a, offset)
    if (nlIdx < 0) break
    const header = stdout.subarray(offset, nlIdx).toString("utf8")
    offset = nlIdx + 1
    const parts = header.trim().split(" ")
    const sha = parts[0] ?? ""
    const kind = parts[1] ?? ""
    const size = Number.parseInt(parts[2] ?? "0", 10)
    if (!sha || kind === "missing" || !Number.isFinite(size) || size < 0) {
      continue
    }
    if (offset + size > stdout.byteLength) break
    if (kind === "blob") {
      out.set(sha, stdout.subarray(offset, offset + size))
    }
    offset += size
    if (offset < stdout.byteLength && stdout[offset] === 0x0a) {
      offset += 1
    }
  }
  return out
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
  if (
    relPath.includes("\0") ||
    relPath.startsWith("/") ||
    relPath.startsWith("\\") ||
    /^[a-zA-Z]:/.test(relPath)
  ) {
    throw new HandoffBundleError({
      reason: "path_traversal",
      message: `Invalid archive entry path '${relPath}'.`
    })
  }
  const normalized = relPath.replaceAll("\\", "/")
  const segments = normalized.split("/")
  for (const seg of segments) {
    const lowerSeg = seg.toLowerCase()
    if (
      seg.length === 0 ||
      seg === "." ||
      seg === ".." ||
      lowerSeg === ".git" ||
      /^git~\d+$/i.test(seg)
    ) {
      throw new HandoffBundleError({
        reason: "path_traversal",
        message: `Unsafe path segment '${seg}' in archive entry '${relPath}'.`
      })
    }
  }
  return normalized
}

function unquoteGitDiffPath(raw: string): string {
  const trimmed = raw.trim()
  if (!(trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)) {
    return trimmed
  }
  const inner = trimmed.slice(1, -1)
  const bytes: Array<number> = []
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!
    if (ch !== "\\") {
      bytes.push(...Buffer.from(ch, "utf8"))
      continue
    }
    i += 1
    if (i >= inner.length) break
    const next = inner[i]!
    if (next >= "0" && next <= "7") {
      let oct = next
      if (i + 1 < inner.length && inner[i + 1]! >= "0" && inner[i + 1]! <= "7") {
        oct += inner[++i]!
      }
      if (i + 1 < inner.length && inner[i + 1]! >= "0" && inner[i + 1]! <= "7") {
        oct += inner[++i]!
      }
      bytes.push(Number.parseInt(oct, 8) & 0xff)
    } else if (next === "n") bytes.push(0x0a)
    else if (next === "r") bytes.push(0x0d)
    else if (next === "t") bytes.push(0x09)
    else if (next === "\\") bytes.push(0x5c)
    else if (next === '"') bytes.push(0x22)
    else bytes.push(...Buffer.from(next, "utf8"))
  }
  return Buffer.from(bytes).toString("utf8")
}

function assertLexicalLinkTargetConfined(
  relSymlinkPath: string,
  linkTarget: string,
  label: string
): void {
  if (
    typeof linkTarget !== "string" ||
    linkTarget.length === 0 ||
    linkTarget.includes("\0") ||
    path.isAbsolute(linkTarget) ||
    linkTarget.startsWith("/") ||
    linkTarget.startsWith("\\") ||
    /^[a-zA-Z]:/.test(linkTarget)
  ) {
    throw new HandoffBundleError({
      reason: "path_traversal",
      message: `Symlink '${label}' has unsafe or absolute target '${linkTarget}'.`
    })
  }
  const virtualRoot = "/__handoff_root__"
  const normalizedRel = validateSafeRelativeRepoPath(relSymlinkPath)
  const virtualParent = path.posix.join(virtualRoot, path.posix.dirname(normalizedRel))
  const resolved = path.posix.resolve(virtualParent, linkTarget.replaceAll("\\", "/"))
  if (resolved !== virtualRoot && !resolved.startsWith(`${virtualRoot}/`)) {
    throw new HandoffBundleError({
      reason: "path_traversal",
      message: `Symlink '${label}' -> '${linkTarget}' escapes repository root.`
    })
  }
  const suffix = resolved.slice(virtualRoot.length).replace(/^\/+/, "")
  if (suffix.length > 0) {
    for (const seg of suffix.split("/")) {
      if (seg.toLowerCase() === ".git" || /^git~\d+$/i.test(seg)) {
        throw new HandoffBundleError({
          reason: "path_traversal",
          message: `Symlink '${label}' -> '${linkTarget}' targets protected .git directory.`
        })
      }
    }
  }
}

function isRealSubpathOrEqual(rootReal: string, candidatePath: string): boolean {
  const rel = path.relative(rootReal, candidatePath)
  if (rel === "") return true
  if (rel.startsWith("..") || path.isAbsolute(rel)) return false
  for (const seg of rel.replaceAll("\\", "/").split("/")) {
    if (seg.toLowerCase() === ".git" || /^git~\d+$/i.test(seg)) {
      return false
    }
  }
  return true
}

function resolveDeepestExistingRealpath(candidateAbsPath: string): string {
  let current = path.resolve(candidateAbsPath)
  const trailingSegments: Array<string> = []
  for (;;) {
    let existsOrBrokenLink = false
    let isBrokenLink = false
    try {
      const lst = fs.lstatSync(current)
      existsOrBrokenLink = true
      if (lst.isSymbolicLink()) {
        try {
          const real = fs.realpathSync(current)
          return trailingSegments.length > 0
            ? path.join(real, ...trailingSegments.reverse())
            : real
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | undefined)?.code
          if (code === "ELOOP") {
            throw new HandoffBundleError({
              reason: "path_traversal",
              message: `Symlink loop detected while resolving '${candidateAbsPath}'.`
            })
          }
          isBrokenLink = true
        }
      } else {
        const real = fs.realpathSync(current)
        return trailingSegments.length > 0
          ? path.join(real, ...trailingSegments.reverse())
          : real
      }
    } catch (err) {
      if (err instanceof HandoffBundleError) throw err
    }
    if (existsOrBrokenLink && isBrokenLink) {
      const linkTarget = fs.readlinkSync(current)
      if (path.isAbsolute(linkTarget) || /^[a-zA-Z]:/.test(linkTarget)) {
        return path.resolve(linkTarget, ...trailingSegments.reverse())
      }
      current = path.resolve(path.dirname(current), linkTarget.replaceAll("\\", "/"))
      continue
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return path.join(current, ...trailingSegments.reverse())
    }
    trailingSegments.push(path.basename(current))
    current = parent
  }
}

function assertRealDiskSymlinkConfined(
  rootReal: string,
  absSymlinkPath: string,
  relSymlinkPath: string,
  linkTarget: string,
  label: string
): void {
  assertLexicalLinkTargetConfined(relSymlinkPath, linkTarget, label)
  const parentDir = path.dirname(absSymlinkPath)
  if (fs.existsSync(parentDir)) {
    const parentReal = fs.realpathSync(parentDir)
    if (!isRealSubpathOrEqual(rootReal, parentReal)) {
      throw new HandoffBundleError({
        reason: "path_traversal",
        message: `Symlink '${label}' parent directory escapes '${rootReal}'.`
      })
    }
    const candidateTarget = path.resolve(parentReal, linkTarget.replaceAll("\\", "/"))
    if (!isRealSubpathOrEqual(rootReal, candidateTarget)) {
      throw new HandoffBundleError({
        reason: "path_traversal",
        message: `Symlink '${label}' -> '${linkTarget}' escapes '${rootReal}'.`
      })
    }
    const deepResolved = resolveDeepestExistingRealpath(candidateTarget)
    if (!isRealSubpathOrEqual(rootReal, deepResolved)) {
      throw new HandoffBundleError({
        reason: "path_traversal",
        message: `Symlink '${label}' -> '${linkTarget}' resolves outside '${rootReal}'.`
      })
    }
  }
}

function assertSafeGitPatchPaths(
  patchBuf: Buffer,
  label: string,
  maxBytes: number = DEFAULT_MAX_HANDOFF_BUNDLE_BYTES
): void {
  if (patchBuf.byteLength === 0) return
  const text = patchBuf.toString("utf8")
  const lines = text.split("\n")
  let currentPath: string | undefined
  let inSymlinkMode = false
  let sawGitBinaryHeader = false
  let inBinaryLiteralBlock = false
  let binaryHunkOrdinal = 0
  let cumulativeForwardBinaryBytes = 0

  for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    if (line.startsWith("diff --git ")) {
      inBinaryLiteralBlock = false
      sawGitBinaryHeader = false
      binaryHunkOrdinal = 0
      inSymlinkMode = false
      currentPath = undefined
      const rest = line.slice("diff --git ".length).trim()
      const bIdx = rest.lastIndexOf(" b/")
      if (bIdx > 0) {
        const rawA = unquoteGitDiffPath(rest.slice(0, bIdx))
        const rawB = unquoteGitDiffPath(rest.slice(bIdx + 1))
        if (rawA.startsWith("a/")) validateSafeRelativeRepoPath(rawA.slice(2))
        if (rawB.startsWith("b/")) {
          currentPath = validateSafeRelativeRepoPath(rawB.slice(2))
        }
      } else {
        const tokens = rest.match(/"(?:[^"\\]|\\.)*"|\S+/g) ?? []
        if (tokens.length >= 2) {
          const sideA = unquoteGitDiffPath(tokens[0]!)
          const sideB = unquoteGitDiffPath(tokens[tokens.length - 1]!)
          const cleanA = sideA.startsWith("a/") ? sideA.slice(2) : sideA
          const cleanB = sideB.startsWith("b/") ? sideB.slice(2) : sideB
          validateSafeRelativeRepoPath(cleanA)
          currentPath = validateSafeRelativeRepoPath(cleanB)
        }
      }
      continue
    }
    if (line === "GIT binary patch") {
      if (inSymlinkMode) {
        throw new HandoffBundleError({
          reason: "path_traversal",
          message: `Binary symlink patch (mode 120000 + GIT binary patch) is forbidden in '${label}'.`
        })
      }
      sawGitBinaryHeader = true
      inBinaryLiteralBlock = false
      binaryHunkOrdinal = 0
      continue
    }
    if (line === "") {
      inBinaryLiteralBlock = false
      continue
    }
    if (sawGitBinaryHeader && !inBinaryLiteralBlock) {
      const binMatch = /^(?:literal|delta) (\d+)$/.exec(line)
      if (binMatch) {
        const declaredSize = Number(binMatch[1]!)
        if (!Number.isSafeInteger(declaredSize) || declaredSize < 0 || declaredSize > maxBytes) {
          throw new HandoffBundleError({
            reason: "bundle_too_large",
            byteLength: Number.isSafeInteger(declaredSize) ? declaredSize : maxBytes + 1,
            maxBytes,
            message: `GIT binary patch hunk in '${label}' declares ${binMatch[1]} bytes, exceeding ${maxBytes} byte limit.`
          })
        }
        if (binaryHunkOrdinal === 0) {
          cumulativeForwardBinaryBytes += declaredSize
          assertBufferWithinSizeCap(cumulativeForwardBinaryBytes, maxBytes, `${label}:binary-hunks`)
        }
        binaryHunkOrdinal += 1
        inBinaryLiteralBlock = true
        continue
      }
    }
    if (inBinaryLiteralBlock) {
      continue
    }
    if (
      line.startsWith("rename from ") ||
      line.startsWith("rename to ") ||
      line.startsWith("copy from ") ||
      line.startsWith("copy to ")
    ) {
      const prefixLen = line.indexOf(" ", line.indexOf(" ") + 1) + 1
      const target = unquoteGitDiffPath(line.slice(prefixLen))
      currentPath = validateSafeRelativeRepoPath(target)
      continue
    }
    if (
      /^(?:new file mode 120000|new mode 120000|old mode 120000|index [0-9a-f]+\.\.[0-9a-f]+ 120000)\b/i.test(
        line
      )
    ) {
      inSymlinkMode = true
      continue
    }
    if (line.startsWith("--- ") || line.startsWith("+++ ")) {
      const rawSide = unquoteGitDiffPath(line.slice(4).split("\t")[0] ?? "")
      if (rawSide === "/dev/null" || rawSide === "") continue
      const stripped =
        rawSide.startsWith("a/") || rawSide.startsWith("b/") ? rawSide.slice(2) : rawSide
      currentPath = validateSafeRelativeRepoPath(stripped)
      continue
    }
    if (inSymlinkMode && currentPath && line.startsWith("+") && !line.startsWith("+++")) {
      const targetCandidate = line.slice(1)
      if (targetCandidate.length > 0) {
        assertLexicalLinkTargetConfined(currentPath, targetCandidate, `${label}:${currentPath}`)
      }
    }
  }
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

function scanBufferForSecrets(buf: Buffer, sourceLabel: string): void {
  if (buf.byteLength === 0) return
  assertCleanSecrets(buf.toString("utf8"), sourceLabel)

  if (buf.byteLength >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    const bodyLen = (buf.byteLength - 2) & ~1
    if (bodyLen > 0) {
      assertCleanSecrets(buf.subarray(2, 2 + bodyLen).toString("utf16le"), sourceLabel)
    }
  }
  if (buf.byteLength >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const bodyLen = (buf.byteLength - 2) & ~1
    if (bodyLen > 0) {
      const swapped = Buffer.from(buf.subarray(2, 2 + bodyLen))
      swapped.swap16()
      assertCleanSecrets(swapped.toString("utf16le"), sourceLabel)
    }
  }
  if (buf.includes(0x00) && buf.byteLength >= 4) {
    const evenLen = buf.byteLength & ~1
    assertCleanSecrets(buf.subarray(0, evenLen).toString("utf16le"), sourceLabel)
    const evenSwapped = Buffer.from(buf.subarray(0, evenLen))
    evenSwapped.swap16()
    assertCleanSecrets(evenSwapped.toString("utf16le"), sourceLabel)

    if (buf.byteLength >= 5) {
      const oddLen = (buf.byteLength - 1) & ~1
      assertCleanSecrets(buf.subarray(1, 1 + oddLen).toString("utf16le"), sourceLabel)
      const oddSwapped = Buffer.from(buf.subarray(1, 1 + oddLen))
      oddSwapped.swap16()
      assertCleanSecrets(oddSwapped.toString("utf16le"), sourceLabel)
    }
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
  if (!isRealSubpathOrEqual(targetRootReal, parentReal)) {
    throw new HandoffBundleError({
      reason: "path_traversal",
      message: `Archive entry destination '${absDest}' escapes target directory '${targetRootReal}'.`
    })
  }
}

function parseNullDelimitedLsTree(
  buf: Buffer
): ReadonlyArray<{
  readonly mode: string
  readonly objectType: string
  readonly sha: string
  readonly size: number
  readonly path: string
}> {
  const entries: Array<{
    readonly mode: string
    readonly objectType: string
    readonly sha: string
    readonly size: number
    readonly path: string
  }> = []
  for (const rawItem of splitNullDelimitedPaths(buf)) {
    const tabIdx = rawItem.indexOf("\t")
    if (tabIdx < 0) continue
    const meta = rawItem.slice(0, tabIdx).trim().split(/\s+/)
    const entryPath = rawItem.slice(tabIdx + 1)
    const mode = meta[0] ?? ""
    const objectType = meta[1] ?? ""
    const sha = meta[2] ?? ""
    const rawSize = meta[3]
    const parsedSize = rawSize && rawSize !== "-" ? Number.parseInt(rawSize, 10) : 0
    entries.push({
      mode,
      objectType,
      sha,
      size: Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : 0,
      path: entryPath
    })
  }
  return entries
}

function auditMaterializedWorkingTree(rootReal: string, maxBytes: number): number {
  let cumulativeBytes = 0
  const walk = (dirAbs: string, isRoot: boolean): void => {
    const dirents = fs.readdirSync(dirAbs, { withFileTypes: true })
    for (const dirent of dirents) {
      const name = dirent.name
      if (isRoot && name === ".git") {
        continue
      }
      if (name.toLowerCase() === ".git" || /^git~\d+$/i.test(name)) {
        throw new HandoffBundleError({
          reason: "path_traversal",
          message: `Extracted working tree contains forbidden Git metadata segment '${name}'.`
        })
      }
      const entryAbs = path.join(dirAbs, name)
      const relPath = validateSafeRelativeRepoPath(
        path.relative(rootReal, entryAbs).replaceAll("\\", "/")
      )
      const lst = fs.lstatSync(entryAbs)
      if (lst.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(entryAbs)
        assertRealDiskSymlinkConfined(
          rootReal,
          entryAbs,
          relPath,
          linkTarget,
          `worktree:${relPath}`
        )
        cumulativeBytes += Buffer.byteLength(linkTarget, "utf8")
        assertBufferWithinSizeCap(cumulativeBytes, maxBytes, "extracted working tree")
        continue
      }
      if (lst.isDirectory()) {
        walk(entryAbs, false)
        continue
      }
      if (lst.isFile()) {
        cumulativeBytes += lst.size
        assertBufferWithinSizeCap(cumulativeBytes, maxBytes, "extracted working tree")
      }
    }
  }
  walk(rootReal, true)
  return cumulativeBytes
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
  const timeoutMs = options?.gitTimeoutMs

  const repoRoot = resolveRepoRoot(cwd, timeoutMs)

  // Verify working-tree symlinks & forbidden case-variant `.Git` segments upfront
  auditMaterializedWorkingTree(repoRoot, maxBytes)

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
    // Always inspect and secret-scan all HEAD tree entries & reachable bundle blobs whenever
    // `head.bundle` is packaged (`scanCommittedFiles: false` cannot bypass HEAD secret scanning).
    const headTreeEntries = parseNullDelimitedLsTree(
      runGitBuffer(repoRoot, ["ls-tree", "-r", "-l", "-z", "HEAD"], { timeoutMs }).stdout
    )
    let headTreeBytes = 0
    for (const item of headTreeEntries) {
      validateSafeRelativeRepoPath(item.path)
      headTreeBytes += item.size
      assertBufferWithinSizeCap(headTreeBytes, maxBytes, "HEAD working tree")
    }

    const revObjectsText = runGitBuffer(
      repoRoot,
      ["rev-list", "--objects", "HEAD"],
      { allowNonZero: true, timeoutMs }
    ).stdout.toString("utf8")
    const revObjectLabelBySha = new Map<string, string>()
    for (const line of revObjectsText.split("\n")) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const spaceIdx = trimmed.indexOf(" ")
      if (spaceIdx <= 0) continue
      const objSha = trimmed.slice(0, spaceIdx)
      const objPath = trimmed.slice(spaceIdx + 1)
      if (objPath && !revObjectLabelBySha.has(objSha)) {
        revObjectLabelBySha.set(objSha, objPath)
      }
    }

    const allCommitBlobShas = [
      ...headTreeEntries.map((e) => e.sha),
      ...revObjectLabelBySha.keys()
    ]
    const blobMap = readGitBlobsBatch(repoRoot, allCommitBlobShas, timeoutMs)
    const scannedBlobShas = new Set<string>()

    for (const item of headTreeEntries) {
      const cleanRel = validateSafeRelativeRepoPath(item.path)
      const blobBuf = blobMap.get(item.sha)
      if (item.mode === "120000") {
        const linkTarget = (blobBuf ?? Buffer.alloc(0)).toString("utf8")
        assertLexicalLinkTargetConfined(cleanRel, linkTarget, `HEAD:${cleanRel}`)
        assertCleanSecrets(linkTarget, `HEAD:${cleanRel}`)
        scannedBlobShas.add(item.sha)
        continue
      }
      if (blobBuf && blobBuf.byteLength > 0) {
        scanBufferForSecrets(blobBuf, `HEAD:${cleanRel}`)
        scannedBlobShas.add(item.sha)
      }
    }

    for (const [objSha, objPath] of revObjectLabelBySha.entries()) {
      if (scannedBlobShas.has(objSha)) continue
      const blobBuf = blobMap.get(objSha)
      if (blobBuf && blobBuf.byteLength > 0) {
        scannedBlobShas.add(objSha)
        scanBufferForSecrets(blobBuf, `commit-history:${objPath}`)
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
  assertSafeGitPatchPaths(stagedPatch, "staged-diff")
  scanBufferForSecrets(stagedPatch, "staged-diff")

  // Validate all staged index entries (including mode 120000 staged symlinks) & batch-scan staged blobs
  const indexStageLines = splitNullDelimitedPaths(
    runGitBuffer(repoRoot, ["ls-files", "-s", "-z"], { timeoutMs }).stdout
  )
  const stagedIndexMetaByPath = new Map<string, { readonly mode: string; readonly sha: string }>()
  for (const stageItem of indexStageLines) {
    const tabIdx = stageItem.indexOf("\t")
    if (tabIdx < 0) continue
    const meta = stageItem.slice(0, tabIdx).trim().split(/\s+/)
    const mode = meta[0] ?? ""
    const sha = meta[1] ?? ""
    const relPath = validateSafeRelativeRepoPath(stageItem.slice(tabIdx + 1))
    stagedIndexMetaByPath.set(relPath, { mode, sha })
  }

  const stagedFilePaths = splitNullDelimitedPaths(
    runGitBuffer(
      repoRoot,
      ["diff", "--cached", "--name-only", "--no-renames", "-z", diffBaseRef],
      { timeoutMs }
    ).stdout
  ).sort(compareUtf8Lexicographic)

  const indexShasToRead = new Set<string>()
  for (const [relPath, info] of stagedIndexMetaByPath.entries()) {
    if (info.mode === "120000" && info.sha) {
      indexShasToRead.add(info.sha)
    } else if (stagedFilePaths.includes(relPath) && info.sha) {
      indexShasToRead.add(info.sha)
    }
  }
  const indexBlobMap = readGitBlobsBatch(repoRoot, [...indexShasToRead], timeoutMs)

  for (const [relPath, info] of stagedIndexMetaByPath.entries()) {
    if (info.mode === "120000" && info.sha) {
      const linkBuf = indexBlobMap.get(info.sha)
      if (linkBuf) {
        assertLexicalLinkTargetConfined(relPath, linkBuf.toString("utf8"), `staged:${relPath}`)
      }
    }
  }

  for (const relPath of stagedFilePaths) {
    validateSafeRelativeRepoPath(relPath)
    const info = stagedIndexMetaByPath.get(relPath)
    const indexBlob = info?.sha ? indexBlobMap.get(info.sha) : undefined
    if (indexBlob && indexBlob.byteLength > 0) {
      scanBufferForSecrets(indexBlob, `staged:${relPath}`)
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
  assertSafeGitPatchPaths(unstagedPatch, "unstaged-diff")
  scanBufferForSecrets(unstagedPatch, "unstaged-diff")

  const unstagedFilePaths = splitNullDelimitedPaths(
    runGitBuffer(repoRoot, ["diff", "--name-only", "--no-renames", "-z"], { timeoutMs }).stdout
  ).sort(compareUtf8Lexicographic)

  for (const relPath of unstagedFilePaths) {
    const cleanRel = validateSafeRelativeRepoPath(relPath)
    const absPath = path.join(repoRoot, cleanRel)
    try {
      const st = fs.lstatSync(absPath)
      if (st.isSymbolicLink()) {
        assertRealDiskSymlinkConfined(
          repoRoot,
          absPath,
          cleanRel,
          fs.readlinkSync(absPath),
          `worktree:${cleanRel}`
        )
      } else if (st.isFile() && st.size > 0 && st.size <= maxBytes) {
        const buf = fs.readFileSync(absPath)
        scanBufferForSecrets(buf, `worktree:${cleanRel}`)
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
      assertRealDiskSymlinkConfined(
        repoRoot,
        absPath,
        cleanRel,
        linkTarget,
        `untracked-symlink:${cleanRel}`
      )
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
    scanBufferForSecrets(fileBuf, cleanRel)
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
  assertSafeGitPatchPaths(stagedPatch, "stagedPatch")
  assertSafeGitPatchPaths(unstagedPatch, "unstagedPatch")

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
      assertLexicalLinkTargetConfined(safePath, entry.linkTarget, `untracked:${safePath}`)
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

  const existingBeforeApply = fs.readdirSync(resolvedTarget)
  if (options?.allowNonEmptyTarget !== true && existingBeforeApply.length > 0) {
    throw new HandoffBundleError({
      reason: "non_empty_target",
      message: `Target directory '${resolvedTarget}' is not empty.`
    })
  }
  const targetStartedEmpty = existingBeforeApply.length === 0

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

      // Audit FETCH_HEAD tree BEFORE `git checkout` writes any working-tree files or symlinks
      const fetchHeadEntries = parseNullDelimitedLsTree(
        runGitBuffer(targetRootReal, ["ls-tree", "-r", "-l", "-z", "FETCH_HEAD"], { timeoutMs })
          .stdout
      )
      let predictedCommittedBytes = 0
      for (const item of fetchHeadEntries) {
        const safeTreePath = validateSafeRelativeRepoPath(item.path)
        predictedCommittedBytes += item.size
        assertBufferWithinSizeCap(
          predictedCommittedBytes,
          maxBytes,
          "extracted committed working tree"
        )
        if (item.mode === "120000") {
          const linkBlob = runGitBuffer(targetRootReal, ["cat-file", "blob", item.sha], {
            allowNonZero: true,
            timeoutMs
          })
          if (linkBlob.status === 0) {
            assertLexicalLinkTargetConfined(
              safeTreePath,
              linkBlob.stdout.toString("utf8"),
              `FETCH_HEAD:${safeTreePath}`
            )
          }
        }
      }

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
      auditMaterializedWorkingTree(targetRootReal, maxBytes)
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
      auditMaterializedWorkingTree(targetRootReal, maxBytes)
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
      auditMaterializedWorkingTree(targetRootReal, maxBytes)
    }

    const restoredUntrackedFiles: Array<string> = []
    for (const entry of unpacked.untrackedPayloads) {
      const absDest = path.join(targetRootReal, entry.path)
      if (!isRealSubpathOrEqual(targetRootReal, absDest)) {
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
        assertRealDiskSymlinkConfined(
          targetRootReal,
          absDest,
          entry.path,
          entry.linkTarget,
          `untracked:${entry.path}`
        )
        fs.symlinkSync(entry.linkTarget, absDest)
        assertRealDiskSymlinkConfined(
          targetRootReal,
          absDest,
          entry.path,
          entry.linkTarget,
          `untracked:${entry.path}`
        )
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

    // Final full working-tree symlink confinement + cumulative extracted byte cap verification
    auditMaterializedWorkingTree(targetRootReal, maxBytes)

    return {
      targetDir: targetRootReal,
      headCommit: unpacked.manifest.headCommit,
      branch: unpacked.manifest.branch,
      appliedStagedPatch,
      appliedUnstagedPatch,
      restoredUntrackedFiles
    }
  } catch (err) {
    if (targetStartedEmpty) {
      try {
        for (const child of fs.readdirSync(targetRootReal)) {
          fs.rmSync(path.join(targetRootReal, child), { recursive: true, force: true })
        }
      } catch {
        // Best-effort rollback on failed apply
      }
    }
    throw err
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
