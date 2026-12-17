/**
 * Mesh API Keys (`oa_live_...`) & Forge Jobs (JSONL + Behavioral Surgery) Handlers (`#14625`).
 */
import crypto from "node:crypto"
import { Clock, Effect, Ref, type Semaphore } from "effect"
import {
  DEFAULT_MESH_API_KEY_SCOPES,
  MESH_API_KEY_PREFIX,
  type MeshPrivacyTier
} from "@openagentsinc/shared/mesh.ts"
import type { MeshApiKeyVerifier } from "../Auth.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import {
  MeshServiceError,
  sha256Hex,
  toApiKeySummary,
  type MemoryMeshState,
  type MeshServiceApi,
  type StoredMeshApiKey
} from "./meshTypesAndCatalog.ts"

export const createMeshApiKeysAndForgeHandlers = (ctx: {
  readonly convexAdmin: ConvexAdminClientApi | undefined
  readonly writeLock: Semaphore.Semaphore
  readonly stateRef: Ref.Ref<MemoryMeshState>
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
  const { convexAdmin, writeLock, stateRef, mapStorageErr } = ctx

  const listApiKeys: MeshServiceApi["listApiKeys"] = (accountId) =>
    Effect.gen(function* () {
      if (convexAdmin) {
        const rows = yield* convexAdmin
          .query<ReadonlyArray<StoredMeshApiKey>>("mesh:listApiKeysByAccountInternal", {
            accountId
          })
          .pipe(Effect.mapError(mapStorageErr("listApiKeys")))
        return rows.map(toApiKeySummary)
      }
      const state = yield* Ref.get(stateRef)
      return Array.from(state.apiKeysById.values())
        .filter((k) => k.accountId === accountId)
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .map(toApiKeySummary)
    })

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

      if (convexAdmin) {
        const res = yield* convexAdmin
          .mutation<{
            readonly ok: boolean
            readonly code?: string
            readonly rotatedKeyId: string | null
            readonly key: StoredMeshApiKey | null
          }>("mesh:createApiKeyInternal", {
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
            ...(rotateKeyId !== undefined ? { rotateKeyId } : {})
          })
          .pipe(Effect.mapError(mapStorageErr("createApiKey")))

        if (!res.ok || res.key === null) {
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
        return { key: toApiKeySummary(res.key), secret, rotatedKeyId: res.rotatedKeyId }
      }

      const memOutcome = yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const cur = yield* Ref.get(stateRef)
          let rotated: string | null = null
          const nextById = new Map(cur.apiKeysById)
          const nextByHash = new Map(cur.apiKeyIdByHash)

          if (rotateKeyId !== undefined) {
            const prior = nextById.get(rotateKeyId)
            if (!prior) {
              return yield* Effect.fail(
                new MeshServiceError(
                  `Key to rotate "${rotateKeyId}" was not found.`,
                  404,
                  "rotate_key_not_found"
                )
              )
            }
            if (prior.accountId !== accountId) {
              return yield* Effect.fail(
                new MeshServiceError(
                  "Cannot rotate an API key owned by another account.",
                  403,
                  "forbidden"
                )
              )
            }
            nextById.set(prior.keyId, { ...prior, revokedAtMs: prior.revokedAtMs ?? nowMs })
            rotated = prior.keyId
          }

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
          nextById.set(keyId, created)
          nextByHash.set(keyHashSha256, keyId)
          yield* Ref.set(stateRef, {
            ...cur,
            apiKeysById: nextById,
            apiKeyIdByHash: nextByHash
          })
          return { created, rotated }
        })
      )

      return {
        key: toApiKeySummary(memOutcome.created),
        secret,
        rotatedKeyId: memOutcome.rotated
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

      if (convexAdmin) {
        const res = yield* convexAdmin
          .mutation<{
            readonly ok: boolean
            readonly code?: string
            readonly key: StoredMeshApiKey | null
          }>("mesh:updateApiKeyInternal", {
            accountId,
            keyId: cleanId,
            ...(nextLabel !== undefined ? { label: nextLabel } : {}),
            ...(patch.minTier !== undefined ? { minTier: patch.minTier } : {}),
            ...(patch.whiteLabel !== undefined ? { whiteLabel: patch.whiteLabel } : {}),
            ...(patch.promptCacheMode !== undefined
              ? { promptCacheMode: patch.promptCacheMode }
              : {}),
            ...(patch.expiresAtMs !== undefined ? { expiresAtMs: patch.expiresAtMs } : {})
          })
          .pipe(Effect.mapError(mapStorageErr("updateApiKey")))

        if (!res.ok || res.key === null) {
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
      }

      const updated = yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const cur = yield* Ref.get(stateRef)
          const existing = cur.apiKeysById.get(cleanId)
          if (!existing) {
            return yield* Effect.fail(
              new MeshServiceError(`API key "${cleanId}" not found.`, 404, "not_found")
            )
          }
          if (existing.accountId !== accountId) {
            return yield* Effect.fail(
              new MeshServiceError(
                "Forbidden: API key belongs to another account.",
                403,
                "forbidden"
              )
            )
          }
          if (existing.revokedAtMs !== null) {
            return yield* Effect.fail(
              new MeshServiceError("Cannot update a revoked API key.", 409, "key_revoked")
            )
          }
          const next: StoredMeshApiKey = {
            ...existing,
            ...(nextLabel !== undefined ? { label: nextLabel } : {}),
            ...(patch.minTier !== undefined ? { minTier: patch.minTier } : {}),
            ...(patch.whiteLabel !== undefined ? { whiteLabel: patch.whiteLabel } : {}),
            ...(patch.promptCacheMode !== undefined
              ? { promptCacheMode: patch.promptCacheMode }
              : {}),
            ...(patch.expiresAtMs !== undefined ? { expiresAtMs: patch.expiresAtMs } : {})
          }
          const nextById = new Map(cur.apiKeysById)
          nextById.set(cleanId, next)
          yield* Ref.set(stateRef, { ...cur, apiKeysById: nextById })
          return next
        })
      )
      return toApiKeySummary(updated)
    })

  const revokeApiKey: MeshServiceApi["revokeApiKey"] = (accountId, keyId) =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      const cleanId = keyId.trim()

      if (convexAdmin) {
        const res = yield* convexAdmin
          .mutation<{
            readonly ok: boolean
            readonly code?: string
            readonly key: StoredMeshApiKey | null
          }>("mesh:revokeApiKeyInternal", {
            accountId,
            keyId: cleanId,
            revokedAtMs: nowMs
          })
          .pipe(Effect.mapError(mapStorageErr("revokeApiKey")))

        if (!res.ok || res.key === null) {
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
      }

      const revoked = yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const cur = yield* Ref.get(stateRef)
          const existing = cur.apiKeysById.get(cleanId)
          if (!existing) {
            return yield* Effect.fail(
              new MeshServiceError(`API key "${cleanId}" not found.`, 404, "not_found")
            )
          }
          if (existing.accountId !== accountId) {
            return yield* Effect.fail(
              new MeshServiceError(
                "Forbidden: API key belongs to another account.",
                403,
                "forbidden"
              )
            )
          }
          const next: StoredMeshApiKey = {
            ...existing,
            revokedAtMs: existing.revokedAtMs ?? nowMs
          }
          const nextById = new Map(cur.apiKeysById)
          nextById.set(cleanId, next)
          yield* Ref.set(stateRef, { ...cur, apiKeysById: nextById })
          return next
        })
      )
      return toApiKeySummary(revoked)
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

      if (convexAdmin) {
        const doc = yield* convexAdmin
          .query<StoredMeshApiKey | null>("mesh:getApiKeyByHashInternal", { keyHashSha256 })
          .pipe(Effect.orElseSucceed(() => null))
        if (
          doc === null ||
          doc.revokedAtMs !== null ||
          (doc.expiresAtMs !== undefined && doc.expiresAtMs !== null && nowMs >= doc.expiresAtMs)
        ) {
          return null
        }
        yield* convexAdmin
          .mutation("mesh:touchApiKeyLastUsedInternal", {
            keyId: doc.keyId,
            lastUsedAtMs: nowMs
          })
          .pipe(Effect.ignore)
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
      }

      const state = yield* Ref.get(stateRef)
      const keyId = state.apiKeyIdByHash.get(keyHashSha256)
      if (!keyId) return null
      const doc = state.apiKeysById.get(keyId)
      if (
        !doc ||
        doc.revokedAtMs !== null ||
        (doc.expiresAtMs !== undefined && doc.expiresAtMs !== null && nowMs >= doc.expiresAtMs)
      ) {
        return null
      }

      yield* writeLock.withPermits(1)(
        Ref.update(stateRef, (cur) => {
          const latest = cur.apiKeysById.get(keyId)
          if (!latest) return cur
          const nextById = new Map(cur.apiKeysById)
          nextById.set(keyId, { ...latest, lastUsedAtMs: nowMs })
          return { ...cur, apiKeysById: nextById }
        })
      )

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
