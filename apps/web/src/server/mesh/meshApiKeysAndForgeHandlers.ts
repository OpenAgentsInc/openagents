/**
 * Mesh API Keys (`oa_live_...`) Handlers Backed by Effuse SQL (`mesh_api_keys` — `#14625`, `#15133`).
 */
import crypto from "node:crypto"
import type { DbApi } from "@openagentsinc/server-core/server"
import { Clock, Effect } from "effect"
import {
  DEFAULT_MESH_API_KEY_SCOPES,
  MESH_API_KEY_PREFIX,
  type MeshPrivacyTier
} from "@openagentsinc/shared/mesh.ts"
import type { MeshApiKeyVerifier } from "../Auth.ts"
import {
  createMeshApiKeySql,
  getMeshApiKeyByHashSql,
  listMeshApiKeysByAccountSql,
  revokeMeshApiKeySql,
  touchMeshApiKeyLastUsedSql,
  updateMeshApiKeySql
} from "../domains/d4-d6-fleet-gateway-explorer/index.ts"
import {
  MeshServiceError,
  sha256Hex,
  toApiKeySummary,
  type MeshServiceApi,
  type StoredMeshApiKey
} from "./meshTypesAndCatalog.ts"

export const createMeshApiKeysAndForgeHandlers = (ctx: {
  readonly db: DbApi
  readonly mapStorageErr: (op: string) => (err: unknown) => MeshServiceError
}): Pick<
  MeshServiceApi,
  | "listApiKeys"
  | "createApiKey"
  | "updateApiKey"
  | "revokeApiKey"
  | "verifyBearerApiKey"
  | "asApiKeyVerifier"
> => {
  const { db, mapStorageErr } = ctx

  const listApiKeys: MeshServiceApi["listApiKeys"] = (accountId) =>
    listMeshApiKeysByAccountSql(db, accountId).pipe(
      Effect.map((rows) => rows.map(toApiKeySummary)),
      Effect.mapError(mapStorageErr("listApiKeys"))
    )

  const createApiKey: MeshServiceApi["createApiKey"] = (accountId, input, meta) =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      const label = input.label.trim()
      if (label.length === 0 || label.length > 80) {
        return yield* Effect.fail(
          new MeshServiceError("API key label must be 1–80 characters.", 400, "invalid_input")
        )
      }
      const minTier: MeshPrivacyTier = input.minTier ?? "auto"
      const rawScopes =
        input.scopes && input.scopes.length > 0
          ? Array.from(new Set(input.scopes))
          : [...DEFAULT_MESH_API_KEY_SCOPES]

      const expiresAtMs =
        input.expiresAtMs !== undefined
          ? input.expiresAtMs === null
            ? null
            : Number.isFinite(input.expiresAtMs) && input.expiresAtMs > nowMs
              ? Math.trunc(input.expiresAtMs)
              : undefined
          : undefined
      if (
        input.expiresAtMs !== undefined &&
        input.expiresAtMs !== null &&
        expiresAtMs === undefined
      ) {
        return yield* Effect.fail(
          new MeshServiceError("API key expiration must be in the future.", 400, "invalid_input")
        )
      }
      const teamId =
        input.teamId !== undefined
          ? input.teamId === null || input.teamId.trim().length === 0
            ? null
            : input.teamId.trim()
          : undefined
      const workspaceName =
        typeof input.workspaceName === "string" && input.workspaceName.trim().length > 0
          ? input.workspaceName.trim().slice(0, 80)
          : undefined
      const createdByName =
        typeof meta?.createdByName === "string" && meta.createdByName.trim().length > 0
          ? meta.createdByName.trim().slice(0, 80)
          : undefined

      const keyId = `mkey_${crypto.randomBytes(8).toString("hex")}`
      const randomSecretHex = crypto.randomBytes(24).toString("hex")
      const secret = `${MESH_API_KEY_PREFIX}${randomSecretHex}`
      const prefix = `${MESH_API_KEY_PREFIX}${randomSecretHex.slice(0, 8)}`
      const keyHashSha256 = sha256Hex(secret)
      const rotateKeyId =
        typeof input.rotateKeyId === "string" && input.rotateKeyId.trim().length > 0
          ? input.rotateKeyId.trim()
          : undefined

      const created: StoredMeshApiKey = {
        keyId,
        accountId,
        ...(teamId !== undefined ? { teamId } : {}),
        ...(workspaceName !== undefined ? { workspaceName } : {}),
        ...(createdByName !== undefined ? { createdByName } : {}),
        label,
        prefix,
        keyHashSha256,
        minTier,
        scopes: rawScopes,
        ...(input.whiteLabel !== undefined ? { whiteLabel: input.whiteLabel } : {}),
        ...(input.promptCacheMode !== undefined
          ? { promptCacheMode: input.promptCacheMode }
          : {}),
        ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
        createdAtMs: nowMs,
        lastUsedAtMs: null,
        revokedAtMs: null
      }

      const res = yield* createMeshApiKeySql(db, {
        created,
        rotateKeyId,
        nowMs
      }).pipe(Effect.mapError(mapStorageErr("createApiKey")))

      if (!res.ok) {
        if (res.code === "forbidden") {
          return yield* Effect.fail(
            new MeshServiceError(
              "Cannot rotate an API key owned by another account.",
              403,
              "forbidden"
            )
          )
        }
        return yield* Effect.fail(
          new MeshServiceError(
            `Key to rotate "${rotateKeyId ?? ""}" was not found.`,
            404,
            "rotate_key_not_found"
          )
        )
      }

      return {
        key: toApiKeySummary(res.key),
        secret,
        rotatedKeyId: res.rotatedKeyId
      }
    })

  const updateApiKey: MeshServiceApi["updateApiKey"] = (accountId, keyId, patch) =>
    Effect.gen(function* () {
      const cleanId = keyId.trim()
      const nextLabel = patch.label !== undefined ? patch.label.trim() : undefined
      if (nextLabel !== undefined && (nextLabel.length === 0 || nextLabel.length > 80)) {
        return yield* Effect.fail(
          new MeshServiceError("API key label must be 1–80 characters.", 400, "invalid_input")
        )
      }
      if (
        nextLabel === undefined &&
        patch.minTier === undefined &&
        patch.whiteLabel === undefined &&
        patch.promptCacheMode === undefined &&
        patch.expiresAtMs === undefined
      ) {
        return yield* Effect.fail(
          new MeshServiceError(
            "Provide label, minTier, whiteLabel, promptCacheMode, or expiresAtMs to update.",
            400,
            "invalid_input"
          )
        )
      }

      const res = yield* updateMeshApiKeySql(db, {
        accountId,
        keyId: cleanId,
        label: nextLabel,
        minTier: patch.minTier,
        whiteLabel: patch.whiteLabel,
        promptCacheMode: patch.promptCacheMode,
        expiresAtMs: patch.expiresAtMs
      }).pipe(Effect.mapError(mapStorageErr("updateApiKey")))

      if (!res.ok) {
        if (res.code === "forbidden") {
          return yield* Effect.fail(
            new MeshServiceError(
              "Forbidden: API key belongs to another account.",
              403,
              "forbidden"
            )
          )
        }
        if (res.code === "key_revoked") {
          return yield* Effect.fail(
            new MeshServiceError("Cannot update a revoked API key.", 409, "key_revoked")
          )
        }
        return yield* Effect.fail(
          new MeshServiceError(`API key "${cleanId}" not found.`, 404, "not_found")
        )
      }
      return toApiKeySummary(res.key)
    })

  const revokeApiKey: MeshServiceApi["revokeApiKey"] = (accountId, keyId) =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      const cleanId = keyId.trim()
      const res = yield* revokeMeshApiKeySql(db, {
        accountId,
        keyId: cleanId,
        revokedAtMs: nowMs
      }).pipe(Effect.mapError(mapStorageErr("revokeApiKey")))

      if (!res.ok) {
        if (res.code === "forbidden") {
          return yield* Effect.fail(
            new MeshServiceError(
              "Forbidden: API key belongs to another account.",
              403,
              "forbidden"
            )
          )
        }
        return yield* Effect.fail(
          new MeshServiceError(`API key "${cleanId}" not found.`, 404, "not_found")
        )
      }
      return toApiKeySummary(res.key)
    })

  const verifyBearerApiKey: MeshServiceApi["verifyBearerApiKey"] = (rawToken) =>
    Effect.gen(function* () {
      const trimmed = rawToken.trim()
      if (
        !trimmed.startsWith(MESH_API_KEY_PREFIX) ||
        trimmed.length <= MESH_API_KEY_PREFIX.length + 8
      ) {
        return null
      }
      const keyHashSha256 = sha256Hex(trimmed)
      const nowMs = yield* Clock.currentTimeMillis
      const doc = yield* getMeshApiKeyByHashSql(db, keyHashSha256)
      if (
        doc === null ||
        doc.revokedAtMs !== null ||
        (doc.expiresAtMs !== undefined && doc.expiresAtMs !== null && nowMs >= doc.expiresAtMs)
      ) {
        return null
      }
      yield* touchMeshApiKeyLastUsedSql(db, doc.keyId, nowMs)
      return {
        keyId: doc.keyId,
        accountId: doc.accountId,
        label: doc.label,
        prefix: doc.prefix,
        minTier: doc.minTier,
        scopes: [...doc.scopes],
        ...(doc.whiteLabel !== undefined ? { whiteLabel: doc.whiteLabel } : {}),
        ...(doc.promptCacheMode !== undefined ? { promptCacheMode: doc.promptCacheMode } : {})
      }
    })

  const asApiKeyVerifier = (): MeshApiKeyVerifier => ({
    verifyBearerToken: verifyBearerApiKey
  })

  return {
    listApiKeys,
    createApiKey,
    updateApiKey,
    revokeApiKey,
    verifyBearerApiKey,
    asApiKeyVerifier
  }
}
