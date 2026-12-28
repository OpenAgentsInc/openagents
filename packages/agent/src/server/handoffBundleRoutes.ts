/**
 * Hardened HTTP Routes for Dirty-Workspace Git Handoff Export & Import
 * (`POST /api/session/:id/handoff-bundle` & `POST /api/session/import-bundle`).
 *
 * Enforces identical security invariants to `packages/agent/src/git/handoffBundle.ts`:
 *   1. Case-insensitive `.git` / `git~N` / drive-letter / `..` / NUL path rejection across
 *      `untrackedFiles` AND staged/unstaged Git patch headers (`diff --git`, `---`, `+++`,
 *      `rename from/to`, `copy from/to`, quoted octal escapes) BEFORE `git apply` or file writes.
 *   2. `120000` symlink target confinement, pre-checkout `FETCH_HEAD` (`git ls-tree -r -l -z`)
 *      symlink + multi-path blob amplification audit against `50 MiB`, post-apply
 *      `auditMaterializedWorkingTree` + loop-guarded `resolveDeepestExistingRealpath`, and
 *      automatic cleanup of newly created target directories on import failure.
 *   3. Fail-closed `scanAtifForSecrets` credential tripwire across `HEAD` reachable blobs
 *      (`git cat-file --batch`), staged/unstaged patches, and untracked file bytes (including
 *      UTF-16LE/BE variants) BEFORE returning any bundle payload (`422`, `0` secret leak).
 *
 * Pure Effect v4 HTTP route handler (`0` interior `Effect.run*` calls).
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { decodeCoalesceShmFrame } from "@openagentsinc/coalesce/CoalesceBinaryPort.ts"
import { scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import * as Effect from "effect/Effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { confineSessionWorkspacePath } from "./mobileWorkspaceRoutes.ts"
import { SessionHost } from "./sessionHost.ts"

const GIT_BUNDLE_TIMEOUT_MS = 15_000
const MAX_HANDOFF_BUNDLE_BYTES = 32 * 1024 * 1024
const MAX_DIRTY_HANDOFF_BYTES = 10 * 1024 * 1024
const MAX_EXTRACTED_WORKTREE_BYTES = 50 * 1024 * 1024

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

interface HandoffUntrackedFile {
  readonly path: string
  readonly contentBase64: string
}

class HandoffRouteSecurityError extends Error {
  readonly status: 400 | 403 | 413 | 422
  readonly _tag: string
  readonly extra: Readonly<Record<string, unknown>>

  constructor(
    status: 400 | 403 | 413 | 422,
    tag: string,
    message: string,
    extra: Readonly<Record<string, unknown>> = {}
  ) {
    super(message)
    this.name = "HandoffRouteSecurityError"
    this.status = status
    this._tag = tag
    this.extra = extra
  }
}

function unwrapHandoffRouteSecurityError(err: unknown): HandoffRouteSecurityError | undefined {
  if (err instanceof HandoffRouteSecurityError) return err
  if (typeof err === "object" && err !== null && "error" in err) {
    const inner = (err as { readonly error: unknown }).error
    if (inner instanceof HandoffRouteSecurityError) return inner
  }
  if (typeof err === "object" && err !== null && "cause" in err) {
    const inner = (err as { readonly cause: unknown }).cause
    if (inner instanceof HandoffRouteSecurityError) return inner
  }
  return undefined
}

function unwrapUnknownErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === "object" && err !== null && "error" in err) {
    const inner = (err as { readonly error: unknown }).error
    if (inner instanceof Error) return inner.message
  }
  return String(err)
}

function runGitBundleSync(cwd: string, args: ReadonlyArray<string>): string {
  return execFileSync("git", [...HERMETIC_GIT_CONFIG_ARGS, ...args], {
    cwd,
    encoding: "utf8",
    timeout: GIT_BUNDLE_TIMEOUT_MS,
    maxBuffer: MAX_EXTRACTED_WORKTREE_BYTES + 2 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"]
  })
}

function runGitBundleBufferSync(
  cwd: string,
  args: ReadonlyArray<string>,
  options?: { readonly allowNonZero?: boolean | undefined }
): { readonly status: number; readonly stdout: Buffer; readonly stderr: string } {
  try {
    const out = execFileSync("git", [...HERMETIC_GIT_CONFIG_ARGS, ...args], {
      cwd,
      timeout: GIT_BUNDLE_TIMEOUT_MS,
      maxBuffer: MAX_EXTRACTED_WORKTREE_BYTES + 2 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    })
    return {
      status: 0,
      stdout: Buffer.isBuffer(out) ? out : Buffer.from(out),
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
    throw new HandoffRouteSecurityError(
      400,
      "InvalidRequestError",
      `git ${args[0] ?? ""} failed (exit ${status}): ${stderrStr.trim() || "unknown git error"}`
    )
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

export function isSafeRelativeHandoffPath(relPath: string): boolean {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.includes("\0")) {
    return false
  }
  if (
    path.isAbsolute(relPath) ||
    relPath.startsWith("/") ||
    relPath.startsWith("\\") ||
    /^[a-zA-Z]:/.test(relPath)
  ) {
    return false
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
      return false
    }
  }
  return true
}

function validateSafeRelativeHandoffPath(relPath: string, contextLabel: string): string {
  if (!isSafeRelativeHandoffPath(relPath)) {
    throw new HandoffRouteSecurityError(
      422,
      "InvalidHandoffBundleError",
      `Unsafe or forbidden relative path in ${contextLabel}.`
    )
  }
  return relPath.replaceAll("\\", "/")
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
    throw new HandoffRouteSecurityError(
      422,
      "InvalidHandoffBundleError",
      `Symlink '${label}' has unsafe or absolute target.`
    )
  }
  const virtualRoot = "/__handoff_root__"
  const normalizedRel = validateSafeRelativeHandoffPath(relSymlinkPath, label)
  const virtualParent = path.posix.join(virtualRoot, path.posix.dirname(normalizedRel))
  const resolved = path.posix.resolve(virtualParent, linkTarget.replaceAll("\\", "/"))
  if (resolved !== virtualRoot && !resolved.startsWith(`${virtualRoot}/`)) {
    throw new HandoffRouteSecurityError(
      422,
      "InvalidHandoffBundleError",
      `Symlink '${label}' escapes repository root.`
    )
  }
  const suffix = resolved.slice(virtualRoot.length).replace(/^\/+/, "")
  if (suffix.length > 0) {
    for (const seg of suffix.split("/")) {
      if (seg.toLowerCase() === ".git" || /^git~\d+$/i.test(seg)) {
        throw new HandoffRouteSecurityError(
          422,
          "InvalidHandoffBundleError",
          `Symlink '${label}' targets protected .git directory.`
        )
      }
    }
  }
}

export interface ParsedSafeGitPatchInfo {
  readonly declaredBinaryBytes: number
  readonly touchedPaths: ReadonlyArray<string>
}

export function assertSafeGitPatchPaths(
  patchBuf: Buffer,
  label: string,
  maxBytes: number = MAX_EXTRACTED_WORKTREE_BYTES
): ParsedSafeGitPatchInfo {
  if (patchBuf.byteLength === 0) {
    return { declaredBinaryBytes: 0, touchedPaths: [] }
  }
  const text = patchBuf.toString("utf8")
  const lines = text.split("\n")
  let currentPath: string | undefined
  let inSymlinkMode = false
  let sawGitBinaryHeader = false
  let inBinaryLiteralBlock = false
  let binaryHunkOrdinal = 0
  let cumulativeForwardBinaryBytes = 0
  const touchedPaths = new Set<string>()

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
        if (rawA.startsWith("a/")) {
          touchedPaths.add(validateSafeRelativeHandoffPath(rawA.slice(2), `${label}:a`))
        }
        if (rawB.startsWith("b/")) {
          currentPath = validateSafeRelativeHandoffPath(rawB.slice(2), `${label}:b`)
          touchedPaths.add(currentPath)
        }
      } else {
        // Handle quoted diff --git "a/..." "b/..." headers
        const tokens = rest.match(/"(?:[^"\\]|\\.)*"|\S+/g) ?? []
        if (tokens.length >= 2) {
          const sideA = unquoteGitDiffPath(tokens[0]!)
          const sideB = unquoteGitDiffPath(tokens[tokens.length - 1]!)
          const cleanA = sideA.startsWith("a/") ? sideA.slice(2) : sideA
          const cleanB = sideB.startsWith("b/") ? sideB.slice(2) : sideB
          touchedPaths.add(validateSafeRelativeHandoffPath(cleanA, `${label}:a`))
          currentPath = validateSafeRelativeHandoffPath(cleanB, `${label}:b`)
          touchedPaths.add(currentPath)
        }
      }
      continue
    }
    if (line === "GIT binary patch") {
      if (inSymlinkMode) {
        throw new HandoffRouteSecurityError(
          422,
          "InvalidHandoffBundleError",
          `Binary symlink patch (mode 120000 + GIT binary patch) is forbidden in '${label}'.`
        )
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
          throw new HandoffRouteSecurityError(
            413,
            "PayloadTooLargeError",
            `GIT binary patch hunk in '${label}' declares ${binMatch[1]} bytes, exceeding ${maxBytes} byte limit.`
          )
        }
        if (binaryHunkOrdinal === 0) {
          cumulativeForwardBinaryBytes += declaredSize
          if (cumulativeForwardBinaryBytes > maxBytes) {
            throw new HandoffRouteSecurityError(
              413,
              "PayloadTooLargeError",
              `Cumulative GIT binary patch bytes in '${label}' (${cumulativeForwardBinaryBytes}) exceed ${maxBytes} byte limit.`
            )
          }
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
      currentPath = validateSafeRelativeHandoffPath(target, `${label}:rename`)
      touchedPaths.add(currentPath)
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
      currentPath = validateSafeRelativeHandoffPath(stripped, `${label}:header`)
      touchedPaths.add(currentPath)
      continue
    }
    if (inSymlinkMode && currentPath && line.startsWith("+") && !line.startsWith("+++")) {
      const targetCandidate = line.slice(1)
      if (targetCandidate.length > 0) {
        assertLexicalLinkTargetConfined(currentPath, targetCandidate, `${label}:${currentPath}`)
      }
    }
  }

  return {
    declaredBinaryBytes: cumulativeForwardBinaryBytes,
    touchedPaths: [...touchedPaths]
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

export function resolveDeepestExistingRealpath(candidateAbsPath: string): string {
  let current = path.resolve(candidateAbsPath)
  const trailingSegments: Array<string> = []
  let hops = 0
  for (;;) {
    hops += 1
    if (hops > 64) {
      throw new HandoffRouteSecurityError(
        422,
        "InvalidHandoffBundleError",
        "Symlink loop or excessive symlink depth detected."
      )
    }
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
            throw new HandoffRouteSecurityError(
              422,
              "InvalidHandoffBundleError",
              "Symlink loop detected while resolving workspace path."
            )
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
      if (err instanceof HandoffRouteSecurityError) throw err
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
      throw new HandoffRouteSecurityError(
        422,
        "InvalidHandoffBundleError",
        `Symlink '${label}' parent directory escapes workspace root.`
      )
    }
    const candidateTarget = path.resolve(parentReal, linkTarget.replaceAll("\\", "/"))
    if (!isRealSubpathOrEqual(rootReal, candidateTarget)) {
      throw new HandoffRouteSecurityError(
        422,
        "InvalidHandoffBundleError",
        `Symlink '${label}' escapes workspace root.`
      )
    }
    const deepResolved = resolveDeepestExistingRealpath(candidateTarget)
    if (!isRealSubpathOrEqual(rootReal, deepResolved)) {
      throw new HandoffRouteSecurityError(
        422,
        "InvalidHandoffBundleError",
        `Symlink '${label}' resolves outside workspace root.`
      )
    }
  }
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
        throw new HandoffRouteSecurityError(
          422,
          "InvalidHandoffBundleError",
          `Working tree contains forbidden Git metadata segment '${name}'.`
        )
      }
      const entryAbs = path.join(dirAbs, name)
      const relPath = validateSafeRelativeHandoffPath(
        path.relative(rootReal, entryAbs).replaceAll("\\", "/"),
        "worktree"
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
        if (cumulativeBytes > maxBytes) {
          throw new HandoffRouteSecurityError(
            413,
            "PayloadTooLargeError",
            `Extracted working tree exceeds ${maxBytes} byte limit.`
          )
        }
        continue
      }
      if (lst.isDirectory()) {
        walk(entryAbs, false)
        continue
      }
      if (lst.isFile()) {
        cumulativeBytes += lst.size
        if (cumulativeBytes > maxBytes) {
          throw new HandoffRouteSecurityError(
            413,
            "PayloadTooLargeError",
            `Extracted working tree exceeds ${maxBytes} byte limit.`
          )
        }
      }
    }
  }
  walk(rootReal, true)
  return cumulativeBytes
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

function readGitBlobsBatch(cwd: string, shas: ReadonlyArray<string>): ReadonlyMap<string, Buffer> {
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
      timeout: GIT_BUNDLE_TIMEOUT_MS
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

function assertCleanSecrets(rawText: string, sourceLabel: string): void {
  if (rawText.length === 0) return
  const verdict = scanAtifForSecrets(rawText)
  if (!verdict.ok) {
    // Redacted / non-leaking message: reports rule, file, and line ONLY (never the matched secret value!)
    throw new HandoffRouteSecurityError(
      422,
      "SecretDetectedError",
      `Refusing to export handoff bundle: unredacted credential (${verdict.rule}) detected in '${sourceLabel}' on line ${verdict.line}.`,
      {
        reason: "secret_detected",
        secretRule: verdict.rule,
        secretFile: sourceLabel,
        secretLine: verdict.line
      }
    )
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
  if (buf.includes(0x00)) {
    const strippedBytes: Array<number> = []
    for (let i = 0; i < buf.byteLength; i += 1) {
      const b = buf[i]!
      if (b !== 0x00) strippedBytes.push(b)
    }
    if (strippedBytes.length > 0) {
      assertCleanSecrets(Buffer.from(strippedBytes).toString("utf8"), sourceLabel)
    }
    if (buf.byteLength >= 4) {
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
}

function readGitBlobSizesBatch(cwd: string, shas: ReadonlyArray<string>): ReadonlyMap<string, number> {
  const unique = [...new Set(shas.filter((s) => s.length > 0))]
  const out = new Map<string, number>()
  if (unique.length === 0) return out
  try {
    const raw = execFileSync(
      "git",
      [...HERMETIC_GIT_CONFIG_ARGS, "cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
      {
        cwd,
        input: Buffer.from(`${unique.join("\n")}\n`, "utf8"),
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        maxBuffer: 16 * 1024 * 1024,
        timeout: GIT_BUNDLE_TIMEOUT_MS
      }
    )
    for (const line of raw.split("\n")) {
      const parts = line.trim().split(" ")
      if (parts.length >= 3 && parts[1] === "blob") {
        const sz = Number.parseInt(parts[2]!, 10)
        if (Number.isFinite(sz) && sz >= 0) {
          out.set(parts[0]!, sz)
        }
      }
    }
  } catch {
    // Ignore empty/unreachable batch-check failures
  }
  return out
}

function auditGitIndexConfinementAndSize(
  repoRealRoot: string,
  maxBytes: number,
  options?: { readonly scanStagedBlobsForSecrets?: boolean | undefined }
): void {
  const lsStage = runGitBundleBufferSync(repoRealRoot, ["ls-files", "-s", "-z"], {
    allowNonZero: true
  })
  if (lsStage.status !== 0) return

  const indexEntries: Array<{
    readonly mode: string
    readonly sha: string
    readonly relPath: string
  }> = []
  for (const rawItem of splitNullDelimitedPaths(lsStage.stdout)) {
    const tabIdx = rawItem.indexOf("\t")
    if (tabIdx < 0) continue
    const meta = rawItem.slice(0, tabIdx).trim().split(/\s+/)
    const mode = meta[0] ?? ""
    const sha = meta[1] ?? ""
    const cleanRel = validateSafeRelativeHandoffPath(rawItem.slice(tabIdx + 1), "index")
    indexEntries.push({ mode, sha, relPath: cleanRel })
  }
  if (indexEntries.length === 0) return

  const allShas = indexEntries.map((e) => e.sha).filter((s) => s.length > 0)
  const sizeBySha = readGitBlobSizesBatch(repoRealRoot, allShas)
  let cumulativeIndexBytes = 0
  for (const entry of indexEntries) {
    cumulativeIndexBytes += sizeBySha.get(entry.sha) ?? 0
    if (cumulativeIndexBytes > maxBytes) {
      throw new HandoffRouteSecurityError(
        413,
        "PayloadTooLargeError",
        `Staged Git index exceeds ${maxBytes} byte extracted workspace limit (${cumulativeIndexBytes} bytes).`
      )
    }
  }

  const shasToRead = new Set<string>()
  for (const entry of indexEntries) {
    if (entry.mode === "120000" && entry.sha) {
      shasToRead.add(entry.sha)
    } else if (options?.scanStagedBlobsForSecrets && entry.sha) {
      shasToRead.add(entry.sha)
    }
  }
  if (shasToRead.size === 0) return

  const blobs = readGitBlobsBatch(repoRealRoot, [...shasToRead])
  for (const entry of indexEntries) {
    const blob = blobs.get(entry.sha)
    if (entry.mode === "120000") {
      const linkTarget = (blob ?? Buffer.alloc(0)).toString("utf8")
      assertLexicalLinkTargetConfined(entry.relPath, linkTarget, `index:${entry.relPath}`)
      const linkAbs = path.join(repoRealRoot, entry.relPath)
      const resolvedDest = path.resolve(path.dirname(linkAbs), linkTarget)
      const deepReal = resolveDeepestExistingRealpath(resolvedDest)
      if (!isRealSubpathOrEqual(repoRealRoot, deepReal)) {
        throw new HandoffRouteSecurityError(
          422,
          "InvalidHandoffBundleError",
          `Staged symlink '${entry.relPath}' resolves outside workspace root.`
        )
      }
      if (options?.scanStagedBlobsForSecrets) {
        assertCleanSecrets(linkTarget, `staged:${entry.relPath}`)
      }
    } else if (options?.scanStagedBlobsForSecrets && blob && blob.byteLength > 0) {
      scanBufferForSecrets(blob, `staged:${entry.relPath}`)
    }
  }
}

function resolveAllowedImportCwd(
  requestedCwd: string,
  allowedRoots: ReadonlyArray<string>
):
  | {
      readonly ok: true
      readonly realPath: string
      readonly createdRootDir?: string | undefined
    }
  | {
      readonly ok: false
      readonly status: 400 | 403 | 404
      readonly _tag: string
      readonly message: string
    } {
  if (requestedCwd.includes("\0")) {
    return {
      ok: false,
      status: 400,
      _tag: "InvalidRequestError",
      message: "Body field 'cwd' must not contain NUL bytes"
    }
  }
  let sawNotFound = false
  for (const root of allowedRoots) {
    if (!root) continue
    const confined = confineSessionWorkspacePath(root, requestedCwd)
    if (confined.ok) {
      return { ok: true, realPath: confined.realTarget }
    }
    if (confined.status === 404) {
      sawNotFound = true
    }
  }

  // Allow creating a new confined child directory inside an existing allowedRoot (cleaning it up on failure!)
  for (const root of allowedRoots) {
    if (!root || !fs.existsSync(root)) continue
    let realAllowedRoot: string
    try {
      realAllowedRoot = fs.realpathSync(root)
    } catch {
      continue
    }
    const candidateAbs = path.isAbsolute(requestedCwd)
      ? path.resolve(requestedCwd)
      : path.resolve(realAllowedRoot, requestedCwd)
    let deepTarget: string
    try {
      deepTarget = resolveDeepestExistingRealpath(candidateAbs)
    } catch {
      continue
    }
    if (!isRealSubpathOrEqual(realAllowedRoot, deepTarget)) {
      continue
    }
    if (fs.existsSync(deepTarget)) {
      try {
        const st = fs.statSync(deepTarget)
        if (!st.isDirectory()) continue
        const existingReal = fs.realpathSync(deepTarget)
        if (!isRealSubpathOrEqual(realAllowedRoot, existingReal)) continue
        return {
          ok: true,
          realPath: existingReal
        }
      } catch {
        continue
      }
    }
    // Find the first missing ancestor directory so we can remove the entire newly created subtree on import failure
    let cursor = deepTarget
    let firstMissing = deepTarget
    while (!fs.existsSync(cursor)) {
      firstMissing = cursor
      const parent = path.dirname(cursor)
      if (parent === cursor) break
      cursor = parent
    }
    try {
      fs.mkdirSync(deepTarget, { recursive: true })
      const createdReal = fs.realpathSync(deepTarget)
      if (!isRealSubpathOrEqual(realAllowedRoot, createdReal)) {
        fs.rmSync(firstMissing, { recursive: true, force: true })
        continue
      }
      return {
        ok: true,
        realPath: createdReal,
        createdRootDir: firstMissing
      }
    } catch {
      try {
        fs.rmSync(firstMissing, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup
      }
    }
  }

  if (sawNotFound && !path.isAbsolute(requestedCwd)) {
    return {
      ok: false,
      status: 404,
      _tag: "NotFoundError",
      message: "Target workspace directory does not exist"
    }
  }
  return {
    ok: false,
    status: 403,
    _tag: "ForbiddenError",
    message: "Target 'cwd' escapes allowed workspace roots"
  }
}

function assertNoSymlinkSegmentsWithinRoot(
  realRoot: string,
  relPath: string
):
  | { readonly ok: true; readonly targetPath: string }
  | { readonly ok: false; readonly status: 403; readonly message: string } {
  if (!isSafeRelativeHandoffPath(relPath)) {
    return { ok: false, status: 403, message: `Invalid or escaping relative path: ${relPath}` }
  }
  const dest = path.resolve(realRoot, relPath)
  const rootPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`
  if (!dest.startsWith(rootPrefix)) {
    return {
      ok: false,
      status: 403,
      message: `Untracked file path escapes workspace root: ${relPath}`
    }
  }
  const relFromRoot = path.relative(realRoot, dest)
  const segments = relFromRoot.split(path.sep)
  let current = realRoot
  for (const segment of segments) {
    if (segment.toLowerCase() === ".git" || /^git~\d+$/i.test(segment)) {
      return {
        ok: false,
        status: 403,
        message: `Forbidden Git metadata path segment: ${segment}`
      }
    }
    current = path.join(current, segment)
    let st: fs.Stats
    try {
      st = fs.lstatSync(current)
    } catch {
      // Remaining segments do not exist yet; also verify deepest realpath confinement
      try {
        const deepReal = resolveDeepestExistingRealpath(dest)
        if (!isRealSubpathOrEqual(realRoot, deepReal)) {
          return {
            ok: false,
            status: 403,
            message: `Untracked file path resolves outside workspace root: ${relPath}`
          }
        }
      } catch (err) {
        return {
          ok: false,
          status: 403,
          message: err instanceof Error ? err.message : "Symlink resolution failed"
        }
      }
      return { ok: true, targetPath: dest }
    }
    if (st.isSymbolicLink()) {
      return { ok: false, status: 403, message: `Refusing to write through symlink: ${relPath}` }
    }
  }
  return { ok: true, targetPath: dest }
}

function inspectGitCheckoutStatus(cwd: string): {
  readonly branch: string
  readonly headSha: string
  readonly staged: ReadonlyArray<string>
  readonly unstaged: ReadonlyArray<string>
  readonly untracked: ReadonlyArray<string>
  readonly dirty: boolean
} {
  const branchRes = runGitBundleBufferSync(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], {
    allowNonZero: true
  })
  const headRes = runGitBundleBufferSync(cwd, ["rev-parse", "HEAD"], { allowNonZero: true })
  const branch = branchRes.status === 0 ? branchRes.stdout.toString("utf8").trim() : "main"
  const headSha = headRes.status === 0 ? headRes.stdout.toString("utf8").trim() : ""
  const porcelain = runGitBundleSync(cwd, ["status", "--porcelain=v1"])
  const staged: Array<string> = []
  const unstaged: Array<string> = []
  const untracked: Array<string> = []
  for (const line of porcelain.split(/\r?\n/)) {
    if (line.length < 4) continue
    const x = line[0]!
    const y = line[1]!
    const filePath = line.slice(3).trim()
    if (x === "?" && y === "?") {
      untracked.push(filePath)
    } else {
      if (x !== " ") staged.push(filePath)
      if (y !== " ") unstaged.push(filePath)
    }
  }
  return {
    branch,
    headSha,
    staged,
    unstaged,
    untracked,
    dirty: staged.length > 0 || unstaged.length > 0 || untracked.length > 0
  }
}

function isValidBundleRefName(ref: string): boolean {
  if (!ref || ref.length > 180) return false
  if (ref.startsWith("-") || ref.includes("..") || ref.includes("\0") || /\s/.test(ref)) {
    return false
  }
  for (const seg of ref.split("/")) {
    if (seg.toLowerCase() === ".git" || /^git~\d+$/i.test(seg) || seg.endsWith(".lock")) {
      return false
    }
  }
  return /^[A-Za-z0-9._/-]+$/.test(ref)
}

function inspectAndAuditFetchedRefTree(cwd: string, refName: string, maxBytes: number): number {
  const lsRes = runGitBundleBufferSync(cwd, ["ls-tree", "-r", "-l", "-z", refName])
  const entries = parseNullDelimitedLsTree(lsRes.stdout)
  let cumulativeTreeBytes = 0
  const symlinkShas: Array<string> = []

  for (const item of entries) {
    validateSafeRelativeHandoffPath(item.path, `bundle:${refName}`)
    // Every path entry counts toward `maxBytes` even if pointing to an identical blob SHA (multi-path amplification guard!)
    cumulativeTreeBytes += item.size
    if (cumulativeTreeBytes > maxBytes) {
      throw new HandoffRouteSecurityError(
        413,
        "PayloadTooLargeError",
        `Fetched Git tree exceeds ${maxBytes} byte extracted workspace limit (${cumulativeTreeBytes} bytes).`
      )
    }
    if (item.mode === "120000" && item.sha) {
      symlinkShas.push(item.sha)
    }
  }

  if (symlinkShas.length > 0) {
    const symlinkBlobs = readGitBlobsBatch(cwd, symlinkShas)
    for (const item of entries) {
      if (item.mode !== "120000") continue
      const linkTarget = (symlinkBlobs.get(item.sha) ?? Buffer.alloc(0)).toString("utf8")
      assertLexicalLinkTargetConfined(item.path, linkTarget, `bundle:${item.path}`)
    }
  }

  return cumulativeTreeBytes
}

function scanRepositoryHeadForSecrets(repoCwd: string): void {
  const headProbe = runGitBundleBufferSync(repoCwd, ["rev-parse", "--verify", "HEAD"], {
    allowNonZero: true
  })
  if (headProbe.status !== 0) return

  const headTreeEntries = parseNullDelimitedLsTree(
    runGitBundleBufferSync(repoCwd, ["ls-tree", "-r", "-l", "-z", "HEAD"]).stdout
  )
  let headTreeBytes = 0
  for (const item of headTreeEntries) {
    validateSafeRelativeHandoffPath(item.path, "HEAD")
    headTreeBytes += item.size
    if (headTreeBytes > MAX_EXTRACTED_WORKTREE_BYTES) {
      throw new HandoffRouteSecurityError(
        413,
        "PayloadTooLargeError",
        `HEAD working tree exceeds ${MAX_EXTRACTED_WORKTREE_BYTES} byte limit.`
      )
    }
  }

  const revObjectsText = runGitBundleBufferSync(
    repoCwd,
    ["rev-list", "--objects", "HEAD"],
    { allowNonZero: true }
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

  const allBlobShas = [...headTreeEntries.map((e) => e.sha), ...revObjectLabelBySha.keys()]
  const blobMap = readGitBlobsBatch(repoCwd, allBlobShas)
  const scannedShas = new Set<string>()

  for (const item of headTreeEntries) {
    const cleanRel = validateSafeRelativeHandoffPath(item.path, "HEAD")
    const blobBuf = blobMap.get(item.sha)
    if (item.mode === "120000") {
      const linkTarget = (blobBuf ?? Buffer.alloc(0)).toString("utf8")
      assertLexicalLinkTargetConfined(cleanRel, linkTarget, `HEAD:${cleanRel}`)
      assertCleanSecrets(linkTarget, `HEAD:${cleanRel}`)
      scannedShas.add(item.sha)
      continue
    }
    if (blobBuf && blobBuf.byteLength > 0) {
      scanBufferForSecrets(blobBuf, `HEAD:${cleanRel}`)
      scannedShas.add(item.sha)
    }
  }

  for (const [objSha, objPath] of revObjectLabelBySha.entries()) {
    if (scannedShas.has(objSha)) continue
    const blobBuf = blobMap.get(objSha)
    if (blobBuf && blobBuf.byteLength > 0) {
      scannedShas.add(objSha)
      scanBufferForSecrets(blobBuf, `commit-history:${objPath}`)
    }
  }
}

export const handleHandoffBundleRoutesEffect = (options: {
  readonly pathname: string
  readonly defaultDirectory: string
  readonly corsHeaders: Readonly<Record<string, string>>
  readonly pauseSourceTriggers?: ((sessionId: string) => Effect.Effect<void>) | undefined
}): Effect.Effect<
  HttpServerResponse.HttpServerResponse | null,
  never,
  HttpServerRequest.HttpServerRequest | SessionHost
> =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const host = yield* SessionHost
    const { pathname, defaultDirectory, corsHeaders: cors } = options

    const replyJson = (status: number, payload: Record<string, unknown>) =>
      HttpServerResponse.jsonUnsafe(payload, {
        status,
        headers: { "cache-control": "no-store", ...cors }
      })

    if (/^\/(?:api\/)?session\/import-bundle$/.test(pathname) && req.method === "POST") {
      const contentType = typeof req.headers["content-type"] === "string" ? req.headers["content-type"].toLowerCase() : ""
      const isCshmBody = contentType.includes("application/x-coalesce-cshm")
      let invalidCshm = false
      const body = yield* req.arrayBuffer.pipe(
        Effect.map((buf) => {
          if (buf.byteLength === 0) return {} as Record<string, unknown>
          let jsonBytes: Uint8Array = new Uint8Array(buf)
          if (isCshmBody) {
            const decoded = decodeCoalesceShmFrame(jsonBytes)
            if (!decoded) {
              invalidCshm = true
              return {} as Record<string, unknown>
            }
            jsonBytes = decoded.payload
          }
          try {
            const parsed: unknown = JSON.parse(new TextDecoder().decode(jsonBytes))
            return parsed && typeof parsed === "object" && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : ({} as Record<string, unknown>)
          } catch {
            return {} as Record<string, unknown>
          }
        }),
        Effect.orElseSucceed(() => ({} as Record<string, unknown>))
      )
      if (invalidCshm) {
        return replyJson(400, {
          ok: false,
          _tag: "InvalidRequestError",
          field: "cshmFrame",
          message: "Invalid or tampered CoalesceBinaryPort CSHM frame"
        })
      }
      const bundleBase64 =
        typeof body["bundleBase64"] === "string" ? body["bundleBase64"].trim() : ""
      const targetCwdRaw = typeof body["cwd"] === "string" ? body["cwd"].trim() : defaultDirectory
      const requestedRef =
        typeof body["targetRef"] === "string" && body["targetRef"].trim().length > 0
          ? body["targetRef"].trim()
          : `refs/heads/handoff/${Date.now().toString(36)}`
      if (!bundleBase64) {
        return replyJson(400, {
          _tag: "InvalidRequestError",
          field: "bundleBase64",
          message: "Body field 'bundleBase64' is required"
        })
      }
      if (!isValidBundleRefName(requestedRef)) {
        return replyJson(400, {
          _tag: "InvalidRequestError",
          field: "targetRef",
          message: "Body field 'targetRef' is invalid"
        })
      }
      const bundleBytes = Buffer.from(bundleBase64, "base64")
      if (bundleBytes.byteLength === 0 || bundleBytes.byteLength > MAX_HANDOFF_BUNDLE_BYTES) {
        return replyJson(400, {
          _tag: "InvalidRequestError",
          field: "bundleBase64",
          message: "Bundle payload is empty or exceeds maximum allowed size"
        })
      }
      const allSessions = yield* host.listSessions().pipe(Effect.orElseSucceed(() => []))
      const allowedRoots = Array.from(
        new Set<string>([defaultDirectory, ...allSessions.map((s) => s.cwd).filter(Boolean)])
      )
      const confinedCwd = resolveAllowedImportCwd(targetCwdRaw, allowedRoots)
      if (!confinedCwd.ok) {
        return replyJson(confinedCwd.status, {
          ok: false,
          _tag: confinedCwd._tag,
          field: "cwd",
          message: confinedCwd.message
        })
      }
      const targetResolved = confinedCwd.realPath
      const createdRootDir = confinedCwd.createdRootDir
      const cleanupCreatedDirOnFailure = (): void => {
        if (createdRootDir) {
          try {
            fs.rmSync(createdRootDir, { recursive: true, force: true })
          } catch {
            // Best-effort cleanup
          }
        }
      }

      const stagedPatchBase64 =
        typeof body["stagedPatchBase64"] === "string" ? body["stagedPatchBase64"].trim() : ""
      const unstagedPatchBase64 =
        typeof body["unstagedPatchBase64"] === "string" ? body["unstagedPatchBase64"].trim() : ""
      const rawUntrackedFiles = body["untrackedFiles"]
      const decodedUntracked: Array<{ readonly relPath: string; readonly bytes: Buffer }> = []
      const stagedPatchBytes = stagedPatchBase64
        ? Buffer.from(stagedPatchBase64, "base64")
        : Buffer.alloc(0)
      const unstagedPatchBytes = unstagedPatchBase64
        ? Buffer.from(unstagedPatchBase64, "base64")
        : Buffer.alloc(0)

      // Validate staged & unstaged patch headers/symlinks/binary-sizes BEFORE touching Git or the working tree!
      let stagedPatchInfo: ParsedSafeGitPatchInfo
      let unstagedPatchInfo: ParsedSafeGitPatchInfo
      try {
        stagedPatchInfo = assertSafeGitPatchPaths(
          stagedPatchBytes,
          "stagedPatch",
          MAX_EXTRACTED_WORKTREE_BYTES
        )
        unstagedPatchInfo = assertSafeGitPatchPaths(
          unstagedPatchBytes,
          "unstagedPatch",
          MAX_EXTRACTED_WORKTREE_BYTES
        )
      } catch (err) {
        cleanupCreatedDirOnFailure()
        if (err instanceof HandoffRouteSecurityError) {
          return replyJson(err.status, {
            ok: false,
            _tag: err._tag,
            message: err.message,
            ...err.extra
          })
        }
        return replyJson(422, {
          ok: false,
          _tag: "InvalidHandoffBundleError",
          message: "Unsafe git patch payload"
        })
      }

      let totalDirtyBytes = stagedPatchBytes.byteLength + unstagedPatchBytes.byteLength
      if (rawUntrackedFiles !== undefined) {
        if (!Array.isArray(rawUntrackedFiles)) {
          cleanupCreatedDirOnFailure()
          return replyJson(400, {
            ok: false,
            _tag: "InvalidRequestError",
            field: "untrackedFiles",
            message: "Body field 'untrackedFiles' must be an array"
          })
        }
        for (const item of rawUntrackedFiles) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            cleanupCreatedDirOnFailure()
            return replyJson(400, {
              ok: false,
              _tag: "InvalidRequestError",
              field: "untrackedFiles",
              message:
                "Each entry in 'untrackedFiles' must be an object with 'path' and 'contentBase64'"
            })
          }
          const rec = item as Record<string, unknown>
          const relPath = typeof rec["path"] === "string" ? rec["path"] : ""
          const contentBase64 =
            typeof rec["contentBase64"] === "string" ? rec["contentBase64"] : null
          if (!isSafeRelativeHandoffPath(relPath) || contentBase64 === null) {
            cleanupCreatedDirOnFailure()
            return replyJson(403, {
              ok: false,
              _tag: "ForbiddenError",
              field: "untrackedFiles",
              message: "Invalid or escaping untracked file path"
            })
          }
          const bytes = Buffer.from(contentBase64, "base64")
          totalDirtyBytes += bytes.byteLength
          decodedUntracked.push({ relPath: relPath.replaceAll("\\", "/"), bytes })
        }
      }
      if (totalDirtyBytes > MAX_DIRTY_HANDOFF_BYTES) {
        cleanupCreatedDirOnFailure()
        return HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            _tag: "PayloadTooLargeError",
            message: "Dirty worktree payload exceeds 10 MiB limit"
          },
          { status: 413, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      for (const entry of decodedUntracked) {
        const safety = assertNoSymlinkSegmentsWithinRoot(targetResolved, entry.relPath)
        if (!safety.ok) {
          cleanupCreatedDirOnFailure()
          return HttpServerResponse.jsonUnsafe(
            {
              ok: false,
              _tag: "ForbiddenError",
              field: "untrackedFiles",
              message: safety.message
            },
            { status: safety.status, headers: { "cache-control": "no-store", ...cors } }
          )
        }
      }

      const importResult = yield* Effect.try(() => {
        let initializedFreshGitRepo = false
        if (createdRootDir && !fs.existsSync(path.join(targetResolved, ".git"))) {
          runGitBundleSync(targetResolved, ["init"])
          initializedFreshGitRepo = true
        }
        const status = inspectGitCheckoutStatus(targetResolved)
        const activePeers = allSessions.filter(
          (s) =>
            path.resolve(s.cwd) === targetResolved &&
            (s.status === "running" || s.status === "waiting_approval")
        )
        if (status.dirty && activePeers.length > 0) {
          return {
            status: 409 as const,
            body: {
              ok: false,
              _tag: "DirtyCheckoutConflictError",
              cwd: targetResolved,
              activeSessionIds: activePeers.map((s) => s.id),
              message: "Cannot import bundle into a dirty checkout shared by an active session"
            }
          }
        }
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-import-bundle-"))
        const bundlePath = path.join(tmpDir, "import.bundle")
        const verifyRef = `refs/psionic-handoff-verify/${crypto.randomBytes(8).toString("hex")}`
        const gitIndexPath = path.join(targetResolved, ".git", "index")
        const priorGitIndexBytes =
          !createdRootDir && fs.existsSync(gitIndexPath)
            ? fs.readFileSync(gitIndexPath)
            : undefined
        const priorRefProbe = !createdRootDir
          ? runGitBundleBufferSync(targetResolved, ["rev-parse", "--verify", requestedRef], {
              allowNonZero: true
            })
          : { status: 1, stdout: Buffer.alloc(0), stderr: "" }
        const priorRequestedRefSha =
          priorRefProbe.status === 0 ? priorRefProbe.stdout.toString("utf8").trim() : undefined
        type WorktreePathSnapshot =
          | { readonly existed: false }
          | { readonly existed: true; readonly kind: "symlink"; readonly linkTarget: string }
          | {
              readonly existed: true
              readonly kind: "file"
              readonly mode: number
              readonly bytes: Buffer
            }
        const preImportWorktreeSnapshots = new Map<string, WorktreePathSnapshot>()
        if (!createdRootDir) {
          const candidateRelPaths = new Set<string>([
            ...stagedPatchInfo.touchedPaths,
            ...unstagedPatchInfo.touchedPaths,
            ...decodedUntracked.map((u) => u.relPath)
          ])
          for (const relPath of candidateRelPaths) {
            const absPath = path.join(targetResolved, relPath)
            try {
              const st = fs.lstatSync(absPath)
              if (st.isSymbolicLink()) {
                preImportWorktreeSnapshots.set(relPath, {
                  existed: true,
                  kind: "symlink",
                  linkTarget: fs.readlinkSync(absPath)
                })
              } else if (st.isFile() && st.size <= MAX_EXTRACTED_WORKTREE_BYTES) {
                preImportWorktreeSnapshots.set(relPath, {
                  existed: true,
                  kind: "file",
                  mode: st.mode,
                  bytes: fs.readFileSync(absPath)
                })
              }
            } catch {
              preImportWorktreeSnapshots.set(relPath, { existed: false })
            }
          }
        }
        let mutatedExistingIndex = false
        let mutatedExistingRef = false
        let appliedUnstagedPatchPath: string | undefined
        let mutatedWorktreePaths = false
        try {
          fs.writeFileSync(bundlePath, bundleBytes)
          runGitBundleSync(targetResolved, ["bundle", "verify", bundlePath])
          runGitBundleSync(targetResolved, ["fetch", "--no-tags", bundlePath, `HEAD:${verifyRef}`])

          // Inspect fetched tree BEFORE updating targetRef or applying patches (50 MiB cap + 120000 symlink escape guard)
          const fetchedTreeBytes = inspectAndAuditFetchedRefTree(
            targetResolved,
            verifyRef,
            MAX_EXTRACTED_WORKTREE_BYTES
          )
          const effectiveDirtyBytes =
            Math.max(stagedPatchBytes.byteLength, stagedPatchInfo.declaredBinaryBytes) +
            Math.max(unstagedPatchBytes.byteLength, unstagedPatchInfo.declaredBinaryBytes) +
            decodedUntracked.reduce((acc, item) => acc + item.bytes.byteLength, 0)
          if (fetchedTreeBytes + effectiveDirtyBytes > MAX_EXTRACTED_WORKTREE_BYTES) {
            throw new HandoffRouteSecurityError(
              413,
              "PayloadTooLargeError",
              `Combined bundle tree and dirty payload exceed ${MAX_EXTRACTED_WORKTREE_BYTES} byte limit.`
            )
          }

          mutatedExistingRef = !createdRootDir
          runGitBundleSync(targetResolved, ["update-ref", requestedRef, verifyRef])
          if (initializedFreshGitRepo) {
            const checkoutBranch = requestedRef.startsWith("refs/heads/")
              ? requestedRef.slice("refs/heads/".length)
              : "handoff-import"
            runGitBundleSync(targetResolved, ["checkout", "-B", checkoutBranch, requestedRef])
          }

          let stagedApplied = false
          if (stagedPatchBytes.byteLength > 0) {
            const stagedPatchPath = path.join(tmpDir, "staged.patch")
            fs.writeFileSync(stagedPatchPath, stagedPatchBytes)
            mutatedExistingIndex = !createdRootDir
            runGitBundleSync(targetResolved, ["apply", "--cached", "--binary", stagedPatchPath])
            auditGitIndexConfinementAndSize(targetResolved, MAX_EXTRACTED_WORKTREE_BYTES)
            stagedApplied = true
          }
          let unstagedApplied = false
          if (unstagedPatchBytes.byteLength > 0) {
            const unstagedPatchPath = path.join(tmpDir, "unstaged.patch")
            fs.writeFileSync(unstagedPatchPath, unstagedPatchBytes)
            mutatedWorktreePaths = !createdRootDir
            runGitBundleSync(targetResolved, ["apply", "--binary", unstagedPatchPath])
            appliedUnstagedPatchPath = unstagedPatchPath
            unstagedApplied = true
          }
          let untrackedRestored = 0
          for (const entry of decodedUntracked) {
            const safety = assertNoSymlinkSegmentsWithinRoot(targetResolved, entry.relPath)
            if (!safety.ok) {
              throw new HandoffRouteSecurityError(403, "ForbiddenError", safety.message)
            }
            const parentDir = path.dirname(safety.targetPath)
            fs.mkdirSync(parentDir, { recursive: true })
            const parentReal = fs.realpathSync(parentDir)
            if (!isRealSubpathOrEqual(targetResolved, parentReal)) {
              throw new HandoffRouteSecurityError(
                422,
                "InvalidHandoffBundleError",
                "Untracked file parent directory escapes workspace root."
              )
            }
            mutatedWorktreePaths = !createdRootDir
            fs.writeFileSync(safety.targetPath, entry.bytes)
            untrackedRestored += 1
          }

          // Final post-materialization working-tree audit (50 MiB cap + symlink realpath confinement + .Git guard)
          auditMaterializedWorkingTree(targetResolved, MAX_EXTRACTED_WORKTREE_BYTES)

          return {
            status: 200 as const,
            body: {
              ok: true,
              cwd: targetResolved,
              targetRef: requestedRef,
              dirty: status.dirty,
              bundleBytes: bundleBytes.byteLength,
              stagedApplied,
              unstagedApplied,
              untrackedRestored
            }
          }
        } catch (err) {
          if (!createdRootDir) {
            if (appliedUnstagedPatchPath) {
              runGitBundleBufferSync(
                targetResolved,
                ["apply", "-R", "--binary", appliedUnstagedPatchPath],
                { allowNonZero: true }
              )
            }
            if (mutatedWorktreePaths) {
              for (const [relPath, snap] of preImportWorktreeSnapshots.entries()) {
                const absPath = path.join(targetResolved, relPath)
                try {
                  fs.rmSync(absPath, { recursive: true, force: true })
                  if (snap.existed) {
                    fs.mkdirSync(path.dirname(absPath), { recursive: true })
                    if (snap.kind === "symlink") {
                      fs.symlinkSync(snap.linkTarget, absPath)
                    } else {
                      fs.writeFileSync(absPath, snap.bytes, { mode: snap.mode })
                    }
                  }
                } catch {
                  // Best-effort worktree file restoration
                }
              }
            }
            if (mutatedExistingIndex) {
              try {
                if (priorGitIndexBytes !== undefined) {
                  fs.writeFileSync(gitIndexPath, priorGitIndexBytes)
                } else {
                  fs.rmSync(gitIndexPath, { force: true })
                }
              } catch {
                // Best-effort index rollback
              }
            }
            if (mutatedExistingRef) {
              if (priorRequestedRefSha) {
                runGitBundleBufferSync(
                  targetResolved,
                  ["update-ref", requestedRef, priorRequestedRefSha],
                  { allowNonZero: true }
                )
              } else {
                runGitBundleBufferSync(targetResolved, ["update-ref", "-d", requestedRef], {
                  allowNonZero: true
                })
              }
            }
          }
          throw err
        } finally {
          runGitBundleBufferSync(targetResolved, ["update-ref", "-d", verifyRef], {
            allowNonZero: true
          })
          fs.rmSync(tmpDir, { recursive: true, force: true })
        }
      }).pipe(
        Effect.catch((err) =>
          Effect.sync(() => {
            cleanupCreatedDirOnFailure()
            const secErr = unwrapHandoffRouteSecurityError(err)
            if (secErr) {
              return {
                status: secErr.status,
                body: {
                  ok: false,
                  _tag: secErr._tag,
                  error: secErr.message,
                  message: secErr.message,
                  ...secErr.extra
                }
              }
            }
            const errMsg = unwrapUnknownErrorMessage(err)
            return {
              status: 400 as const,
              body: {
                ok: false,
                error: errMsg
              }
            }
          })
        )
      )
      return HttpServerResponse.jsonUnsafe(importResult.body, {
        status: importResult.status,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    const handoffBundleMatch = /^\/(?:api\/)?session\/([^/]+)\/handoff-bundle$/.exec(pathname)
    if (handoffBundleMatch && req.method === "POST") {
      const sessionId = decodeURIComponent(handoffBundleMatch[1]!)
      const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
      if (sessionOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "SessionNotFoundError",
            sessionID: sessionId,
            message: "Session not found"
          },
          { status: 404, headers: { "cache-control": "no-store", ...cors } }
        )
      }
      const session = sessionOpt.value
      if (options.pauseSourceTriggers) {
        yield* options.pauseSourceTriggers(session.id).pipe(Effect.orElseSucceed(() => undefined))
      }
      const sessionCwd = fs.existsSync(session.cwd)
        ? fs.realpathSync(session.cwd)
        : path.resolve(session.cwd)
      const allSessions = yield* host.listSessions().pipe(Effect.orElseSucceed(() => []))
      const bundleResult = yield* Effect.try(() => {
        const status = inspectGitCheckoutStatus(sessionCwd)
        const otherActive = allSessions.filter(
          (s) =>
            s.id !== session.id &&
            (fs.existsSync(s.cwd) ? fs.realpathSync(s.cwd) : path.resolve(s.cwd)) === sessionCwd &&
            (s.status === "running" || s.status === "waiting_approval")
        )
        if (status.dirty && otherActive.length > 0) {
          return {
            status: 409 as const,
            body: {
              ok: false,
              _tag: "DirtyCheckoutConflictError",
              sessionID: session.id,
              cwd: sessionCwd,
              activeSessionIds: otherActive.map((s) => s.id),
              staged: status.staged,
              unstaged: status.unstaged,
              untracked: status.untracked,
              message:
                "Cannot export handoff bundle while another active session shares a dirty checkout"
            }
          }
        }

        // 1. Audit working tree confinement & size cap upfront
        auditMaterializedWorkingTree(sessionCwd, MAX_EXTRACTED_WORKTREE_BYTES)

        // 2. Fail-closed secret scan across HEAD tree & reachable commit blobs BEFORE creating bundle!
        scanRepositoryHeadForSecrets(sessionCwd)

        // 3. Audit `.git/index` symlink confinement, 50 MiB cap, AND scan raw staged index blobs
        //    (defeating `git diff --binary` zlib+base85 compression of UTF-16 / NUL-containing secrets!)
        auditGitIndexConfinementAndSize(sessionCwd, MAX_EXTRACTED_WORKTREE_BYTES, {
          scanStagedBlobsForSecrets: true
        })

        const stagedPatchBytes = runGitBundleBufferSync(sessionCwd, [
          "diff",
          "--cached",
          "--binary",
          "--full-index"
        ]).stdout
        const unstagedPatchBytes = runGitBundleBufferSync(sessionCwd, [
          "diff",
          "--binary",
          "--full-index"
        ]).stdout
        assertSafeGitPatchPaths(stagedPatchBytes, "stagedPatch")
        assertSafeGitPatchPaths(unstagedPatchBytes, "unstagedPatch")
        scanBufferForSecrets(stagedPatchBytes, "staged-diff")
        scanBufferForSecrets(unstagedPatchBytes, "unstaged-diff")

        // 4. Scan raw unstaged modified tracked worktree files directly from disk (defeating binary-diff compression!)
        const unstagedPathsRaw = runGitBundleBufferSync(sessionCwd, [
          "diff",
          "--name-only",
          "--no-renames",
          "-z"
        ]).stdout
        for (const relPath of splitNullDelimitedPaths(unstagedPathsRaw)) {
          if (!relPath) continue
          const cleanRel = validateSafeRelativeHandoffPath(relPath, "unstaged-worktree")
          const confined = confineSessionWorkspacePath(sessionCwd, cleanRel)
          if (!confined.ok) {
            throw new HandoffRouteSecurityError(
              422,
              "InvalidHandoffBundleError",
              `Unstaged tracked file '${cleanRel}' escapes session workspace.`
            )
          }
          let st: fs.Stats
          try {
            st = fs.lstatSync(confined.realTarget)
          } catch {
            continue
          }
          if (st.isSymbolicLink()) {
            const linkTarget = fs.readlinkSync(confined.realTarget)
            assertLexicalLinkTargetConfined(cleanRel, linkTarget, `worktree:${cleanRel}`)
            assertCleanSecrets(linkTarget, `worktree:${cleanRel}`)
          } else if (st.isFile() && st.size > 0) {
            scanBufferForSecrets(fs.readFileSync(confined.realTarget), `worktree:${cleanRel}`)
          }
        }

        let totalDirtyBytes = stagedPatchBytes.byteLength + unstagedPatchBytes.byteLength
        if (totalDirtyBytes > MAX_DIRTY_HANDOFF_BYTES) {
          return {
            status: 413 as const,
            body: {
              ok: false,
              _tag: "PayloadTooLargeError",
              error: "Dirty worktree handoff payload exceeds 10 MiB limit"
            }
          }
        }

        const untrackedRaw = runGitBundleBufferSync(sessionCwd, [
          "ls-files",
          "--others",
          "--exclude-standard",
          "-z"
        ]).stdout
        const untrackedFiles: Array<HandoffUntrackedFile> = []
        for (const relPath of splitNullDelimitedPaths(untrackedRaw)) {
          if (!relPath) continue
          const cleanRel = validateSafeRelativeHandoffPath(relPath, "untracked")
          const confined = confineSessionWorkspacePath(sessionCwd, cleanRel)
          if (!confined.ok) {
            throw new HandoffRouteSecurityError(
              422,
              "InvalidHandoffBundleError",
              `Untracked file '${cleanRel}' escapes session workspace.`
            )
          }
          let lstat: fs.Stats
          try {
            lstat = fs.lstatSync(confined.realTarget)
          } catch {
            continue
          }
          if (!lstat.isFile()) continue
          totalDirtyBytes += lstat.size
          if (totalDirtyBytes > MAX_DIRTY_HANDOFF_BYTES) {
            return {
              status: 413 as const,
              body: {
                ok: false,
                _tag: "PayloadTooLargeError",
                error: "Dirty worktree handoff payload exceeds 10 MiB limit"
              }
            }
          }
          const fileBytes = fs.readFileSync(confined.realTarget)
          scanBufferForSecrets(fileBytes, cleanRel)
          untrackedFiles.push({
            path: cleanRel,
            contentBase64: fileBytes.toString("base64")
          })
        }

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-handoff-bundle-"))
        const bundlePath = path.join(tmpDir, "handoff.bundle")
        try {
          runGitBundleSync(sessionCwd, ["-c", "pack.threads=1", "bundle", "create", bundlePath, "HEAD"])
          const bundleBytes = fs.readFileSync(bundlePath)
          if (bundleBytes.byteLength > MAX_HANDOFF_BUNDLE_BYTES) {
            return {
              status: 413 as const,
              body: {
                ok: false,
                error: "Handoff bundle exceeds maximum allowed size"
              }
            }
          }
          return {
            status: 200 as const,
            body: {
              ok: true,
              sessionID: session.id,
              cwd: sessionCwd,
              branch: status.branch,
              headSha: status.headSha,
              dirty: status.dirty,
              staged: status.staged,
              unstaged: status.unstaged,
              untracked: status.untracked,
              bundleBytes: bundleBytes.byteLength,
              bundleBase64: bundleBytes.toString("base64"),
              stagedPatchBase64:
                stagedPatchBytes.byteLength > 0 ? stagedPatchBytes.toString("base64") : "",
              unstagedPatchBase64:
                unstagedPatchBytes.byteLength > 0 ? unstagedPatchBytes.toString("base64") : "",
              untrackedFiles
            }
          }
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true })
        }
      }).pipe(
        Effect.catch((err) =>
          Effect.sync(() => {
            const secErr = unwrapHandoffRouteSecurityError(err)
            if (secErr) {
              return {
                status: secErr.status,
                body: {
                  ok: false,
                  _tag: secErr._tag,
                  error: secErr.message,
                  message: secErr.message,
                  ...secErr.extra
                }
              }
            }
            const errMsg = unwrapUnknownErrorMessage(err)
            return {
              status: 400 as const,
              body: {
                ok: false,
                error: errMsg
              }
            }
          })
        )
      )
      return HttpServerResponse.jsonUnsafe(bundleResult.body, {
        status: bundleResult.status,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    return null
  })
