/**
 * FenixNS × Psionic Code 4-Tier Plugin-System Unification (`FTE-3`, `#15099`).
 *
 * Implements the architectural contracts from `FTE-v1.1` + Extism investigation (`EXT-A1..A7`, `EXT-S1..S5`):
 * - `EXT-A1`: Dual `initSliceMs`/`initFuel` vs `callSliceMs`/`callFuel` budget validation
 * - `EXT-A2`: Deny-by-default & `ro:`-by-default `FenixNamespace` projection from `PluginGrantRecord`
 * - `EXT-A3` / `EXT-A7`: Streaming `maxArtifactBytes` cap + mandatory SHA-256 + Ed25519 `PMW1` signature +
 *   load-time export/import verification (rejects raw `DataPtrLength` / `extism:*` imports `EXT-S1..S3`)
 * - `EXT-A5`: Opt-in secret-scrubbed `--dump-on-trap` diagnostic snapshots
 * - `EXT-A6`: Per-call `OpaqueHandleTable` host context strictly revoked in `finally`
 * - `EXT-S4`: 100% network egress routed through `LastHopCredentialProxy` (zero raw `allowedHosts` SSRF)
 */
import crypto from "node:crypto"
import net from "node:net"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import type { PluginGrantRecord } from "@openagentsinc/shared/plugin-vnext.ts"
import {
  OpaqueCapabilityError,
  createOpaqueHandleTable,
  scrubHostPathsForGuest,
  type FsHandlePermission,
  type OpaqueHandleTable,
  type OpaqueHttpTransport
} from "../plugin/opaqueHandles.ts"
import type { LastHopCredentialProxyHandle } from "../sandbox/lastHopCredentialProxy.ts"
import {
  FENIX_MOUNT_DENY,
  FENIX_MOUNT_RW,
  FenixNamespace,
  fenixNsCheckHalfOpenSlice,
  fenixNsParseMountMode,
  fenixNsPathSafe,
  fenixNsStripMountPrefix,
  fenixNsValidateBudgets,
  type FenixMountMode
} from "./fenixPolicy.ts"

export class FenixPluginSandboxError extends Schema.TaggedError<FenixPluginSandboxError>()(
  "FenixPluginSandboxError",
  {
    code: Schema.String,
    pluginId: Schema.optional(Schema.String),
    message: Schema.String
  }
) {}

export const FENIX_PMW1_MAGIC = Buffer.from("PMW1", "ascii")
export const FENIX_PMW1_VERSION = 1
export const FENIX_DEFAULT_MAX_ARTIFACT_BYTES = 16 * 1024 * 1024
export const FENIX_HARD_MAX_ARTIFACT_BYTES = 64 * 1024 * 1024

export const FENIX_TIER1_CARTRIDGE_CATALOG = [
  {
    id: "psionic-rc.wasm",
    description: "Plan 9 rc deterministic repo inspector/diff/checksum utility over Fenix cowfs",
    requiredExports: ["memory", "_start"],
    sha256: "5e08db6edecb96a611048c7527df68323d6224af45c849bf93a4706d7c8f66e2",
    gcsUrl: "gs://openagentsgemini-psionic-ergo-us/fenix-wasi/v1/psionic-rc.wasm"
  },
  {
    id: "jq.wasm",
    description: "JSON query and transform processor",
    requiredExports: ["memory", "_start"],
    sha256: "b5d702371e67c7cc5b49ec5abcf763aaef0e41cec58d51ea31df773b7d067936",
    gcsUrl: "gs://openagentsgemini-psionic-ergo-us/fenix-wasi/v1/jq.wasm"
  },
  {
    id: "rg.wasm",
    description: "Ripgrep structural text search over cowfs",
    requiredExports: ["memory", "_start"],
    sha256: "fb516d74cc9a72b12c8fe1ba7780c760432e68587f9504be54e9bddfdd3abb5b",
    gcsUrl: "gs://openagentsgemini-psionic-ergo-us/fenix-wasi/v1/rg.wasm"
  },
  {
    id: "sqlite3.wasm",
    description: "Real SQLite3 3.49.1 C amalgamation engine over staged cowfs files",
    requiredExports: ["memory", "_start"],
    sha256: "a12ee5d61b7c4303b59bc4b1860c51ba3bf8a5a4605479660fb8ef8cf52e6f1f",
    gcsUrl: "gs://openagentsgemini-psionic-ergo-us/fenix-wasi/v1/sqlite3.wasm"
  },
  {
    id: "tree-sitter.wasm",
    description: "Multi-language AST outline & symbol extractor (TS/JS/C/Swift/Coax/Python) over cowfs",
    requiredExports: ["memory", "_start"],
    sha256: "e1a1975fdd83b85346453451b883a7358c81894879c75643aca3b524afeeca87",
    gcsUrl: "gs://openagentsgemini-psionic-ergo-us/fenix-wasi/v1/tree-sitter.wasm"
  }
] as const

export interface FenixWasiDualBudgets {
  readonly initSliceMs: number
  readonly initFuel: number
  readonly callSliceMs: number
  readonly callFuel: number
}

export const DEFAULT_FENIX_WASI_BUDGETS: FenixWasiDualBudgets = {
  initSliceMs: 2_000,
  initFuel: 65_536,
  callSliceMs: 5_000,
  callFuel: 32_768
}

export function assertValidFenixWasiBudgets(budgets: FenixWasiDualBudgets): void {
  const status = fenixNsValidateBudgets(
    budgets.initSliceMs,
    budgets.callSliceMs,
    budgets.initFuel,
    budgets.callFuel
  )
  if (status !== "ok") {
    throw new Error(
      `Invalid Fenix WASI dual budgets (${status}): init=${budgets.initSliceMs}ms/${budgets.initFuel}f, call=${budgets.callSliceMs}ms/${budgets.callFuel}f`
    )
  }
}

// ---------------------------------------------------------------------------
// EXT-A2: PluginGrantRecord -> Deny-by-default / ro:-by-default FenixNamespace
// ---------------------------------------------------------------------------

export interface FenixGrantMountRule {
  readonly srcSpec: string
  readonly dstPrefix: string
  readonly mode: FenixMountMode
}

export interface FenixGrantNamespaceProjection {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly namespace: FenixNamespace
  readonly mounts: ReadonlyArray<FenixGrantMountRule>
  readonly rejectedScopes: ReadonlyArray<string>
}

/**
 * Parses `PluginGrantRecord.grantedScopes` into a deny-by-default, `ro:`-by-default `FenixNamespace`.
 *
 * Accepted scope syntax:
 * - `fs:ro:<src>` or `fs:ro:<src>-><dst>` -> `ro:` mount
 * - `fs:rw:<src>` or `fs:rw:<src>-><dst>` -> `rw:` mount
 * - `fs:<src>` or `fs:<src>-><dst>` -> defaults strictly to `ro:` (`EXT-A2`)
 * - `ro:<src>` / `rw:<src>` (optional `-><dst>`) -> explicit mount mode
 *
 * Any path containing `..`, leading `/`, `\`, NUL, or unknown prefix fails closed into `rejectedScopes`.
 */
export function buildFenixNamespaceFromPluginGrant(
  grant: PluginGrantRecord
): FenixGrantNamespaceProjection {
  const namespace = new FenixNamespace()
  const mounts: FenixGrantMountRule[] = []
  const rejectedScopes: string[] = []

  for (const rawScope of grant.grantedScopes) {
    const scope = rawScope.trim()
    if (!scope) continue

    const isFsScope = scope.startsWith("fs:") || scope.startsWith("ro:") || scope.startsWith("rw:")
    if (!isFsScope) continue

    const body = scope.startsWith("fs:") ? scope.slice(3) : scope
    const arrowIdx = body.indexOf("->")
    const rawSrc = (arrowIdx >= 0 ? body.slice(0, arrowIdx) : body).trim()
    const rawDst = (arrowIdx >= 0 ? body.slice(arrowIdx + 2) : fenixNsStripMountPrefix(rawSrc)).trim()

    const mode = fenixNsParseMountMode(rawSrc)
    if (mode === FENIX_MOUNT_DENY || fenixNsPathSafe(rawDst) !== "ok") {
      rejectedScopes.push(rawScope)
      continue
    }

    const srcPath = fenixNsStripMountPrefix(rawSrc)
    const normalizedSrcSpec = mode === FENIX_MOUNT_RW ? `rw:${srcPath}` : `ro:${srcPath}`
    const status = namespace.mount(normalizedSrcSpec, rawDst)
    if (status !== "ok") {
      rejectedScopes.push(rawScope)
      continue
    }

    mounts.push({ srcSpec: srcPath, dstPrefix: rawDst, mode })
  }

  return {
    pluginId: grant.pluginId,
    releaseDigest: grant.releaseDigest,
    namespace,
    mounts,
    rejectedScopes
  }
}

// ---------------------------------------------------------------------------
// EXT-S4: LastHopCredentialProxy Egress Policy Enforcement
// ---------------------------------------------------------------------------

export interface FenixPluginHttpEgressPolicy {
  readonly enabled: boolean
  readonly allowedHosts: ReadonlyArray<string>
  readonly proxyBaseUrl: string | null
  readonly maxCallMsat: number
  readonly maxTurnUsdMicros: number
}

/**
 * Aligns Fenix Tier-1 plugin egress strictly with `LastHopCredentialProxy` (`EXT-S4`).
 * Never permits raw direct HTTP egress via `grant.allowedHosts` (prevents 30x redirect & DNS SSRF).
 */
export function buildFenixPluginHttpEgressPolicy(
  grant: PluginGrantRecord,
  proxyHandle?: LastHopCredentialProxyHandle | null
): FenixPluginHttpEgressPolicy {
  const hosts = grant.allowedHosts
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h.length > 0 && !/[\s/\\@?]/.test(h))

  if (hosts.length === 0) {
    return {
      enabled: false,
      allowedHosts: [],
      proxyBaseUrl: null,
      maxCallMsat: grant.maxCallMsat,
      maxTurnUsdMicros: grant.maxTurnUsdMicros
    }
  }

  if (!proxyHandle) {
    throw new Error(
      `egress_requires_last_hop_proxy: plugin "${grant.pluginId}" declares allowedHosts [${hosts.join(", ")}] but no LastHopCredentialProxy handle was bound (raw host egress is forbidden by EXT-S4).`
    )
  }

  return {
    enabled: true,
    allowedHosts: hosts,
    proxyBaseUrl: proxyHandle.baseUrl,
    maxCallMsat: grant.maxCallMsat,
    maxTurnUsdMicros: grant.maxTurnUsdMicros
  }
}

// ---------------------------------------------------------------------------
// EXT-A6: Guest-Inaccessible Per-Call Host Context Cleared in Effect `Scope`
// ---------------------------------------------------------------------------

interface HostPrivateContextEntry {
  sessionId: string
  pluginId: string
  releaseDigest: string
  handles: OpaqueHandleTable | null
  egress: FenixPluginHttpEgressPolicy | null
}

export interface FenixPluginCallContext {
  readonly callContextId: string
  readonly pluginId: string
  readonly releaseDigest: string
  readonly namespace: FenixNamespace
  readonly mounts: ReadonlyArray<FenixGrantMountRule>
  readonly handles: OpaqueHandleTable
  readonly egress: FenixPluginHttpEgressPolicy
  readonly hasLiveHostContext: () => boolean
  readonly disposed: () => boolean
  readonly dispose: () => void
}

export interface Tier2ModWorkerFenixSpec {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly namespace: FenixNamespace
  readonly mounts: ReadonlyArray<FenixGrantMountRule>
  readonly rejectedScopes: ReadonlyArray<string>
  readonly egress: FenixPluginHttpEgressPolicy
  readonly budgets: FenixWasiDualBudgets
}

/**
 * Builds a unified deny-by-default (`ro:`-by-default) Tier-2 `ModWorker` FenixNS execution spec
 * aligned with `PluginGrantRecord`, `LastHopCredentialProxy`, and dual `init`/`call` budgets.
 */
export function buildTier2ModWorkerFenixSpec(input: {
  readonly grant: PluginGrantRecord
  readonly proxyHandle?: LastHopCredentialProxyHandle | null | undefined
  readonly budgets?: FenixWasiDualBudgets | undefined
}): Tier2ModWorkerFenixSpec {
  const budgets = input.budgets ?? DEFAULT_FENIX_WASI_BUDGETS
  assertValidFenixWasiBudgets(budgets)
  const projection = buildFenixNamespaceFromPluginGrant(input.grant)
  const egress = buildFenixPluginHttpEgressPolicy(input.grant, input.proxyHandle)
  return {
    pluginId: input.grant.pluginId,
    releaseDigest: input.grant.releaseDigest,
    namespace: projection.namespace,
    mounts: projection.mounts,
    rejectedScopes: projection.rejectedScopes,
    egress,
    budgets
  }
}

function createLastHopOpaqueHttpTransport(input: {
  readonly workspaceRoot: string
  readonly egress: FenixPluginHttpEgressPolicy
  readonly proxyHandle: LastHopCredentialProxyHandle
  readonly fetchImpl?: typeof fetch | undefined
}): OpaqueHttpTransport {
  const allowedSet = new Set(input.egress.allowedHosts.map((h) => h.toLowerCase()))
  const proxyRoot = input.proxyHandle.baseUrl.replace(/\/+$/, "")
  const doFetch = input.fetchImpl ?? globalThis.fetch

  return (reqInput) =>
    Effect.tryPromise({
      try: async () => {
        if (!input.egress.enabled) {
          throw new OpaqueCapabilityError({
            code: "host_not_allowed",
            message: "HTTP egress is disabled by FenixNS plugin grant."
          })
        }
        let target: URL
        try {
          target = new URL(reqInput.url)
        } catch {
          throw new OpaqueCapabilityError({
            code: "host_not_allowed",
            message: `Invalid HTTP target URL '${reqInput.url}'.`
          })
        }
        const hostLower = target.hostname.toLowerCase()
        if (!allowedSet.has(hostLower)) {
          throw new OpaqueCapabilityError({
            code: "host_not_allowed",
            message: `Host '${hostLower}' is not permitted by FenixNS plugin grant.`
          })
        }
        const fwdHeaders: Record<string, string> = {}
        for (const [k, v] of Object.entries(reqInput.headers)) {
          const lower = k.toLowerCase()
          if (lower === "host" || lower === "x-psionic-target-url") continue
          fwdHeaders[k] = v
        }
        fwdHeaders["X-Psionic-Target-Url"] = target.toString()
        if (reqInput.pluginId) {
          fwdHeaders["X-Psionic-Plugin-Id"] = reqInput.pluginId
        }
        const res = await doFetch(`${proxyRoot}/`, {
          method: reqInput.method,
          redirect: "error",
          headers: fwdHeaders,
          ...(reqInput.body !== undefined ? { body: reqInput.body } : {})
        })
        const respHeaders: Record<string, string> = {}
        res.headers.forEach((v, k) => {
          respHeaders[k.toLowerCase()] = v
        })
        const body = await res.text()
        return {
          status: res.status,
          headers: respHeaders,
          body
        }
      },
      catch: (err) =>
        err instanceof OpaqueCapabilityError
          ? err
          : new OpaqueCapabilityError({
              code: "execution_failed",
              message: scrubHostPathsForGuest(
                err instanceof Error ? err.message : String(err),
                input.workspaceRoot
              )
            })
    })
}

function wrapHandleTableWithFenixNamespace(
  baseHandles: OpaqueHandleTable,
  namespace: FenixNamespace
): OpaqueHandleTable {
  const guestPathByHandleId = new Map<string, string>()

  const checkGuestAccess = (
    rawGuestPath: string,
    wantWrite: boolean
  ): { readonly ok: true; readonly hostRelPath: string } | { readonly ok: false; readonly error: OpaqueCapabilityError } => {
    const cleanGuest = rawGuestPath.trim()
    const resolved = namespace.resolve(cleanGuest, wantWrite)
    if (resolved.status !== "ok" || !resolved.mount) {
      return {
        ok: false,
        error: new OpaqueCapabilityError({
          code: "path_outside_scope",
          capabilityKey: `fs:${cleanGuest}`,
          message: `FenixNS mount policy rejected ${wantWrite ? "write" : "read"} on '${cleanGuest}' (${resolved.status}).`
        })
      }
    }
    const suffix = cleanGuest.slice(resolved.mount.dstPrefix.length)
    const hostRelPath = `${resolved.mount.srcSpec}${suffix}`
    return { ok: true, hostRelPath }
  }

  return {
    ...baseHandles,
    mintFsHandle: (mintInput) =>
      Effect.gen(function* () {
        const perms: ReadonlyArray<FsHandlePermission> =
          mintInput.permissions && mintInput.permissions.length > 0
            ? [...mintInput.permissions]
            : ["read"]
        const wantWrite = perms.includes("write")
        const checked = checkGuestAccess(mintInput.relativePath, wantWrite)
        if (!checked.ok) {
          return yield* checked.error
        }
        const desc = yield* baseHandles.mintFsHandle({
          ...mintInput,
          relativePath: checked.hostRelPath,
          permissions: perms
        })
        guestPathByHandleId.set(desc.handleId, mintInput.relativePath.trim())
        return desc
      }),
    readFsText: (handleId, callerPluginId) =>
      Effect.gen(function* () {
        const guestPath = guestPathByHandleId.get(handleId)
        if (guestPath !== undefined) {
          const checked = checkGuestAccess(guestPath, false)
          if (!checked.ok) return yield* checked.error
        }
        return yield* baseHandles.readFsText(handleId, callerPluginId)
      }),
    writeFsText: (handleId, content, callerPluginId) =>
      Effect.gen(function* () {
        const guestPath = guestPathByHandleId.get(handleId)
        if (guestPath !== undefined) {
          const checked = checkGuestAccess(guestPath, true)
          if (!checked.ok) return yield* checked.error
        }
        return yield* baseHandles.writeFsText(handleId, content, callerPluginId)
      }),
    resolveHostFsPath: (handleId, requiredPermission, callerPluginId) =>
      Effect.gen(function* () {
        const guestPath = guestPathByHandleId.get(handleId)
        if (guestPath !== undefined) {
          const checked = checkGuestAccess(guestPath, requiredPermission === "write")
          if (!checked.ok) return yield* checked.error
        }
        return yield* baseHandles.resolveHostFsPath(handleId, requiredPermission, callerPluginId)
      }),
    revokeHandle: (handleId) => {
      guestPathByHandleId.delete(handleId)
      return baseHandles.revokeHandle(handleId)
    },
    revokeAll: (reason) => {
      guestPathByHandleId.clear()
      return baseHandles.revokeAll(reason)
    }
  }
}

export function createFenixPluginCallContext(input: {
  readonly workspaceRoot: string
  readonly grant: PluginGrantRecord
  readonly sessionId?: string | undefined
  readonly proxyHandle?: LastHopCredentialProxyHandle | null | undefined
  readonly httpFetchImpl?: typeof fetch | undefined
}): FenixPluginCallContext {
  const projection = buildFenixNamespaceFromPluginGrant(input.grant)
  const egress = buildFenixPluginHttpEgressPolicy(input.grant, input.proxyHandle)
  const baseHandles = createOpaqueHandleTable({
    workspaceRoot: input.workspaceRoot,
    allowedHosts: egress.allowedHosts,
    ...(input.proxyHandle
      ? {
          httpTransport: createLastHopOpaqueHttpTransport({
            workspaceRoot: input.workspaceRoot,
            egress,
            proxyHandle: input.proxyHandle,
            fetchImpl: input.httpFetchImpl
          })
        }
      : {})
  })
  const handles = wrapHandleTableWithFenixNamespace(baseHandles, projection.namespace)
  const callContextId = `fctx_${crypto.randomBytes(16).toString("hex")}`
  const hostRegistry = new Map<string, HostPrivateContextEntry>([
    [
      callContextId,
      {
        sessionId: input.sessionId ?? "ephemeral",
        pluginId: input.grant.pluginId,
        releaseDigest: input.grant.releaseDigest,
        handles,
        egress
      }
    ]
  ])
  let isDisposed = false

  return {
    callContextId,
    pluginId: input.grant.pluginId,
    releaseDigest: input.grant.releaseDigest,
    namespace: projection.namespace,
    mounts: projection.mounts,
    handles,
    egress,
    hasLiveHostContext: () => hostRegistry.has(callContextId),
    disposed: () => isDisposed,
    dispose: () => {
      if (isDisposed) return
      isDisposed = true
      const entry = hostRegistry.get(callContextId)
      if (entry) {
        entry.handles = null
        entry.egress = null
        entry.sessionId = ""
      }
      hostRegistry.clear()
      handles.revokeAll("scope_closed")
    }
  }
}

/**
 * Pure Effect v4 `Scope`-backed host context resource (`EXT-A6`):
 * Unconditionally clears guest-inaccessible host state & revokes `OpaqueHandleTable` handles
 * inside the Effect `Scope` finalizer on success, typed failure, defect, or fiber interruption.
 */
export const acquireFenixPluginCallContextEffect = Effect.fn(
  "FenixPlugin.acquireCallContext"
)(function* (input: {
  readonly workspaceRoot: string
  readonly grant: PluginGrantRecord
  readonly sessionId?: string | undefined
  readonly proxyHandle?: LastHopCredentialProxyHandle | null | undefined
  readonly httpFetchImpl?: typeof fetch | undefined
}): Effect.fn.Return<FenixPluginCallContext, FenixPluginSandboxError, Scope.Scope> {
  return yield* Effect.acquireRelease(
    Effect.try({
      try: () => createFenixPluginCallContext(input),
      catch: (err) =>
        new FenixPluginSandboxError({
          code: "context_init_failed",
          pluginId: input.grant.pluginId,
          message: err instanceof Error ? err.message : String(err)
        })
    }),
    (ctx) => Effect.sync(() => ctx.dispose())
  )
})

export function withScopedFenixPluginCallEffect<A, E, R>(
  input: {
    readonly workspaceRoot: string
    readonly grant: PluginGrantRecord
    readonly sessionId?: string | undefined
    readonly proxyHandle?: LastHopCredentialProxyHandle | null | undefined
    readonly httpFetchImpl?: typeof fetch | undefined
  },
  fn: (ctx: FenixPluginCallContext) => Effect.Effect<A, E, R>
): Effect.Effect<A, E | FenixPluginSandboxError, Exclude<R, Scope.Scope>> {
  return Effect.scoped(Effect.flatMap(acquireFenixPluginCallContextEffect(input), fn))
}

/**
 * Executes `fn` with a freshly minted per-call `FenixPluginCallContext` and guarantees
 * `OpaqueHandleTable` revocation in `finally` even on trap/abort/throw (`EXT-A6`).
 */
export async function withFenixPluginCallContext<T>(
  input: {
    readonly workspaceRoot: string
    readonly grant: PluginGrantRecord
    readonly proxyHandle?: LastHopCredentialProxyHandle | null | undefined
    readonly httpFetchImpl?: typeof fetch | undefined
  },
  fn: (ctx: FenixPluginCallContext) => Promise<T>
): Promise<T> {
  const ctx = createFenixPluginCallContext(input)
  try {
    return await fn(ctx)
  } finally {
    ctx.dispose()
  }
}

// ---------------------------------------------------------------------------
// EXT-A3 / EXT-A7 / EXT-S1..S3: PMW1 Ed25519 + SHA-256 + Streaming Cap + Exports
// ---------------------------------------------------------------------------

export interface Pmw1CartridgeMetadata {
  readonly id: string
  readonly version: string
  readonly sha256: string
  readonly requiredExports: ReadonlyArray<string>
  readonly maxMemoryPages?: number | undefined
  readonly abi: "wasi_snapshot_preview1"
  readonly inputSchemaSha256?: string | undefined
  readonly outputSchemaSha256?: string | undefined
}

export interface FenixCartridgeSchemaCheck {
  readonly inputSchemaSha256?: string | undefined
  readonly outputSchemaSha256?: string | undefined
}

export interface VerifiedWasmCartridge {
  readonly cartridgeId: string
  readonly sha256: string
  readonly byteLength: number
  readonly wasmBytes: Uint8Array
  readonly module: WebAssembly.Module
  readonly exports: ReadonlyArray<string>
  readonly imports: ReadonlyArray<{ readonly module: string; readonly name: string; readonly kind: string }>
  readonly signedPmw1: boolean
  readonly signerPubkeyHex?: string | undefined
  readonly metadata?: Pmw1CartridgeMetadata | undefined
}

const FORBIDDEN_IMPORT_MODULES = new Set(["extism:host/env", "extism:host/user", "extism"])
const FORBIDDEN_IMPORT_NAME_RE = /(?:data_ptr|ptr_len|host_ptr|raw_memory|extism_)/i

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex")
}

function sha256Digest(bytes: Uint8Array): Buffer {
  return crypto.createHash("sha256").update(bytes).digest()
}

function ed25519SpkiFromRawPublicKey(rawPubkey32: Uint8Array): crypto.KeyObject {
  // ASN.1 DER SubjectPublicKeyInfo prefix for Ed25519 (OID 1.3.101.112)
  const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex")
  return crypto.createPublicKey({
    key: Buffer.concat([spkiPrefix, Buffer.from(rawPubkey32)]),
    format: "der",
    type: "spki"
  })
}

export function buildPmw1SigningPayload(metaJsonBytes: Uint8Array, wasmBytes: Uint8Array): Buffer {
  return Buffer.concat([
    Buffer.from("PMW1\0", "ascii"),
    sha256Digest(metaJsonBytes),
    sha256Digest(wasmBytes)
  ])
}

/**
 * Encodes and Ed25519-signs a `PMW1` cartridge envelope (binary-compatible with iOS `WasmCartridgeStore.swift`).
 */
export function encodeSignedPmw1Cartridge(input: {
  readonly metadata: Omit<Pmw1CartridgeMetadata, "sha256"> & { readonly sha256?: string | undefined }
  readonly wasmBytes: Uint8Array
  readonly privateKey: crypto.KeyObject
  readonly rawPublicKey32: Uint8Array
}): Uint8Array {
  if (input.rawPublicKey32.byteLength !== 32) {
    throw new Error("PMW1 raw Ed25519 public key must be exactly 32 bytes")
  }
  const actualSha = sha256Hex(input.wasmBytes)
  const fullMeta: Pmw1CartridgeMetadata = {
    id: input.metadata.id,
    version: input.metadata.version,
    sha256: input.metadata.sha256 ?? actualSha,
    requiredExports: input.metadata.requiredExports,
    ...(input.metadata.maxMemoryPages !== undefined ? { maxMemoryPages: input.metadata.maxMemoryPages } : {}),
    ...(input.metadata.inputSchemaSha256 !== undefined ? { inputSchemaSha256: input.metadata.inputSchemaSha256 } : {}),
    ...(input.metadata.outputSchemaSha256 !== undefined ? { outputSchemaSha256: input.metadata.outputSchemaSha256 } : {}),
    abi: input.metadata.abi
  }
  const metaBytes = Buffer.from(JSON.stringify(fullMeta), "utf8")
  const signPayload = buildPmw1SigningPayload(metaBytes, input.wasmBytes)
  const signature = crypto.sign(null, signPayload, input.privateKey)
  if (signature.byteLength !== 64) {
    throw new Error(`Expected 64-byte Ed25519 signature, got ${signature.byteLength}`)
  }

  // Header: 4 magic + 2 version + 2 flags + 32 pubkey + 64 sig + 4 metaLen + meta + 4 wasmLen + wasm
  const totalLen = 4 + 2 + 2 + 32 + 64 + 4 + metaBytes.byteLength + 4 + input.wasmBytes.byteLength
  const out = Buffer.allocUnsafe(totalLen)
  let off = 0
  FENIX_PMW1_MAGIC.copy(out, off); off += 4
  out.writeUInt16LE(FENIX_PMW1_VERSION, off); off += 2
  out.writeUInt16LE(0, off); off += 2
  Buffer.from(input.rawPublicKey32).copy(out, off); off += 32
  signature.copy(out, off); off += 64
  out.writeUInt32LE(metaBytes.byteLength, off); off += 4
  metaBytes.copy(out, off); off += metaBytes.byteLength
  out.writeUInt32LE(input.wasmBytes.byteLength, off); off += 4
  Buffer.from(input.wasmBytes).copy(out, off)
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength)
}

export async function streamBoundedArtifactWithSha256(
  source: Uint8Array | AsyncIterable<Uint8Array>,
  maxArtifactBytes: number = FENIX_DEFAULT_MAX_ARTIFACT_BYTES
): Promise<{ readonly bytes: Uint8Array; readonly streamSha256: string }> {
  const cap = Math.min(Math.max(1, maxArtifactBytes), FENIX_HARD_MAX_ARTIFACT_BYTES)
  const hasher = crypto.createHash("sha256")
  if (source instanceof Uint8Array) {
    if (source.byteLength > cap) {
      throw new Error(`artifact_too_large: ${source.byteLength} B exceeds maxArtifactBytes (${cap} B)`)
    }
    hasher.update(source)
    return { bytes: source, streamSha256: hasher.digest("hex") }
  }

  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of source) {
    total += chunk.byteLength
    if (total > cap) {
      throw new Error(`artifact_too_large: streamed ${total} B exceeds maxArtifactBytes (${cap} B)`)
    }
    hasher.update(chunk)
    chunks.push(chunk)
  }
  const bytes = new Uint8Array(
    Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)))
  )
  return { bytes, streamSha256: hasher.digest("hex") }
}

export async function readBoundedArtifactBytes(
  source: Uint8Array | AsyncIterable<Uint8Array>,
  maxArtifactBytes: number = FENIX_DEFAULT_MAX_ARTIFACT_BYTES
): Promise<Uint8Array> {
  const { bytes } = await streamBoundedArtifactWithSha256(source, maxArtifactBytes)
  return bytes
}

export function isPrivateOrReservedIp(hostOrIp: string): boolean {
  const clean = hostOrIp.replace(/^\[|\]$/g, "").trim().toLowerCase()
  if (clean === "localhost" || clean.endsWith(".localhost") || clean.endsWith(".internal")) {
    return true
  }
  const ver = net.isIP(clean)
  if (ver === 4) {
    const parts = clean.split(".").map((x) => Number.parseInt(x, 10))
    const a = parts[0] ?? 0
    const b = parts[1] ?? 0
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }
  if (ver === 6) {
    if (clean === "::" || clean === "::1") return true
    if (clean.startsWith("fe80:") || clean.startsWith("fc") || clean.startsWith("fd")) return true
    if (clean.startsWith("::ffff:")) {
      return isPrivateOrReservedIp(clean.slice(7))
    }
  }
  return false
}

/**
 * Fetches a WASI/Class-E cartridge strictly via `LastHopCredentialProxy` (`EXT-A3`, `EXT-S4`),
 * blocking private/metadata/loopback target hosts, rejecting 30x redirects, enforcing
 * `maxArtifactBytes` during download, and verifying streaming SHA-256 before returning bytes.
 */
export async function fetchPinnedCartridgeViaLastHopProxy(input: {
  readonly url: string
  readonly expectedSha256: string
  readonly proxyHandle: LastHopCredentialProxyHandle
  readonly maxArtifactBytes?: number | undefined
  readonly pinnedResolvedIp?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
}): Promise<Uint8Array> {
  const normalizedExpected = input.expectedSha256.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(normalizedExpected)) {
    throw new Error("invalid_expected_sha256: expected 64-hex lowercase SHA-256 digest")
  }
  let parsedUrl: URL
  try {
    parsedUrl = new URL(input.url)
  } catch {
    throw new Error(`invalid_cartridge_url: ${input.url}`)
  }
  if (parsedUrl.protocol !== "https:") {
    throw new Error(`insecure_cartridge_url: only https:// cartridge URLs are permitted (${parsedUrl.protocol})`)
  }
  if (isPrivateOrReservedIp(parsedUrl.hostname)) {
    throw new Error(`ssrf_blocked_host: cartridge host "${parsedUrl.hostname}" is private or reserved`)
  }
  if (input.pinnedResolvedIp !== undefined) {
    if (net.isIP(input.pinnedResolvedIp) === 0 || isPrivateOrReservedIp(input.pinnedResolvedIp)) {
      throw new Error(`ssrf_blocked_pinned_ip: pinned IP "${input.pinnedResolvedIp}" is invalid or private`)
    }
  }

  const cap = Math.min(
    Math.max(1, input.maxArtifactBytes ?? FENIX_DEFAULT_MAX_ARTIFACT_BYTES),
    FENIX_HARD_MAX_ARTIFACT_BYTES
  )
  const proxyEndpoint = `${input.proxyHandle.baseUrl.replace(/\/+$/, "")}/fenix-artifact`
  const doFetch = input.fetchImpl ?? globalThis.fetch
  const resp = await doFetch(proxyEndpoint, {
    method: "GET",
    redirect: "error",
    headers: {
      "X-Fenix-Target-Url": parsedUrl.toString(),
      ...(input.pinnedResolvedIp ? { "X-Fenix-Pinned-Ip": input.pinnedResolvedIp } : {})
    },
    ...(input.signal ? { signal: input.signal } : {})
  })
  if (resp.status >= 300 && resp.status < 400) {
    throw new Error(`redirect_rejected: HTTP ${resp.status} redirects require re-pinned IP validation`)
  }
  if (!resp.ok) {
    throw new Error(`cartridge_fetch_failed: HTTP ${resp.status}`)
  }
  const declaredLen = resp.headers.get("content-length")
  if (declaredLen !== null) {
    const parsedLen = Number.parseInt(declaredLen, 10)
    if (Number.isFinite(parsedLen) && parsedLen > cap) {
      throw new Error(`artifact_too_large: Content-Length ${parsedLen} B exceeds maxArtifactBytes (${cap} B)`)
    }
  }

  async function* bodyChunks(): AsyncGenerator<Uint8Array> {
    if (!resp.body) {
      const ab = await resp.arrayBuffer()
      yield new Uint8Array(ab)
      return
    }
    const reader = resp.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value && value.byteLength > 0) yield value
      }
    } finally {
      reader.releaseLock()
    }
  }

  const { bytes, streamSha256 } = await streamBoundedArtifactWithSha256(bodyChunks(), cap)
  if (streamSha256 !== normalizedExpected) {
    throw new Error(
      `sha256_mismatch: streamed cartridge digest ${streamSha256} != expected ${normalizedExpected}`
    )
  }
  return bytes
}

/**
 * Verifies a WASI `.wasm` or Ed25519-signed `PMW1` cartridge BEFORE instantiation (`EXT-A3`, `EXT-A7`, `EXT-S1..S3`):
 * 1. Streaming `maxArtifactBytes` cap
 * 2. Optional `PMW1` Ed25519 signature verification against pinned public keys
 * 3. Mandatory SHA-256 verification against `expectedSha256` (and `PMW1` metadata `sha256`)
 * 4. `WebAssembly.compile` + load-time export/import verification (rejects missing exports & `extism:*`/`DataPtrLength` imports)
 */
export async function verifyWasmCartridgeArtifact(input: {
  readonly cartridgeId: string
  readonly source: Uint8Array | AsyncIterable<Uint8Array>
  readonly expectedSha256: string
  readonly maxArtifactBytes?: number | undefined
  readonly requiredExports?: ReadonlyArray<string> | undefined
  readonly expectedSchema?: FenixCartridgeSchemaCheck | undefined
  readonly trustedEd25519PubkeysHex?: ReadonlyArray<string> | undefined
  readonly requireSignedPmw1?: boolean | undefined
}): Promise<VerifiedWasmCartridge> {
  const normalizedExpectedSha = input.expectedSha256.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(normalizedExpectedSha)) {
    throw new Error(`invalid_expected_sha256: expected 64-hex lowercase SHA-256 digest`)
  }

  const raw = await readBoundedArtifactBytes(input.source, input.maxArtifactBytes)
  if (raw.byteLength < 8) {
    throw new Error(`invalid_artifact: artifact is smaller than 8 bytes (${raw.byteLength} B)`)
  }

  let wasmBytes: Uint8Array = raw
  let signedPmw1 = false
  let signerPubkeyHex: string | undefined
  let metadata: Pmw1CartridgeMetadata | undefined
  let requiredExports: ReadonlyArray<string> = input.requiredExports ?? ["memory", "_start"]

  const isPmw1 =
    raw[0] === 0x50 && raw[1] === 0x4d && raw[2] === 0x57 && raw[3] === 0x31 // "PMW1"

  if (isPmw1) {
    if (raw.byteLength < 112) {
      throw new Error(`invalid_pmw1_header: truncated PMW1 envelope (${raw.byteLength} B)`)
    }
    const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
    const version = buf.readUInt16LE(4)
    if (version !== FENIX_PMW1_VERSION) {
      throw new Error(`unsupported_pmw1_version: expected ${FENIX_PMW1_VERSION}, got ${version}`)
    }
    const pubkeyRaw = buf.subarray(8, 40)
    const sigRaw = buf.subarray(40, 104)
    const metaLen = buf.readUInt32LE(104)
    const metaStart = 108
    if (
      metaLen === 0 ||
      metaLen > 65_536 ||
      fenixNsCheckHalfOpenSlice(metaStart, metaLen + 4, buf.byteLength) !== "ok"
    ) {
      throw new Error(`invalid_pmw1_metadata_len: ${metaLen}`)
    }
    const metaEnd = metaStart + metaLen
    const metaBytes = buf.subarray(metaStart, metaEnd)
    const wasmLen = buf.readUInt32LE(metaEnd)
    const wasmStart = metaEnd + 4
    if (
      wasmLen < 8 ||
      fenixNsCheckHalfOpenSlice(wasmStart, wasmLen, buf.byteLength) !== "ok" ||
      wasmStart + wasmLen !== buf.byteLength
    ) {
      throw new Error(`invalid_pmw1_wasm_len: ${wasmLen} (envelope ${buf.byteLength} B)`)
    }
    const wasmEnd = wasmStart + wasmLen
    wasmBytes = new Uint8Array(buf.subarray(wasmStart, wasmEnd))
    signerPubkeyHex = Buffer.from(pubkeyRaw).toString("hex")

    if (input.trustedEd25519PubkeysHex && input.trustedEd25519PubkeysHex.length > 0) {
      const trusted = new Set(input.trustedEd25519PubkeysHex.map((k) => k.trim().toLowerCase()))
      if (!trusted.has(signerPubkeyHex)) {
        throw new Error(`untrusted_pmw1_signer: pubkey ${signerPubkeyHex.slice(0, 12)}... is not pinned`)
      }
    }

    const verifyPayload = buildPmw1SigningPayload(metaBytes, wasmBytes)
    const keyObj = ed25519SpkiFromRawPublicKey(pubkeyRaw)
    const sigOk = crypto.verify(null, verifyPayload, keyObj, sigRaw)
    if (!sigOk) {
      throw new Error(`invalid_pmw1_signature: Ed25519 signature verification failed`)
    }

    metadata = JSON.parse(metaBytes.toString("utf8")) as Pmw1CartridgeMetadata
    if (!metadata || typeof metadata.id !== "string" || typeof metadata.sha256 !== "string") {
      throw new Error(`invalid_pmw1_metadata: missing id or sha256`)
    }
    if (metadata.abi !== "wasi_snapshot_preview1") {
      throw new Error(`unsupported_pmw1_abi: ${String(metadata.abi)}`)
    }
    if (metadata.sha256.toLowerCase() !== normalizedExpectedSha) {
      throw new Error(
        `pmw1_sha256_mismatch: metadata sha256 ${metadata.sha256} != expected ${normalizedExpectedSha}`
      )
    }
    if (
      input.expectedSchema?.inputSchemaSha256 &&
      metadata.inputSchemaSha256?.toLowerCase() !== input.expectedSchema.inputSchemaSha256.toLowerCase()
    ) {
      throw new Error(
        `schema_signature_mismatch: inputSchemaSha256 ${String(metadata.inputSchemaSha256)} != expected ${input.expectedSchema.inputSchemaSha256}`
      )
    }
    if (
      input.expectedSchema?.outputSchemaSha256 &&
      metadata.outputSchemaSha256?.toLowerCase() !== input.expectedSchema.outputSchemaSha256.toLowerCase()
    ) {
      throw new Error(
        `schema_signature_mismatch: outputSchemaSha256 ${String(metadata.outputSchemaSha256)} != expected ${input.expectedSchema.outputSchemaSha256}`
      )
    }
    if (Array.isArray(metadata.requiredExports) && metadata.requiredExports.length > 0) {
      const merged = new Set([...requiredExports, ...metadata.requiredExports])
      requiredExports = Array.from(merged)
    }
    signedPmw1 = true
  } else if (input.requireSignedPmw1) {
    throw new Error(`unsigned_cartridge_rejected: requireSignedPmw1 is enabled for "${input.cartridgeId}"`)
  }

  // Verify raw Wasm magic (`\0asm`)
  if (wasmBytes[0] !== 0x00 || wasmBytes[1] !== 0x61 || wasmBytes[2] !== 0x73 || wasmBytes[3] !== 0x6d) {
    throw new Error(`invalid_wasm_magic: cartridge "${input.cartridgeId}" does not start with \\0asm`)
  }

  // Mandatory SHA-256 verification before compiling (`EXT-A3`)
  const actualSha = sha256Hex(wasmBytes)
  if (actualSha !== normalizedExpectedSha) {
    throw new Error(
      `sha256_mismatch: cartridge "${input.cartridgeId}" digest ${actualSha} != expected ${normalizedExpectedSha}`
    )
  }

  const module = await WebAssembly.compile(new Uint8Array(wasmBytes))
  const moduleExports = WebAssembly.Module.exports(module).map((e) => e.name)
  const exportSet = new Set(moduleExports)

  // Load-time export verification (`EXT-A7`)
  for (const reqExp of requiredExports) {
    if (!exportSet.has(reqExp)) {
      throw new Error(
        `missing_required_export: cartridge "${input.cartridgeId}" missing required export "${reqExp}" (found: ${moduleExports.join(", ")})`
      )
    }
  }

  // Reject Extism / raw pointer / DataPtrLength imports (`EXT-S1..S3`)
  const moduleImports = WebAssembly.Module.imports(module).map((imp) => ({
    module: imp.module,
    name: imp.name,
    kind: imp.kind
  }))
  for (const imp of moduleImports) {
    if (
      FORBIDDEN_IMPORT_MODULES.has(imp.module.toLowerCase()) ||
      FORBIDDEN_IMPORT_NAME_RE.test(imp.name)
    ) {
      throw new Error(
        `forbidden_abi_import: cartridge "${input.cartridgeId}" imports forbidden "${imp.module}.${imp.name}" (EXT-S1..S3 bans Extism / DataPtrLength raw pointer ABIs)`
      )
    }
    if (imp.module !== "wasi_snapshot_preview1") {
      throw new Error(
        `unsupported_import_module: cartridge "${input.cartridgeId}" imports "${imp.module}.${imp.name}" (only wasi_snapshot_preview1 is permitted)`
      )
    }
  }

  return {
    cartridgeId: input.cartridgeId,
    sha256: actualSha,
    byteLength: wasmBytes.byteLength,
    wasmBytes,
    module,
    exports: moduleExports,
    imports: moduleImports,
    signedPmw1,
    ...(signerPubkeyHex !== undefined ? { signerPubkeyHex } : {}),
    ...(metadata !== undefined ? { metadata } : {})
  }
}

// ---------------------------------------------------------------------------
// EXT-A5: Opt-in Secret-Scrubbed `--dump-on-trap` Diagnostics
// ---------------------------------------------------------------------------

export interface FenixWasiTrapDump {
  readonly enabled: true
  readonly cartridgeId: string
  readonly branchId: string
  readonly trapKind: string
  readonly message: string
  readonly elapsedMs: number
  readonly bindSpecSha256?: string | undefined
  readonly scrubbed: true
}

export function buildSanitizedWasiTrapDump(input: {
  readonly cartridgeId: string
  readonly branchId: string
  readonly trapKind: string
  readonly rawMessage: string
  readonly elapsedMs: number
  readonly workspaceRoot?: string | undefined
  readonly bindSpecSha256?: string | undefined
  readonly secretValues?: ReadonlyArray<string> | undefined
}): FenixWasiTrapDump {
  let msg = scrubHostPathsForGuest(input.rawMessage, input.workspaceRoot)
  // Scrub common token prefixes and explicit caller secrets
  msg = msg.replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|oa_[A-Za-z0-9_-]{12,}|pss1\.[A-Za-z0-9._-]+|Bearer\s+[A-Za-z0-9._~+/-]{8,})\b/g, "<redacted-secret>")
  if (input.secretValues) {
    for (const secret of input.secretValues) {
      if (secret && secret.length >= 4) {
        msg = msg.split(secret).join("<redacted-secret>")
      }
    }
  }
  return {
    enabled: true,
    cartridgeId: input.cartridgeId,
    branchId: input.branchId,
    trapKind: input.trapKind,
    message: msg.slice(0, 1024),
    elapsedMs: Number(input.elapsedMs.toFixed(3)),
    ...(input.bindSpecSha256 !== undefined ? { bindSpecSha256: input.bindSpecSha256 } : {}),
    scrubbed: true
  }
}
