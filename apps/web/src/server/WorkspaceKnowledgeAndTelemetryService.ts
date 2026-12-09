import { createHash, randomBytes } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import {
  admitFileAccess,
  admitFileLeaseTtl,
  admitFileWriteLease,
  classifyTelemetryStatus,
  computeTelemetryLatencyBin,
  type KnowledgeRootKind,
  makeEmpty24Bins,
  mergeHistogramSlices,
  type MergedHistogramSummary,
  parseKnowledgePath,
  TELEMETRY_BUCKET_WINDOW_MS,
  type TelemetryHopKind
} from "@openagentsinc/shared/workspace-knowledge-telemetry.ts"
import {
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"

export interface KnowledgeFileProvenance {
  readonly function_id?: string | undefined
  readonly run_id?: string | undefined
  readonly workflow_run_id?: string | undefined
}

export interface KnowledgeFileVersionRecord {
  readonly version: number
  readonly sha256: string
  readonly byte_length: number
  readonly content_type: string
  readonly author_account_id: string
  readonly provenance: KnowledgeFileProvenance | null
  readonly created_at_ms: number
}

interface StoredFileVersionDoc {
  readonly version: number
  readonly sha256: string
  readonly byteLength: number
  readonly contentType: string
  readonly contentBase64: string
  readonly authorAccountId: string
  readonly provenance: KnowledgeFileProvenance | null
  readonly createdAtMs: number
}

interface StoredFileLeaseDoc {
  readonly leaseId: string
  readonly holderAccountId: string
  readonly expiresAtMs: number
}

interface StoredKnowledgeFileDoc {
  readonly fileId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly rootKind: KnowledgeRootKind
  readonly canonicalPath: string
  readonly ownerAccountId: string
  visibility: "workspace" | "protected"
  latestVersion: number
  versions: Array<StoredFileVersionDoc>
  activeLease: StoredFileLeaseDoc | null
  readonly createdAtMs: number
  updatedAtMs: number
}

interface StoredTelemetryBucketDoc {
  readonly bucketKey: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly hopKind: TelemetryHopKind
  readonly bucketStartMs: number
  binsOk: Array<number>
  bins4xx: Array<number>
  bins5xx: Array<number>
  maxDurationMs: number
  updatedAtMs: number
}

export interface WorkspaceKnowledgeAndTelemetryServiceApi {
  readonly recordSpanSync: (params: {
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly hopKind: TelemetryHopKind
    readonly httpStatus: number
    readonly durationMs: number
    readonly timestampMs?: number | undefined
  }) => void
  readonly queryAggregateSync: (params: {
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly hopKind?: TelemetryHopKind | undefined
    readonly sinceMs?: number | undefined
    readonly untilMs?: number | undefined
  }) => MergedHistogramSummary
}

const objSchema = (required: ReadonlyArray<string> = []): Record<string, unknown> => ({
  type: "object",
  additionalProperties: true,
  ...(required.length > 0 ? { required } : {})
})

const sha256Hex = (buf: Buffer): string =>
  createHash("sha256").update(buf).digest("hex")

const inferHopFromAction = (actionName: string): TelemetryHopKind => {
  if (actionName.startsWith("openagents.database.")) return "database"
  if (actionName.startsWith("openagents.function.")) return "function"
  if (actionName.startsWith("openagents.machine.")) return "machine"
  if (actionName.startsWith("openagents.workflow.")) return "workflow"
  return "action_bus"
}

const VALID_HOPS: ReadonlySet<string> = new Set([
  "http",
  "action_bus",
  "workflow",
  "function",
  "machine",
  "database"
])

export const makeWorkspaceKnowledgeAndTelemetryServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): WorkspaceKnowledgeAndTelemetryServiceApi => {
  const { actionInvoke, persistence } = deps
  const store = persistence ?? actionInvoke.persistence

  const files = new PersistedMap<StoredKnowledgeFileDoc>(store, "workspace_knowledge.files")
  const telemetryBuckets = new PersistedMap<StoredTelemetryBucketDoc>(
    store,
    "workspace_telemetry.buckets_5m"
  )

  const fileKey = (scope: ActionScopeKind, scopeId: string, canonicalPath: string): string =>
    `${scope}:${scopeId}:${canonicalPath}`

  const toPublicFileSummary = (doc: StoredKnowledgeFileDoc, nowMs: number) => {
    const latest = doc.versions[doc.versions.length - 1]
    const leaseActive = doc.activeLease !== null && doc.activeLease.expiresAtMs > nowMs
    return {
      file_id: doc.fileId,
      path: doc.canonicalPath,
      root: doc.rootKind,
      visibility: doc.visibility,
      latest_version: doc.latestVersion,
      byte_length: latest?.byteLength ?? 0,
      sha256: latest?.sha256 ?? "",
      content_type: latest?.contentType ?? "text/plain; charset=utf-8",
      provenance: latest?.provenance ?? null,
      leased: leaseActive,
      lease_expires_at_ms: leaseActive ? doc.activeLease!.expiresAtMs : null,
      created_at_ms: doc.createdAtMs,
      updated_at_ms: doc.updatedAtMs
    }
  }

  const isCrossTenantRsiFileDenied = (
    doc: StoredKnowledgeFileDoc,
    caller: {
      readonly accountId: string
      readonly kind?: string | undefined
      readonly pinnedScope?: unknown
    }
  ): boolean =>
    doc.canonicalPath.startsWith("/workspace/rsi/") &&
    doc.ownerAccountId !== caller.accountId &&
    caller.kind !== "service_account" &&
    caller.kind !== "workload" &&
    caller.pinnedScope === undefined

  const checkReadableFileOr404 = (
    doc: StoredKnowledgeFileDoc | undefined,
    caller: {
      readonly accountId: string
      readonly kind?: string | undefined
      readonly pinnedScope?: unknown
    },
    rawPathForError: string
  ): StoredKnowledgeFileDoc => {
    if (!doc) {
      throw new ActionInvokeError({
        status: 404,
        code: "resource_not_found",
        message: `File '${rawPathForError}' not found.`
      })
    }
    if (isCrossTenantRsiFileDenied(doc, caller)) {
      throw new ActionInvokeError({
        status: 403,
        code: "permission_denied",
        message: "Access denied: caller is not authorized to read another tenant's RSI file.",
        reason: "cross_tenant_denied"
      })
    }
    const isOwner = doc.ownerAccountId === caller.accountId
    const access = admitFileAccess({
      rootKind: doc.rootKind,
      isOwner,
      isProtected: doc.visibility === "protected"
    })
    if (doc.visibility === "protected" && !isOwner) {
      throw new ActionInvokeError({
        status: 403,
        code: "permission_denied",
        message: "Target resource is owner-protected; explicit grant required.",
        reason: "protected_resource"
      })
    }
    if (access !== "ok") {
      throw new ActionInvokeError({
        status: 404,
        code: "resource_not_found",
        message: `File '${rawPathForError}' not found.`
      })
    }
    return doc
  }

  const recordSpanSync: WorkspaceKnowledgeAndTelemetryServiceApi["recordSpanSync"] = ({
    scope,
    scopeId,
    hopKind,
    httpStatus,
    durationMs,
    timestampMs = Date.now()
  }) => {
    const bucketStartMs =
      Math.floor(timestampMs / TELEMETRY_BUCKET_WINDOW_MS) * TELEMETRY_BUCKET_WINDOW_MS
    const key = `${scope}:${scopeId}:${hopKind}:${bucketStartMs}`
    const existing = telemetryBuckets.get(key)
    const doc: StoredTelemetryBucketDoc = existing ?? {
      bucketKey: key,
      scope,
      scopeId,
      hopKind,
      bucketStartMs,
      binsOk: makeEmpty24Bins(),
      bins4xx: makeEmpty24Bins(),
      bins5xx: makeEmpty24Bins(),
      maxDurationMs: 0,
      updatedAtMs: timestampMs
    }
    const bin = computeTelemetryLatencyBin(durationMs)
    const statusClass = classifyTelemetryStatus(httpStatus)
    if (statusClass === "ok_2xx_3xx") doc.binsOk[bin]! += 1
    else if (statusClass === "client_4xx") doc.bins4xx[bin]! += 1
    else doc.bins5xx[bin]! += 1
    const cleanDuration = Math.max(0, Math.trunc(durationMs))
    if (cleanDuration > doc.maxDurationMs) doc.maxDurationMs = cleanDuration
    doc.updatedAtMs = timestampMs
    telemetryBuckets.set(key, doc)
  }

  const queryAggregateSync: WorkspaceKnowledgeAndTelemetryServiceApi["queryAggregateSync"] = ({
    scope,
    scopeId,
    hopKind,
    sinceMs,
    untilMs
  }) => {
    const nowMs = Date.now()
    const lo = sinceMs ?? nowMs - 24 * 3_600_000
    const hi = untilMs ?? nowMs + TELEMETRY_BUCKET_WINDOW_MS
    const matching: Array<StoredTelemetryBucketDoc> = []
    for (const b of telemetryBuckets.values()) {
      if (b.scope !== scope || b.scopeId !== scopeId) continue
      if (hopKind && b.hopKind !== hopKind) continue
      if (b.bucketStartMs + TELEMETRY_BUCKET_WINDOW_MS < lo || b.bucketStartMs > hi) continue
      matching.push(b)
    }
    return mergeHistogramSlices(matching)
  }

  // Wire automatic action-bus span observer!
  actionInvoke.setSpanObserver((obs) => {
    recordSpanSync({
      scope: obs.scope,
      scopeId: obs.scopeId,
      hopKind: inferHopFromAction(obs.actionName),
      httpStatus: obs.httpStatus,
      durationMs: obs.durationMs
    })
  })

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.file.acquire_lease",
      version: 1,
      description:
        "Acquire a single-writer `version_lease` (`1..1,740s`) on a `/workspace`, `/shared`, or `/private/users/<id>` path.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["path"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const parsed = parseKnowledgePath(String(input["path"] ?? ""))
          if (!parsed.ok) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: parsed.reason
            })
          }
          if (
            parsed.value.rootKind === "private" &&
            parsed.value.ownerAccountId !== caller.accountId
          ) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `File '${parsed.value.canonicalPath}' not found.`
            })
          }
          const ttlSec =
            typeof input["ttl_seconds"] === "number" ? Math.trunc(input["ttl_seconds"]) : 300
          if (!admitFileLeaseTtl(ttlSec)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Lease ttl_seconds must be 1..1740."
            })
          }

          const nowMs = Date.now()
          const key = fileKey(scope, scopeId, parsed.value.canonicalPath)
          let doc = files.get(key)
          if (doc) {
            checkReadableFileOr404(doc, caller, parsed.value.canonicalPath)
            if (doc.activeLease && doc.activeLease.expiresAtMs > nowMs) {
              const requestedId =
                typeof input["lease_id"] === "string" ? input["lease_id"].trim() : ""
              if (requestedId !== doc.activeLease.leaseId) {
                throw new ActionInvokeError({
                  status: 409,
                  code: "lease_held",
                  message: `Path '${parsed.value.canonicalPath}' is currently leased until ${doc.activeLease.expiresAtMs}.`
                })
              }
            }
          } else {
            doc = {
              fileId: `kfile_${randomBytes(8).toString("hex")}`,
              scope,
              scopeId,
              rootKind: parsed.value.rootKind,
              canonicalPath: parsed.value.canonicalPath,
              ownerAccountId: parsed.value.ownerAccountId ?? caller.accountId,
              visibility: "workspace",
              latestVersion: 0,
              versions: [],
              activeLease: null,
              createdAtMs: nowMs,
              updatedAtMs: nowMs
            }
          }

          const leaseId = `lease_${randomBytes(8).toString("hex")}`
          const expiresAtMs = nowMs + ttlSec * 1_000
          doc.activeLease = {
            leaseId,
            holderAccountId: caller.accountId,
            expiresAtMs
          }
          doc.updatedAtMs = nowMs
          files.set(key, doc)

          return {
            lease_id: leaseId,
            path: doc.canonicalPath,
            holder_account_id: caller.accountId,
            expires_at_ms: expiresAtMs
          }
        })
    },
    {
      name: "openagents.file.release_lease",
      version: 1,
      description: "Release an active single-writer `version_lease`.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["path", "lease_id"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const parsed = parseKnowledgePath(String(input["path"] ?? ""))
          if (!parsed.ok) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: parsed.reason
            })
          }
          const key = fileKey(scope, scopeId, parsed.value.canonicalPath)
          const doc = checkReadableFileOr404(
            files.get(key),
            caller,
            parsed.value.canonicalPath
          )
          const leaseId = typeof input["lease_id"] === "string" ? input["lease_id"].trim() : ""
          if (!doc.activeLease || doc.activeLease.leaseId !== leaseId) {
            throw new ActionInvokeError({
              status: 409,
              code: "lease_mismatch",
              message: "Provided lease_id does not match the active lease."
            })
          }
          doc.activeLease = null
          doc.updatedAtMs = Date.now()
          files.set(key, doc)
          return { released: true, path: doc.canonicalPath }
        })
    },
    {
      name: "openagents.file.write",
      version: 1,
      description:
        "Write an immutable versioned file under `/workspace`, `/shared`, or `/private/users/<id>` enforcing active `version_lease` holds and optional `{ function_id, run_id }` provenance.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["path"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const parsed = parseKnowledgePath(String(input["path"] ?? ""))
          if (!parsed.ok) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: parsed.reason
            })
          }
          if (
            parsed.value.rootKind === "private" &&
            parsed.value.ownerAccountId !== caller.accountId
          ) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `File '${parsed.value.canonicalPath}' not found.`
            })
          }

          const buf =
            typeof input["content_base64"] === "string"
              ? Buffer.from(input["content_base64"], "base64")
              : Buffer.from(typeof input["text"] === "string" ? input["text"] : "", "utf8")

          const nowMs = Date.now()
          const key = fileKey(scope, scopeId, parsed.value.canonicalPath)
          let doc = files.get(key)

          const hasActiveLease = doc?.activeLease !== null && doc?.activeLease !== undefined
          const leaseExpired = hasActiveLease ? doc!.activeLease!.expiresAtMs <= nowMs : true
          const providedLeaseId =
            typeof input["lease_id"] === "string" ? input["lease_id"].trim() : ""
          const callerHoldsLease =
            hasActiveLease && !leaseExpired && doc!.activeLease!.leaseId === providedLeaseId

          const leaseDecision = admitFileWriteLease({
            hasActiveLease,
            leaseExpired,
            callerHoldsLease,
            byteLen: buf.byteLength
          })
          if (leaseDecision === "too_large") {
            throw new ActionInvokeError({
              status: 413,
              code: "invalid_input",
              message: "Inline file write exceeds 5 MiB limit."
            })
          }
          if (leaseDecision === "lease_held") {
            throw new ActionInvokeError({
              status: 409,
              code: "lease_held",
              message: `File '${parsed.value.canonicalPath}' is locked by an active version_lease.`
            })
          }

          if (doc && isCrossTenantRsiFileDenied(doc, caller)) {
            throw new ActionInvokeError({
              status: 403,
              code: "permission_denied",
              message: "Access denied: caller is not authorized to modify another tenant's RSI file.",
              reason: "cross_tenant_denied"
            })
          }
          if (doc && doc.visibility === "protected" && doc.ownerAccountId !== caller.accountId) {
            throw new ActionInvokeError({
              status: 403,
              code: "permission_denied",
              message: "Target resource is owner-protected; explicit grant required.",
              reason: "protected_resource"
            })
          }

          const contentType =
            typeof input["content_type"] === "string" && input["content_type"].trim()
              ? input["content_type"].trim()
              : "text/markdown; charset=utf-8"

          let provenance: KnowledgeFileProvenance | null = null
          if (
            input["provenance"] &&
            typeof input["provenance"] === "object" &&
            !Array.isArray(input["provenance"])
          ) {
            const p = input["provenance"] as Record<string, unknown>
            provenance = {
              ...(typeof p["function_id"] === "string" ? { function_id: p["function_id"] } : {}),
              ...(typeof p["run_id"] === "string" ? { run_id: p["run_id"] } : {}),
              ...(typeof p["workflow_run_id"] === "string"
                ? { workflow_run_id: p["workflow_run_id"] }
                : {})
            }
          }

          if (!doc) {
            doc = {
              fileId: `kfile_${randomBytes(8).toString("hex")}`,
              scope,
              scopeId,
              rootKind: parsed.value.rootKind,
              canonicalPath: parsed.value.canonicalPath,
              ownerAccountId: parsed.value.ownerAccountId ?? caller.accountId,
              visibility: input["visibility"] === "protected" ? "protected" : "workspace",
              latestVersion: 0,
              versions: [],
              activeLease: null,
              createdAtMs: nowMs,
              updatedAtMs: nowMs
            }
          } else if (input["visibility"] === "protected" || input["visibility"] === "workspace") {
            doc.visibility = input["visibility"]
          }

          const nextVersion = doc.latestVersion + 1
          const verDoc: StoredFileVersionDoc = {
            version: nextVersion,
            sha256: sha256Hex(buf),
            byteLength: buf.byteLength,
            contentType,
            contentBase64: buf.toString("base64"),
            authorAccountId: caller.accountId,
            provenance,
            createdAtMs: nowMs
          }
          doc.versions.push(verDoc)
          doc.latestVersion = nextVersion
          if (input["release_lease"] === true && callerHoldsLease) {
            doc.activeLease = null
          }
          doc.updatedAtMs = nowMs
          files.set(key, doc)

          if (doc.rootKind !== "private") {
            actionInvoke.registerWorkspaceResourceForListing({
              id: doc.fileId,
              resourceType: "file",
              scope,
              scopeId,
              displayName: doc.canonicalPath,
              visibility: doc.visibility,
              ownerAccountId: doc.ownerAccountId,
              configuration: {
                path: doc.canonicalPath,
                root: doc.rootKind,
                latest_version: doc.latestVersion
              },
              createdAtMs: doc.createdAtMs
            })
          }

          return {
            file: toPublicFileSummary(doc, nowMs),
            version: verDoc.version
          }
        })
    },
    {
      name: "openagents.file.read",
      version: 1,
      description:
        "Read the latest or pinned version of a `/workspace`, `/shared`, or caller-owned `/private/users/<id>` file.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["path"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const parsed = parseKnowledgePath(String(input["path"] ?? ""))
          if (!parsed.ok) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: parsed.reason
            })
          }
          const doc = checkReadableFileOr404(
            files.get(fileKey(scope, scopeId, parsed.value.canonicalPath)),
            caller,
            parsed.value.canonicalPath
          )
          const requestedVer =
            typeof input["version"] === "number"
              ? Math.trunc(input["version"])
              : doc.latestVersion
          const verDoc = doc.versions.find((v) => v.version === requestedVer)
          if (!verDoc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Version ${requestedVer} of '${doc.canonicalPath}' not found.`
            })
          }
          const buf = Buffer.from(verDoc.contentBase64, "base64")
          return {
            file_id: doc.fileId,
            path: doc.canonicalPath,
            version: verDoc.version,
            latest_version: doc.latestVersion,
            byte_length: verDoc.byteLength,
            sha256: verDoc.sha256,
            content_type: verDoc.contentType,
            provenance: verDoc.provenance,
            content_base64: verDoc.contentBase64,
            text: buf.toString("utf8")
          }
        })
    },
    {
      name: "openagents.file.stat",
      version: 1,
      description: "Inspect metadata and lease status for a knowledge tree file.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["path"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const parsed = parseKnowledgePath(String(input["path"] ?? ""))
          if (!parsed.ok) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: parsed.reason
            })
          }
          const doc = checkReadableFileOr404(
            files.get(fileKey(scope, scopeId, parsed.value.canonicalPath)),
            caller,
            parsed.value.canonicalPath
          )
          return { file: toPublicFileSummary(doc, Date.now()) }
        })
    },
    {
      name: "openagents.file.list",
      version: 1,
      description: "List ACL-visible files under `/workspace`, `/shared`, and the caller's `/private/users/<id>` folder.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const prefix = typeof input["prefix"] === "string" ? input["prefix"].trim() : ""
          const nowMs = Date.now()
          const rows = Array.from(files.values())
            .filter((doc) => {
              if (doc.scope !== scope || doc.scopeId !== scopeId || doc.latestVersion === 0) {
                return false
              }
              if (isCrossTenantRsiFileDenied(doc, caller)) {
                return false
              }
              const access = admitFileAccess({
                rootKind: doc.rootKind,
                isOwner: doc.ownerAccountId === caller.accountId,
                isProtected: doc.visibility === "protected"
              })
              if (access !== "ok") return false
              if (
                prefix &&
                doc.canonicalPath !== prefix &&
                !doc.canonicalPath.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`)
              ) {
                return false
              }
              return true
            })
            .sort((a, b) => a.canonicalPath.localeCompare(b.canonicalPath))
            .map((doc) => toPublicFileSummary(doc, nowMs))
          return { files: rows, count: rows.length }
        })
    },
    {
      name: "openagents.file.versions",
      version: 1,
      description: "List immutable revision history and `{ function_id, run_id }` provenance for a knowledge file.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["path"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const parsed = parseKnowledgePath(String(input["path"] ?? ""))
          if (!parsed.ok) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: parsed.reason
            })
          }
          const doc = checkReadableFileOr404(
            files.get(fileKey(scope, scopeId, parsed.value.canonicalPath)),
            caller,
            parsed.value.canonicalPath
          )
          const versions: ReadonlyArray<KnowledgeFileVersionRecord> = doc.versions.map((v) => ({
            version: v.version,
            sha256: v.sha256,
            byte_length: v.byteLength,
            content_type: v.contentType,
            author_account_id: v.authorAccountId,
            provenance: v.provenance,
            created_at_ms: v.createdAtMs
          }))
          return {
            file_id: doc.fileId,
            path: doc.canonicalPath,
            latest_version: doc.latestVersion,
            versions
          }
        })
    },
    {
      name: "openagents.kb.search",
      version: 1,
      description:
        "Single-call ACL-before-rank search across `/workspace`, `/shared`, caller's `/private/users/<id>` files, and tagged workspace resources.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["query"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const rawQuery = typeof input["query"] === "string" ? input["query"].trim() : ""
          if (rawQuery.length === 0) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'query' must be a non-empty search string."
            })
          }
          const limit =
            typeof input["limit"] === "number"
              ? Math.max(1, Math.min(50, Math.trunc(input["limit"])))
              : 20
          const terms = rawQuery
            .toLowerCase()
            .split(/\s+/)
            .filter((t) => t.length > 0)

          const scoreText = (haystack: string, pathBoostText: string): number => {
            const lowerBody = haystack.toLowerCase()
            const lowerTitle = pathBoostText.toLowerCase()
            let score = 0
            for (const t of terms) {
              if (lowerTitle.includes(t)) score += 5
              let idx = 0
              let hits = 0
              while (hits < 5 && (idx = lowerBody.indexOf(t, idx)) !== -1) {
                hits += 1
                idx += t.length
              }
              score += hits * 2
            }
            return score
          }

          const hits: Array<{
            readonly kind: "file" | "resource"
            readonly id: string
            readonly title: string
            readonly path_or_type: string
            readonly root?: KnowledgeRootKind | undefined
            readonly snippet: string
            readonly tags: ReadonlyArray<string>
            readonly score: number
          }> = []

          const seenFileIds = new Set<string>()
          // 1. ACL-before-rank over knowledge files!
          for (const doc of files.values()) {
            if (doc.scope !== scope || doc.scopeId !== scopeId || doc.latestVersion === 0) {
              continue
            }
            if (isCrossTenantRsiFileDenied(doc, caller)) {
              seenFileIds.add(doc.fileId)
              continue
            }
            const access = admitFileAccess({
              rootKind: doc.rootKind,
              isOwner: doc.ownerAccountId === caller.accountId,
              isProtected: doc.visibility === "protected"
            })
            if (access !== "ok") continue
            seenFileIds.add(doc.fileId)
            const latest = doc.versions[doc.versions.length - 1]!
            const text = Buffer.from(latest.contentBase64, "base64").toString("utf8")
            const tags = actionInvoke.getResourceTags(scope, scopeId, "file", doc.fileId)
            const sc = scoreText(`${text}\n${tags.join(" ")}`, doc.canonicalPath)
            if (sc > 0) {
              hits.push({
                kind: "file",
                id: doc.fileId,
                title: doc.canonicalPath,
                path_or_type: doc.canonicalPath,
                root: doc.rootKind,
                snippet: text.slice(0, 200),
                tags,
                score: sc
              })
            }
          }

          // 2. ACL-before-rank over tagged / listed workspace resources!
          for (const res of actionInvoke.listScopeResourcesSync(scope, scopeId)) {
            if (res.resourceType === "file" && seenFileIds.has(res.id)) continue
            if (res.visibility === "protected" && res.ownerAccountId !== caller.accountId) {
              continue
            }
            const tags = actionInvoke.getResourceTags(scope, scopeId, res.resourceType, res.id)
            const isRsiScopedResource =
              res.resourceType === "rsi_loop" ||
              res.displayName.startsWith("/workspace/rsi/") ||
              res.displayName.startsWith("rsi_") ||
              res.displayName.startsWith("rsi:") ||
              res.displayName.startsWith("rsi-shift-") ||
              tags.some((t) => t.startsWith("rsi:"))
            if (
              isRsiScopedResource &&
              res.ownerAccountId !== caller.accountId &&
              caller.kind !== "service_account" &&
              caller.kind !== "workload" &&
              caller.pinnedScope === undefined
            ) {
              continue
            }
            const configSummary = JSON.stringify(res.configuration)
            const sc = scoreText(
              `${res.resourceType} ${configSummary} ${tags.join(" ")}`,
              res.displayName
            )
            if (sc > 0) {
              hits.push({
                kind: "resource",
                id: res.id,
                title: res.displayName,
                path_or_type: res.resourceType,
                snippet: `${res.resourceType}: ${res.displayName}`,
                tags,
                score: sc
              })
            }
          }

          hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
          const bounded = hits.slice(0, limit)
          return {
            query: rawQuery,
            results: bounded,
            count: bounded.length
          }
        })
    },
    {
      name: "openagents.telemetry.record_span",
      version: 1,
      description:
        "Record a cross-hop execution span (`http | action_bus | workflow | function | machine | database`) into the 5-minute 24-bin log2 latency histogram.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["hop_kind", "duration_ms", "http_status"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const hop = typeof input["hop_kind"] === "string" ? input["hop_kind"].trim() : ""
          if (!VALID_HOPS.has(hop)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message:
                "hop_kind must be one of http, action_bus, workflow, function, machine, database."
            })
          }
          const durationMs =
            typeof input["duration_ms"] === "number" ? Math.trunc(input["duration_ms"]) : -1
          const httpStatus =
            typeof input["http_status"] === "number" ? Math.trunc(input["http_status"]) : 0
          if (durationMs < 0) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "duration_ms must be >= 0."
            })
          }
          const ts =
            typeof input["timestamp_ms"] === "number"
              ? Math.trunc(input["timestamp_ms"])
              : Date.now()
          recordSpanSync({
            scope,
            scopeId,
            hopKind: hop as TelemetryHopKind,
            httpStatus,
            durationMs,
            timestampMs: ts
          })
          return {
            recorded: true,
            hop_kind: hop,
            bin: computeTelemetryLatencyBin(durationMs),
            status_class: classifyTelemetryStatus(httpStatus)
          }
        })
    },
    {
      name: "openagents.telemetry.query_aggregate",
      version: 1,
      description:
        "Merge 24-bin log2 latency histograms across arbitrary time windows (`< 5 ms`), separating `2xx/3xx`, `4xx`, and `5xx` error rates and estimating `P50 / P90 / P95`.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const rawHop = typeof input["hop_kind"] === "string" ? input["hop_kind"].trim() : ""
          if (rawHop && !VALID_HOPS.has(rawHop)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Invalid hop_kind filter."
            })
          }
          const sinceMs =
            typeof input["since_ms"] === "number" ? Math.trunc(input["since_ms"]) : undefined
          const untilMs =
            typeof input["until_ms"] === "number" ? Math.trunc(input["until_ms"]) : undefined
          const summary = queryAggregateSync({
            scope,
            scopeId,
            hopKind: rawHop ? (rawHop as TelemetryHopKind) : undefined,
            sinceMs,
            untilMs
          })
          return {
            hop_kind: rawHop || "all",
            ...summary
          }
        })
    }
  ]

  actionInvoke.registerActions(specs)

  return {
    recordSpanSync,
    queryAggregateSync
  }
}

export class WorkspaceKnowledgeAndTelemetryService extends Context.Service<
  WorkspaceKnowledgeAndTelemetryService,
  WorkspaceKnowledgeAndTelemetryServiceApi
>()("openagents/server/WorkspaceKnowledgeAndTelemetryService") {
  static readonly makeMemory = makeWorkspaceKnowledgeAndTelemetryServiceImpl

  static readonly layerFromEnv = Layer.effect(
    WorkspaceKnowledgeAndTelemetryService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      return makeWorkspaceKnowledgeAndTelemetryServiceImpl({ actionInvoke })
    })
  )
}
