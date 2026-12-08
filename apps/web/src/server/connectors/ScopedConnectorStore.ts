import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
import { Effect } from "effect"
import type {
  ConnectorAccessMode,
  ConnectorResourceFilter,
  ConnectorScope,
  ConnectorSyncStatus,
  ConnectorVisibility,
  OAuthConnectionAuthKind,
  OAuthConnectionPublicRecord,
  OAuthConnectionStatus,
  ScopedOAuthProviderKind
} from "@openagentsinc/shared/scoped-connectors.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import type { ProviderVaultKeyRing } from "../ProviderVaultCrypto.ts"

export type ScopedConnectorErrorCode =
  | "invalid_input"
  | "invalid_provider"
  | "not_found"
  | "forbidden"
  | "forbidden_outside_mount"
  | "oauth_state_mismatch"
  | "oauth_state_expired"
  | "oauth_exchange_failed"
  | "not_connected"
  | "read_only_mount"
  | "sync_conflict"
  | "file_too_large"
  | "encrypt_failed"
  | "decrypt_failed"
  | "upstream_error"

export class ScopedConnectorError {
  readonly _tag = "ScopedConnectorError"
  readonly status: number
  readonly code: ScopedConnectorErrorCode
  readonly message: string

  constructor(
    message: string,
    status = 500,
    code: ScopedConnectorErrorCode = "upstream_error"
  ) {
    this.message = message
    this.status = status
    this.code = code
  }
}

export interface StoredTokenBundle {
  readonly version: 1
  readonly authKind: OAuthConnectionAuthKind
  readonly accessToken: string
  readonly refreshToken?: string | undefined
  readonly tokenType: string
  readonly scope: string
  readonly obtainedAtMs: number
  readonly expiresAtMs: number | null
  readonly serviceAccountEmail?: string | undefined
  readonly serviceAccountPrivateKey?: string | undefined
}

export interface StoredConnectionRow {
  readonly connectionId: string
  readonly ownerScope: ConnectorScope
  readonly ownerId: string
  readonly createdByAccountId: string
  readonly provider: ScopedOAuthProviderKind
  readonly authKind: OAuthConnectionAuthKind
  readonly displayName: string
  readonly accountLabel: string
  readonly externalAccountId?: string | undefined
  readonly grantedScopes: ReadonlyArray<string>
  readonly status: OAuthConnectionStatus
  readonly tokenEnc: string
  readonly keyVersion: string
  readonly expiresAtMs?: number | undefined
  readonly lastError?: string | undefined
  readonly connectedMs: number
  readonly updatedMs: number
}

export interface StoredMountRow {
  readonly mountId: string
  readonly targetScope: ConnectorScope
  readonly targetId: string
  readonly connectionId: string
  readonly provider: ScopedOAuthProviderKind
  readonly alias: string
  readonly displayName: string
  readonly visibility: ConnectorVisibility
  readonly accessMode: ConnectorAccessMode
  readonly enabled: boolean
  readonly resourceFilterJson: string
  readonly syncCursor?: string | undefined
  readonly syncStatus?: ConnectorSyncStatus | undefined
  readonly lastSyncedMs?: number | undefined
  readonly syncedFileCount?: number | undefined
  readonly syncError?: string | undefined
  readonly createdByAccountId: string
  readonly createdMs: number
  readonly updatedMs: number
}

export interface StoredOverrideRow {
  readonly projectId: string
  readonly teamMountId: string
  readonly enabled: boolean
  readonly updatedByAccountId: string
  readonly updatedMs: number
}

export interface StoredSyncedFileRow {
  readonly syncKey: string
  readonly mountId: string
  readonly externalFileId: string
  readonly parentExternalId?: string | undefined
  readonly name: string
  readonly relativePath: string
  readonly mimeType: string
  readonly sizeBytes?: number | undefined
  readonly modifiedTime?: string | undefined
  readonly md5Checksum?: string | undefined
  readonly webViewLink?: string | undefined
  readonly isFolder: boolean
  readonly contentPreview?: string | undefined
  readonly deleted: boolean
  readonly syncedMs: number
}

export interface ScopedConnectorBackend {
  readonly getConnection: (connectionId: string) => Effect.Effect<StoredConnectionRow | null, ScopedConnectorError>
  readonly listConnectionsByOwner: (
    ownerScope: ConnectorScope,
    ownerId: string
  ) => Effect.Effect<ReadonlyArray<StoredConnectionRow>, ScopedConnectorError>
  readonly upsertConnection: (row: StoredConnectionRow) => Effect.Effect<StoredConnectionRow, ScopedConnectorError>
  readonly revokeConnectionCascade: (
    connectionId: string,
    updatedMs: number
  ) => Effect.Effect<{ readonly revoked: boolean; readonly disabledMountCount: number }, ScopedConnectorError>
  readonly getMount: (mountId: string) => Effect.Effect<StoredMountRow | null, ScopedConnectorError>
  readonly listMountsByTarget: (
    targetScope: ConnectorScope,
    targetId: string
  ) => Effect.Effect<ReadonlyArray<StoredMountRow>, ScopedConnectorError>
  readonly listMountsByConnection: (
    connectionId: string
  ) => Effect.Effect<ReadonlyArray<StoredMountRow>, ScopedConnectorError>
  readonly upsertMount: (row: StoredMountRow) => Effect.Effect<StoredMountRow, ScopedConnectorError>
  readonly deleteMount: (
    mountId: string
  ) => Effect.Effect<{ readonly deleted: boolean; readonly purgedSyncedFiles: number }, ScopedConnectorError>
  readonly listProjectOverrides: (
    projectId: string
  ) => Effect.Effect<ReadonlyArray<StoredOverrideRow>, ScopedConnectorError>
  readonly upsertProjectOverride: (row: StoredOverrideRow) => Effect.Effect<StoredOverrideRow, ScopedConnectorError>
  readonly listSyncedFilesByMount: (
    mountId: string
  ) => Effect.Effect<ReadonlyArray<StoredSyncedFileRow>, ScopedConnectorError>
  readonly upsertSyncedFilesBatch: (
    mountId: string,
    files: ReadonlyArray<Omit<StoredSyncedFileRow, "syncKey" | "mountId">>
  ) => Effect.Effect<number, ScopedConnectorError>
}

export const makeMemoryScopedConnectorBackend = (): ScopedConnectorBackend => {
  const connections = new Map<string, StoredConnectionRow>()
  const mounts = new Map<string, StoredMountRow>()
  const overrides = new Map<string, StoredOverrideRow>()
  const syncedFiles = new Map<string, StoredSyncedFileRow>()

  return {
    getConnection: (id) => Effect.sync(() => connections.get(id) ?? null),
    listConnectionsByOwner: (ownerScope, ownerId) =>
      Effect.sync(() =>
        Array.from(connections.values()).filter(
          (c) => c.ownerScope === ownerScope && c.ownerId === ownerId
        )
      ),
    upsertConnection: (row) =>
      Effect.sync(() => {
        connections.set(row.connectionId, row)
        return row
      }),
    revokeConnectionCascade: (connectionId, updatedMs) =>
      Effect.sync(() => {
        const existing = connections.get(connectionId)
        if (!existing) return { revoked: false, disabledMountCount: 0 }
        connections.set(connectionId, {
          ...existing,
          grantedScopes: [],
          status: "revoked",
          tokenEnc: "",
          keyVersion: "",
          updatedMs
        })
        let disabledMountCount = 0
        for (const [mid, m] of mounts.entries()) {
          if (m.connectionId === connectionId && m.enabled) {
            mounts.set(mid, { ...m, enabled: false, updatedMs })
            disabledMountCount += 1
          }
        }
        return { revoked: true, disabledMountCount }
      }),
    getMount: (id) => Effect.sync(() => mounts.get(id) ?? null),
    listMountsByTarget: (targetScope, targetId) =>
      Effect.sync(() =>
        Array.from(mounts.values()).filter(
          (m) => m.targetScope === targetScope && m.targetId === targetId
        )
      ),
    listMountsByConnection: (connectionId) =>
      Effect.sync(() =>
        Array.from(mounts.values()).filter((m) => m.connectionId === connectionId)
      ),
    upsertMount: (row) =>
      Effect.sync(() => {
        mounts.set(row.mountId, row)
        return row
      }),
    deleteMount: (mountId) =>
      Effect.sync(() => {
        const deleted = mounts.delete(mountId)
        let purgedSyncedFiles = 0
        for (const [k, f] of syncedFiles.entries()) {
          if (f.mountId === mountId) {
            syncedFiles.delete(k)
            purgedSyncedFiles += 1
          }
        }
        return { deleted, purgedSyncedFiles }
      }),
    listProjectOverrides: (projectId) =>
      Effect.sync(() =>
        Array.from(overrides.values()).filter((o) => o.projectId === projectId)
      ),
    upsertProjectOverride: (row) =>
      Effect.sync(() => {
        overrides.set(`${row.projectId}::${row.teamMountId}`, row)
        return row
      }),
    listSyncedFilesByMount: (mountId) =>
      Effect.sync(() =>
        Array.from(syncedFiles.values()).filter((f) => f.mountId === mountId)
      ),
    upsertSyncedFilesBatch: (mountId, files) =>
      Effect.sync(() => {
        for (const f of files) {
          const syncKey = `${mountId}::${f.externalFileId}`
          syncedFiles.set(syncKey, { syncKey, mountId, ...f })
        }
        return files.length
      })
  }
}

export const pickConnectionMutationArgs = (row: StoredConnectionRow): StoredConnectionRow => ({
  connectionId: row.connectionId,
  ownerScope: row.ownerScope,
  ownerId: row.ownerId,
  createdByAccountId: row.createdByAccountId,
  provider: row.provider,
  authKind: row.authKind,
  displayName: row.displayName,
  accountLabel: row.accountLabel,
  ...(row.externalAccountId !== undefined ? { externalAccountId: row.externalAccountId } : {}),
  grantedScopes: [...row.grantedScopes],
  status: row.status,
  tokenEnc: row.tokenEnc,
  keyVersion: row.keyVersion,
  ...(row.expiresAtMs !== undefined ? { expiresAtMs: row.expiresAtMs } : {}),
  ...(row.lastError !== undefined ? { lastError: row.lastError } : {}),
  connectedMs: row.connectedMs,
  updatedMs: row.updatedMs
})

export const pickMountMutationArgs = (row: StoredMountRow): StoredMountRow => ({
  mountId: row.mountId,
  targetScope: row.targetScope,
  targetId: row.targetId,
  connectionId: row.connectionId,
  provider: row.provider,
  alias: row.alias,
  displayName: row.displayName,
  visibility: row.visibility,
  accessMode: row.accessMode,
  enabled: row.enabled,
  resourceFilterJson: row.resourceFilterJson,
  ...(row.syncCursor !== undefined ? { syncCursor: row.syncCursor } : {}),
  ...(row.syncStatus !== undefined ? { syncStatus: row.syncStatus } : {}),
  ...(row.lastSyncedMs !== undefined ? { lastSyncedMs: row.lastSyncedMs } : {}),
  ...(row.syncedFileCount !== undefined ? { syncedFileCount: row.syncedFileCount } : {}),
  ...(row.syncError !== undefined ? { syncError: row.syncError } : {}),
  createdByAccountId: row.createdByAccountId,
  createdMs: row.createdMs,
  updatedMs: row.updatedMs
})

export const pickOverrideMutationArgs = (row: StoredOverrideRow): StoredOverrideRow => ({
  projectId: row.projectId,
  teamMountId: row.teamMountId,
  enabled: row.enabled,
  updatedByAccountId: row.updatedByAccountId,
  updatedMs: row.updatedMs
})

export const makeConvexScopedConnectorBackend = (
  client: ConvexAdminClientApi
): ScopedConnectorBackend => {
  const mapErr = (op: string) => (err: unknown) =>
    new ScopedConnectorError(
      `Convex scopedConnectors.${op} failed: ${err instanceof Error ? err.message : String(err)}`,
      502,
      "upstream_error"
    )
  return {
    getConnection: (connectionId) =>
      client
        .query<StoredConnectionRow | null>("scopedConnectors:getConnectionInternal", { connectionId })
        .pipe(Effect.mapError(mapErr("getConnection"))),
    listConnectionsByOwner: (ownerScope, ownerId) =>
      client
        .query<ReadonlyArray<StoredConnectionRow>>(
          "scopedConnectors:listConnectionsByOwnerInternal",
          { ownerScope, ownerId }
        )
        .pipe(Effect.mapError(mapErr("listConnectionsByOwner"))),
    upsertConnection: (row) =>
      client
        .mutation<StoredConnectionRow>("scopedConnectors:upsertConnectionInternal", {
          ...pickConnectionMutationArgs(row)
        })
        .pipe(Effect.mapError(mapErr("upsertConnection"))),
    revokeConnectionCascade: (connectionId, updatedMs) =>
      client
        .mutation<{ readonly revoked: boolean; readonly disabledMountCount: number }>(
          "scopedConnectors:revokeConnectionCascadeInternal",
          { connectionId, updatedMs }
        )
        .pipe(Effect.mapError(mapErr("revokeConnectionCascade"))),
    getMount: (mountId) =>
      client
        .query<StoredMountRow | null>("scopedConnectors:getMountInternal", { mountId })
        .pipe(Effect.mapError(mapErr("getMount"))),
    listMountsByTarget: (targetScope, targetId) =>
      client
        .query<ReadonlyArray<StoredMountRow>>("scopedConnectors:listMountsByTargetInternal", {
          targetScope,
          targetId
        })
        .pipe(Effect.mapError(mapErr("listMountsByTarget"))),
    listMountsByConnection: (connectionId) =>
      client
        .query<ReadonlyArray<StoredMountRow>>("scopedConnectors:listMountsByConnectionInternal", {
          connectionId
        })
        .pipe(Effect.mapError(mapErr("listMountsByConnection"))),
    upsertMount: (row) =>
      client
        .mutation<StoredMountRow>("scopedConnectors:upsertMountInternal", {
          ...pickMountMutationArgs(row)
        })
        .pipe(Effect.mapError(mapErr("upsertMount"))),
    deleteMount: (mountId) =>
      client
        .mutation<{ readonly deleted: boolean; readonly purgedSyncedFiles: number }>(
          "scopedConnectors:deleteMountInternal",
          { mountId }
        )
        .pipe(Effect.mapError(mapErr("deleteMount"))),
    listProjectOverrides: (projectId) =>
      client
        .query<ReadonlyArray<StoredOverrideRow>>(
          "scopedConnectors:listProjectOverridesInternal",
          { projectId }
        )
        .pipe(Effect.mapError(mapErr("listProjectOverrides"))),
    upsertProjectOverride: (row) =>
      client
        .mutation<StoredOverrideRow>("scopedConnectors:upsertProjectOverrideInternal", {
          ...pickOverrideMutationArgs(row)
        })
        .pipe(Effect.mapError(mapErr("upsertProjectOverride"))),
    listSyncedFilesByMount: (mountId) =>
      client
        .query<ReadonlyArray<StoredSyncedFileRow>>(
          "scopedConnectors:listSyncedFilesByMountInternal",
          { mountId }
        )
        .pipe(Effect.mapError(mapErr("listSyncedFilesByMount"))),
    upsertSyncedFilesBatch: (mountId, files) =>
      client
        .mutation<{ readonly upsertedCount: number }>(
          "scopedConnectors:upsertSyncedFilesBatchInternal",
          { mountId, files }
        )
        .pipe(
          Effect.map((r) => r.upsertedCount),
          Effect.mapError(mapErr("upsertSyncedFilesBatch"))
        )
  }
}

const buildAadV1 = (row: {
  readonly ownerScope: ConnectorScope
  readonly ownerId: string
  readonly provider: string
  readonly connectionId: string
}): Buffer =>
  Buffer.from(
    `oa-oauth:v1:${row.ownerScope}:${row.ownerId}:${row.provider}:${row.connectionId}`,
    "utf8"
  )

const buildAadV2 = (
  row: {
    readonly ownerScope: ConnectorScope
    readonly ownerId: string
    readonly provider: string
    readonly connectionId: string
  },
  keyVersion: string
): Buffer =>
  Buffer.from(
    `oa-oauth:v2:${row.ownerScope}\0${row.ownerId}\0${row.provider}\0${row.connectionId}\0${keyVersion}`,
    "utf8"
  )

export const encryptOAuthBundle = (
  keyRing: ProviderVaultKeyRing,
  bundle: StoredTokenBundle,
  aadMeta: {
    readonly ownerScope: ConnectorScope
    readonly ownerId: string
    readonly provider: string
    readonly connectionId: string
  }
): Effect.Effect<{ readonly tokenEnc: string; readonly keyVersion: string }, ScopedConnectorError> =>
  Effect.try({
    try: () => {
      const key = keyRing.keys.get(keyRing.activeVersion)
      if (!key) throw new Error("Missing active vault key")
      const iv = randomBytes(12)
      const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })
      cipher.setAAD(buildAadV2(aadMeta, keyRing.activeVersion))
      const plaintext = Buffer.from(JSON.stringify(bundle), "utf8")
      const enc = Buffer.concat([cipher.update(plaintext), cipher.final()])
      const tag = cipher.getAuthTag()
      return {
        tokenEnc: `v2:${keyRing.activeVersion}:${iv.toString("base64url")}:${tag.toString("base64url")}:${enc.toString("base64url")}`,
        keyVersion: keyRing.activeVersion
      }
    },
    catch: (err) =>
      new ScopedConnectorError(
        `Failed to encrypt OAuth token bundle: ${err instanceof Error ? err.message : String(err)}`,
        500,
        "encrypt_failed"
      )
  })

export const decryptOAuthBundle = (
  keyRing: ProviderVaultKeyRing,
  tokenEnc: string,
  aadMeta: {
    readonly ownerScope: ConnectorScope
    readonly ownerId: string
    readonly provider: string
    readonly connectionId: string
  }
): Effect.Effect<StoredTokenBundle, ScopedConnectorError> =>
  Effect.try({
    try: () => {
      const parts = tokenEnc.split(":")
      const envelopeVer = parts[0]
      if (parts.length !== 5 || (envelopeVer !== "v2" && envelopeVer !== "v1")) {
        throw new Error("Malformed encrypted OAuth envelope")
      }
      const keyVersion = parts[1]!
      const key = keyRing.keys.get(keyVersion)
      if (!key) throw new Error(`Unknown vault key version: ${keyVersion}`)
      const iv = Buffer.from(parts[2]!, "base64url")
      const tag = Buffer.from(parts[3]!, "base64url")
      const data = Buffer.from(parts[4]!, "base64url")
      if (iv.length !== 12 || tag.length !== 16) {
        throw new Error("Invalid GCM IV or authentication tag length")
      }
      const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })
      decipher.setAAD(envelopeVer === "v2" ? buildAadV2(aadMeta, keyVersion) : buildAadV1(aadMeta))
      decipher.setAuthTag(tag)
      const plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8")
      return JSON.parse(plaintext) as StoredTokenBundle
    },
    catch: () =>
      new ScopedConnectorError("Failed to decrypt OAuth token bundle.", 500, "decrypt_failed")
  })

export const computePkceChallengeS256 = (verifier: string): string =>
  createHash("sha256").update(verifier, "utf8").digest("base64url")

const OAUTH_STATE_AAD_V1 = Buffer.from("oa-scoped-oauth-state:v1", "utf8")
const buildOAuthStateAadV2 = (keyVersion: string): Buffer =>
  Buffer.from(`oa-scoped-oauth-state:v2\0${keyVersion}`, "utf8")

export const encryptOAuthStateEnvelope = (
  keyRing: ProviderVaultKeyRing,
  payload: Record<string, unknown>
): string | null => {
  try {
    const key = keyRing.keys.get(keyRing.activeVersion)
    if (!key) return null
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })
    cipher.setAAD(buildOAuthStateAadV2(keyRing.activeVersion))
    const plaintext = Buffer.from(JSON.stringify(payload), "utf8")
    const enc = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    return `oa_sc_v2.${keyRing.activeVersion}.${iv.toString("base64url")}.${tag.toString("base64url")}.${enc.toString("base64url")}`
  } catch {
    return null
  }
}

export const decryptOAuthStateEnvelope = <T>(
  keyRing: ProviderVaultKeyRing,
  state: string
): T | null => {
  try {
    const parts = state.split(".")
    const envelopeVer = parts[0]
    if (parts.length !== 5 || (envelopeVer !== "oa_sc_v2" && envelopeVer !== "oa_sc_v1")) {
      return null
    }
    const keyVersion = parts[1]!
    const key = keyRing.keys.get(keyVersion)
    if (!key) return null
    const iv = Buffer.from(parts[2]!, "base64url")
    const tag = Buffer.from(parts[3]!, "base64url")
    const data = Buffer.from(parts[4]!, "base64url")
    if (iv.length !== 12 || tag.length !== 16) return null
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })
    decipher.setAAD(
      envelopeVer === "oa_sc_v2" ? buildOAuthStateAadV2(keyVersion) : OAUTH_STATE_AAD_V1
    )
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8")
    return JSON.parse(plaintext) as T
  } catch {
    return null
  }
}

export interface ParsedOAuthTokenError {
  readonly oauthError: string
  readonly oauthDescription: string
  readonly oauthSubtype: string
  readonly detail: string
}

export const parseOAuthTokenErrorBody = (rawBody: string): ParsedOAuthTokenError => {
  const trimmed = rawBody.trim()
  if (trimmed.length === 0) {
    return { oauthError: "", oauthDescription: "", oauthSubtype: "", detail: "" }
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    const oauthError = typeof parsed["error"] === "string" ? parsed["error"].trim() : ""
    const oauthDescription =
      typeof parsed["error_description"] === "string" ? parsed["error_description"].trim() : ""
    const oauthSubtype =
      typeof parsed["error_subtype"] === "string" ? parsed["error_subtype"].trim() : ""
    const parts = [oauthError, oauthSubtype, oauthDescription].filter((p) => p.length > 0)
    return {
      oauthError,
      oauthDescription,
      oauthSubtype,
      detail: parts.join(": ").slice(0, 220)
    }
  } catch {
    return {
      oauthError: "",
      oauthDescription: "",
      oauthSubtype: "",
      detail: trimmed.replace(/\s+/g, " ").slice(0, 180)
    }
  }
}

export const resolveOAuthClientId = (provider: ScopedOAuthProviderKind): string => {
  if (provider === "google_drive" || provider === "google_workspace") {
    return (
      process.env["OA_OAUTH_GOOGLE_CLIENT_ID"] ??
      process.env["OA_CONSUMER_OAUTH_GOOGLE_CLIENT_ID"] ??
      process.env["GOOGLE_CLIENT_ID"] ??
      ""
    ).trim()
  }
  if (provider === "dropbox") {
    return (
      process.env["OA_OAUTH_DROPBOX_CLIENT_ID"] ??
      process.env["OA_CONSUMER_OAUTH_DROPBOX_CLIENT_ID"] ??
      process.env["DROPBOX_APP_KEY"] ??
      ""
    ).trim()
  }
  const upper = provider.toUpperCase()
  return (
    process.env[`OA_OAUTH_${upper}_CLIENT_ID`] ??
    process.env[`OA_CONSUMER_OAUTH_${upper}_CLIENT_ID`] ??
    ""
  ).trim()
}

export const resolveOAuthClientSecret = (provider: ScopedOAuthProviderKind): string => {
  if (provider === "google_drive" || provider === "google_workspace") {
    return (
      process.env["OA_OAUTH_GOOGLE_CLIENT_SECRET"] ??
      process.env["OA_CONSUMER_OAUTH_GOOGLE_CLIENT_SECRET"] ??
      process.env["GOOGLE_CLIENT_SECRET"] ??
      ""
    ).trim()
  }
  if (provider === "dropbox") {
    return (
      process.env["OA_OAUTH_DROPBOX_CLIENT_SECRET"] ??
      process.env["OA_CONSUMER_OAUTH_DROPBOX_CLIENT_SECRET"] ??
      process.env["DROPBOX_APP_SECRET"] ??
      ""
    ).trim()
  }
  const upper = provider.toUpperCase()
  return (
    process.env[`OA_OAUTH_${upper}_CLIENT_SECRET`] ??
    process.env[`OA_CONSUMER_OAUTH_${upper}_CLIENT_SECRET`] ??
    ""
  ).trim()
}

export const parseStoredResourceFilter = (json: string): ConnectorResourceFilter => {
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>
    if (parsed && parsed["kind"] === "google_drive" && typeof parsed["rootFolderId"] === "string") {
      return {
        kind: "google_drive",
        rootFolderId: parsed["rootFolderId"],
        rootFolderName:
          typeof parsed["rootFolderName"] === "string"
            ? parsed["rootFolderName"]
            : parsed["rootFolderId"],
        ...(typeof parsed["driveId"] === "string" ? { driveId: parsed["driveId"] } : {}),
        includeSubfolders: parsed["includeSubfolders"] !== false,
        syncMode:
          parsed["syncMode"] === "pull_only" || parsed["syncMode"] === "mcp_only"
            ? parsed["syncMode"]
            : "bidirectional",
        ...(Array.isArray(parsed["allowedMimeTypes"])
          ? { allowedMimeTypes: parsed["allowedMimeTypes"].map(String) }
          : {}),
        ...(typeof parsed["maxFileBytes"] === "number"
          ? { maxFileBytes: parsed["maxFileBytes"] }
          : {})
      }
    }
    if (parsed && parsed["kind"] === "dropbox" && typeof parsed["rootPath"] === "string") {
      return {
        kind: "dropbox",
        rootPath: parsed["rootPath"],
        rootFolderName:
          typeof parsed["rootFolderName"] === "string"
            ? parsed["rootFolderName"]
            : parsed["rootPath"] || "Dropbox",
        includeSubfolders: parsed["includeSubfolders"] !== false,
        syncMode:
          parsed["syncMode"] === "pull_only" || parsed["syncMode"] === "mcp_only"
            ? parsed["syncMode"]
            : "bidirectional",
        ...(typeof parsed["maxFileBytes"] === "number"
          ? { maxFileBytes: parsed["maxFileBytes"] }
          : {})
      }
    }
    const rawAllowlist = parsed?.["roleToolAllowlist"]
    let roleToolAllowlist: Record<string, ReadonlyArray<string>> | undefined
    if (rawAllowlist && typeof rawAllowlist === "object" && !Array.isArray(rawAllowlist)) {
      const out: Record<string, ReadonlyArray<string>> = {}
      for (const [role, list] of Object.entries(rawAllowlist as Record<string, unknown>)) {
        const cleanRole = role.trim().toLowerCase()
        if (cleanRole.length > 0 && Array.isArray(list)) {
          out[cleanRole] = list.map(String).map((s) => s.trim()).filter((s) => s.length > 0)
        }
      }
      if (Object.keys(out).length > 0) roleToolAllowlist = out
    }
    return {
      kind: "generic",
      ...(typeof parsed?.["resourceId"] === "string" ? { resourceId: parsed["resourceId"] } : {}),
      ...(typeof parsed?.["resourceName"] === "string"
        ? { resourceName: parsed["resourceName"] }
        : {}),
      ...(typeof parsed?.["includeChildren"] === "boolean"
        ? { includeChildren: parsed["includeChildren"] }
        : {}),
      ...(roleToolAllowlist ? { roleToolAllowlist } : {})
    }
  } catch {
    return { kind: "generic" }
  }
}

export const toPublicConnectionRecord = (
  row: StoredConnectionRow,
  mountCount?: number
): OAuthConnectionPublicRecord => ({
  connectionId: row.connectionId,
  ownerScope: row.ownerScope,
  ownerId: row.ownerId,
  createdByAccountId: row.createdByAccountId,
  provider: row.provider,
  authKind: row.authKind,
  displayName: row.displayName,
  accountLabel: row.accountLabel,
  grantedScopes: [...row.grantedScopes],
  status: row.status,
  connectedMs: row.connectedMs,
  expiresAtMs: row.expiresAtMs ?? null,
  ...(mountCount !== undefined ? { mountCount } : {}),
  ...(row.lastError !== undefined ? { lastError: row.lastError } : {})
})
