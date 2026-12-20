// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — PLG-03 #14930 opaque per-invocation HandleIds bound to Effect Scope & single-Schema dual JS/CLI capability projection)
import crypto from "node:crypto"
import fsp from "node:fs/promises"
import path from "node:path"
import { Context, Effect, Option, Schema, type Scope } from "effect"
import { sanitizeAndFreezeHostCallPayload } from "./vmHardening.ts"

export const OPAQUE_HANDLE_KINDS = ["fs", "kv", "http"] as const
export type OpaqueHandleKind = (typeof OPAQUE_HANDLE_KINDS)[number]
export const OpaqueHandleKindSchema = Schema.Literals(OPAQUE_HANDLE_KINDS)

export type FsHandleId = `fs:handle:${string}`
export type KvHandleId = `kv:handle:${string}`
export type HttpHandleId = `http:handle:${string}`
export type OpaqueHandleId = FsHandleId | KvHandleId | HttpHandleId

const OPAQUE_HANDLE_ID_RE = /^(fs|kv|http):handle:([0-9a-f]{32})$/
const RAW_UNIX_USER_PATH_RE =
  /\/(?:Users|home|root|private\/var\/folders|var\/folders|private\/tmp|tmp)\/[^\s"'`:]+/g
const RAW_WIN_USER_PATH_RE = /[A-Za-z]:\\(?:Users|Temp|Windows\\Temp)\\[^\s"'`]+/gi

function expandWorkspacePathAliases(workspaceRoot?: string): ReadonlyArray<string> {
  if (!workspaceRoot || workspaceRoot.trim().length <= 1) {
    return []
  }
  const clean = path.resolve(workspaceRoot)
  const aliases = new Set<string>([clean])
  if (clean.startsWith("/tmp/") || clean === "/tmp") {
    aliases.add(`/private${clean}`)
  } else if (clean.startsWith("/var/") || clean === "/var") {
    aliases.add(`/private${clean}`)
  } else if (clean.startsWith("/private/tmp/") || clean === "/private/tmp") {
    aliases.add(clean.slice("/private".length))
  } else if (clean.startsWith("/private/var/") || clean === "/private/var") {
    aliases.add(clean.slice("/private".length))
  }
  return Array.from(aliases).sort((a, b) => b.length - a.length)
}

export const REVOKED_HANDLE_REASONS = [
  "scope_closed",
  "explicitly_revoked",
  "unknown_handle",
  "plugin_mismatch",
  "permission_denied"
] as const
export type RevokedHandleReason = (typeof REVOKED_HANDLE_REASONS)[number]

export class RevokedHandleError extends Schema.TaggedError<RevokedHandleError>()(
  "RevokedHandleError",
  {
    handleId: Schema.String,
    kind: OpaqueHandleKindSchema,
    pluginId: Schema.optionalKey(Schema.String),
    reason: Schema.Literals(REVOKED_HANDLE_REASONS),
    message: Schema.String
  }
) {}

export const OPAQUE_CAPABILITY_ERROR_CODES = [
  "invalid_handle_syntax",
  "path_outside_scope",
  "raw_host_path_leak_blocked",
  "host_not_allowed",
  "schema_validation_failed",
  "unknown_capability",
  "execution_failed"
] as const
export type OpaqueCapabilityErrorCode = (typeof OPAQUE_CAPABILITY_ERROR_CODES)[number]

export class OpaqueCapabilityError extends Schema.TaggedError<OpaqueCapabilityError>()(
  "OpaqueCapabilityError",
  {
    code: Schema.Literals(OPAQUE_CAPABILITY_ERROR_CODES),
    capabilityKey: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export function mintOpaqueHandleToken(kind: "fs"): FsHandleId
export function mintOpaqueHandleToken(kind: "kv"): KvHandleId
export function mintOpaqueHandleToken(kind: "http"): HttpHandleId
export function mintOpaqueHandleToken(kind: OpaqueHandleKind): OpaqueHandleId
export function mintOpaqueHandleToken(kind: OpaqueHandleKind): OpaqueHandleId {
  const hex128 = crypto.randomBytes(16).toString("hex")
  return `${kind}:handle:${hex128}` as OpaqueHandleId
}

export function parseOpaqueHandleId(
  raw: unknown
): { readonly kind: OpaqueHandleKind; readonly hex: string; readonly handleId: OpaqueHandleId } | null {
  if (typeof raw !== "string") {
    return null
  }
  const m = OPAQUE_HANDLE_ID_RE.exec(raw.trim())
  if (!m) {
    return null
  }
  const kind = m[1] as OpaqueHandleKind
  const hex = m[2]!
  return {
    kind,
    hex,
    handleId: `${kind}:handle:${hex}` as OpaqueHandleId
  }
}

export function isOpaqueHandleId(raw: unknown): raw is OpaqueHandleId {
  return parseOpaqueHandleId(raw) !== null
}

/**
 * Checks whether a string or JSON value contains any raw host user/temp paths (`/Users/...`,
 * `/home/...`, `C:\Users\...`, or an explicit host `workspaceRoot`).
 */
export function containsRawHostPath(value: unknown, workspaceRoot?: string): boolean {
  const serialized = typeof value === "string" ? value : (JSON.stringify(value) ?? "")
  for (const wsAlias of expandWorkspacePathAliases(workspaceRoot)) {
    if (serialized.includes(wsAlias)) {
      return true
    }
  }
  RAW_UNIX_USER_PATH_RE.lastIndex = 0
  if (RAW_UNIX_USER_PATH_RE.test(serialized)) {
    return true
  }
  RAW_WIN_USER_PATH_RE.lastIndex = 0
  return RAW_WIN_USER_PATH_RE.test(serialized)
}

/**
 * Scrubs raw host absolute paths (`/Users/...`, `/home/...`, `/root/...`, `/tmp/...`, `/private/tmp/...`,
 * and `workspaceRoot` + `/private` aliases) from any value crossing into a Tier-2 guest mod.
 */
export function scrubHostPathsForGuest<T>(value: T, workspaceRoot?: string): T {
  const wsAliases = expandWorkspacePathAliases(workspaceRoot)

  const scrubStr = (s: string): string => {
    let next = s
    for (const alias of wsAliases) {
      next = next.split(alias).join("<workspace>")
    }
    next = next.replace(RAW_UNIX_USER_PATH_RE, "<host-path>")
    next = next.replace(RAW_WIN_USER_PATH_RE, "<host-path>")
    return next
  }

  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      return scrubStr(node)
    }
    if (node === null || node === undefined || typeof node !== "object") {
      return node
    }
    if (Array.isArray(node)) {
      return node.map(walk)
    }
    const rec = node as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rec)) {
      out[scrubStr(k)] = walk(v)
    }
    return out
  }

  return walk(value) as T
}

export type FsHandlePermission = "read" | "write"

export interface GuestFsHandleDescriptor {
  readonly handleId: FsHandleId
  readonly kind: "fs"
  readonly logicalName: string
  readonly permissions: ReadonlyArray<FsHandlePermission>
}

export interface GuestKvHandleDescriptor {
  readonly handleId: KvHandleId
  readonly kind: "kv"
  readonly namespace: string
}

export interface GuestHttpHandleDescriptor {
  readonly handleId: HttpHandleId
  readonly kind: "http"
  readonly host: string
  readonly allowedMethods: ReadonlyArray<string>
}

export type GuestHandleDescriptor =
  | GuestFsHandleDescriptor
  | GuestKvHandleDescriptor
  | GuestHttpHandleDescriptor

export interface OpaqueHttpRequest {
  readonly path: string
  readonly method?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body?: string | undefined
}

export interface OpaqueHttpResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

export type OpaqueHttpTransport = (input: {
  readonly url: string
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string | undefined
  readonly pluginId?: string | undefined
}) => Effect.Effect<OpaqueHttpResponse, OpaqueCapabilityError>

interface FsSlotRecord {
  readonly kind: "fs"
  readonly handleId: FsHandleId
  readonly pluginId?: string | undefined
  readonly resolvedHostPath: string
  readonly logicalName: string
  readonly permissions: ReadonlySet<FsHandlePermission>
}

interface KvSlotRecord {
  readonly kind: "kv"
  readonly handleId: KvHandleId
  readonly pluginId?: string | undefined
  readonly namespace: string
  readonly store: Map<string, Schema.Json>
}

interface HttpSlotRecord {
  readonly kind: "http"
  readonly handleId: HttpHandleId
  readonly pluginId?: string | undefined
  readonly baseOrigin: string
  readonly host: string
  readonly allowedMethods: ReadonlySet<string>
}

type ActiveHandleSlot = FsSlotRecord | KvSlotRecord | HttpSlotRecord

interface RevokedTombstone {
  readonly kind: OpaqueHandleKind
  readonly pluginId?: string | undefined
  readonly reason: "scope_closed" | "explicitly_revoked"
}

export interface OpaqueHandleTableOptions {
  readonly workspaceRoot: string
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  readonly httpTransport?: OpaqueHttpTransport | undefined
}

export interface OpaqueHandleTable {
  readonly mintFsHandle: (input: {
    readonly relativePath: string
    readonly permissions?: ReadonlyArray<FsHandlePermission> | undefined
    readonly pluginId?: string | undefined
  }) => Effect.Effect<GuestFsHandleDescriptor, OpaqueCapabilityError | RevokedHandleError>
  readonly mintKvHandle: (input: {
    readonly namespace: string
    readonly initialEntries?: Readonly<Record<string, Schema.Json>> | undefined
    readonly pluginId?: string | undefined
  }) => Effect.Effect<GuestKvHandleDescriptor, OpaqueCapabilityError | RevokedHandleError>
  readonly mintHttpHandle: (input: {
    readonly origin: string
    readonly allowedMethods?: ReadonlyArray<string> | undefined
    readonly pluginId?: string | undefined
  }) => Effect.Effect<GuestHttpHandleDescriptor, OpaqueCapabilityError | RevokedHandleError>
  readonly readFsText: (
    handleId: string,
    callerPluginId?: string
  ) => Effect.Effect<string, RevokedHandleError | OpaqueCapabilityError>
  readonly writeFsText: (
    handleId: string,
    content: string,
    callerPluginId?: string
  ) => Effect.Effect<{ readonly bytesWritten: number }, RevokedHandleError | OpaqueCapabilityError>
  readonly resolveHostFsPath: (
    handleId: string,
    requiredPermission: FsHandlePermission,
    callerPluginId?: string
  ) => Effect.Effect<string, RevokedHandleError | OpaqueCapabilityError>
  readonly kvGet: (
    handleId: string,
    key: string,
    callerPluginId?: string
  ) => Effect.Effect<Schema.Json | null, RevokedHandleError | OpaqueCapabilityError>
  readonly kvSet: (
    handleId: string,
    key: string,
    value: Schema.Json,
    callerPluginId?: string
  ) => Effect.Effect<{ readonly ok: true }, RevokedHandleError | OpaqueCapabilityError>
  readonly kvDelete: (
    handleId: string,
    key: string,
    callerPluginId?: string
  ) => Effect.Effect<{ readonly deleted: boolean }, RevokedHandleError | OpaqueCapabilityError>
  readonly httpInvoke: (
    handleId: string,
    request: OpaqueHttpRequest,
    callerPluginId?: string
  ) => Effect.Effect<OpaqueHttpResponse, RevokedHandleError | OpaqueCapabilityError>
  readonly revokeHandle: (handleId: string) => boolean
  readonly revokeAll: (reason?: "scope_closed" | "explicitly_revoked") => number
  readonly isClosed: () => boolean
  readonly activeCount: () => number
}

function normalizeRelativeConfinement(
  workspaceRoot: string,
  relativePath: string
): { readonly resolvedHostPath: string; readonly logicalName: string } {
  const cleanRoot = path.resolve(workspaceRoot)
  const trimmed = relativePath.trim()
  if (trimmed.length === 0 || path.isAbsolute(trimmed)) {
    throw new OpaqueCapabilityError({
      code: "path_outside_scope",
      message: "Opaque fs handle minting requires a non-empty workspace-relative path."
    })
  }
  const resolved = path.resolve(cleanRoot, trimmed)
  const rel = path.relative(cleanRoot, resolved)
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new OpaqueCapabilityError({
      code: "path_outside_scope",
      message: "Requested relative path escapes workspace confinement."
    })
  }
  return {
    resolvedHostPath: resolved,
    logicalName: rel.split(path.sep).join("/")
  }
}

async function verifyCanonicalSymlinkConfinementAsync(
  cleanRoot: string,
  resolvedCandidatePath: string
): Promise<string> {
  let realRoot: string
  try {
    realRoot = await fsp.realpath(cleanRoot)
  } catch {
    realRoot = cleanRoot
  }

  // Walk upward from `resolvedCandidatePath` to the deepest existing filesystem entry.
  const missingSegments: Array<string> = []
  let probe = resolvedCandidatePath
  while (true) {
    try {
      const stat = await fsp.lstat(probe)
      if (stat.isSymbolicLink() || probe !== realRoot) {
        const realProbe = await fsp.realpath(probe)
        const relProbe = path.relative(realRoot, realProbe)
        if (relProbe.startsWith("..") || path.isAbsolute(relProbe)) {
          throw new OpaqueCapabilityError({
            code: "path_outside_scope",
            message: "Symlink target escapes workspace confinement."
          })
        }
        const canonicalTarget =
          missingSegments.length > 0
            ? path.resolve(realProbe, ...missingSegments.reverse())
            : realProbe
        const relTarget = path.relative(realRoot, canonicalTarget)
        if (relTarget.startsWith("..") || path.isAbsolute(relTarget)) {
          throw new OpaqueCapabilityError({
            code: "path_outside_scope",
            message: "Resolved canonical path escapes workspace confinement."
          })
        }
        return canonicalTarget
      }
      return missingSegments.length > 0
        ? path.resolve(realRoot, ...missingSegments.reverse())
        : realRoot
    } catch (err) {
      if (err instanceof OpaqueCapabilityError) {
        throw err
      }
      const parent = path.dirname(probe)
      if (parent === probe) {
        break
      }
      missingSegments.push(path.basename(probe))
      probe = parent
    }
  }
  return resolvedCandidatePath
}

export function createOpaqueHandleTable(options: OpaqueHandleTableOptions): OpaqueHandleTable {
  const cleanWorkspaceRoot = path.resolve(options.workspaceRoot)
  const allowedHostsLower = options.allowedHosts
    ? new Set(options.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean))
    : null

  const activeSlots = new Map<OpaqueHandleId, ActiveHandleSlot>()
  const tombstones = new Map<OpaqueHandleId, RevokedTombstone>()
  let tableClosed = false

  const lookupSlot = <K extends OpaqueHandleKind>(
    rawHandleId: string,
    expectedKind: K,
    callerPluginId?: string
  ): Extract<ActiveHandleSlot, { readonly kind: K }> => {
    const parsed = parseOpaqueHandleId(rawHandleId)
    if (!parsed) {
      throw new OpaqueCapabilityError({
        code: "invalid_handle_syntax",
        message: `Invalid opaque HandleId '${String(rawHandleId)}'. Expected '<fs|kv|http>:handle:<32-hex>'.`
      })
    }

    const tombstone = tombstones.get(parsed.handleId)
    if (tombstone) {
      throw new RevokedHandleError({
        handleId: parsed.handleId,
        kind: tombstone.kind,
        ...(tombstone.pluginId !== undefined ? { pluginId: tombstone.pluginId } : {}),
        reason: tombstone.reason,
        message: `Opaque handle '${parsed.handleId}' has been revoked (${tombstone.reason}).`
      })
    }

    if (tableClosed) {
      throw new RevokedHandleError({
        handleId: parsed.handleId,
        kind: parsed.kind,
        reason: "scope_closed",
        message: `Opaque handle '${parsed.handleId}' cannot be used after invocation Scope closed.`
      })
    }

    const slot = activeSlots.get(parsed.handleId)
    if (!slot) {
      throw new RevokedHandleError({
        handleId: parsed.handleId,
        kind: parsed.kind,
        reason: "unknown_handle",
        message: `Unrecognized or unminted opaque handle '${parsed.handleId}'.`
      })
    }

    if (
      slot.pluginId !== undefined &&
      callerPluginId !== undefined &&
      slot.pluginId !== callerPluginId
    ) {
      throw new RevokedHandleError({
        handleId: parsed.handleId,
        kind: slot.kind,
        pluginId: callerPluginId,
        reason: "plugin_mismatch",
        message: `Opaque handle '${parsed.handleId}' belongs to another plugin capability scope.`
      })
    }

    if (slot.kind !== expectedKind) {
      throw new OpaqueCapabilityError({
        code: "invalid_handle_syntax",
        message: `Expected '${expectedKind}' handle but received '${slot.kind}' handle '${parsed.handleId}'.`
      })
    }

    return slot as Extract<ActiveHandleSlot, { readonly kind: K }>
  }

  const guardSlotEffect = <K extends OpaqueHandleKind>(
    rawHandleId: string,
    expectedKind: K,
    callerPluginId?: string
  ): Effect.Effect<
    Extract<ActiveHandleSlot, { readonly kind: K }>,
    RevokedHandleError | OpaqueCapabilityError
  > =>
    Effect.try({
      try: () => lookupSlot(rawHandleId, expectedKind, callerPluginId),
      catch: (err) =>
        err instanceof RevokedHandleError || err instanceof OpaqueCapabilityError
          ? err
          : new OpaqueCapabilityError({
              code: "execution_failed",
              message: err instanceof Error ? err.message : String(err)
            })
    })

  return {
    mintFsHandle: (input) =>
      Effect.tryPromise({
        try: async () => {
          if (tableClosed) {
            throw new RevokedHandleError({
              handleId: "fs:handle:00000000000000000000000000000000",
              kind: "fs",
              ...(input.pluginId !== undefined ? { pluginId: input.pluginId } : {}),
              reason: "scope_closed",
              message: "Cannot mint opaque fs handle after invocation Scope has closed."
            })
          }
          const { resolvedHostPath, logicalName } = normalizeRelativeConfinement(
            cleanWorkspaceRoot,
            input.relativePath
          )
          const canonicalHostPath = await verifyCanonicalSymlinkConfinementAsync(
            cleanWorkspaceRoot,
            resolvedHostPath
          )
          const perms: ReadonlyArray<FsHandlePermission> =
            input.permissions && input.permissions.length > 0 ? [...input.permissions] : ["read"]
          const handleId = mintOpaqueHandleToken("fs")
          activeSlots.set(handleId, {
            kind: "fs",
            handleId,
            ...(input.pluginId !== undefined ? { pluginId: input.pluginId } : {}),
            resolvedHostPath: canonicalHostPath,
            logicalName,
            permissions: new Set(perms)
          })
          return Object.freeze({
            handleId,
            kind: "fs" as const,
            logicalName,
            permissions: Object.freeze([...perms])
          })
        },
        catch: (err) =>
          err instanceof RevokedHandleError || err instanceof OpaqueCapabilityError
            ? err
            : new OpaqueCapabilityError({
                code: "path_outside_scope",
                message: err instanceof Error ? err.message : String(err)
              })
      }),

    mintKvHandle: (input) =>
      Effect.try({
        try: () => {
          if (tableClosed) {
            throw new RevokedHandleError({
              handleId: "kv:handle:00000000000000000000000000000000",
              kind: "kv",
              ...(input.pluginId !== undefined ? { pluginId: input.pluginId } : {}),
              reason: "scope_closed",
              message: "Cannot mint opaque kv handle after invocation Scope has closed."
            })
          }
          const ns = input.namespace.trim()
          if (!ns) {
            throw new OpaqueCapabilityError({
              code: "invalid_handle_syntax",
              message: "Opaque kv handle requires a non-empty namespace."
            })
          }
          const handleId = mintOpaqueHandleToken("kv")
          const store = new Map<string, Schema.Json>()
          if (input.initialEntries) {
            for (const [k, v] of Object.entries(input.initialEntries)) {
              store.set(k, structuredClone(v))
            }
          }
          activeSlots.set(handleId, {
            kind: "kv",
            handleId,
            ...(input.pluginId !== undefined ? { pluginId: input.pluginId } : {}),
            namespace: ns,
            store
          })
          return Object.freeze({
            handleId,
            kind: "kv" as const,
            namespace: ns
          })
        },
        catch: (err) =>
          err instanceof RevokedHandleError || err instanceof OpaqueCapabilityError
            ? err
            : new OpaqueCapabilityError({
                code: "execution_failed",
                message: err instanceof Error ? err.message : String(err)
              })
      }),

    mintHttpHandle: (input) =>
      Effect.try({
        try: () => {
          if (tableClosed) {
            throw new RevokedHandleError({
              handleId: "http:handle:00000000000000000000000000000000",
              kind: "http",
              ...(input.pluginId !== undefined ? { pluginId: input.pluginId } : {}),
              reason: "scope_closed",
              message: "Cannot mint opaque http handle after invocation Scope has closed."
            })
          }
          let parsedUrl: URL
          try {
            parsedUrl = new URL(input.origin)
          } catch {
            throw new OpaqueCapabilityError({
              code: "host_not_allowed",
              message: `Invalid HTTP handle origin '${input.origin}'.`
            })
          }
          if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
            throw new OpaqueCapabilityError({
              code: "host_not_allowed",
              message: `Unsupported protocol '${parsedUrl.protocol}' for HTTP handle.`
            })
          }
          const hostLower = parsedUrl.hostname.toLowerCase()
          if (allowedHostsLower && !allowedHostsLower.has(hostLower)) {
            throw new OpaqueCapabilityError({
              code: "host_not_allowed",
              message: `Host '${hostLower}' is not permitted by admitted plugin Grant.`
            })
          }
          const methods = (input.allowedMethods ?? ["GET", "POST"]).map((m) =>
            m.trim().toUpperCase()
          )
          const handleId = mintOpaqueHandleToken("http")
          activeSlots.set(handleId, {
            kind: "http",
            handleId,
            ...(input.pluginId !== undefined ? { pluginId: input.pluginId } : {}),
            baseOrigin: parsedUrl.origin,
            host: parsedUrl.host,
            allowedMethods: new Set(methods)
          })
          return Object.freeze({
            handleId,
            kind: "http" as const,
            host: parsedUrl.host,
            allowedMethods: Object.freeze([...methods])
          })
        },
        catch: (err) =>
          err instanceof RevokedHandleError || err instanceof OpaqueCapabilityError
            ? err
            : new OpaqueCapabilityError({
                code: "host_not_allowed",
                message: err instanceof Error ? err.message : String(err)
              })
      }),

    resolveHostFsPath: (handleId, requiredPermission, callerPluginId) =>
      Effect.gen(function* () {
        const slot = yield* guardSlotEffect(handleId, "fs", callerPluginId)
        if (!slot.permissions.has(requiredPermission)) {
          return yield* new RevokedHandleError({
            handleId: slot.handleId,
            kind: "fs",
            ...(callerPluginId !== undefined ? { pluginId: callerPluginId } : {}),
            reason: "permission_denied",
            message: `Opaque handle '${slot.handleId}' does not grant '${requiredPermission}' access.`
          })
        }
        return yield* Effect.tryPromise({
          try: () =>
            verifyCanonicalSymlinkConfinementAsync(cleanWorkspaceRoot, slot.resolvedHostPath),
          catch: (err) =>
            err instanceof OpaqueCapabilityError
              ? err
              : new OpaqueCapabilityError({
                  code: "path_outside_scope",
                  message: scrubHostPathsForGuest(
                    err instanceof Error ? err.message : String(err),
                    cleanWorkspaceRoot
                  )
                })
        })
      }),

    readFsText: (handleId, callerPluginId) =>
      Effect.gen(function* () {
        const slot = yield* guardSlotEffect(handleId, "fs", callerPluginId)
        if (!slot.permissions.has("read")) {
          return yield* new RevokedHandleError({
            handleId: slot.handleId,
            kind: "fs",
            ...(callerPluginId !== undefined ? { pluginId: callerPluginId } : {}),
            reason: "permission_denied",
            message: `Opaque handle '${slot.handleId}' does not grant 'read' access.`
          })
        }
        const rawText = yield* Effect.tryPromise({
          try: async () => {
            const safePath = await verifyCanonicalSymlinkConfinementAsync(
              cleanWorkspaceRoot,
              slot.resolvedHostPath
            )
            return await fsp.readFile(safePath, "utf8")
          },
          catch: (err) =>
            err instanceof OpaqueCapabilityError
              ? err
              : new OpaqueCapabilityError({
                  code: "execution_failed",
                  message: scrubHostPathsForGuest(
                    err instanceof Error ? err.message : String(err),
                    cleanWorkspaceRoot
                  )
                })
        })
        return scrubHostPathsForGuest(rawText, cleanWorkspaceRoot)
      }),

    writeFsText: (handleId, content, callerPluginId) =>
      Effect.gen(function* () {
        const slot = yield* guardSlotEffect(handleId, "fs", callerPluginId)
        if (!slot.permissions.has("write")) {
          return yield* new RevokedHandleError({
            handleId: slot.handleId,
            kind: "fs",
            ...(callerPluginId !== undefined ? { pluginId: callerPluginId } : {}),
            reason: "permission_denied",
            message: `Opaque handle '${slot.handleId}' does not grant 'write' access.`
          })
        }
        const bytesWritten = yield* Effect.tryPromise({
          try: async () => {
            const safePath = await verifyCanonicalSymlinkConfinementAsync(
              cleanWorkspaceRoot,
              slot.resolvedHostPath
            )
            await fsp.mkdir(path.dirname(safePath), { recursive: true })
            const recheckedPath = await verifyCanonicalSymlinkConfinementAsync(
              cleanWorkspaceRoot,
              safePath
            )
            await fsp.writeFile(recheckedPath, content, "utf8")
            return Buffer.byteLength(content, "utf8")
          },
          catch: (err) =>
            err instanceof OpaqueCapabilityError
              ? err
              : new OpaqueCapabilityError({
                  code: "execution_failed",
                  message: scrubHostPathsForGuest(
                    err instanceof Error ? err.message : String(err),
                    cleanWorkspaceRoot
                  )
                })
        })
        return { bytesWritten }
      }),

    kvGet: (handleId, key, callerPluginId) =>
      Effect.gen(function* () {
        const slot = yield* guardSlotEffect(handleId, "kv", callerPluginId)
        const val = slot.store.get(key)
        return val === undefined ? null : structuredClone(val)
      }),

    kvSet: (handleId, key, value, callerPluginId) =>
      Effect.gen(function* () {
        const slot = yield* guardSlotEffect(handleId, "kv", callerPluginId)
        const safeVal = sanitizeAndFreezeHostCallPayload(value, {
          pluginId: callerPluginId,
          hookName: "kvSet"
        })
        slot.store.set(key, safeVal)
        return { ok: true as const }
      }),

    kvDelete: (handleId, key, callerPluginId) =>
      Effect.gen(function* () {
        const slot = yield* guardSlotEffect(handleId, "kv", callerPluginId)
        return { deleted: slot.store.delete(key) }
      }),

    httpInvoke: (handleId, request, callerPluginId) =>
      Effect.gen(function* () {
        const slot = yield* guardSlotEffect(handleId, "http", callerPluginId)
        const method = (request.method ?? "GET").trim().toUpperCase()
        if (!slot.allowedMethods.has(method)) {
          return yield* new RevokedHandleError({
            handleId: slot.handleId,
            kind: "http",
            ...(callerPluginId !== undefined ? { pluginId: callerPluginId } : {}),
            reason: "permission_denied",
            message: `HTTP method '${method}' is not permitted on handle '${slot.handleId}'.`
          })
        }
        const relPath = request.path.trim()
        if (!relPath.startsWith("/") || relPath.startsWith("//")) {
          return yield* new OpaqueCapabilityError({
            code: "host_not_allowed",
            message: `HTTP handle request path '${relPath}' must be an origin-relative path starting with '/'.`
          })
        }
        if (!options.httpTransport) {
          return yield* new OpaqueCapabilityError({
            code: "execution_failed",
            message: "No host brokered HTTP transport configured for opaque http handles."
          })
        }
        const targetUrl = new URL(relPath, slot.baseOrigin)
        if (targetUrl.origin !== slot.baseOrigin) {
          return yield* new OpaqueCapabilityError({
            code: "host_not_allowed",
            message: "HTTP handle URL resolution attempted cross-origin escape."
          })
        }
        const res = yield* options.httpTransport({
          url: targetUrl.toString(),
          method,
          headers: request.headers ?? {},
          ...(request.body !== undefined ? { body: request.body } : {}),
          ...(callerPluginId !== undefined ? { pluginId: callerPluginId } : {})
        })
        return scrubHostPathsForGuest(res, cleanWorkspaceRoot)
      }),

    revokeHandle: (handleId) => {
      const parsed = parseOpaqueHandleId(handleId)
      if (!parsed) return false
      const existing = activeSlots.get(parsed.handleId)
      if (!existing) return false
      if (existing.kind === "kv") {
        existing.store.clear()
      }
      activeSlots.delete(parsed.handleId)
      tombstones.set(parsed.handleId, {
        kind: existing.kind,
        ...(existing.pluginId !== undefined ? { pluginId: existing.pluginId } : {}),
        reason: "explicitly_revoked"
      })
      return true
    },

    revokeAll: (reason = "scope_closed") => {
      let count = 0
      for (const [id, slot] of activeSlots.entries()) {
        if (slot.kind === "kv") {
          slot.store.clear()
        }
        tombstones.set(id, {
          kind: slot.kind,
          ...(slot.pluginId !== undefined ? { pluginId: slot.pluginId } : {}),
          reason
        })
        count += 1
      }
      activeSlots.clear()
      if (reason === "scope_closed") {
        tableClosed = true
      }
      return count
    },

    isClosed: () => tableClosed,
    activeCount: () => activeSlots.size
  }
}

export class ScopedOpaqueHandles extends Context.Service<
  ScopedOpaqueHandles,
  OpaqueHandleTable
>()("@openagentsinc/agent/plugin/ScopedOpaqueHandles") {}

/**
 * Acquires a per-invocation `OpaqueHandleTable` tied to an Effect `Scope` (`Effect.acquireRelease`).
 * Exiting the `Scope` automatically revokes all minted `fs:handle:*`, `kv:handle:*`, and `http:handle:*`
 * tokens so post-exit reuse deterministically fails with `RevokedHandleError`.
 */
export const makeScopedOpaqueHandleTable = (
  options: OpaqueHandleTableOptions
): Effect.Effect<OpaqueHandleTable, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => createOpaqueHandleTable(options)),
    (table) =>
      Effect.sync(() => {
        table.revokeAll("scope_closed")
      })
  )

// ---------------------------------------------------------------------------
// Single-Schema Dual JS (`tools.<ns>.<fn>`) + CLI (`psi cap <ns> <fn>`) Projection
// ---------------------------------------------------------------------------

export interface CapabilityInvocationContext {
  readonly surface: "js" | "cli"
  readonly callerPluginId?: string | undefined
  readonly cwd?: string | undefined
  readonly handles?: OpaqueHandleTable | undefined
}

export interface AdmittedCapabilityPricing {
  readonly priceMsat: number
  readonly priceUsdMicros: number
}

export interface AdmittedCapabilityDefinition<I = any, O extends Schema.Json = Schema.Json> {
  readonly pluginId: string
  readonly namespace: string
  readonly name: string
  readonly description: string
  readonly inputSchema: Schema.Decoder<I, never> & Schema.Top
  readonly readOnly?: boolean | undefined
  readonly pricing?: AdmittedCapabilityPricing | undefined
  readonly execute: (
    args: I,
    ctx: CapabilityInvocationContext
  ) => Effect.Effect<O, OpaqueCapabilityError | RevokedHandleError | string>
  readonly compensate?:
    | ((
        args: I,
        forwardResult: O,
        ctx: { readonly stepIndex: number; readonly failureReason: string }
      ) => Effect.Effect<void, string>)
    | undefined
}

export function defineAdmittedCapability<
  S extends Schema.Decoder<any, never> & Schema.Top,
  O extends Schema.Json = Schema.Json
>(
  definition: Omit<AdmittedCapabilityDefinition<Schema.Schema.Type<S>, O>, "inputSchema"> & {
    readonly inputSchema: S
  }
): AdmittedCapabilityDefinition<Schema.Schema.Type<S>, O> {
  return definition
}

function schemaToPlainJsonSchema(schema: Schema.Top): Record<string, unknown> {
  try {
    const doc = Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" })
    if (Object.keys(doc.definitions).length === 0) {
      return doc.schema as unknown as Record<string, unknown>
    }
    return {
      ...(doc.schema as unknown as Record<string, unknown>),
      $defs: doc.definitions
    }
  } catch {
    return { type: "object", additionalProperties: true }
  }
}

const RawJsonObjectSchema = Schema.fromJsonString(Schema.Json)
const decodeRawJsonOption = Schema.decodeUnknownOption(RawJsonObjectSchema)

export interface ProjectedCapabilitySpec {
  readonly key: string
  readonly pluginId: string
  readonly namespace: string
  readonly name: string
  readonly description: string
  readonly inputJsonSchema: Record<string, unknown>
  readonly readOnly: boolean
  readonly pricing: AdmittedCapabilityPricing
}

export interface CapabilityProjectionRegistryOptions {
  readonly workspaceRoot?: string | undefined
  readonly handles?: OpaqueHandleTable | undefined
}

export interface CapabilityProjectionRegistry {
  readonly listCapabilities: () => ReadonlyArray<ProjectedCapabilitySpec>
  readonly getCapability: (
    namespace: string,
    name: string
  ) => AdmittedCapabilityDefinition<any, any> | undefined
  readonly invokeJsEffect: (input: {
    readonly namespace: string
    readonly name: string
    readonly args: unknown
    readonly callerPluginId?: string | undefined
    readonly handles?: OpaqueHandleTable | undefined
  }) => Effect.Effect<Schema.Json, OpaqueCapabilityError | RevokedHandleError>
  readonly invokeCliEffect: (input: {
    readonly namespace: string
    readonly name: string
    readonly rawJsonArgs?: string | undefined
    readonly parsedArgs?: unknown
    readonly cwd?: string | undefined
    readonly handles?: OpaqueHandleTable | undefined
  }) => Effect.Effect<Schema.Json, OpaqueCapabilityError | RevokedHandleError>
  readonly toBatchToolSpecs: (opts?: {
    readonly handles?: OpaqueHandleTable | undefined
    readonly callerPluginId?: string | undefined
  }) => ReadonlyArray<{
    readonly name: string
    readonly namespace: string
    readonly description: string
    readonly inputSchema: Record<string, unknown>
    readonly readOnly: boolean
    readonly pricing: AdmittedCapabilityPricing
    readonly execute: (args: unknown) => Effect.Effect<Schema.Json, string>
    readonly compensate?:
      | ((
          args: unknown,
          forwardResult: Schema.Json,
          ctx: { readonly stepIndex: number; readonly failureReason: string }
        ) => Effect.Effect<void, string>)
      | undefined
  }>
}

export function createCapabilityProjectionRegistry(
  definitions: ReadonlyArray<AdmittedCapabilityDefinition<any, any>>,
  options?: CapabilityProjectionRegistryOptions
): CapabilityProjectionRegistry {
  const byKey = new Map<
    string,
    {
      readonly def: AdmittedCapabilityDefinition<any, any>
      readonly spec: ProjectedCapabilitySpec
    }
  >()

  for (const def of definitions) {
    const namespace = def.namespace.trim().toLowerCase()
    const name = def.name.trim()
    const key = `${namespace}.${name}`
    const spec: ProjectedCapabilitySpec = {
      key,
      pluginId: def.pluginId,
      namespace,
      name,
      description: def.description,
      inputJsonSchema: schemaToPlainJsonSchema(def.inputSchema),
      readOnly: def.readOnly ?? false,
      pricing: def.pricing ?? { priceMsat: 0, priceUsdMicros: 0 }
    }
    byKey.set(key, { def, spec })
  }

  const runValidatedEffect = (
    namespace: string,
    name: string,
    candidateArgs: unknown,
    ctx: CapabilityInvocationContext
  ): Effect.Effect<Schema.Json, OpaqueCapabilityError | RevokedHandleError> =>
    Effect.gen(function* () {
      const cleanNs = namespace.trim().toLowerCase()
      const cleanName = name.trim()
      const key = `${cleanNs}.${cleanName}`
      const entry = byKey.get(key)
      if (!entry) {
        return yield* new OpaqueCapabilityError({
          code: "unknown_capability",
          capabilityKey: key,
          message: `Unknown admitted capability '${key}'.`
        })
      }

      const frozenCandidate = yield* Effect.try({
        try: () =>
          sanitizeAndFreezeHostCallPayload(candidateArgs ?? {}, {
            pluginId: ctx.callerPluginId ?? entry.def.pluginId,
            hookName: key
          }),
        catch: (err) =>
          new OpaqueCapabilityError({
            code: "schema_validation_failed",
            capabilityKey: key,
            message: err instanceof Error ? err.message : String(err)
          })
      })

      const decoded = yield* Schema.decodeUnknownEffect(
        entry.def.inputSchema as Schema.Decoder<unknown, never>
      )(frozenCandidate).pipe(
        Effect.mapError(
          (parseErr) =>
            new OpaqueCapabilityError({
              code: "schema_validation_failed",
              capabilityKey: key,
              message: `Schema validation failed for '${key}': ${String(parseErr)}`
            })
        )
      )

      const rawOutput = yield* entry.def.execute(decoded, ctx).pipe(
        Effect.mapError((err) =>
          err instanceof RevokedHandleError || err instanceof OpaqueCapabilityError
            ? err
            : new OpaqueCapabilityError({
                code: "execution_failed",
                capabilityKey: key,
                message: typeof err === "string" ? err : String(err)
              })
        )
      )

      return scrubHostPathsForGuest(rawOutput, options?.workspaceRoot)
    })

  return {
    listCapabilities: () => Array.from(byKey.values(), (v) => v.spec),

    getCapability: (namespace, name) =>
      byKey.get(`${namespace.trim().toLowerCase()}.${name.trim()}`)?.def,

    invokeJsEffect: (input) =>
      runValidatedEffect(input.namespace, input.name, input.args, {
        surface: "js",
        ...(input.callerPluginId !== undefined ? { callerPluginId: input.callerPluginId } : {}),
        ...(options?.workspaceRoot !== undefined ? { cwd: options.workspaceRoot } : {}),
        ...(input.handles ?? options?.handles
          ? { handles: input.handles ?? options?.handles }
          : {})
      }),

    invokeCliEffect: (input) =>
      Effect.gen(function* () {
        let candidate: unknown = input.parsedArgs
        if (candidate === undefined) {
          const rawStr = (input.rawJsonArgs ?? "").trim()
          if (rawStr.length === 0) {
            candidate = {}
          } else {
            const parsedOpt = decodeRawJsonOption(rawStr)
            if (Option.isNone(parsedOpt)) {
              return yield* new OpaqueCapabilityError({
                code: "schema_validation_failed",
                capabilityKey: `${input.namespace}.${input.name}`,
                message: `Malformed --json payload for 'psi cap ${input.namespace} ${input.name}'.`
              })
            }
            candidate = parsedOpt.value
          }
        }
        return yield* runValidatedEffect(input.namespace, input.name, candidate, {
          surface: "cli",
          ...(input.cwd ?? options?.workspaceRoot
            ? { cwd: input.cwd ?? options?.workspaceRoot }
            : {}),
          ...(input.handles ?? options?.handles
            ? { handles: input.handles ?? options?.handles }
            : {})
        })
      }),

    toBatchToolSpecs: (opts) =>
      Array.from(byKey.values(), ({ def, spec }) => ({
        name: spec.name,
        namespace: spec.namespace,
        description: spec.description,
        inputSchema: spec.inputJsonSchema,
        readOnly: spec.readOnly,
        pricing: spec.pricing,
        execute: (args: unknown) =>
          runValidatedEffect(spec.namespace, spec.name, args, {
            surface: "js",
            ...(opts?.callerPluginId !== undefined
              ? { callerPluginId: opts.callerPluginId }
              : {}),
            ...(options?.workspaceRoot !== undefined ? { cwd: options.workspaceRoot } : {}),
            ...(opts?.handles ?? options?.handles
              ? { handles: opts?.handles ?? options?.handles }
              : {})
          }).pipe(Effect.mapError((err) => `[${err._tag}] ${err.message}`)),
        ...(def.compensate
          ? {
              compensate: (
                args: unknown,
                forwardResult: Schema.Json,
                ctx: { readonly stepIndex: number; readonly failureReason: string }
              ) => def.compensate!(args, forwardResult, ctx)
            }
          : {})
      }))
  }
}
