/**
 * ACP Client Capability: Policy-Gated Workspace Filesystem (`fs/read_text_file` & `fs/write_text_file`).
 *
 * Security invariants (aligned with `src/sandbox/workspace.ts` & `src/shared/managed-policy.ts`):
 *   - Strictly confines ALL reads and writes to `workspaceRoot`
 *   - Rejects relative `../` traversal, URI-encoded traversal (`%2e%2e`), backslashes,
 *     control characters, and absolute paths outside `workspaceRoot`
 *   - Resolves symlinks (`fs.realpath`) across every ancestor directory and target file,
 *     rejecting any symlink pointing outside `workspaceRoot` or into `.git/`
 *   - Strictly blocks writes to `.git/` (`.git/config`, `.git/hooks/*`, `.git/HEAD`,
 *     `.git` symlink tricks, Windows 8.3 `GIT~1`, etc.) and refuses writing through symlinks
 *   - Enforces `ManagedPolicy` read/write rules (e.g., `maxRuntimeMode === "plan"` or
 *     locked settings block writes) + optional custom policy & write-approval gate
 *   - Supports 1-based `line` and `limit` slicing & strict UTF-8 byte caps on reads
 */
import { randomBytes } from "node:crypto"
import { constants as fsConstants } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"

import { CLIENT_METHODS } from "../_generated/meta.gen.ts"
import type { AcpClient } from "../client.ts"
import { AcpProtocolError, type AcpError } from "../errors.ts"
import { isInsideRealRoot } from "../../sandbox/workspace.ts"
import {
  clampRuntimeModeToPolicy,
  isSettingLockedByPolicy,
  type ManagedPolicyDocument,
  type ManagedPolicySummary,
  type ManagedRuntimeMode
} from "@openagentsinc/shared/managed-policy.ts"
import {
  hasGitMetadataPathSegment,
  isGitMetadataName,
  validateWorkspaceRelativePath,
  WORKSPACE_MAX_FILE_BYTES,
  WORKSPACE_MAX_WRITE_BYTES
} from "@openagentsinc/shared/workspace-core.ts"

// ---- Types ----

export interface AcpWorkspaceFsWriteApprovalRequest {
  readonly sessionId: string
  readonly path: string
  readonly relativePath: string
  readonly contentBytes: number
}

export interface AcpWorkspaceFsPolicyDecision {
  readonly allowed: boolean
  readonly reason?: string | undefined
}

export interface AcpWorkspaceFsOptions {
  readonly workspaceRoot: string
  readonly allowReads?: boolean | undefined
  readonly allowWrites?: boolean | undefined
  readonly createParents?: boolean | undefined
  readonly maxReadBytes?: number | undefined
  readonly maxWriteBytes?: number | undefined
  readonly managedPolicy?: ManagedPolicySummary | ManagedPolicyDocument | null | undefined
  readonly runtimeMode?: ManagedRuntimeMode | undefined
  /**
   * Optional path prefixes or exact relative paths blocked from reads (e.g. `.env`, `.env.local`).
   */
  readonly deniedReadPaths?: ReadonlyArray<string> | undefined
  /**
   * Optional path prefixes or exact relative paths blocked from writes.
   */
  readonly deniedWritePaths?: ReadonlyArray<string> | undefined
  /**
   * Optional custom policy hook evaluated after containment checks.
   */
  readonly evaluatePolicy?:
    | ((input: {
        readonly action: "read" | "write"
        readonly sessionId: string
        readonly relativePath: string
      }) => Effect.Effect<AcpWorkspaceFsPolicyDecision>)
    | undefined
  /**
   * Optional interactive user approval callback invoked before writing to disk.
   */
  readonly requestWriteApproval?:
    | ((
        req: AcpWorkspaceFsWriteApprovalRequest
      ) => Effect.Effect<{ readonly approved: boolean; readonly reason?: string | undefined }>)
    | undefined
}

export interface AcpWorkspaceFsCapability {
  readonly readTextFile: boolean
  readonly writeTextFile: boolean
}

export interface AcpWorkspaceFsAttachment {
  readonly capability: AcpWorkspaceFsCapability
  readonly readTextFile: (params: {
    readonly sessionId: string
    readonly path: string
    readonly line?: number | null | undefined
    readonly limit?: number | null | undefined
  }) => Effect.Effect<{ readonly content: string }, AcpError>
  readonly writeTextFile: (params: {
    readonly sessionId: string
    readonly path: string
    readonly content: string
  }) => Effect.Effect<Record<string, never>, AcpError>
  readonly dispose: Effect.Effect<void>
}

// ---- Policy Helpers ----

const isWriteDisabledByManagedPolicy = (
  policy: ManagedPolicySummary | ManagedPolicyDocument | null | undefined,
  runtimeMode: ManagedRuntimeMode | undefined
): { readonly blocked: boolean; readonly reason?: string | undefined } => {
  const effectiveMode = clampRuntimeModeToPolicy(runtimeMode ?? "ask", policy?.maxRuntimeMode)
  if (effectiveMode === "plan") {
    const org = policy?.organization?.trim()
    return {
      blocked: true,
      reason: org
        ? `File writes are disabled in read-only 'plan' mode by ${org} policy`
        : "File writes are disabled in read-only 'plan' mode"
    }
  }
  if (
    isSettingLockedByPolicy("fs.write", policy?.lockedSettings) ||
    isSettingLockedByPolicy("workspace.write", policy?.lockedSettings)
  ) {
    return {
      blocked: true,
      reason: "File writes are locked by organization managed policy"
    }
  }
  return { blocked: false }
}

const isReadDisabledByManagedPolicy = (
  policy: ManagedPolicySummary | ManagedPolicyDocument | null | undefined
): { readonly blocked: boolean; readonly reason?: string | undefined } => {
  if (
    isSettingLockedByPolicy("fs.read", policy?.lockedSettings) ||
    isSettingLockedByPolicy("workspace.read", policy?.lockedSettings)
  ) {
    return {
      blocked: true,
      reason: "File reads are locked by organization managed policy"
    }
  }
  return { blocked: false }
}

const matchesDeniedPath = (
  relPath: string,
  deniedList: ReadonlyArray<string> | undefined
): boolean => {
  if (!deniedList || deniedList.length === 0) return false
  const normalized = relPath.replace(/^\/+/, "")
  for (const rawEntry of deniedList) {
    const entry = rawEntry.trim().replace(/^\/+/, "").replace(/\/+$/, "")
    if (entry.length === 0) continue
    if (normalized === entry || normalized.startsWith(`${entry}/`)) return true
  }
  return false
}

export const buildWorkspaceFsClientCapability = (
  options: Pick<AcpWorkspaceFsOptions, "allowReads" | "allowWrites" | "managedPolicy" | "runtimeMode">
): AcpWorkspaceFsCapability => {
  const readBlocked = isReadDisabledByManagedPolicy(options.managedPolicy).blocked
  const writeBlocked = isWriteDisabledByManagedPolicy(
    options.managedPolicy,
    options.runtimeMode
  ).blocked
  return {
    readTextFile: options.allowReads !== false && !readBlocked,
    writeTextFile: options.allowWrites !== false && !writeBlocked
  }
}

// ---- Path Confinement & Symlink Escape Defense ----

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

const errnoCodeOf = (err: unknown): string => {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { readonly code?: unknown }).code
    return typeof code === "string" ? code : ""
  }
  return ""
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

/**
 * Converts a raw ACP `path` (relative OR workspace-confined absolute path) into a
 * strictly validated workspace-relative POSIX path, rejecting traversal, outside-root
 * absolutes, control chars, backslashes, and `.git` segments before touching disk.
 */
const normalizeInputToWorkspaceRelativePath = (
  workspaceRoot: string,
  realRoot: string,
  rawPath: string
): Effect.Effect<string, AcpProtocolError> =>
  Effect.suspend(() => {
    if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
      return Effect.fail(AcpProtocolError.invalidParams("Filesystem 'path' must be a non-empty string"))
    }
    if (rawPath.includes("\0") || CONTROL_CHAR_RE.test(rawPath)) {
      return Effect.fail(AcpProtocolError.invalidParams("Path contains invalid control characters"))
    }
    if (rawPath.includes("\\")) {
      return Effect.fail(AcpProtocolError.invalidParams("Backslashes are not permitted in workspace paths"))
    }

    const trimmed = rawPath.trim()
    let candidateRel = trimmed

    if (path.isAbsolute(trimmed)) {
      // Check raw lexical segments for `..` BEFORE normalization so `/ws/sub/../../etc/passwd` is rejected outright
      const rawSegments = trimmed.split("/")
      if (rawSegments.includes("..")) {
        return Effect.fail(AcpProtocolError.invalidParams("Path traversal ('..') is forbidden"))
      }
      const absNormalized = path.resolve(trimmed)
      const resolvedWorkspaceRoot = path.resolve(workspaceRoot)

      if (isInsideRealRoot(realRoot, absNormalized, { allowEqual: false })) {
        candidateRel = path.relative(realRoot, absNormalized).split(path.sep).join("/")
      } else if (isInsideRealRoot(resolvedWorkspaceRoot, absNormalized, { allowEqual: false })) {
        candidateRel = path.relative(resolvedWorkspaceRoot, absNormalized).split(path.sep).join("/")
      } else {
        return Effect.fail(
          AcpProtocolError.invalidParams("Path is outside the session workspace root")
        )
      }
    }

    const validated = validateWorkspaceRelativePath(candidateRel, { allowEmpty: false })
    if (!validated.ok) {
      return Effect.fail(AcpProtocolError.invalidParams(validated.error))
    }
    return Effect.succeed(validated.path)
  })

/**
 * Walks every ancestor segment from `realRoot` down to `relPath` using `lstat` + `realpath`
 * to reject ANY symlink pointing outside `realRoot`, symlink loops (`ELOOP`), or symlinks
 * redirecting into `.git/` metadata.
 */
const verifyAncestorSymlinkConfinement = async (
  realRoot: string,
  relPath: string
): Promise<void> => {
  const segments = relPath.split("/").filter((s) => s.length > 0)
  let current = realRoot
  for (const seg of segments) {
    if (isGitMetadataName(seg)) {
      throw AcpProtocolError.invalidParams("Access to .git metadata is forbidden")
    }
    current = path.join(current, seg)
    let lst
    try {
      lst = await fs.lstat(current)
    } catch (err) {
      const code = errnoCodeOf(err)
      if (code === "ENOENT" || code === "ENOTDIR") {
        // Missing tail segment (valid for new file writes; reads will return not found later)
        return
      }
      if (code === "ELOOP") {
        throw AcpProtocolError.invalidParams("Symlink loop escapes workspace bounds")
      }
      throw err
    }

    if (lst.isSymbolicLink()) {
      let resolved: string
      try {
        resolved = await fs.realpath(current)
      } catch (err) {
        const code = errnoCodeOf(err)
        if (code === "ELOOP") {
          throw AcpProtocolError.invalidParams("Symlink loop escapes workspace bounds")
        }
        // Check symlink target lexically even when dangling
        const linkTarget = await fs.readlink(current).catch(() => "")
        const targetAbs = path.resolve(path.dirname(current), linkTarget)
        if (!isInsideRealRoot(realRoot, targetAbs, { allowEqual: true })) {
          throw AcpProtocolError.invalidParams("Symlink escapes workspace root")
        }
        const targetRel = path.relative(realRoot, targetAbs).split(path.sep).join("/")
        if (hasGitMetadataPathSegment(targetRel)) {
          throw AcpProtocolError.invalidParams("Symlink targets forbidden .git metadata")
        }
        return
      }

      if (!isInsideRealRoot(realRoot, resolved, { allowEqual: true })) {
        throw AcpProtocolError.invalidParams("Symlink escapes workspace root")
      }
      const resolvedRel = path.relative(realRoot, resolved).split(path.sep).join("/")
      if (hasGitMetadataPathSegment(resolvedRel)) {
        throw AcpProtocolError.invalidParams("Symlink targets forbidden .git metadata")
      }
    }
  }
}

// ---- Line Slicing Helper ----

const sliceTextByLineAndLimit = (
  content: string,
  line: number | null | undefined,
  limit: number | null | undefined
): string => {
  if (line == null && limit == null) return content
  if (limit === 0) return ""
  const startLine = line != null && line > 1 ? line : 1
  const lines = content.split("\n")
  const startIndex = startLine - 1
  if (startIndex >= lines.length) return ""
  const endIndex = limit != null ? startIndex + limit : lines.length
  return lines.slice(startIndex, endIndex).join("\n")
}

// ---- Attachment Factory ----

/**
 * Attaches policy-gated `fs/read_text_file` & `fs/write_text_file` handlers to an `AcpClient`.
 */
export const attachAcpWorkspaceFs = (
  client: AcpClient,
  options: AcpWorkspaceFsOptions
): Effect.Effect<AcpWorkspaceFsAttachment, never, Scope.Scope> =>
  Effect.gen(function* () {
    const capability = buildWorkspaceFsClientCapability(options)
    const maxReadBytes = Math.max(1, options.maxReadBytes ?? WORKSPACE_MAX_FILE_BYTES)
    const maxWriteBytes = Math.max(1, options.maxWriteBytes ?? WORKSPACE_MAX_WRITE_BYTES)
    const createParents = options.createParents !== false

    const resolveRealRoot = (): Effect.Effect<string, AcpProtocolError> =>
      Effect.tryPromise({
        try: () => fs.realpath(options.workspaceRoot),
        catch: () =>
          AcpProtocolError.resourceNotFound(
            `Workspace root '${options.workspaceRoot}' is unavailable`
          )
      })

    const readTextFile = (params: {
      readonly sessionId: string
      readonly path: string
      readonly line?: number | null | undefined
      readonly limit?: number | null | undefined
    }): Effect.Effect<{ readonly content: string }, AcpError> =>
      Effect.gen(function* () {
        if (!capability.readTextFile) {
          const policyBlock = isReadDisabledByManagedPolicy(options.managedPolicy)
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              policyBlock.reason ?? "Workspace file reading is disabled"
            )
          )
        }

        if (params.line != null && (!Number.isInteger(params.line) || params.line < 0)) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("fs/read_text_file 'line' must be a non-negative integer")
          )
        }
        if (params.limit != null && (!Number.isInteger(params.limit) || params.limit < 0)) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("fs/read_text_file 'limit' must be a non-negative integer")
          )
        }

        const realRoot = yield* resolveRealRoot()
        const relPath = yield* normalizeInputToWorkspaceRelativePath(
          options.workspaceRoot,
          realRoot,
          params.path
        )

        if (matchesDeniedPath(relPath, options.deniedReadPaths)) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(`Read access to '${relPath}' is denied by policy`)
          )
        }

        if (options.evaluatePolicy) {
          const decision = yield* options.evaluatePolicy({
            action: "read",
            sessionId: params.sessionId,
            relativePath: relPath
          })
          if (!decision.allowed) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams(
                decision.reason ?? `Read access to '${relPath}' denied by policy`
              )
            )
          }
        }

        const content = yield* Effect.tryPromise({
          try: async () => {
            await verifyAncestorSymlinkConfinement(realRoot, relPath)
            const candidate = path.resolve(realRoot, relPath)
            let resolved: string
            try {
              resolved = await fs.realpath(candidate)
            } catch (err) {
              const code = errnoCodeOf(err)
              if (code === "ENOENT") {
                throw AcpProtocolError.resourceNotFound(`File not found: ${relPath}`)
              }
              if (code === "ELOOP") {
                throw AcpProtocolError.invalidParams("Symlink loop escapes workspace bounds")
              }
              throw err
            }

            if (!isInsideRealRoot(realRoot, resolved, { allowEqual: false })) {
              throw AcpProtocolError.invalidParams("Symlink escapes workspace root")
            }
            const resolvedRel = path.relative(realRoot, resolved).split(path.sep).join("/")
            if (hasGitMetadataPathSegment(resolvedRel)) {
              throw AcpProtocolError.invalidParams("Access to .git metadata is forbidden")
            }

            const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0)
            const handle = await fs.open(resolved, openFlags)
            try {
              const st = await handle.stat()
              if (!st.isFile()) {
                throw AcpProtocolError.invalidParams(`Path '${relPath}' is not a regular file`)
              }
              if (st.size > maxReadBytes) {
                throw AcpProtocolError.invalidParams(
                  `File '${relPath}' (${st.size} bytes) exceeds maxReadBytes (${maxReadBytes})`
                )
              }
              const buf = Buffer.allocUnsafe(st.size)
              let offset = 0
              while (offset < st.size) {
                const res = await handle.read(buf, offset, st.size - offset, offset)
                if (res.bytesRead <= 0) break
                offset += res.bytesRead
              }
              const slice = buf.subarray(0, offset)
              if (slice.includes(0)) {
                throw AcpProtocolError.invalidParams(`Binary file '${relPath}' cannot be read as text`)
              }
              let decoded: string
              try {
                decoded = new TextDecoder("utf-8", { fatal: true }).decode(slice)
              } catch {
                throw AcpProtocolError.invalidParams(`File '${relPath}' is not valid UTF-8 text`)
              }
              return sliceTextByLineAndLimit(decoded, params.line, params.limit)
            } finally {
              await handle.close().catch(() => undefined)
            }
          },
          catch: (err) =>
            err instanceof AcpProtocolError
              ? err
              : AcpProtocolError.internalError(
                  `Failed to read '${relPath}': ${err instanceof Error ? err.message : String(err)}`
                )
        })

        return { content }
      })

    const writeTextFile = (params: {
      readonly sessionId: string
      readonly path: string
      readonly content: string
    }): Effect.Effect<Record<string, never>, AcpError> =>
      Effect.gen(function* () {
        if (!capability.writeTextFile) {
          const policyBlock = isWriteDisabledByManagedPolicy(
            options.managedPolicy,
            options.runtimeMode
          )
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              policyBlock.reason ?? "Workspace file writing is disabled by policy"
            )
          )
        }

        if (typeof params.content !== "string") {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("fs/write_text_file 'content' must be a string")
          )
        }
        const byteLength = Buffer.byteLength(params.content, "utf8")
        if (byteLength > maxWriteBytes) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              `File content (${byteLength} bytes) exceeds maxWriteBytes (${maxWriteBytes})`
            )
          )
        }

        const realRoot = yield* resolveRealRoot()
        const relPath = yield* normalizeInputToWorkspaceRelativePath(
          options.workspaceRoot,
          realRoot,
          params.path
        )

        if (hasGitMetadataPathSegment(relPath)) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("Writing to .git metadata is strictly forbidden")
          )
        }

        if (matchesDeniedPath(relPath, options.deniedWritePaths)) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(`Write access to '${relPath}' is denied by policy`)
          )
        }

        if (options.evaluatePolicy) {
          const decision = yield* options.evaluatePolicy({
            action: "write",
            sessionId: params.sessionId,
            relativePath: relPath
          })
          if (!decision.allowed) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams(
                decision.reason ?? `Write access to '${relPath}' denied by policy`
              )
            )
          }
        }

        // Pre-validate symlink containment BEFORE requesting approval or touching disk
        yield* Effect.tryPromise({
          try: () => verifyAncestorSymlinkConfinement(realRoot, relPath),
          catch: (err) =>
            err instanceof AcpProtocolError
              ? err
              : AcpProtocolError.internalError(
                  `Failed to validate path '${relPath}': ${err instanceof Error ? err.message : String(err)}`
                )
        })

        if (options.requestWriteApproval) {
          const approval = yield* options.requestWriteApproval({
            sessionId: params.sessionId,
            path: params.path,
            relativePath: relPath,
            contentBytes: byteLength
          })
          if (!approval.approved) {
            return yield* Effect.fail(
              AcpProtocolError.invalidParams(
                approval.reason ?? `Write to '${relPath}' was denied by user approval policy`
              )
            )
          }
        }

        yield* Effect.tryPromise({
          try: async () => {
            await verifyAncestorSymlinkConfinement(realRoot, relPath)
            const candidate = path.resolve(realRoot, relPath)
            if (!isInsideRealRoot(realRoot, candidate, { allowEqual: false })) {
              throw AcpProtocolError.invalidParams("Path escapes workspace root")
            }

            const parentDir = path.dirname(candidate)
            let realParent: string
            try {
              realParent = await fs.realpath(parentDir)
            } catch (err) {
              const code = errnoCodeOf(err)
              if (code === "ENOENT" && createParents) {
                await fs.mkdir(parentDir, { recursive: true })
                realParent = await fs.realpath(parentDir)
              } else if (code === "ELOOP") {
                throw AcpProtocolError.invalidParams("Symlink loop escapes workspace bounds")
              } else {
                throw AcpProtocolError.resourceNotFound(`Parent directory not found for '${relPath}'`)
              }
            }

            if (!isInsideRealRoot(realRoot, realParent, { allowEqual: true })) {
              throw AcpProtocolError.invalidParams("Parent directory symlink escapes workspace root")
            }
            const relParent = path.relative(realRoot, realParent).split(path.sep).join("/")
            if (hasGitMetadataPathSegment(relParent)) {
              throw AcpProtocolError.invalidParams("Writing inside .git metadata is strictly forbidden")
            }

            const baseName = path.basename(relPath)
            if (isGitMetadataName(baseName)) {
              throw AcpProtocolError.invalidParams("Writing to .git metadata is strictly forbidden")
            }

            const absTarget = path.join(realParent, baseName)
            if (!isInsideRealRoot(realRoot, absTarget, { allowEqual: false })) {
              throw AcpProtocolError.invalidParams("Target path escapes workspace root")
            }

            let existingMode = 0o644
            try {
              const existingStat = await fs.lstat(absTarget)
              if (existingStat.isSymbolicLink()) {
                throw AcpProtocolError.invalidParams("Refusing to write through symbolic link")
              }
              if (!existingStat.isFile()) {
                throw AcpProtocolError.invalidParams(`Target '${relPath}' is not a regular file`)
              }
              existingMode = existingStat.mode & 0o777
            } catch (err) {
              if (err instanceof AcpProtocolError) throw err
              if (errnoCodeOf(err) !== "ENOENT") throw err
            }

            const tmpPath = path.join(realParent, `.oa-acp-write-${randomBytes(8).toString("hex")}.tmp`)
            try {
              await fs.writeFile(tmpPath, params.content, { encoding: "utf8", mode: existingMode })
              await fs.rename(tmpPath, absTarget)
            } catch (err) {
              await fs.rm(tmpPath, { force: true }).catch(() => undefined)
              throw err
            }
          },
          catch: (err) =>
            err instanceof AcpProtocolError
              ? err
              : AcpProtocolError.internalError(
                  `Failed to write '${relPath}': ${err instanceof Error ? err.message : String(err)}`
                )
        })

        return {}
      })

    const unregRead = yield* client.registerRequestHandler(
      CLIENT_METHODS.fs_read_text_file,
      (rawParams) => {
        const rec = asRecord(rawParams)
        if (!rec || typeof rec["sessionId"] !== "string" || typeof rec["path"] !== "string") {
          return Effect.fail(
            AcpProtocolError.invalidParams("fs/read_text_file requires string 'sessionId' and 'path'")
          )
        }
        return readTextFile({
          sessionId: rec["sessionId"],
          path: rec["path"],
          ...(rec["line"] !== undefined ? { line: rec["line"] as number | null } : {}),
          ...(rec["limit"] !== undefined ? { limit: rec["limit"] as number | null } : {})
        })
      }
    )

    const unregWrite = yield* client.registerRequestHandler(
      CLIENT_METHODS.fs_write_text_file,
      (rawParams) => {
        const rec = asRecord(rawParams)
        if (
          !rec ||
          typeof rec["sessionId"] !== "string" ||
          typeof rec["path"] !== "string" ||
          typeof rec["content"] !== "string"
        ) {
          return Effect.fail(
            AcpProtocolError.invalidParams(
              "fs/write_text_file requires string 'sessionId', 'path', and 'content'"
            )
          )
        }
        return writeTextFile({
          sessionId: rec["sessionId"],
          path: rec["path"],
          content: rec["content"]
        })
      }
    )

    const dispose = Effect.sync(() => {
      unregRead()
      unregWrite()
    })

    yield* Effect.addFinalizer(() => dispose)

    return {
      capability,
      readTextFile,
      writeTextFile,
      dispose
    }
  })
