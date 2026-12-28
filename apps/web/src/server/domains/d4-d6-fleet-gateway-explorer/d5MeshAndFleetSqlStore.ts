/**
 * Domain D5 Mesh API Keys, Swarm Pylons, Signed Cache Affinities, Fleet Backend
 * Health, and Fleet TCO Wakeup SQL Stores (`#15133`).
 *
 * Backs `MeshService`, `fleetHealthSwr`, and `fleetTcoWakeupController` with the 5
 * Effuse SQL tables (`mesh_api_keys`, `mesh_swarm_pylons`, `mesh_cache_affinities`,
 * `fleet_backend_health`, `fleet_tco_wakeup_state`) across SQLite and PostgreSQL 17.
 */
import type { DbApi, DbError } from "@openagentsinc/effuse/server"
import type { SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { Effect } from "effect"
import {
  decodeRowFromSql,
  fleetBackendHealthTable,
  fleetTcoWakeupStateTable,
  meshApiKeysTable,
  meshCacheAffinitiesTable,
  meshSwarmPylonsTable
} from "../../db/index.ts"
import {
  admitSignedCacheAffinity,
  parseFleetModelFamily,
  type FleetAtLevel,
  type FleetModelFamily,
  type FleetPylonSwarmCandidate,
  type FleetSwarmMode,
  type ParsedBackendHealthSnapshot,
  type SignedCacheAffinityHint
} from "../../lib/inferenceUpstreamDispatch.ts"
import type { StoredMeshApiKey, StoredSwarmPylonEntry } from "../../mesh/meshTypesAndCatalog.ts"
import {
  D5_MIGRATIONS,
  ensureDomainMigrations,
  upsertDomainDoc
} from "./dbBootstrap.ts"

export const DEFAULT_SWARM_PYLON_TTL_MS = 300_000 as const

// ---------------------------------------------------------------------------
// 1. `mesh_api_keys`
// ---------------------------------------------------------------------------

const decodeMeshApiKeyRow = (raw: Record<string, unknown>): StoredMeshApiKey => {
  const doc = decodeRowFromSql<Record<string, unknown>>(meshApiKeysTable, raw)
  return {
    keyId: String(doc["keyId"]),
    accountId: String(doc["accountId"]),
    ...(doc["teamId"] !== undefined
      ? { teamId: doc["teamId"] === null ? null : String(doc["teamId"]) }
      : {}),
    ...(typeof doc["workspaceName"] === "string" ? { workspaceName: doc["workspaceName"] } : {}),
    ...(typeof doc["createdByName"] === "string" ? { createdByName: doc["createdByName"] } : {}),
    label: String(doc["label"]),
    prefix: String(doc["prefix"]),
    keyHashSha256: String(doc["keyHashSha256"]),
    minTier: doc["minTier"] as StoredMeshApiKey["minTier"],
    scopes: Array.isArray(doc["scopes"])
      ? (doc["scopes"] as StoredMeshApiKey["scopes"])
      : [],
    ...(typeof doc["whiteLabel"] === "boolean" ? { whiteLabel: doc["whiteLabel"] } : {}),
    ...(typeof doc["promptCacheMode"] === "string"
      ? { promptCacheMode: doc["promptCacheMode"] as StoredMeshApiKey["promptCacheMode"] }
      : {}),
    ...(doc["expiresAtMs"] !== undefined
      ? { expiresAtMs: doc["expiresAtMs"] === null ? null : Number(doc["expiresAtMs"]) }
      : {}),
    createdAtMs: Number(doc["createdAtMs"]),
    lastUsedAtMs:
      doc["lastUsedAtMs"] === null || doc["lastUsedAtMs"] === undefined
        ? null
        : Number(doc["lastUsedAtMs"]),
    revokedAtMs:
      doc["revokedAtMs"] === null || doc["revokedAtMs"] === undefined
        ? null
        : Number(doc["revokedAtMs"])
  }
}

const persistMeshApiKeyDoc = (db: DbApi, key: StoredMeshApiKey): Effect.Effect<void, DbError> =>
  Effect.asVoid(
    upsertDomainDoc(
      db,
      meshApiKeysTable,
      {
        _id: `maky_${key.keyId}`,
        _creationTime: key.createdAtMs,
        keyId: key.keyId,
        accountId: key.accountId,
        ...(key.teamId !== undefined ? { teamId: key.teamId } : {}),
        ...(key.workspaceName !== undefined ? { workspaceName: key.workspaceName } : {}),
        ...(key.createdByName !== undefined ? { createdByName: key.createdByName } : {}),
        label: key.label,
        prefix: key.prefix,
        keyHashSha256: key.keyHashSha256,
        minTier: key.minTier,
        scopes: [...key.scopes],
        ...(key.whiteLabel !== undefined ? { whiteLabel: key.whiteLabel } : {}),
        ...(key.promptCacheMode !== undefined ? { promptCacheMode: key.promptCacheMode } : {}),
        ...(key.expiresAtMs !== undefined ? { expiresAtMs: key.expiresAtMs } : {}),
        createdAtMs: Math.round(key.createdAtMs),
        lastUsedAtMs: key.lastUsedAtMs,
        revokedAtMs: key.revokedAtMs
      },
      { nowMs: key.createdAtMs }
    ).pipe(Effect.orDie)
  )

export const listMeshApiKeysByAccountSql = (
  db: DbApi,
  accountId: string
): Effect.Effect<ReadonlyArray<StoredMeshApiKey>, DbError> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.orDie)
    const q = db.quoteIdent
    const rows = yield* db.query<Record<string, unknown>>(
      `SELECT * FROM ${q("mesh_api_keys")} WHERE ${q("account_id")} = ? ORDER BY ${q("created_at_ms")} DESC`,
      [accountId],
      { role: "write" }
    )
    return rows.map(decodeMeshApiKeyRow)
  })

export const getMeshApiKeyByIdSql = (
  db: DbApi,
  keyId: string
): Effect.Effect<StoredMeshApiKey | null, DbError> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.orDie)
    const q = db.quoteIdent
    const rows = yield* db.query<Record<string, unknown>>(
      `SELECT * FROM ${q("mesh_api_keys")} WHERE ${q("key_id")} = ? LIMIT 1`,
      [keyId],
      { role: "write" }
    )
    return rows[0] ? decodeMeshApiKeyRow(rows[0]) : null
  })

export const getMeshApiKeyByHashSql = (
  db: DbApi,
  keyHashSha256: string
): Effect.Effect<StoredMeshApiKey | null> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)
    const q = db.quoteIdent
    const rows = yield* db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${q("mesh_api_keys")} WHERE ${q("key_hash_sha256")} = ? LIMIT 1`,
        [keyHashSha256],
        { role: "write" }
      )
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
    return rows[0] ? decodeMeshApiKeyRow(rows[0]) : null
  })

export const touchMeshApiKeyLastUsedSql = (
  db: DbApi,
  keyId: string,
  lastUsedAtMs: number
): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)
    const q = db.quoteIdent
    yield* db
      .exec(
        `UPDATE ${q("mesh_api_keys")} SET ${q("last_used_at_ms")} = ?, ${q("updated_at_ms")} = ? WHERE ${q("key_id")} = ?`,
        [Math.round(lastUsedAtMs), Math.round(lastUsedAtMs), keyId],
        { role: "write" }
      )
      .pipe(Effect.ignore)
  })

export const createMeshApiKeySql = (
  db: DbApi,
  args: {
    readonly created: StoredMeshApiKey
    readonly rotateKeyId?: string | undefined
    readonly nowMs: number
  }
): Effect.Effect<
  | { readonly ok: true; readonly key: StoredMeshApiKey; readonly rotatedKeyId: string | null }
  | { readonly ok: false; readonly code: "forbidden" | "rotate_key_not_found" },
  DbError
> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.orDie)
    return yield* db.transaction(
      Effect.gen(function* () {
        let rotatedKeyId: string | null = null
        if (args.rotateKeyId !== undefined) {
          const prior = yield* getMeshApiKeyByIdSql(db, args.rotateKeyId)
          if (!prior) {
            return { ok: false as const, code: "rotate_key_not_found" as const }
          }
          if (prior.accountId !== args.created.accountId) {
            return { ok: false as const, code: "forbidden" as const }
          }
          const revokedPrior: StoredMeshApiKey = {
            ...prior,
            revokedAtMs: prior.revokedAtMs ?? Math.round(args.nowMs)
          }
          yield* persistMeshApiKeyDoc(db, revokedPrior)
          rotatedKeyId = prior.keyId
        }
        yield* persistMeshApiKeyDoc(db, args.created)
        return { ok: true as const, key: args.created, rotatedKeyId }
      }),
      { isolationLevel: "serializable", maxConflictRetries: 8 }
    )
  })

export const updateMeshApiKeySql = (
  db: DbApi,
  args: {
    readonly accountId: string
    readonly keyId: string
    readonly label?: string | undefined
    readonly minTier?: StoredMeshApiKey["minTier"] | undefined
    readonly whiteLabel?: boolean | undefined
    readonly promptCacheMode?: StoredMeshApiKey["promptCacheMode"] | undefined
    readonly expiresAtMs?: number | null | undefined
  }
): Effect.Effect<
  | { readonly ok: true; readonly key: StoredMeshApiKey }
  | { readonly ok: false; readonly code: "not_found" | "forbidden" | "key_revoked" },
  DbError
> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.orDie)
    return yield* db.transaction(
      Effect.gen(function* () {
        const existing = yield* getMeshApiKeyByIdSql(db, args.keyId)
        if (!existing) {
          return { ok: false as const, code: "not_found" as const }
        }
        if (existing.accountId !== args.accountId) {
          return { ok: false as const, code: "forbidden" as const }
        }
        if (existing.revokedAtMs !== null) {
          return { ok: false as const, code: "key_revoked" as const }
        }
        const updated: StoredMeshApiKey = {
          ...existing,
          ...(args.label !== undefined ? { label: args.label } : {}),
          ...(args.minTier !== undefined ? { minTier: args.minTier } : {}),
          ...(args.whiteLabel !== undefined ? { whiteLabel: args.whiteLabel } : {}),
          ...(args.promptCacheMode !== undefined ? { promptCacheMode: args.promptCacheMode } : {}),
          ...(args.expiresAtMs !== undefined ? { expiresAtMs: args.expiresAtMs } : {})
        }
        yield* persistMeshApiKeyDoc(db, updated)
        return { ok: true as const, key: updated }
      }),
      { isolationLevel: "serializable", maxConflictRetries: 8 }
    )
  })

export const revokeMeshApiKeySql = (
  db: DbApi,
  args: {
    readonly accountId: string
    readonly keyId: string
    readonly revokedAtMs: number
  }
): Effect.Effect<
  | { readonly ok: true; readonly key: StoredMeshApiKey }
  | { readonly ok: false; readonly code: "not_found" | "forbidden" },
  DbError
> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.orDie)
    return yield* db.transaction(
      Effect.gen(function* () {
        const existing = yield* getMeshApiKeyByIdSql(db, args.keyId)
        if (!existing) {
          return { ok: false as const, code: "not_found" as const }
        }
        if (existing.accountId !== args.accountId) {
          return { ok: false as const, code: "forbidden" as const }
        }
        const updated: StoredMeshApiKey = {
          ...existing,
          revokedAtMs: existing.revokedAtMs ?? Math.round(args.revokedAtMs)
        }
        yield* persistMeshApiKeyDoc(db, updated)
        return { ok: true as const, key: updated }
      }),
      { isolationLevel: "serializable", maxConflictRetries: 8 }
    )
  })

// ---------------------------------------------------------------------------
// 2. `mesh_swarm_pylons` & `mesh_cache_affinities`
// ---------------------------------------------------------------------------

const decodeCacheAffinityRow = (raw: Record<string, unknown>): SignedCacheAffinityHint => {
  const doc = decodeRowFromSql<Record<string, unknown>>(meshCacheAffinitiesTable, raw)
  return {
    peerId: String(doc["peerId"]),
    prefixHashes: Array.isArray(doc["prefixHashes"])
      ? (doc["prefixHashes"] as ReadonlyArray<string>)
      : [],
    seq: Number(doc["seq"]),
    issuedAtMs: Number(doc["issuedAtMs"]),
    ttlMs: Number(doc["ttlMs"]),
    signatureValid: Boolean(doc["signatureValid"])
  }
}

const decodeSwarmPylonRow = (
  raw: Record<string, unknown>,
  affinity: SignedCacheAffinityHint | undefined
): StoredSwarmPylonEntry => {
  const doc = decodeRowFromSql<Record<string, unknown>>(meshSwarmPylonsTable, raw)
  const candidate: FleetPylonSwarmCandidate = {
    pylonId: String(doc["pylonId"]),
    ...(typeof doc["pylonPubkey"] === "string" ? { pylonPubkey: doc["pylonPubkey"] } : {}),
    ...(typeof doc["label"] === "string" ? { label: doc["label"] } : {}),
    endpointUrl: String(doc["endpointUrl"]),
    ...(typeof doc["oaciKeysUrl"] === "string" ? { oaciKeysUrl: doc["oaciKeysUrl"] } : {}),
    ...(typeof doc["oaciEnabled"] === "boolean" ? { oaciEnabled: doc["oaciEnabled"] } : {}),
    ...(typeof doc["token"] === "string" ? { token: doc["token"] } : {}),
    region: String(doc["region"]),
    healthy: Boolean(doc["healthy"]),
    atLevel: Number(doc["atLevel"]) as FleetAtLevel,
    zdrCapable: Boolean(doc["zdrCapable"]),
    pylonXpLevel: Number(doc["pylonXpLevel"]),
    strikes: Number(doc["strikes"]),
    maxCtxTokens: Number(doc["maxCtxTokens"]),
    productMask: Number(doc["productMask"]),
    ...(typeof doc["swarmMode"] === "string"
      ? { swarmMode: doc["swarmMode"] as FleetSwarmMode }
      : {}),
    ...(typeof doc["rttMs"] === "number" ? { rttMs: doc["rttMs"] } : {}),
    estimatedTtftMs: Number(doc["estimatedTtftMs"]),
    modelMerkleRoot: String(doc["modelMerkleRoot"]),
    ...(doc["loraSha256"] !== undefined
      ? { loraSha256: doc["loraSha256"] === null ? null : String(doc["loraSha256"]) }
      : {}),
    ...(Array.isArray(doc["warmLoras"])
      ? { warmLoras: doc["warmLoras"] as ReadonlyArray<string> }
      : {}),
    ...(typeof doc["modelFamily"] === "string"
      ? { modelFamily: doc["modelFamily"] as FleetModelFamily }
      : {}),
    ...(typeof doc["supportsCompletions"] === "boolean"
      ? { supportsCompletions: doc["supportsCompletions"] }
      : {}),
    ...(typeof doc["supportsVision"] === "boolean"
      ? { supportsVision: doc["supportsVision"] }
      : {}),
    ...(typeof doc["supportsDynamicLora"] === "boolean"
      ? { supportsDynamicLora: doc["supportsDynamicLora"] }
      : {}),
    ...(affinity !== undefined ? { signedCacheAffinity: affinity } : {}),
    ...(typeof doc["activeSlots"] === "number" ? { activeSlots: Number(doc["activeSlots"]) } : {}),
    ...(typeof doc["maxSlots"] === "number" ? { maxSlots: Number(doc["maxSlots"]) } : {}),
    ...(typeof doc["inflightPrefillTokens"] === "number"
      ? { inflightPrefillTokens: Number(doc["inflightPrefillTokens"]) }
      : {}),
    ...(typeof doc["prefillTps"] === "number" ? { prefillTps: Number(doc["prefillTps"]) } : {}),
    ...(typeof doc["queueDepth"] === "number" ? { queueDepth: Number(doc["queueDepth"]) } : {})
  }
  return {
    candidate,
    ...(typeof doc["ownerAccountId"] === "string"
      ? { ownerAccountId: doc["ownerAccountId"] }
      : {})
  }
}

export const getSwarmCacheAffinitySql = (
  db: DbApi,
  peerId: string
): Effect.Effect<SignedCacheAffinityHint | null> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)
    const q = db.quoteIdent
    const rows = yield* db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${q("mesh_cache_affinities")} WHERE ${q("peer_id")} = ? LIMIT 1`,
        [peerId],
        { role: "write" }
      )
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
    return rows[0] ? decodeCacheAffinityRow(rows[0]) : null
  })

export const recordSwarmCacheAffinitySql = (
  db: DbApi,
  hint: SignedCacheAffinityHint,
  nowMs: number
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)
    return yield* db
      .transaction(
        Effect.gen(function* () {
          const prev = yield* getSwarmCacheAffinitySql(db, hint.peerId)
          if (!admitSignedCacheAffinity({ hint, nowMs, prevSeq: prev?.seq })) {
            return false
          }
          const cappedHashes = hint.prefixHashes.slice(0, 512)
          yield* upsertDomainDoc(
            db,
            meshCacheAffinitiesTable,
            {
              _id: `mcaf_${hint.peerId}`,
              _creationTime: nowMs,
              peerId: hint.peerId,
              prefixHashes: [...cappedHashes],
              seq: Math.trunc(hint.seq),
              issuedAtMs: Math.trunc(hint.issuedAtMs),
              ttlMs: Math.trunc(hint.ttlMs),
              signatureValid: Boolean(hint.signatureValid),
              updatedAtMs: Math.round(nowMs),
              expiresAtMs: Math.round(hint.issuedAtMs + hint.ttlMs)
            },
            { nowMs }
          )
          return true
        }),
        { isolationLevel: "serializable", maxConflictRetries: 8 }
      )
      .pipe(Effect.orElseSucceed(() => false))
  })

export const upsertSwarmPylonSql = (
  db: DbApi,
  pylon: FleetPylonSwarmCandidate,
  nowMs: number,
  opts?: {
    readonly ownerAccountId?: string | undefined
    readonly beaconEventJson?: string | undefined
  }
): Effect.Effect<FleetPylonSwarmCandidate> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)
    const q = db.quoteIdent
    const existingRows = yield* db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${q("mesh_swarm_pylons")} WHERE ${q("pylon_id")} = ? LIMIT 1`,
        [pylon.pylonId],
        { role: "write" }
      )
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
    const prevOwner =
      existingRows[0] !== undefined
        ? (decodeRowFromSql<Record<string, unknown>>(meshSwarmPylonsTable, existingRows[0])[
            "ownerAccountId"
          ] as string | undefined)
        : undefined
    const effectiveOwner = opts?.ownerAccountId ?? prevOwner

    if (pylon.signedCacheAffinity !== undefined) {
      yield* recordSwarmCacheAffinitySql(db, pylon.signedCacheAffinity, nowMs)
    }
    const persistedAffinity = yield* getSwarmCacheAffinitySql(db, pylon.pylonId)
    const validAffinity =
      persistedAffinity !== null && admitSignedCacheAffinity({ hint: persistedAffinity, nowMs })
        ? persistedAffinity
        : pylon.signedCacheAffinity

    yield* upsertDomainDoc(
      db,
      meshSwarmPylonsTable,
      {
        _id: `mspy_${pylon.pylonId}`,
        _creationTime: nowMs,
        pylonId: pylon.pylonId,
        ...(effectiveOwner !== undefined ? { ownerAccountId: effectiveOwner } : {}),
        ...(pylon.pylonPubkey !== undefined ? { pylonPubkey: pylon.pylonPubkey } : {}),
        ...(pylon.label !== undefined ? { label: pylon.label } : {}),
        endpointUrl: pylon.endpointUrl,
        ...(pylon.oaciKeysUrl !== undefined ? { oaciKeysUrl: pylon.oaciKeysUrl } : {}),
        ...(pylon.oaciEnabled !== undefined ? { oaciEnabled: pylon.oaciEnabled } : {}),
        ...(pylon.token !== undefined ? { token: pylon.token } : {}),
        region: pylon.region,
        healthy: pylon.healthy,
        atLevel: pylon.atLevel,
        zdrCapable: pylon.zdrCapable,
        pylonXpLevel: pylon.pylonXpLevel,
        strikes: pylon.strikes,
        maxCtxTokens: pylon.maxCtxTokens,
        productMask: pylon.productMask,
        ...(pylon.swarmMode !== undefined ? { swarmMode: pylon.swarmMode } : {}),
        ...(pylon.rttMs !== undefined ? { rttMs: pylon.rttMs } : {}),
        estimatedTtftMs: pylon.estimatedTtftMs,
        modelMerkleRoot: pylon.modelMerkleRoot,
        ...(pylon.loraSha256 !== undefined ? { loraSha256: pylon.loraSha256 } : {}),
        ...(pylon.warmLoras !== undefined ? { warmLoras: [...pylon.warmLoras] } : {}),
        ...(pylon.modelFamily !== undefined ? { modelFamily: pylon.modelFamily } : {}),
        ...(pylon.supportsCompletions !== undefined
          ? { supportsCompletions: pylon.supportsCompletions }
          : {}),
        ...(pylon.supportsVision !== undefined ? { supportsVision: pylon.supportsVision } : {}),
        ...(pylon.supportsDynamicLora !== undefined
          ? { supportsDynamicLora: pylon.supportsDynamicLora }
          : {}),
        ...(pylon.activeSlots !== undefined ? { activeSlots: pylon.activeSlots } : {}),
        ...(pylon.maxSlots !== undefined ? { maxSlots: pylon.maxSlots } : {}),
        ...(pylon.inflightPrefillTokens !== undefined
          ? { inflightPrefillTokens: pylon.inflightPrefillTokens }
          : {}),
        ...(pylon.prefillTps !== undefined ? { prefillTps: pylon.prefillTps } : {}),
        ...(pylon.queueDepth !== undefined ? { queueDepth: pylon.queueDepth } : {}),
        ...(opts?.beaconEventJson !== undefined
          ? { beaconEventJson: opts.beaconEventJson }
          : {}),
        updatedAtMs: Math.round(nowMs),
        expiresAtMs: Math.round(nowMs + DEFAULT_SWARM_PYLON_TTL_MS)
      },
      { nowMs }
    ).pipe(Effect.ignore)

    return validAffinity !== undefined && pylon.signedCacheAffinity === undefined
      ? { ...pylon, signedCacheAffinity: validAffinity }
      : pylon
  })

export const removeSwarmPylonSql = (
  db: DbApi,
  pylonId: string,
  callerAccountId?: string
): Effect.Effect<{
  readonly ok: boolean
  readonly removed: boolean
  readonly code?: "forbidden" | "not_found" | undefined
}> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)
    const q = db.quoteIdent
    return yield* db
      .transaction(
        Effect.gen(function* () {
          const rows = yield* db.query<Record<string, unknown>>(
            `SELECT * FROM ${q("mesh_swarm_pylons")} WHERE ${q("pylon_id")} = ? LIMIT 1`,
            [pylonId],
            { role: "write" }
          )
          const row = rows[0]
          if (!row) {
            return { ok: true as const, removed: false, code: "not_found" as const }
          }
          const doc = decodeRowFromSql<Record<string, unknown>>(meshSwarmPylonsTable, row)
          const owner =
            typeof doc["ownerAccountId"] === "string" ? doc["ownerAccountId"] : undefined
          const cleanCaller = callerAccountId?.trim()
          if (cleanCaller && owner && owner !== cleanCaller) {
            return { ok: false as const, removed: false, code: "forbidden" as const }
          }
          yield* db.exec(
            `DELETE FROM ${q("mesh_swarm_pylons")} WHERE ${q("pylon_id")} = ?`,
            [pylonId],
            { role: "write" }
          )
          yield* db.exec(
            `DELETE FROM ${q("mesh_cache_affinities")} WHERE ${q("peer_id")} = ?`,
            [pylonId],
            { role: "write" }
          )
          return { ok: true as const, removed: true }
        }),
        { isolationLevel: "serializable", maxConflictRetries: 8 }
      )
      .pipe(Effect.orElseSucceed(() => ({ ok: true as const, removed: false })))
  })

export const listActiveSwarmPylonsSql = (
  db: DbApi,
  nowMs: number
): Effect.Effect<ReadonlyArray<StoredSwarmPylonEntry>> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)
    const q = db.quoteIdent
    const [pylonRows, affinityRows] = yield* Effect.all([
      db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("mesh_swarm_pylons")} WHERE ${q("expires_at_ms")} > ? ORDER BY ${q("updated_at_ms")} DESC LIMIT 256`,
          [Math.round(nowMs)],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>)),
      db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("mesh_cache_affinities")} WHERE ${q("expires_at_ms")} > ?`,
          [Math.round(nowMs)],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
    ])

    const affinitiesByPeer = new Map<string, SignedCacheAffinityHint>()
    for (const raw of affinityRows) {
      const hint = decodeCacheAffinityRow(raw)
      if (admitSignedCacheAffinity({ hint, nowMs })) {
        affinitiesByPeer.set(hint.peerId, hint)
      }
    }

    return pylonRows.map((row) => {
      const pylonId = String(row["pylon_id"])
      return decodeSwarmPylonRow(row, affinitiesByPeer.get(pylonId))
    })
  })

// ---------------------------------------------------------------------------
// 3. `fleet_backend_health`
// ---------------------------------------------------------------------------

export interface FleetBackendHealthRow {
  readonly backendId: string
  readonly snapshot: ParsedBackendHealthSnapshot
  readonly checkedAtMs: number
}

export const listFleetBackendHealthSql = (
  db: DbApi,
  sinceMs: number
): Effect.Effect<ReadonlyArray<FleetBackendHealthRow>> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)
    const q = db.quoteIdent
    const rows = yield* db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${q("fleet_backend_health")} WHERE ${q("checked_at_ms")} >= ?`,
        [Math.round(sinceMs)]
      )
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
    return rows.map((raw) => {
      const doc = decodeRowFromSql<Record<string, unknown>>(fleetBackendHealthTable, raw)
      const modelFamily = parseFleetModelFamily(
        typeof doc["modelFamily"] === "string" ? doc["modelFamily"] : undefined
      )
      const snapshot: ParsedBackendHealthSnapshot = {
        healthy: Boolean(doc["healthy"]),
        ...(typeof doc["activeSlots"] === "number"
          ? { activeSlots: Number(doc["activeSlots"]) }
          : {}),
        ...(typeof doc["maxSlots"] === "number" ? { maxSlots: Number(doc["maxSlots"]) } : {}),
        ...(typeof doc["queueDepth"] === "number"
          ? { queueDepth: Number(doc["queueDepth"]) }
          : {}),
        ...(typeof doc["p95TtftMs"] === "number" ? { p95TtftMs: Number(doc["p95TtftMs"]) } : {}),
        ...(typeof doc["wakingFromBackfill"] === "boolean"
          ? { wakingFromBackfill: doc["wakingFromBackfill"] }
          : {}),
        ...(typeof doc["asiaServeReady"] === "boolean"
          ? { asiaServeReady: doc["asiaServeReady"] }
          : {}),
        ...(Array.isArray(doc["warmLoras"])
          ? { warmLoras: doc["warmLoras"] as ReadonlyArray<string> }
          : {}),
        ...(modelFamily !== undefined ? { modelFamily } : {}),
        ...(typeof doc["supportsCompletions"] === "boolean"
          ? { supportsCompletions: doc["supportsCompletions"] }
          : {}),
        ...(typeof doc["supportsVision"] === "boolean"
          ? { supportsVision: doc["supportsVision"] }
          : {}),
        ...(typeof doc["supportsDynamicLora"] === "boolean"
          ? { supportsDynamicLora: doc["supportsDynamicLora"] }
          : {})
      }
      return {
        backendId: String(doc["backendId"]),
        snapshot,
        checkedAtMs: Number(doc["checkedAtMs"])
      }
    })
  })

export const upsertFleetBackendHealthBatchSql = (
  db: DbApi,
  items: ReadonlyArray<FleetBackendHealthRow>
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (items.length === 0) return
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)
    yield* db
      .transaction(
        Effect.gen(function* () {
          for (const item of items) {
            const s = item.snapshot
            yield* upsertDomainDoc(
              db,
              fleetBackendHealthTable,
              {
                _id: `fbhl_${item.backendId}`,
                _creationTime: item.checkedAtMs,
                backendId: item.backendId,
                healthy: s.healthy,
                ...(s.activeSlots !== undefined ? { activeSlots: s.activeSlots } : {}),
                ...(s.maxSlots !== undefined ? { maxSlots: s.maxSlots } : {}),
                ...(s.queueDepth !== undefined ? { queueDepth: s.queueDepth } : {}),
                ...(s.p95TtftMs !== undefined ? { p95TtftMs: s.p95TtftMs } : {}),
                ...(s.wakingFromBackfill !== undefined
                  ? { wakingFromBackfill: s.wakingFromBackfill }
                  : {}),
                ...(s.asiaServeReady !== undefined ? { asiaServeReady: s.asiaServeReady } : {}),
                ...(s.warmLoras !== undefined ? { warmLoras: [...s.warmLoras] } : {}),
                ...(s.modelFamily !== undefined ? { modelFamily: s.modelFamily } : {}),
                ...(s.supportsCompletions !== undefined
                  ? { supportsCompletions: s.supportsCompletions }
                  : {}),
                ...(s.supportsVision !== undefined ? { supportsVision: s.supportsVision } : {}),
                ...(s.supportsDynamicLora !== undefined
                  ? { supportsDynamicLora: s.supportsDynamicLora }
                  : {}),
                checkedAtMs: Math.round(item.checkedAtMs)
              },
              { nowMs: item.checkedAtMs }
            )
          }
        })
      )
      .pipe(Effect.ignore)
  })

// ---------------------------------------------------------------------------
// 4. `fleet_tco_wakeup_state`
// ---------------------------------------------------------------------------

export interface PersistedFleetWakeupStateRow<TBeacon, TEval> {
  readonly armed: boolean
  readonly armedAtMs: number | null
  readonly lastAction: "disarmed" | "armed_emit" | "armed_hold"
  readonly currentTpuOverflowPct: number
  readonly beaconEmitCount: number
  readonly flexStartTriggerCount: number
  readonly latestBeacon: TBeacon | null
  readonly latestBeaconEvent: SignedNostrEvent | null
  readonly lastEvaluation: TEval | null
}

const parseJsonOrNull = <T>(raw: unknown): T | null => {
  if (typeof raw !== "string" || raw.trim().length === 0) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export const loadFleetTcoWakeupStateSql = <TBeacon, TEval>(
  db: DbApi,
  stateKey = "singleton"
): Effect.Effect<PersistedFleetWakeupStateRow<TBeacon, TEval> | null> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)
    const q = db.quoteIdent
    const rows = yield* db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${q("fleet_tco_wakeup_state")} WHERE ${q("state_key")} = ? LIMIT 1`,
        [stateKey],
        { role: "write" }
      )
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
    const row = rows[0]
    if (!row) return null
    const doc = decodeRowFromSql<Record<string, unknown>>(fleetTcoWakeupStateTable, row)
    const rawAction = doc["lastAction"]
    const lastAction =
      rawAction === "armed_emit" || rawAction === "armed_hold" ? rawAction : "disarmed"
    return {
      armed: Boolean(doc["armed"]),
      armedAtMs:
        doc["armedAtMs"] === null || doc["armedAtMs"] === undefined
          ? null
          : Number(doc["armedAtMs"]),
      lastAction,
      currentTpuOverflowPct: Number(doc["currentTpuOverflowPct"]),
      beaconEmitCount: Number(doc["beaconEmitCount"]),
      flexStartTriggerCount: Number(doc["flexStartTriggerCount"]),
      latestBeacon: parseJsonOrNull<TBeacon>(doc["latestBeaconJson"]),
      latestBeaconEvent: parseJsonOrNull<SignedNostrEvent>(doc["latestBeaconEventJson"]),
      lastEvaluation: parseJsonOrNull<TEval>(doc["lastEvaluationJson"])
    }
  })

export const saveFleetTcoWakeupStateSql = <TBeacon, TEval>(
  db: DbApi,
  state: PersistedFleetWakeupStateRow<TBeacon, TEval>,
  updatedAtMs: number,
  stateKey = "singleton"
): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* ensureDomainMigrations(db, D5_MIGRATIONS).pipe(Effect.ignore)
    yield* db
      .transaction(
        upsertDomainDoc(
          db,
          fleetTcoWakeupStateTable,
          {
            _id: `ftws_${stateKey}`,
            _creationTime: updatedAtMs,
            stateKey,
            armed: state.armed,
            armedAtMs: state.armedAtMs,
            lastAction: state.lastAction,
            currentTpuOverflowPct: state.currentTpuOverflowPct,
            beaconEmitCount: Math.trunc(state.beaconEmitCount),
            flexStartTriggerCount: Math.trunc(state.flexStartTriggerCount),
            latestBeaconJson:
              state.latestBeacon !== null ? JSON.stringify(state.latestBeacon) : null,
            latestBeaconEventJson:
              state.latestBeaconEvent !== null ? JSON.stringify(state.latestBeaconEvent) : null,
            lastEvaluationJson:
              state.lastEvaluation !== null ? JSON.stringify(state.lastEvaluation) : null,
            updatedAtMs: Math.round(updatedAtMs)
          },
          { nowMs: updatedAtMs }
        ),
        { isolationLevel: "serializable", maxConflictRetries: 8 }
      )
      .pipe(Effect.ignore)
  })
