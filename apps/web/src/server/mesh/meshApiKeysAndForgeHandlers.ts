/**
 * Mesh API Keys (`oa_live_...`) & Forge Jobs (JSONL + Behavioral Surgery) Handlers (`#14625`).
 */
import crypto from "node:crypto"
import { Clock, Effect, Ref, type Semaphore } from "effect"
import {
  normalizeSha256Hex,
  SURGERY_DEFAULT_MAX_REL_DELTA,
  SURGERY_DEFAULT_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST,
  SURGERY_GATE3_DEFAULT_MAX_KL_NATS,
  type SurgeryJobSpec
} from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  DEFAULT_MESH_API_KEY_SCOPES,
  MESH_API_KEY_PREFIX,
  type MeshForgeJob,
  type MeshForgeJobEvent,
  type MeshPrivacyTier
} from "@openagentsinc/shared/mesh.ts"
import type { MeshApiKeyVerifier } from "../Auth.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import {
  estimateJsonlTokens,
  MeshServiceError,
  sha256Hex,
  toApiKeySummary,
  toForgeJob,
  type MemoryMeshState,
  type MeshServiceApi,
  type MeshServiceDependencies,
  type StoredMeshApiKey
} from "./meshTypesAndCatalog.ts"

export const createMeshApiKeysAndForgeHandlers = (ctx: {
  readonly deps: MeshServiceDependencies
  readonly convexAdmin: ConvexAdminClientApi | undefined
  readonly writeLock: Semaphore.Semaphore
  readonly stateRef: Ref.Ref<MemoryMeshState>
  readonly mapStorageErr: (op: string) => (err: unknown) => MeshServiceError
}): Pick<
  MeshServiceApi,
  | "listApiKeys"
  | "listForgeJobs"
  | "createForgeJob"
  | "getForgeJob"
  | "createApiKey"
  | "updateApiKey"
  | "revokeApiKey"
  | "verifyBearerApiKey"
  | "asApiKeyVerifier"
> => {
  const { deps, convexAdmin, writeLock, stateRef, mapStorageErr } = ctx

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

  const listForgeJobs: MeshServiceApi["listForgeJobs"] = (accountId, opts) =>
    Effect.gen(function* () {
      if (convexAdmin) {
        const rows = yield* convexAdmin
          .query<ReadonlyArray<MeshForgeJob>>("mesh:listForgeJobsByAccountInternal", {
            accountId,
            ...(opts?.status !== undefined ? { status: opts.status } : {})
          })
          .pipe(Effect.mapError(mapStorageErr("listForgeJobs")))
        return rows.map(toForgeJob)
      }
      const state = yield* Ref.get(stateRef)
      const all = Array.from(state.forgeJobsById.values()).filter(
        (job) => job.accountId === accountId
      )
      const filtered =
        opts?.status !== undefined ? all.filter((j) => j.status === opts.status) : all
      return filtered.sort((a, b) => b.createdAtMs - a.createdAtMs).map(toForgeJob)
    })

  const createForgeJob: MeshServiceApi["createForgeJob"] = (accountId, input) =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      const name = input.name.trim()
      const baseModel = input.baseModel.trim()
      if (name.length === 0 || name.length > 96) {
        return yield* Effect.fail(
          new MeshServiceError("Job name must be 1–96 characters.", 400, "invalid_input")
        )
      }
      if (baseModel.length === 0 || baseModel.length > 128) {
        return yield* Effect.fail(
          new MeshServiceError("baseModel must be 1–128 characters.", 400, "invalid_input")
        )
      }
      const rawEpochs = input.epochs ?? 3
      if (!Number.isFinite(rawEpochs) || rawEpochs < 1 || rawEpochs > 20) {
        return yield* Effect.fail(
          new MeshServiceError("epochs must be between 1 and 20.", 400, "invalid_input")
        )
      }
      const epochs = Math.trunc(rawEpochs)
      const jobId = `forge_${crypto.randomBytes(8).toString("hex")}`
      const manifestName =
        input.manifestName && input.manifestName.trim().length > 0
          ? input.manifestName.trim().slice(0, 128)
          : input.mode === "surgical_lora"
            ? `${name}.surgery.json`
            : `${name}.dataset.jsonl`

      let trainedTokens = 0
      let surgeryJobId: string | null = null
      const events: Array<MeshForgeJobEvent> = [
        {
          atMs: nowMs,
          stage: "validate",
          summary: `Validated ${input.mode} specification for ${baseModel}`,
          state: "done"
        }
      ]

      if (input.mode === "jsonl_finetune") {
        const rawDataset = (input.datasetJsonl ?? "").trim()
        if (rawDataset.length > 0) {
          const lines = rawDataset
            .split("\n")
            .map((l) => l.trim())
            .filter((l) => l.length > 0)
          for (let i = 0; i < Math.min(lines.length, 500); i++) {
            const parsed = yield* Effect.try({
              try: () => JSON.parse(lines[i]!) as unknown,
              catch: () =>
                new MeshServiceError(
                  `datasetJsonl line ${i + 1} is not valid JSON.`,
                  400,
                  "invalid_input"
                )
            })
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
              return yield* Effect.fail(
                new MeshServiceError(
                  `datasetJsonl line ${i + 1} must be a JSON object.`,
                  400,
                  "invalid_input"
                )
              )
            }
          }
          const est = estimateJsonlTokens(rawDataset)
          trainedTokens = est.tokens
          events.push({
            atMs: nowMs,
            stage: "dataset_ingest",
            summary: `Validated ${est.lines} JSONL training record${est.lines === 1 ? "" : "s"} (~${est.tokens} tokens)`,
            state: "done"
          })
        }
        events.push({
          atMs: nowMs,
          stage: "queue_worker",
          summary: "Queued JSONL fine-tune job on Mesh Forge workers",
          state: "running"
        })
      } else {
        if (deps.surgeryMarketplace) {
          const rolePubkeys = deps.surgeryMarketplace.getDefaultRolePubkeys()
          const normalizedBaseSha =
            normalizeSha256Hex(input.baseModelSha256) ??
            sha256Hex(`openagents:base_model:${baseModel}`)
          const rubricSha = sha256Hex(
            `openagents:surgery_rubric:${name}:${input.targetBehavior ?? "default"}`
          )
          const evalSuiteSha = sha256Hex(`openagents:surgery_eval:${baseModel}:${name}`)
          const spec: SurgeryJobSpec = {
            job_id: jobId,
            base_model_sha256: normalizedBaseSha,
            model_family: baseModel,
            objective_profile: SURGERY_DEFAULT_OBJECTIVE_PROFILE,
            target_allowlist: SURGERY_DEFAULT_TARGET_ALLOWLIST,
            var_keep: 0.85,
            max_rank: 32,
            max_rel_delta: SURGERY_DEFAULT_MAX_REL_DELTA,
            max_kl_nats: SURGERY_GATE3_DEFAULT_MAX_KL_NATS,
            rubric_sha256: rubricSha,
            eval_suite_sha256s: [evalSuiteSha],
            reviewer_pubkeys: [rolePubkeys.checkerPubkey],
            price_msat: 0,
            deadline_unix_s: Math.floor(nowMs / 1_000) + 86_400,
            quorum_threshold: 1
          }
          const order = yield* deps.surgeryMarketplace
            .postOrder({ spec, ownerAccountId: accountId })
            .pipe(
              Effect.mapError(
                (err) =>
                  new MeshServiceError(
                    `Behavioral surgery order rejected: ${err.message}`,
                    err.status,
                    "invalid_input"
                  )
              )
            )
          surgeryJobId = order.jobId
          events.push({
            atMs: nowMs,
            stage: "surgery_order",
            summary: `Published Behavioral Surgery order ${order.jobId} (NIP-MKT 3192)`,
            state: "done"
          })
        }
        events.push({
          atMs: nowMs,
          stage: "attention_lora_train",
          summary: "Awaiting Wizard pylon claim & Gate 1–6 verification",
          state: "running"
        })
      }

      const record: MeshForgeJob = {
        jobId,
        accountId,
        name,
        baseModel,
        mode: input.mode,
        status: "running",
        trainedTokens,
        epochs,
        manifestName,
        adapterSha256: null,
        surgeryJobId,
        events,
        createdAtMs: nowMs,
        updatedAtMs: nowMs
      }

      if (convexAdmin) {
        const saved = yield* convexAdmin
          .mutation<MeshForgeJob>("mesh:createForgeJobInternal", {
            jobId: record.jobId,
            accountId: record.accountId,
            name: record.name,
            baseModel: record.baseModel,
            mode: record.mode,
            status: record.status,
            trainedTokens: record.trainedTokens,
            epochs: record.epochs,
            manifestName: record.manifestName,
            adapterSha256: record.adapterSha256,
            surgeryJobId: record.surgeryJobId,
            events: record.events,
            createdAtMs: record.createdAtMs,
            updatedAtMs: record.updatedAtMs
          })
          .pipe(Effect.mapError(mapStorageErr("createForgeJob")))
        return toForgeJob(saved)
      }

      yield* writeLock.withPermits(1)(
        Ref.update(stateRef, (cur) => {
          const nextMap = new Map(cur.forgeJobsById)
          nextMap.set(record.jobId, record)
          return { ...cur, forgeJobsById: nextMap }
        })
      )
      return record
    })

  const getForgeJob: MeshServiceApi["getForgeJob"] = (accountId, jobId) =>
    Effect.gen(function* () {
      const cleanId = jobId.trim()
      if (cleanId.length === 0) {
        return yield* Effect.fail(
          new MeshServiceError("Forge job ID is required.", 400, "invalid_input")
        )
      }
      let found: MeshForgeJob | null = null
      if (convexAdmin) {
        found = yield* convexAdmin
          .query<MeshForgeJob | null>("mesh:getForgeJobByIdInternal", { jobId: cleanId })
          .pipe(Effect.mapError(mapStorageErr("getForgeJob")))
      } else {
        const state = yield* Ref.get(stateRef)
        found = state.forgeJobsById.get(cleanId) ?? null
      }
      if (found === null) {
        return yield* Effect.fail(
          new MeshServiceError(`Forge job "${cleanId}" not found.`, 404, "not_found")
        )
      }
      if (found.accountId !== accountId) {
        return yield* Effect.fail(
          new MeshServiceError("Forbidden: Forge job belongs to another account.", 403, "forbidden")
        )
      }
      return toForgeJob(found)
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
    listForgeJobs,
    createForgeJob,
    getForgeJob,
    createApiKey,
    updateApiKey,
    revokeApiKey,
    verifyBearerApiKey,
    asApiKeyVerifier
  }
}
