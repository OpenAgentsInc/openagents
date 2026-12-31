/**
 * Domain D6 Explorer SQL Helpers, Envelope Codecs & Rollup Evaluators (`#15133`).
 */
import crypto from "node:crypto"
import type { DbApi } from "@openagentsinc/server-core/server"
import {
  canPublishExplorerL3Rollup,
  computeExplorerPairKey,
  computeExplorerWindowBounds,
  EXPLORER_MIN_K_ANONYMITY,
  EXPLORER_ROLLUP_GRANULARITIES,
  EXPLORER_TX_SCHEMA_V1,
  projectForPublicExplorer,
  resolveKnownSovereignAgent,
  type ExplorerConservation,
  type ExplorerDisclosureLevel,
  type ExplorerProofRef,
  type ExplorerRollupBucket,
  type ExplorerSealedMetaRecord,
  type ExplorerTransactionLeg,
  type ExplorerTransactionV1,
  type ExplorerVerificationTier,
  type ExplorerWorkMetricValue,
  type RawExplorerTransactionInput,
  type RawExplorerTransactionLegInput
} from "@openagentsinc/shared/explorer.ts"
import { pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import { Effect } from "effect"
import {
  decodeRowFromSql,
  explorerActorsTable,
  explorerAggregateRollupsTable,
  explorerIngestionCursorsTable,
  explorerRoyaltyLedgerTable,
  explorerSealedMetaTable,
  explorerTransactionLegsTable,
  explorerTransactionsTable
} from "../../db/index.ts"
import { upsertDomainDoc } from "./dbBootstrap.ts"
import { shortActorLabel } from "../../explorer/explorerGraphAndMarkdown.ts"
import {
  EARN_ROLES,
  encryptSealedPayload,
  extractPubkeyFromActorKey,
  inferActorKind,
  isRailProofPresent,
  type ExplorerIngestionCursor,
  type ExplorerSseEvent,
  type MutableActorRecord,
  type StoredEnvelopeState
} from "../../explorer/explorerLedgerTypes.ts"
import {
  GENESIS_ACTOR_PROFILES,
  GENESIS_MAINNET_TRANSACTIONS
} from "../../explorer/genesisBackfillData.ts"

export const INTERNAL_ENVELOPE_OWNER = "__internal_envelope__"

export interface SerializedEnvelopeBlob {
  readonly raw: RawExplorerTransactionInput
  readonly ownerAccountIds: ReadonlyArray<string>
  readonly ownerPubkeys: ReadonlyArray<string>
  readonly senderSigs: ReadonlyArray<string>
  readonly recipientSigs: ReadonlyArray<string>
  readonly hasRailOrShare2Proof: boolean
  readonly isGatewayAcid: boolean
  readonly countedInKpis: boolean
  readonly ingestionSources: ReadonlyArray<string>
  readonly updatedAtMs: number
}

export interface DurableSnapshotPayload {
  readonly envelopes?: ReadonlyArray<{
    readonly raw: RawExplorerTransactionInput
    readonly ownerAccountIds: ReadonlyArray<string>
    readonly ownerPubkeys: ReadonlyArray<string>
    readonly senderSigs: ReadonlyArray<string>
    readonly recipientSigs: ReadonlyArray<string>
    readonly hasRailOrShare2Proof: boolean
    readonly isGatewayAcid: boolean
    readonly ingestionSources: ReadonlyArray<string>
    readonly updatedAtMs: number
  }>
  readonly royalties?: ReadonlyArray<{
    readonly authorPubkey: string
    readonly actorKey: string
    readonly heldMsat: number
    readonly pendingSweepMsat: number
    readonly lifetimeAccruedMsat: number
    readonly lifetimeSweptSats: number
    readonly sweptReplayKeys: ReadonlyArray<string>
    readonly lastReceiptId: string | null
    readonly lastSweepTxId: string | null
    readonly updatedAtMs: number
  }>
  readonly cursors?: ReadonlyArray<ExplorerIngestionCursor>
}

export const sealJsonText = (secret: string, obj: unknown): string => {
  const key = crypto.createHash("sha256").update(`explorer-env:${secret}`).digest()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
  const enc = Buffer.concat([cipher.update(JSON.stringify(obj), "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return `oa_env1:${iv.toString("base64url")}.${tag.toString("base64url")}.${enc.toString("base64url")}`
}

export const openJsonText = <T>(secret: string, token: string): T | null => {
  if (!token.startsWith("oa_env1:")) return null
  const parts = token.slice("oa_env1:".length).split(".")
  if (parts.length !== 3) return null
  try {
    const key = crypto.createHash("sha256").update(`explorer-env:${secret}`).digest()
    const iv = Buffer.from(parts[0]!, "base64url")
    const tag = Buffer.from(parts[1]!, "base64url")
    const enc = Buffer.from(parts[2]!, "base64url")
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8")
    return JSON.parse(plain) as T
  } catch {
    return null
  }
}

export const parseJsonSafe = <T>(raw: unknown): T | null => {
  if (typeof raw !== "string" || raw.trim().length === 0) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export const buildInitialGenesisSnapshot = (seedGenesis: boolean): string => {
  if (!seedGenesis) {
    return JSON.stringify({ envelopes: [], royalties: [], cursors: [] })
  }
  return JSON.stringify({
    envelopes: GENESIS_MAINNET_TRANSACTIONS.map((tx) => ({
      raw: tx,
      ownerAccountIds: [],
      ownerPubkeys: [],
      senderSigs: [],
      recipientSigs: [],
      hasRailOrShare2Proof: true,
      isGatewayAcid: false,
      ingestionSources: ["genesis_logs_001_002"],
      updatedAtMs: tx.settledAtMs
    })),
    royalties: [],
    cursors: []
  })
}

export const decodeActorFromSql = (raw: Record<string, unknown>): MutableActorRecord => {
  const d = decodeRowFromSql<Record<string, unknown>>(explorerActorsTable, raw)
  const artifactsArr = parseJsonSafe<ReadonlyArray<string>>(d["authoredArtifactsJson"]) ?? []
  return {
    actorKey: String(d["actorKey"]),
    actorKind: d["actorKind"] as MutableActorRecord["actorKind"],
    displayName: String(d["displayName"]),
    slug: d["slug"] === null || d["slug"] === undefined ? null : String(d["slug"]),
    npub: d["npub"] === null || d["npub"] === undefined ? null : String(d["npub"]),
    pubkeyHex:
      d["pubkeyHex"] === null || d["pubkeyHex"] === undefined ? null : String(d["pubkeyHex"]),
    taprootAddress:
      d["taprootAddress"] === null || d["taprootAddress"] === undefined
        ? null
        : String(d["taprootAddress"]),
    sparkAddressPrefix:
      d["sparkAddressPrefix"] === null || d["sparkAddressPrefix"] === undefined
        ? null
        : String(d["sparkAddressPrefix"]),
    sparkAddressHash:
      d["sparkAddressHash"] === null || d["sparkAddressHash"] === undefined
        ? null
        : String(d["sparkAddressHash"]),
    accountId:
      d["accountId"] === null || d["accountId"] === undefined ? null : String(d["accountId"]),
    linkedGithubHandle:
      d["linkedGithubHandle"] === null || d["linkedGithubHandle"] === undefined
        ? null
        : String(d["linkedGithubHandle"]),
    treasuryBalanceSats:
      d["treasuryBalanceSats"] === null || d["treasuryBalanceSats"] === undefined
        ? null
        : Number(d["treasuryBalanceSats"]),
    latestKind38004EventId:
      d["latestKind38004EventId"] === null || d["latestKind38004EventId"] === undefined
        ? null
        : String(d["latestKind38004EventId"]),
    totalSentSats: Number(d["totalSentSats"]),
    totalReceivedSats: Number(d["totalReceivedSats"]),
    totalEarnedSats: Number(d["totalEarnedSats"]),
    totalSpentUsdMicros: Number(d["totalSpentUsdMicros"]),
    totalEarnedUsdMicros: Number(d["totalEarnedUsdMicros"]),
    txCount: Number(d["txCount"]),
    authoredArtifacts: new Set(artifactsArr),
    lastActiveMs: Number(d["lastActiveMs"])
  }
}

export const persistActorToSql = (
  db: DbApi,
  rec: MutableActorRecord,
  updatedAtMs: number
): Effect.Effect<void> =>
  Effect.asVoid(
    upsertDomainDoc(
      db,
      explorerActorsTable,
      {
        _id: `xact_${rec.actorKey}`,
        _creationTime: rec.lastActiveMs,
        actorKey: rec.actorKey,
        actorKind: rec.actorKind,
        displayName: rec.displayName,
        slug: rec.slug,
        npub: rec.npub,
        pubkeyHex: rec.pubkeyHex,
        taprootAddress: rec.taprootAddress,
        sparkAddressHash: rec.sparkAddressHash,
        sparkAddressPrefix: rec.sparkAddressPrefix,
        accountId: rec.accountId,
        linkedGithubHandle: rec.linkedGithubHandle,
        treasuryBalanceSats: rec.treasuryBalanceSats,
        latestKind38004EventId: rec.latestKind38004EventId,
        totalSentSats: Math.trunc(rec.totalSentSats),
        totalReceivedSats: Math.trunc(rec.totalReceivedSats),
        totalEarnedSats: Math.trunc(rec.totalEarnedSats),
        totalSpentUsdMicros: Math.trunc(rec.totalSpentUsdMicros),
        totalEarnedUsdMicros: Math.trunc(rec.totalEarnedUsdMicros),
        txCount: Math.trunc(rec.txCount),
        authoredArtifactsJson: JSON.stringify(Array.from(rec.authoredArtifacts)),
        lastActiveMs: Math.round(rec.lastActiveMs),
        updatedAtMs: Math.round(updatedAtMs)
      },
      { nowMs: updatedAtMs }
    ).pipe(Effect.ignore)
  )

export const makeDefaultActorRecord = (actorKey: string, atMs: number): MutableActorRecord => {
  const sov = resolveKnownSovereignAgent(actorKey)
  const npub = sov?.npub ?? (actorKey.startsWith("npub:npub1") ? actorKey.slice(5) : null)
  const pubkeyHex = sov?.pubkeyHex ?? extractPubkeyFromActorKey(actorKey)
  return {
    actorKey,
    actorKind: inferActorKind(actorKey),
    displayName: sov?.displayName ?? shortActorLabel(actorKey),
    slug: sov?.slug ?? null,
    npub,
    pubkeyHex,
    taprootAddress: sov?.taprootAddress ?? null,
    sparkAddressPrefix: sov?.sparkAddress ? sov.sparkAddress.slice(0, 16) : null,
    sparkAddressHash: sov?.sparkAddress ? sha256Hex(sov.sparkAddress.toLowerCase()) : null,
    accountId: actorKey.startsWith("acct_") ? actorKey : null,
    linkedGithubHandle: null,
    treasuryBalanceSats: null,
    latestKind38004EventId: null,
    totalSentSats: 0,
    totalReceivedSats: 0,
    totalEarnedSats: 0,
    totalSpentUsdMicros: 0,
    totalEarnedUsdMicros: 0,
    txCount: 0,
    authoredArtifacts: new Set(),
    lastActiveMs: atMs
  }
}

export const loadAllActorsFromSql = (
  db: DbApi
): Effect.Effect<{
  readonly actorsByKey: Map<string, MutableActorRecord>
  readonly extraSovereignKeys: Set<string>
  readonly resolveActorKey: (raw: string) => string | null
}> =>
  Effect.gen(function* () {
    const q = db.quoteIdent
    const rows = yield* db
      .query<Record<string, unknown>>(`SELECT * FROM ${q("explorer_actors")}`, [], {
        role: "write"
      })
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
    const actorsByKey = new Map<string, MutableActorRecord>()
    const aliasMap = new Map<string, string>()
    const extraSovereignKeys = new Set<string>()
    for (const prof of GENESIS_ACTOR_PROFILES) {
      for (const alias of prof.aliases) {
        aliasMap.set(alias.toLowerCase(), prof.actorKey)
      }
      if (prof.actorKind === "sovereign_agent") {
        extraSovereignKeys.add(prof.actorKey.toLowerCase())
      }
    }
    for (const r of rows) {
      const rec = decodeActorFromSql(r)
      actorsByKey.set(rec.actorKey, rec)
      aliasMap.set(rec.actorKey.toLowerCase(), rec.actorKey)
      if (rec.actorKind === "sovereign_agent") {
        extraSovereignKeys.add(rec.actorKey.toLowerCase())
      }
      if (rec.slug) aliasMap.set(rec.slug.toLowerCase(), rec.actorKey)
      if (rec.npub) aliasMap.set(rec.npub.toLowerCase(), rec.actorKey)
      if (rec.pubkeyHex) aliasMap.set(rec.pubkeyHex.toLowerCase(), rec.actorKey)
      if (rec.taprootAddress) aliasMap.set(rec.taprootAddress.toLowerCase(), rec.actorKey)
      if (rec.accountId) aliasMap.set(rec.accountId.toLowerCase(), rec.actorKey)
    }

    const resolveActorKey = (rawQuery: string): string | null => {
      const clean = rawQuery.trim()
      if (!clean) return null
      if (actorsByKey.has(clean)) return clean
      const alias = aliasMap.get(clean.toLowerCase())
      if (alias && actorsByKey.has(alias)) return alias
      const sov = resolveKnownSovereignAgent(clean)
      if (sov && actorsByKey.has(sov.actorKey)) return sov.actorKey
      if (clean.toLowerCase().startsWith("npub1")) {
        const k = `npub:${clean.toLowerCase()}`
        if (actorsByKey.has(k)) return k
      }
      if (/^[0-9a-f]{64}$/i.test(clean)) {
        try {
          const k = `npub:${pubkeyHexToNpub(clean.toLowerCase())}`
          if (actorsByKey.has(k)) return k
        } catch {
          return null
        }
      }
      return null
    }

    return { actorsByKey, extraSovereignKeys, resolveActorKey }
  })

export const reconstructPublicTxFromSqlRows = (
  txRaw: Record<string, unknown>,
  legRaws: ReadonlyArray<Record<string, unknown>>
): ExplorerTransactionV1 => {
  const t = decodeRowFromSql<Record<string, unknown>>(explorerTransactionsTable, txRaw)
  const conservation = parseJsonSafe<ExplorerConservation>(t["conservationJson"])
  const workMetrics = parseJsonSafe<Readonly<Record<string, ExplorerWorkMetricValue>>>(
    t["workMetricsJson"]
  )
  const proofs = parseJsonSafe<ReadonlyArray<ExplorerProofRef>>(t["proofsJson"]) ?? []
  const legs: ReadonlyArray<ExplorerTransactionLeg> = [...legRaws]
    .map((lr) => decodeRowFromSql<Record<string, unknown>>(explorerTransactionLegsTable, lr))
    .sort((a, b) => Number(a["legIdx"]) - Number(b["legIdx"]))
    .map((l) => ({
      legIdx: Number(l["legIdx"]),
      direction: l["direction"] as ExplorerTransactionLeg["direction"],
      legDisclosureLevel: l["legDisclosureLevel"] as ExplorerDisclosureLevel,
      actorKey: String(l["actorKey"]),
      counterpartyActorKey:
        l["counterpartyActorKey"] === null || l["counterpartyActorKey"] === undefined
          ? null
          : String(l["counterpartyActorKey"]),
      role: l["role"] as ExplorerTransactionLeg["role"],
      shareBps: Number(l["shareBps"]),
      amountBand:
        l["amountBand"] === null || l["amountBand"] === undefined ? null : String(l["amountBand"]),
      amountMsat:
        l["amountMsat"] === null || l["amountMsat"] === undefined ? null : Number(l["amountMsat"]),
      amountSats:
        l["amountSats"] === null || l["amountSats"] === undefined ? null : Number(l["amountSats"]),
      amountUsdMicros:
        l["amountUsdMicros"] === null || l["amountUsdMicros"] === undefined
          ? null
          : Number(l["amountUsdMicros"]),
      status: l["status"] as ExplorerTransactionLeg["status"],
      workKind: String(l["workKind"]),
      artifactKey:
        l["artifactKey"] === null || l["artifactKey"] === undefined
          ? null
          : String(l["artifactKey"]),
      memo: l["memo"] === null || l["memo"] === undefined ? null : String(l["memo"])
    }))

  return {
    schema: EXPLORER_TX_SCHEMA_V1,
    txId: String(t["txId"]),
    settlementAnchorKey: String(t["settlementAnchorKey"]),
    parentTxId:
      t["parentTxId"] === null || t["parentTxId"] === undefined ? null : String(t["parentTxId"]),
    family: t["family"] as ExplorerTransactionV1["family"],
    txKind: t["txKind"] as ExplorerTransactionV1["txKind"],
    status: t["status"] as ExplorerTransactionV1["status"],
    rail: t["rail"] as ExplorerTransactionV1["rail"],
    primaryUnit: t["primaryUnit"] as ExplorerTransactionV1["primaryUnit"],
    realBitcoinMoved: Boolean(t["realBitcoinMoved"]),
    verificationTier: t["verificationTier"] as ExplorerVerificationTier,
    disclosureLevel: t["disclosureLevel"] as ExplorerDisclosureLevel,
    isPublicRowVisible: Boolean(t["isPublicRowVisible"]),
    createdAtMs: Number(t["createdAtMs"]),
    settledAtMs: Number(t["settledAtMs"]),
    summary: String(t["summary"]),
    amountBand:
      t["amountBand"] === null || t["amountBand"] === undefined ? null : String(t["amountBand"]),
    conservationVerified: Boolean(t["conservationVerified"]),
    conservation,
    work: {
      workKind: String(t["workKind"]),
      primaryArtifactKey:
        t["primaryArtifactKey"] === null || t["primaryArtifactKey"] === undefined
          ? null
          : String(t["primaryArtifactKey"]),
      artifactLabel:
        t["artifactLabel"] === null || t["artifactLabel"] === undefined
          ? null
          : String(t["artifactLabel"]),
      ...(workMetrics ? { metrics: workMetrics } : {})
    },
    legs,
    proofs
  }
}

export const synthesizeRawFromPublicTx = (
  pubTx: ExplorerTransactionV1
): RawExplorerTransactionInput => ({
  settlementAnchorKey: pubTx.settlementAnchorKey,
  parentTxId: pubTx.parentTxId,
  txKind: pubTx.txKind,
  status: pubTx.status,
  rail: pubTx.rail,
  primaryUnit: pubTx.primaryUnit,
  realBitcoinMoved: pubTx.realBitcoinMoved,
  verificationTier: pubTx.verificationTier,
  disclosureLevel: pubTx.disclosureLevel,
  createdAtMs: pubTx.createdAtMs,
  settledAtMs: pubTx.settledAtMs,
  summary: pubTx.summary,
  conservation: pubTx.conservation ?? {
    grossInMsat: (pubTx.legs[0]?.amountSats ?? 0) * 1000,
    settledPayeesMsat: (pubTx.legs[0]?.amountSats ?? 0) * 1000,
    feeMsat: 0,
    buyerRefundMsat: 0,
    carriedForwardMsat: 0,
    grossInUsdMicros: pubTx.legs[0]?.amountUsdMicros ?? 0,
    settledPayeesUsdMicros: pubTx.legs[0]?.amountUsdMicros ?? 0,
    feeUsdMicros: 0,
    buyerRefundUsdMicros: 0,
    conserved: pubTx.conservationVerified
  },
  work: {
    workKind: pubTx.work?.workKind ?? "transfer",
    primaryArtifactKey: pubTx.work?.primaryArtifactKey ?? null,
    artifactLabel: pubTx.work?.artifactLabel ?? null,
    ...(pubTx.work?.metrics ? { metrics: pubTx.work.metrics } : {})
  },
  legs: pubTx.legs.map(
    (l): RawExplorerTransactionLegInput => ({
      direction: l.direction,
      actorKey: l.actorKey,
      counterpartyActorKey: l.counterpartyActorKey,
      legDisclosureLevel: l.legDisclosureLevel,
      role: l.role,
      shareBps: l.shareBps,
      amountMsat: l.amountMsat ?? (l.amountSats ?? 0) * 1000,
      amountSats: l.amountSats ?? Math.floor((l.amountMsat ?? 0) / 1000),
      amountUsdMicros: l.amountUsdMicros ?? 0,
      status: l.status,
      workKind: l.workKind,
      artifactKey: l.artifactKey,
      memo: l.memo
    })
  ),
  proofs: pubTx.proofs
})

export const loadEnvelopesFromSql = (opts: {
  readonly db: DbApi
  readonly extraSovereignKeys: ReadonlySet<string>
  readonly blindSaltSecret: string
  readonly sealSecret: string
}): Effect.Effect<{
  readonly byTxId: Map<string, StoredEnvelopeState>
  readonly byAnchor: Map<string, StoredEnvelopeState>
}> =>
  Effect.gen(function* () {
    const { db, extraSovereignKeys, blindSaltSecret, sealSecret } = opts
    const q = db.quoteIdent
    const [txRows, legRows, metaRows] = yield* Effect.all([
      db
        .query<Record<string, unknown>>(`SELECT * FROM ${q("explorer_transactions")}`, [], {
          role: "write"
        })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>)),
      db
        .query<Record<string, unknown>>(`SELECT * FROM ${q("explorer_transaction_legs")}`, [], {
          role: "write"
        })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>)),
      db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("explorer_transaction_sealed_meta")}`,
          [],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
    ])

    const legsByTxId = new Map<string, Array<Record<string, unknown>>>()
    for (const lr of legRows) {
      const tid = String(lr["tx_id"])
      const arr = legsByTxId.get(tid) ?? []
      arr.push(lr)
      legsByTxId.set(tid, arr)
    }

    const envBlobByTxId = new Map<string, SerializedEnvelopeBlob>()
    const ownerCiphersByTxId = new Map<string, Map<string, string>>()
    const ownerAcctsByTxId = new Map<string, Set<string>>()
    const ownerPksByTxId = new Map<string, Set<string>>()

    for (const mr of metaRows) {
      const d = decodeRowFromSql<Record<string, unknown>>(explorerSealedMetaTable, mr)
      const txId = String(d["txId"])
      const ownerActorKey = String(d["ownerActorKey"])
      const cipher = String(d["sealedPayloadCiphertext"])
      if (ownerActorKey === INTERNAL_ENVELOPE_OWNER) {
        const opened = openJsonText<SerializedEnvelopeBlob>(sealSecret, cipher)
        if (opened) {
          envBlobByTxId.set(txId, opened)
        }
        continue
      }
      let cmap = ownerCiphersByTxId.get(txId)
      if (!cmap) {
        cmap = new Map()
        ownerCiphersByTxId.set(txId, cmap)
      }
      if (typeof d["ownerAccountId"] === "string" && d["ownerAccountId"].length > 0) {
        cmap.set(`acct:${d["ownerAccountId"]}`, cipher)
        const s = ownerAcctsByTxId.get(txId) ?? new Set<string>()
        s.add(d["ownerAccountId"])
        ownerAcctsByTxId.set(txId, s)
      }
      if (typeof d["ownerPubkeyHex"] === "string" && d["ownerPubkeyHex"].length > 0) {
        const pk = d["ownerPubkeyHex"].toLowerCase()
        cmap.set(`pub:${pk}`, cipher)
        const s = ownerPksByTxId.get(txId) ?? new Set<string>()
        s.add(pk)
        ownerPksByTxId.set(txId, s)
      }
      if (ownerActorKey.length > 0) {
        cmap.set(`actor:${ownerActorKey}`, cipher)
      }
    }

    const byTxId = new Map<string, StoredEnvelopeState>()
    const byAnchor = new Map<string, StoredEnvelopeState>()

    for (const tr of txRows) {
      const pubTx = reconstructPublicTxFromSqlRows(tr, legsByTxId.get(String(tr["tx_id"])) ?? [])
      const blob = envBlobByTxId.get(pubTx.txId)
      const raw = blob ? blob.raw : synthesizeRawFromPublicTx(pubTx)
      const projected = blob
        ? projectForPublicExplorer(raw, {
            blindSaltSecret,
            extraSovereignActorKeys: extraSovereignKeys
          })
        : {
            publicTx: pubTx,
            sealedMeta: null,
            isPrivateRollupOnly: pubTx.disclosureLevel === "L3_aggregate_only"
          }
      const isVerified =
        pubTx.verificationTier === "tier_2_bilateral_or_gateway_verified" ||
        pubTx.verificationTier === "tier_3_rail_or_share2_verified"
      const decodedTxDoc = decodeRowFromSql<Record<string, unknown>>(explorerTransactionsTable, tr)
      const sourcesArr = Array.isArray(decodedTxDoc["ingestionSources"])
        ? (decodedTxDoc["ingestionSources"] as ReadonlyArray<string>)
        : []

      const state: StoredEnvelopeState = {
        raw,
        projected: { ...projected, publicTx: pubTx },
        ownerAccountIds: new Set([
          ...(blob?.ownerAccountIds ?? []),
          ...(ownerAcctsByTxId.get(pubTx.txId) ?? [])
        ]),
        ownerPubkeys: new Set([
          ...(blob?.ownerPubkeys ?? []),
          ...(ownerPksByTxId.get(pubTx.txId) ?? [])
        ]),
        senderSigs: new Set(blob?.senderSigs ?? []),
        recipientSigs: new Set(blob?.recipientSigs ?? []),
        hasRailOrShare2Proof: blob?.hasRailOrShare2Proof ?? isRailProofPresent(pubTx.proofs),
        isGatewayAcid: blob?.isGatewayAcid ?? false,
        countedInKpis: blob?.countedInKpis ?? isVerified,
        ingestionSources: new Set([...(blob?.ingestionSources ?? []), ...sourcesArr]),
        sealedCiphertextsByOwner: ownerCiphersByTxId.get(pubTx.txId) ?? new Map(),
        updatedAtMs: blob?.updatedAtMs ?? Number(decodedTxDoc["updatedAtMs"] ?? pubTx.settledAtMs)
      }
      byTxId.set(pubTx.txId, state)
      byAnchor.set(pubTx.settlementAnchorKey, state)
    }

    return { byTxId, byAnchor }
  })

export const applyRollupDeltaInSql = (
  db: DbApi,
  pubTx: ExplorerTransactionV1,
  rawConservation: RawExplorerTransactionInput["conservation"],
  sign: 1 | -1,
  nowMs: number
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const q = db.quoteIdent
    const sats = Math.floor(rawConservation.grossInMsat / 1000)
    const msat = rawConservation.grossInMsat
    const usd = rawConservation.grossInUsdMicros
    const isL3 = pubTx.disclosureLevel === "L3_aggregate_only"

    for (const gran of EXPLORER_ROLLUP_GRANULARITIES) {
      const bounds = computeExplorerWindowBounds(pubTx.settledAtMs, gran)
      const txKindCell = gran === "all_time" ? "all_in_family" : pubTx.txKind
      const bucketKey = `${gran}:${bounds.windowStartMs}:${pubTx.family}:${txKindCell}:${pubTx.rail}`
      const existingRows = yield* db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("explorer_aggregate_rollups")} WHERE ${q("bucket_key")} = ? LIMIT 1`,
          [bucketKey],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
      const prev = existingRows[0]
        ? decodeRowFromSql<Record<string, unknown>>(explorerAggregateRollupsTable, existingRows[0])
        : null

      const itemizedTxCount = Math.max(
        0,
        Number(prev?.["itemizedTxCount"] ?? 0) + (isL3 ? 0 : sign)
      )
      const itemizedSats = Math.max(
        0,
        Number(prev?.["itemizedSats"] ?? 0) + (isL3 ? 0 : sign * sats)
      )
      const itemizedMsat = Math.max(
        0,
        Number(prev?.["itemizedMsat"] ?? 0) + (isL3 ? 0 : sign * msat)
      )
      const itemizedUsdMicros = Math.max(
        0,
        Number(prev?.["itemizedUsdMicros"] ?? 0) + (isL3 ? 0 : sign * usd)
      )
      const privateRollupTxCount = Math.max(
        0,
        Number(prev?.["privateRollupTxCount"] ?? 0) + (isL3 ? sign : 0)
      )
      const privateRollupSats = Math.max(
        0,
        Number(prev?.["privateRollupSats"] ?? 0) + (isL3 ? sign * sats : 0)
      )
      const privateRollupMsat = Math.max(
        0,
        Number(prev?.["privateRollupMsat"] ?? 0) + (isL3 ? sign * msat : 0)
      )
      const privateRollupUsdMicros = Math.max(
        0,
        Number(prev?.["privateRollupUsdMicros"] ?? 0) + (isL3 ? sign * usd : 0)
      )

      yield* upsertDomainDoc(
        db,
        explorerAggregateRollupsTable,
        {
          _id: `xrol_${bucketKey}`,
          _creationTime: Number(prev?.["_creationTime"] ?? nowMs),
          bucketKey,
          granularity: gran,
          windowStartMs: bounds.windowStartMs,
          windowEndMs: bounds.windowEndMs,
          family: pubTx.family,
          txKind: txKindCell,
          rail: pubTx.rail,
          itemizedTxCount,
          itemizedSats,
          itemizedMsat,
          itemizedUsdMicros,
          privateRollupTxCount,
          privateRollupSats,
          privateRollupMsat,
          privateRollupUsdMicros,
          isPublished: Boolean(prev?.["isPublished"] ?? false),
          coalescedIntoBucketKey:
            prev?.["coalescedIntoBucketKey"] === undefined ||
            prev?.["coalescedIntoBucketKey"] === null
              ? null
              : String(prev["coalescedIntoBucketKey"]),
          updatedAtMs: Math.round(nowMs)
        },
        { nowMs }
      ).pipe(Effect.ignore)
    }
  })

export const applyActorKpiDeltaInSql = (
  db: DbApi,
  pubTx: ExplorerTransactionV1,
  actorsByKey: Map<string, MutableActorRecord>,
  nowMs: number
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (pubTx.disclosureLevel === "L3_aggregate_only") return
    const seenInTx = new Set<string>()
    const touched = new Set<string>()
    for (const leg of pubTx.legs) {
      if (leg.actorKey === "redacted" || leg.actorKey.startsWith("anon_")) continue
      let rec = actorsByKey.get(leg.actorKey)
      if (!rec) {
        rec = makeDefaultActorRecord(leg.actorKey, pubTx.settledAtMs)
        actorsByKey.set(leg.actorKey, rec)
      }
      const legSats = leg.amountSats ?? Math.floor((leg.amountMsat ?? 0) / 1000)
      const legUsd = leg.amountUsdMicros ?? 0
      if (leg.direction === "debit") {
        rec.totalSentSats += legSats
        rec.totalSpentUsdMicros += legUsd
      } else if (leg.direction === "credit" && leg.status === "settled") {
        rec.totalReceivedSats += legSats
        if (EARN_ROLES.has(leg.role)) {
          rec.totalEarnedSats += legSats
          rec.totalEarnedUsdMicros += legUsd
        }
        if (leg.artifactKey) {
          rec.authoredArtifacts.add(leg.artifactKey)
        }
      }
      if (!seenInTx.has(leg.actorKey)) {
        seenInTx.add(leg.actorKey)
        rec.txCount += 1
      }
      rec.lastActiveMs = Math.max(rec.lastActiveMs, pubTx.settledAtMs)
      touched.add(leg.actorKey)
    }
    for (const key of touched) {
      const rec = actorsByKey.get(key)
      if (rec) {
        yield* persistActorToSql(db, rec, nowMs)
      }
    }
  })

export const persistEnvelopeStateToSql = (opts: {
  readonly db: DbApi
  readonly state: StoredEnvelopeState
  readonly sealedMeta: ExplorerSealedMetaRecord | null
  readonly sealSecret: string
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { db, state, sealedMeta, sealSecret } = opts
    const q = db.quoteIdent
    const pubTx = state.projected.publicTx
    const debitLeg = pubTx.legs.find((l) => l.direction === "debit")
    const creditLeg = pubTx.legs.find((l) => l.direction === "credit")

    yield* upsertDomainDoc(
      db,
      explorerTransactionsTable,
      {
        _id: `xtx_${pubTx.txId}`,
        _creationTime: pubTx.createdAtMs,
        txId: pubTx.txId,
        settlementAnchorKey: pubTx.settlementAnchorKey,
        parentTxId: pubTx.parentTxId,
        family: pubTx.family,
        txKind: pubTx.txKind,
        status: pubTx.status,
        rail: pubTx.rail,
        primaryUnit: pubTx.primaryUnit,
        realBitcoinMoved: pubTx.realBitcoinMoved,
        verificationTier: pubTx.verificationTier,
        disclosureLevel: pubTx.disclosureLevel,
        isPublicRowVisible: pubTx.isPublicRowVisible,
        primaryPayerActorKey: debitLeg?.actorKey ?? "redacted",
        primaryPayeeActorKey: creditLeg?.actorKey ?? "redacted",
        legCount: pubTx.legs.length,
        primaryArtifactKey: pubTx.work?.primaryArtifactKey ?? null,
        artifactLabel: pubTx.work?.artifactLabel ?? null,
        workKind: pubTx.work?.workKind ?? "transfer",
        summary: pubTx.summary,
        amountBand: pubTx.amountBand,
        grossSats: pubTx.conservation ? Math.floor(pubTx.conservation.grossInMsat / 1000) : null,
        grossMsat: pubTx.conservation ? pubTx.conservation.grossInMsat : null,
        feeSats: pubTx.conservation ? Math.floor(pubTx.conservation.feeMsat / 1000) : null,
        grossUsdMicros: pubTx.conservation ? pubTx.conservation.grossInUsdMicros : null,
        conservationVerified: pubTx.conservationVerified,
        conservationJson: pubTx.conservation ? JSON.stringify(pubTx.conservation) : null,
        workMetricsJson: pubTx.work?.metrics ? JSON.stringify(pubTx.work.metrics) : null,
        proofsJson: JSON.stringify(pubTx.proofs),
        ingestionSources: Array.from(state.ingestionSources),
        createdAtMs: Math.round(pubTx.createdAtMs),
        settledAtMs: Math.round(pubTx.settledAtMs),
        updatedAtMs: Math.round(state.updatedAtMs)
      },
      { nowMs: state.updatedAtMs }
    )

    yield* db.exec(
      `DELETE FROM ${q("explorer_transaction_legs")} WHERE ${q("tx_id")} = ?`,
      [pubTx.txId],
      { role: "write" }
    )

    for (const leg of pubTx.legs) {
      const legId = `${pubTx.txId}:${leg.legIdx}`
      yield* upsertDomainDoc(
        db,
        explorerTransactionLegsTable,
        {
          _id: `xleg_${legId}`,
          _creationTime: pubTx.settledAtMs,
          legId,
          txId: pubTx.txId,
          legIdx: leg.legIdx,
          family: pubTx.family,
          txKind: pubTx.txKind,
          rail: pubTx.rail,
          realBitcoinMoved: pubTx.realBitcoinMoved,
          legDisclosureLevel: leg.legDisclosureLevel,
          isPublicRowVisible: pubTx.isPublicRowVisible,
          direction: leg.direction,
          actorKey: leg.actorKey,
          counterpartyActorKey: leg.counterpartyActorKey,
          pairKey: computeExplorerPairKey(leg.actorKey, leg.counterpartyActorKey),
          role: leg.role,
          shareBps: leg.shareBps,
          amountBand: leg.amountBand,
          amountSats: leg.amountSats,
          amountMsat: leg.amountMsat,
          amountUsdMicros: leg.amountUsdMicros,
          status: leg.status,
          workKind: leg.workKind,
          artifactKey: leg.artifactKey,
          memo: leg.memo,
          settledAtMs: Math.round(pubTx.settledAtMs)
        },
        { nowMs: state.updatedAtMs }
      )
    }

    const envBlob: SerializedEnvelopeBlob = {
      raw: state.raw,
      ownerAccountIds: Array.from(state.ownerAccountIds),
      ownerPubkeys: Array.from(state.ownerPubkeys),
      senderSigs: Array.from(state.senderSigs),
      recipientSigs: Array.from(state.recipientSigs),
      hasRailOrShare2Proof: state.hasRailOrShare2Proof,
      isGatewayAcid: state.isGatewayAcid,
      countedInKpis: state.countedInKpis,
      ingestionSources: Array.from(state.ingestionSources),
      updatedAtMs: state.updatedAtMs
    }

    const internalMetaId = `${pubTx.txId}:${INTERNAL_ENVELOPE_OWNER}`
    yield* upsertDomainDoc(
      db,
      explorerSealedMetaTable,
      {
        _id: `xsmd_${internalMetaId}`,
        _creationTime: pubTx.createdAtMs,
        metaId: internalMetaId,
        txId: pubTx.txId,
        settlementAnchorKey: pubTx.settlementAnchorKey,
        ownerActorKey: INTERNAL_ENVELOPE_OWNER,
        ownerAccountId: null,
        ownerPubkeyHex: null,
        blindSaltHex: sealedMeta?.blindSaltHex ?? "internal",
        sealedPayloadCiphertext: sealJsonText(sealSecret, envBlob),
        createdAtMs: Math.round(pubTx.createdAtMs),
        updatedAtMs: Math.round(state.updatedAtMs)
      },
      { nowMs: state.updatedAtMs }
    )

    if (sealedMeta !== null) {
      const cipher = encryptSealedPayload(sealSecret, sealedMeta)
      const primaryOwnerActor = sealedMeta.rawActorKeys[0] ?? "owner"
      for (const acct of state.ownerAccountIds) {
        const metaId = `${pubTx.txId}:acct:${acct}`
        yield* upsertDomainDoc(
          db,
          explorerSealedMetaTable,
          {
            _id: `xsmd_${metaId}`,
            _creationTime: pubTx.createdAtMs,
            metaId,
            txId: pubTx.txId,
            settlementAnchorKey: pubTx.settlementAnchorKey,
            ownerActorKey: primaryOwnerActor,
            ownerAccountId: acct,
            ownerPubkeyHex: null,
            blindSaltHex: sealedMeta.blindSaltHex,
            sealedPayloadCiphertext: cipher,
            createdAtMs: Math.round(pubTx.createdAtMs),
            updatedAtMs: Math.round(state.updatedAtMs)
          },
          { nowMs: state.updatedAtMs }
        )
      }
      for (const pk of state.ownerPubkeys) {
        const metaId = `${pubTx.txId}:pub:${pk}`
        yield* upsertDomainDoc(
          db,
          explorerSealedMetaTable,
          {
            _id: `xsmd_${metaId}`,
            _creationTime: pubTx.createdAtMs,
            metaId,
            txId: pubTx.txId,
            settlementAnchorKey: pubTx.settlementAnchorKey,
            ownerActorKey: primaryOwnerActor,
            ownerAccountId: null,
            ownerPubkeyHex: pk,
            blindSaltHex: sealedMeta.blindSaltHex,
            sealedPayloadCiphertext: cipher,
            createdAtMs: Math.round(pubTx.createdAtMs),
            updatedAtMs: Math.round(state.updatedAtMs)
          },
          { nowMs: state.updatedAtMs }
        )
      }
      for (const rawActorKey of sealedMeta.rawActorKeys) {
        const metaId = `${pubTx.txId}:actor:${rawActorKey}`
        yield* upsertDomainDoc(
          db,
          explorerSealedMetaTable,
          {
            _id: `xsmd_${metaId}`,
            _creationTime: pubTx.createdAtMs,
            metaId,
            txId: pubTx.txId,
            settlementAnchorKey: pubTx.settlementAnchorKey,
            ownerActorKey: rawActorKey,
            ownerAccountId: null,
            ownerPubkeyHex: null,
            blindSaltHex: sealedMeta.blindSaltHex,
            sealedPayloadCiphertext: cipher,
            createdAtMs: Math.round(pubTx.createdAtMs),
            updatedAtMs: Math.round(state.updatedAtMs)
          },
          { nowMs: state.updatedAtMs }
        )
      }
    }
  }).pipe(Effect.orDie)

export const serializeDurableSnapshotFromSql = (
  db: DbApi,
  sealSecret: string
): Effect.Effect<string> =>
  Effect.gen(function* () {
    const q = db.quoteIdent
    const [metaRows, royaltyRows, cursorRows] = yield* Effect.all([
      db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("explorer_transaction_sealed_meta")} WHERE ${q("owner_actor_key")} = ?`,
          [INTERNAL_ENVELOPE_OWNER],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>)),
      db
        .query<Record<string, unknown>>(`SELECT * FROM ${q("explorer_royalty_ledger")}`, [], {
          role: "write"
        })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>)),
      db
        .query<Record<string, unknown>>(`SELECT * FROM ${q("explorer_ingestion_cursors")}`, [], {
          role: "write"
        })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
    ])

    const envelopes: Array<SerializedEnvelopeBlob> = []
    for (const mr of metaRows) {
      const d = decodeRowFromSql<Record<string, unknown>>(explorerSealedMetaTable, mr)
      const opened = openJsonText<SerializedEnvelopeBlob>(
        sealSecret,
        String(d["sealedPayloadCiphertext"])
      )
      if (opened) envelopes.push(opened)
    }

    const royalties = royaltyRows.map((rr) => {
      const d = decodeRowFromSql<Record<string, unknown>>(explorerRoyaltyLedgerTable, rr)
      return {
        authorPubkey: String(d["authorPubkey"]),
        actorKey: String(d["actorKey"]),
        heldMsat: Number(d["heldMsat"]),
        pendingSweepMsat: Number(d["pendingSweepMsat"]),
        lifetimeAccruedMsat: Number(d["lifetimeAccruedMsat"]),
        lifetimeSweptSats: Number(d["lifetimeSweptSats"]),
        sweptReplayKeys: parseJsonSafe<ReadonlyArray<string>>(d["sweptReplayKeysJson"]) ?? [],
        lastReceiptId:
          d["lastReceiptId"] === null || d["lastReceiptId"] === undefined
            ? null
            : String(d["lastReceiptId"]),
        lastSweepTxId:
          d["lastSweepTxId"] === null || d["lastSweepTxId"] === undefined
            ? null
            : String(d["lastSweepTxId"]),
        updatedAtMs: Number(d["updatedAtMs"])
      }
    })

    const cursors = cursorRows.map((cr) => {
      const d = decodeRowFromSql<Record<string, unknown>>(explorerIngestionCursorsTable, cr)
      return {
        sourceId: String(d["sourceId"]),
        lastEventCreatedAtSec: Number(d["lastEventCreatedAtSec"]),
        lastEventId:
          d["lastEventId"] === null || d["lastEventId"] === undefined
            ? null
            : String(d["lastEventId"]),
        ch103SetDigest:
          d["ch103SetDigest"] === null || d["ch103SetDigest"] === undefined
            ? null
            : String(d["ch103SetDigest"]),
        processedCount: Number(d["processedCount"]),
        updatedAtMs: Number(d["updatedAtMs"])
      }
    })

    return JSON.stringify({ envelopes, royalties, cursors })
  })

export const evaluateRollupsFromSql = (opts: {
  readonly db: DbApi
  readonly nowMs: number
  readonly emitOnNewClose: boolean
  readonly emittedClosedRollups: Set<string>
  readonly emitEvent: (ev: ExplorerSseEvent) => void
}): Effect.Effect<ReadonlyArray<ExplorerRollupBucket>> =>
  Effect.gen(function* () {
    const { db, nowMs, emitOnNewClose, emittedClosedRollups, emitEvent } = opts
    const q = db.quoteIdent
    const rows = yield* db
      .query<Record<string, unknown>>(`SELECT * FROM ${q("explorer_aggregate_rollups")}`, [], {
        role: "write"
      })
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))

    interface RollupCell {
      bucketKey: string
      granularity: ExplorerRollupBucket["granularity"]
      windowStartMs: number
      windowEndMs: number
      family: ExplorerRollupBucket["family"]
      txKind: string
      rail: ExplorerRollupBucket["rail"]
      itemizedTxCount: number
      itemizedSats: number
      itemizedMsat: number
      itemizedUsdMicros: number
      privateRollupTxCount: number
      privateRollupSats: number
      privateRollupMsat: number
      privateRollupUsdMicros: number
      isPublished: boolean
      coalescedIntoBucketKey: string | null
    }

    const cellsByKey = new Map<string, RollupCell>()
    for (const r of rows) {
      const d = decodeRowFromSql<Record<string, unknown>>(explorerAggregateRollupsTable, r)
      cellsByKey.set(String(d["bucketKey"]), {
        bucketKey: String(d["bucketKey"]),
        granularity: d["granularity"] as RollupCell["granularity"],
        windowStartMs: Number(d["windowStartMs"]),
        windowEndMs: Number(d["windowEndMs"]),
        family: d["family"] as RollupCell["family"],
        txKind: String(d["txKind"]),
        rail: d["rail"] as RollupCell["rail"],
        itemizedTxCount: Number(d["itemizedTxCount"]),
        itemizedSats: Number(d["itemizedSats"]),
        itemizedMsat: Number(d["itemizedMsat"]),
        itemizedUsdMicros: Number(d["itemizedUsdMicros"]),
        privateRollupTxCount: Number(d["privateRollupTxCount"]),
        privateRollupSats: Number(d["privateRollupSats"]),
        privateRollupMsat: Number(d["privateRollupMsat"]),
        privateRollupUsdMicros: Number(d["privateRollupUsdMicros"]),
        isPublished: Boolean(d["isPublished"]),
        coalescedIntoBucketKey:
          d["coalescedIntoBucketKey"] === null || d["coalescedIntoBucketKey"] === undefined
            ? null
            : String(d["coalescedIntoBucketKey"])
      })
    }

    const dirtyCells = new Set<string>()
    for (const cell of cellsByKey.values()) {
      if (
        (cell.granularity === "15m" || cell.granularity === "1h") &&
        cell.coalescedIntoBucketKey === null &&
        cell.privateRollupTxCount > 0 &&
        cell.privateRollupTxCount < EXPLORER_MIN_K_ANONYMITY &&
        nowMs >= cell.windowEndMs
      ) {
        const bounds24 = computeExplorerWindowBounds(cell.windowStartMs, "24h")
        const targetKey = `24h:${bounds24.windowStartMs}:${cell.family}:all_in_family:${cell.rail}`
        let target = cellsByKey.get(targetKey)
        if (!target) {
          target = {
            bucketKey: targetKey,
            granularity: "24h",
            windowStartMs: bounds24.windowStartMs,
            windowEndMs: bounds24.windowEndMs,
            family: cell.family,
            txKind: "all_in_family",
            rail: cell.rail,
            itemizedTxCount: 0,
            itemizedSats: 0,
            itemizedMsat: 0,
            itemizedUsdMicros: 0,
            privateRollupTxCount: 0,
            privateRollupSats: 0,
            privateRollupMsat: 0,
            privateRollupUsdMicros: 0,
            isPublished: false,
            coalescedIntoBucketKey: null
          }
          cellsByKey.set(targetKey, target)
        }
        target.privateRollupTxCount += cell.privateRollupTxCount
        target.privateRollupSats += cell.privateRollupSats
        target.privateRollupMsat += cell.privateRollupMsat
        target.privateRollupUsdMicros += cell.privateRollupUsdMicros
        cell.coalescedIntoBucketKey = targetKey
        dirtyCells.add(cell.bucketKey)
        dirtyCells.add(targetKey)
      }
    }

    const out: Array<ExplorerRollupBucket> = []
    const newlyClosed: Array<ExplorerRollupBucket> = []

    for (const cell of cellsByKey.values()) {
      const isPub =
        cell.granularity === "all_time"
          ? false
          : canPublishExplorerL3Rollup(cell.privateRollupTxCount, cell.windowEndMs, nowMs)
      if (isPub && !cell.isPublished) {
        cell.isPublished = true
        dirtyCells.add(cell.bucketKey)
      }
      const bucket: ExplorerRollupBucket = {
        bucketKey: cell.bucketKey,
        granularity: cell.granularity,
        windowStartMs: cell.windowStartMs,
        windowEndMs: cell.windowEndMs,
        family: cell.family,
        txKind: cell.txKind,
        rail: cell.rail,
        itemizedTxCount: cell.itemizedTxCount,
        itemizedSats: cell.itemizedSats,
        itemizedMsat: cell.itemizedMsat,
        itemizedUsdMicros: cell.itemizedUsdMicros,
        privateRollupTxCount: isPub ? cell.privateRollupTxCount : 0,
        privateRollupSats: isPub ? cell.privateRollupSats : 0,
        privateRollupMsat: isPub ? cell.privateRollupMsat : 0,
        privateRollupUsdMicros: isPub ? cell.privateRollupUsdMicros : 0,
        isPrivateRollupPublished: isPub
      }
      if (bucket.itemizedTxCount > 0 || bucket.privateRollupTxCount > 0) {
        out.push(bucket)
      }
      if (isPub && emitOnNewClose && !emittedClosedRollups.has(cell.bucketKey)) {
        emittedClosedRollups.add(cell.bucketKey)
        newlyClosed.push(bucket)
      }
    }

    for (const key of dirtyCells) {
      const c = cellsByKey.get(key)
      if (!c) continue
      yield* upsertDomainDoc(
        db,
        explorerAggregateRollupsTable,
        {
          _id: `xrol_${c.bucketKey}`,
          _creationTime: nowMs,
          bucketKey: c.bucketKey,
          granularity: c.granularity,
          windowStartMs: c.windowStartMs,
          windowEndMs: c.windowEndMs,
          family: c.family,
          txKind: c.txKind,
          rail: c.rail,
          itemizedTxCount: c.itemizedTxCount,
          itemizedSats: c.itemizedSats,
          itemizedMsat: c.itemizedMsat,
          itemizedUsdMicros: c.itemizedUsdMicros,
          privateRollupTxCount: c.privateRollupTxCount,
          privateRollupSats: c.privateRollupSats,
          privateRollupMsat: c.privateRollupMsat,
          privateRollupUsdMicros: c.privateRollupUsdMicros,
          isPublished: c.isPublished,
          coalescedIntoBucketKey: c.coalescedIntoBucketKey,
          updatedAtMs: Math.round(nowMs)
        },
        { nowMs }
      ).pipe(Effect.ignore)
    }

    for (const closed of newlyClosed) {
      emitEvent({
        type: "explorer.rollup.closed",
        bucket: closed,
        emittedAtMs: nowMs
      })
    }

    return out.sort((a, b) => b.windowStartMs - a.windowStartMs)
  })
