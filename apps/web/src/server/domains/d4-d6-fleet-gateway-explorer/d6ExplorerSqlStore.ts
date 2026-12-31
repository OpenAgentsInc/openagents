/**
 * Domain D6 Explorer Settlement Ledger SQL Store (`#15133`).
 *
 * Collapses `explorerLedgerConvex.ts` + `explorerLedgerMemory.ts` onto a single
 * Effuse `Db` implementation backed by the 7 D6 SQL tables (`explorer_actors`,
 * `explorer_transactions`, `explorer_transaction_legs`, `explorer_transaction_sealed_meta`,
 * `explorer_aggregate_rollups`, `explorer_ingestion_cursors`, `explorer_royalty_ledger`)
 * across both `sqlite://:memory:` and PostgreSQL 17 (`PgWireClient`).
 */
import type { DbApi } from "@openagentsinc/server-core/server"
import {
  isSovereignOrProtocolPoolActorKey,
  mergeExplorerVerificationTiers,
  projectForPublicExplorer,
  scrubExplorerText,
  type ExplorerDisclosureLevel,
  type ExplorerProofRef,
  type ExplorerRollupBucket,
  type ExplorerTransactionV1,
  type ExplorerVerificationTier,
  type RawExplorerTransactionInput,
  type RawExplorerTransactionLegInput
} from "@openagentsinc/shared/explorer.ts"
import { pubkeyHexToNpub, verifyNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import { Clock, Effect, Semaphore } from "effect"
import {
  decodeRowFromSql,
  explorerIngestionCursorsTable,
  explorerRoyaltyLedgerTable
} from "../../db/index.ts"
import {
  computeExplorerStatsSnapshot,
  queryExplorerActorDetail,
  queryExplorerArtifactSummary,
  queryExplorerGraph,
  queryExplorerOwnerTransactions,
  queryExplorerTransactionsPage,
  toExplorerActorSummary
} from "../../explorer/explorerLedgerQueries.ts"
import {
  ExplorerLedgerError,
  extractPubkeyFromActorKey,
  isRailProofPresent,
  mapDomainErr,
  type ExplorerIngestionCursor,
  type ExplorerLedgerServiceApi,
  type ExplorerLedgerServiceOptions,
  type ExplorerRoyaltyLedgerEntry,
  type ExplorerSseEvent,
  type RecordExplorerTxOptions,
  type RecordExplorerTxResult,
  type StoredEnvelopeState
} from "../../explorer/explorerLedgerTypes.ts"
import {
  GENESIS_ACTOR_PROFILES,
  GENESIS_CONSERVED_POOL_SATS,
  GENESIS_MAINNET_TRANSACTIONS
} from "../../explorer/genesisBackfillData.ts"
import {
  applyActorKpiDeltaInSql,
  applyRollupDeltaInSql,
  buildInitialGenesisSnapshot,
  evaluateRollupsFromSql,
  loadAllActorsFromSql,
  loadEnvelopesFromSql,
  makeDefaultActorRecord,
  parseJsonSafe,
  persistActorToSql,
  persistEnvelopeStateToSql,
  serializeDurableSnapshotFromSql,
  synthesizeRawFromPublicTx,
  type DurableSnapshotPayload
} from "./d6ExplorerSqlHelpers.ts"
import {
  createIsolatedMemoryDbBundleEffect,
  D6_MIGRATIONS,
  ensureDomainMigrations,
  upsertDomainDoc
} from "./dbBootstrap.ts"

export const makeExplorerLedgerEffuseDb = (deps: {
  readonly db?: DbApi | undefined
  readonly options?: ExplorerLedgerServiceOptions | undefined
  readonly mode?: "memory" | "convex" | undefined
}): ExplorerLedgerServiceApi => {
  const options = deps.options ?? {}
  const blindSaltSecret = options.blindSaltSecret ?? "openagents-explorer-blind-salt-v1"
  const sealSecret = options.sealEncryptionSecret ?? "openagents-explorer-seal-key-v1"
  const shouldSeedGenesis = options.seedGenesis !== false

  const listeners = new Set<(ev: ExplorerSseEvent) => void>()
  const pendingHydratedPayloads: Array<DurableSnapshotPayload> = []
  const pendingPublicTxHydrations: Array<{
    readonly tx: ExplorerTransactionV1
    readonly meta?:
      | {
          readonly updatedAtMs?: number | undefined
          readonly ingestionSources?: ReadonlyArray<string> | undefined
        }
      | undefined
  }> = []
  const emittedClosedRollups = new Set<string>()
  let latestSnapshotJson = buildInitialGenesisSnapshot(shouldSeedGenesis)

  let activeDb: DbApi | null = deps.db ?? null
  let genesisInitialized = false
  const bootstrapSem = Semaphore.makeUnsafe(1)

  const emitEvent = (ev: ExplorerSseEvent): void => {
    for (const fn of listeners) {
      fn(ev)
    }
  }

  const getDb = Effect.gen(function* () {
    if (activeDb === null) {
      const mem = yield* createIsolatedMemoryDbBundleEffect(D6_MIGRATIONS).pipe(Effect.orDie)
      activeDb = mem.db
    } else {
      yield* ensureDomainMigrations(activeDb, D6_MIGRATIONS).pipe(Effect.orDie)
    }
    return activeDb
  })

  const refreshDurableSnapshotString = (db: DbApi): Effect.Effect<void> =>
    serializeDurableSnapshotFromSql(db, sealSecret).pipe(
      Effect.tap((json) =>
        Effect.sync(() => {
          latestSnapshotJson = json
        })
      ),
      Effect.asVoid
    )

  const loadEnvelopes = (db: DbApi, extraSovereignKeys: ReadonlySet<string>) =>
    loadEnvelopesFromSql({
      db,
      extraSovereignKeys,
      blindSaltSecret,
      sealSecret
    })

  const evaluateRollups = (db: DbApi, nowMs: number, emitOnNewClose: boolean) =>
    evaluateRollupsFromSql({
      db,
      nowMs,
      emitOnNewClose,
      emittedClosedRollups,
      emitEvent
    })

  const recordTransactionOnDb = (
    db: DbApi,
    rawInput: RawExplorerTransactionInput,
    opts: RecordExplorerTxOptions = {}
  ): Effect.Effect<RecordExplorerTxResult, ExplorerLedgerError> =>
    Effect.gen(function* () {
      const nowMs = opts.nowMs ?? rawInput.settledAtMs ?? rawInput.createdAtMs
      const pendingEvents: Array<ExplorerSseEvent> = []

      const res = yield* db
        .transaction(
          Effect.gen(function* () {
            const { actorsByKey, extraSovereignKeys } = yield* loadAllActorsFromSql(db)
            const { byAnchor } = yield* loadEnvelopes(db, extraSovereignKeys)
            const existing = byAnchor.get(rawInput.settlementAnchorKey)

            if (existing) {
              if (
                existing.raw.conservation.grossInMsat !== rawInput.conservation.grossInMsat ||
                existing.raw.conservation.grossInUsdMicros !==
                  rawInput.conservation.grossInUsdMicros
              ) {
                return yield* Effect.fail(
                  new ExplorerLedgerError({
                    status: 409,
                    code: "anchor_amount_conflict",
                    message: `Conflicting settlement amounts for anchor ${rawInput.settlementAnchorKey}.`
                  })
                )
              }
            }

            const senderSigs = new Set<string>(existing?.senderSigs ?? [])
            const recipientSigs = new Set<string>(existing?.recipientSigs ?? [])
            if (opts.hasSenderSig) {
              senderSigs.add((opts.senderPubkeyHex ?? "sender").toLowerCase())
            }
            if (opts.hasRecipientSig) {
              recipientSigs.add((opts.recipientPubkeyHex ?? "recipient").toLowerCase())
            }

            const mergedProofsMap = new Map<string, ExplorerProofRef>()
            for (const p of existing?.raw.proofs ?? []) {
              mergedProofsMap.set(`${p.kind}:${p.ref}`, p)
            }
            for (const p of rawInput.proofs) {
              mergedProofsMap.set(`${p.kind}:${p.ref}`, p)
            }
            const mergedProofs = Array.from(mergedProofsMap.values())

            const hasRailOrShare2 =
              Boolean(existing?.hasRailOrShare2Proof) ||
              Boolean(opts.hasRailOrShare2Proof) ||
              isRailProofPresent(mergedProofs)
            const isGatewayAcid = Boolean(existing?.isGatewayAcid) || Boolean(opts.isGatewayAcid)

            const mergedTier = mergeExplorerVerificationTiers({
              existingTier: existing?.raw.verificationTier,
              incomingTier: rawInput.verificationTier,
              hasSenderSig: senderSigs.size > 0,
              hasRecipientSig: recipientSigs.size > 0,
              hasRailOrShare2Proof: hasRailOrShare2,
              isGatewayAcid
            })

            if (mergedTier === "tier_0_quarantined") {
              return yield* Effect.fail(
                new ExplorerLedgerError({
                  status: 422,
                  code: "tier_0_quarantined",
                  message: "Quarantined tier_0 claim rejected at Explorer ingress."
                })
              )
            }

            const mergedRaw: RawExplorerTransactionInput = {
              ...(existing ? existing.raw : rawInput),
              status:
                existing?.raw.status === "refunded" || rawInput.status === "refunded"
                  ? "refunded"
                  : rawInput.status,
              realBitcoinMoved:
                Boolean(existing?.raw.realBitcoinMoved) || Boolean(rawInput.realBitcoinMoved),
              verificationTier: mergedTier,
              settledAtMs: Math.max(existing?.raw.settledAtMs ?? 0, rawInput.settledAtMs),
              proofs: mergedProofs
            }

            const projected = yield* Effect.try({
              try: () =>
                projectForPublicExplorer(mergedRaw, {
                  blindSaltSecret,
                  extraSovereignActorKeys: extraSovereignKeys
                }),
              catch: (err) => mapDomainErr(err)
            })

            const isVerifiedTier =
              mergedTier === "tier_2_bilateral_or_gateway_verified" ||
              mergedTier === "tier_3_rail_or_share2_verified"
            const pubTx = projected.publicTx
            const wasCounted = existing?.countedInKpis ?? false
            const promoted = Boolean(existing && !wasCounted && isVerifiedTier)

            const ownerAccountIds = new Set<string>(existing?.ownerAccountIds ?? [])
            const ownerPubkeys = new Set<string>(existing?.ownerPubkeys ?? [])
            if (opts.ownerAccountId && opts.ownerAccountId.trim().length > 0) {
              ownerAccountIds.add(opts.ownerAccountId.trim())
            }
            if (opts.ownerPubkeyHex && opts.ownerPubkeyHex.trim().length > 0) {
              ownerPubkeys.add(opts.ownerPubkeyHex.trim().toLowerCase())
            }
            for (const leg of mergedRaw.legs) {
              const pk = extractPubkeyFromActorKey(leg.actorKey)
              if (pk) ownerPubkeys.add(pk.toLowerCase())
            }

            const sources = new Set<string>(existing?.ingestionSources ?? [])
            if (opts.ingestionSource) sources.add(opts.ingestionSource)

            const state: StoredEnvelopeState = {
              raw: mergedRaw,
              projected: { ...projected, publicTx: pubTx },
              ownerAccountIds,
              ownerPubkeys,
              senderSigs,
              recipientSigs,
              hasRailOrShare2Proof: hasRailOrShare2,
              isGatewayAcid,
              countedInKpis: wasCounted || isVerifiedTier,
              ingestionSources: sources,
              sealedCiphertextsByOwner: new Map(),
              updatedAtMs: nowMs
            }

            yield* persistEnvelopeStateToSql({
              db,
              state,
              sealedMeta: projected.sealedMeta ?? null,
              sealSecret
            })

            if (!wasCounted && isVerifiedTier) {
              yield* applyActorKpiDeltaInSql(db, pubTx, actorsByKey, nowMs)
              yield* applyRollupDeltaInSql(db, pubTx, mergedRaw.conservation, 1, nowMs)
              if (pubTx.isPublicRowVisible && pubTx.disclosureLevel !== "L3_aggregate_only") {
                pendingEvents.push({
                  type: "explorer.tx.settled",
                  tx: pubTx,
                  emittedAtMs: nowMs
                })
              }
            }

            return {
              tx: pubTx,
              created: !existing,
              promoted,
              verificationTier: mergedTier
            } satisfies RecordExplorerTxResult
          }),
          { isolationLevel: "serializable", maxConflictRetries: 8 }
        )
        .pipe(Effect.mapError(mapDomainErr))

      yield* refreshDurableSnapshotString(db)
      for (const ev of pendingEvents) {
        emitEvent(ev)
      }
      return res
    })

  const seedGenesisOnDb = (
    db: DbApi
  ): Effect.Effect<{ readonly seededCount: number; readonly conservedPoolSats: number }> =>
    Effect.gen(function* () {
      const { actorsByKey } = yield* loadAllActorsFromSql(db)
      const genesisAtMs = Date.parse("2026-12-15T16:39:01.840Z")
      for (const prof of GENESIS_ACTOR_PROFILES) {
        const existing = actorsByKey.get(prof.actorKey)
        const rec = existing ?? makeDefaultActorRecord(prof.actorKey, genesisAtMs)
        rec.actorKind = prof.actorKind
        rec.displayName = prof.displayName
        rec.slug = prof.slug
        rec.npub = prof.npub
        rec.pubkeyHex = prof.pubkeyHex
        rec.taprootAddress = prof.taprootAddress
        rec.sparkAddressPrefix = prof.sparkAddress ? prof.sparkAddress.slice(0, 16) : null
        rec.sparkAddressHash = prof.sparkAddress ? sha256Hex(prof.sparkAddress.toLowerCase()) : null
        rec.treasuryBalanceSats = prof.treasuryBalanceSats
        rec.latestKind38004EventId = prof.latestKind38004EventId
        actorsByKey.set(prof.actorKey, rec)
        yield* persistActorToSql(db, rec, genesisAtMs)
      }

      let createdCount = 0
      for (const tx of GENESIS_MAINNET_TRANSACTIONS) {
        const res = yield* recordTransactionOnDb(db, tx, {
          ingestionSource: "genesis_logs_001_002",
          hasRailOrShare2Proof: true
        }).pipe(Effect.orDie)
        if (res.created) createdCount += 1
      }
      yield* refreshDurableSnapshotString(db)
      return {
        seededCount: createdCount,
        conservedPoolSats: GENESIS_CONSERVED_POOL_SATS
      }
    })

  const ensureBootstrapReady = bootstrapSem.withPermits(1)(
    Effect.gen(function* () {
      const db = yield* getDb
    if (!genesisInitialized) {
      genesisInitialized = true
      if (shouldSeedGenesis) {
        const q = db.quoteIdent
        const countRows = yield* db
          .query<Record<string, unknown>>(
            `SELECT COUNT(*) AS cnt FROM ${q("explorer_transactions")}`,
            [],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        const existingCnt = Number(countRows[0]?.["cnt"] ?? 0)
        if (existingCnt === 0) {
          yield* seedGenesisOnDb(db)
        }
      }
    }

    while (pendingHydratedPayloads.length > 0) {
      const payload = pendingHydratedPayloads.shift()!
      for (const env of payload.envelopes ?? []) {
        yield* recordTransactionOnDb(db, env.raw, {
          ingestionSource: env.ingestionSources[0] ?? "hydrated",
          ownerAccountId: env.ownerAccountIds[0] ?? null,
          ownerPubkeyHex: env.ownerPubkeys[0] ?? null,
          hasSenderSig: env.senderSigs.length > 0,
          hasRecipientSig: env.recipientSigs.length > 0,
          senderPubkeyHex: env.senderSigs[0] ?? null,
          recipientPubkeyHex: env.recipientSigs[0] ?? null,
          hasRailOrShare2Proof: env.hasRailOrShare2Proof,
          isGatewayAcid: env.isGatewayAcid,
          nowMs: env.updatedAtMs
        }).pipe(Effect.ignore)
      }
      for (const r of payload.royalties ?? []) {
        yield* upsertDomainDoc(
          db,
          explorerRoyaltyLedgerTable,
          {
            _id: `xroy_${r.authorPubkey}`,
            _creationTime: r.updatedAtMs,
            authorPubkey: r.authorPubkey,
            actorKey: r.actorKey,
            heldMsat: Math.trunc(r.heldMsat),
            pendingSweepMsat: Math.trunc(r.pendingSweepMsat),
            lifetimeAccruedMsat: Math.trunc(r.lifetimeAccruedMsat),
            lifetimeSweptSats: Math.trunc(r.lifetimeSweptSats),
            sweptReplayKeysJson: JSON.stringify(r.sweptReplayKeys),
            lastReceiptId: r.lastReceiptId,
            lastSweepTxId: r.lastSweepTxId,
            updatedAtMs: Math.round(r.updatedAtMs)
          },
          { nowMs: r.updatedAtMs }
        ).pipe(Effect.ignore)
      }
      for (const c of payload.cursors ?? []) {
        yield* upsertDomainDoc(
          db,
          explorerIngestionCursorsTable,
          {
            _id: `xcur_${c.sourceId}`,
            _creationTime: c.updatedAtMs,
            sourceId: c.sourceId,
            lastEventCreatedAtSec: Math.trunc(c.lastEventCreatedAtSec),
            lastEventId: c.lastEventId,
            ch103SetDigest: c.ch103SetDigest,
            processedCount: Math.trunc(c.processedCount),
            updatedAtMs: Math.round(c.updatedAtMs)
          },
          { nowMs: c.updatedAtMs }
        ).pipe(Effect.ignore)
      }
      yield* refreshDurableSnapshotString(db)
    }

    while (pendingPublicTxHydrations.length > 0) {
      const item = pendingPublicTxHydrations.shift()!
      const raw = synthesizeRawFromPublicTx(item.tx)
      yield* recordTransactionOnDb(db, raw, {
        ingestionSource: item.meta?.ingestionSources?.[0] ?? "hydrated_public_tx",
        hasRailOrShare2Proof: isRailProofPresent(item.tx.proofs),
        isGatewayAcid:
          item.tx.verificationTier === "tier_2_bilateral_or_gateway_verified" ||
          item.tx.verificationTier === "tier_3_rail_or_share2_verified",
        nowMs: item.meta?.updatedAtMs ?? item.tx.settledAtMs
      }).pipe(Effect.ignore)
    }

      return db
    })
  )

  return {
    mode: deps.mode ?? "memory",

    seedGenesisMainnetPool: () =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        return yield* seedGenesisOnDb(db)
      }),

    recordTransaction: (raw, opts) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        return yield* recordTransactionOnDb(db, raw, opts)
      }),

    ingestAttestations: (attestations, opts) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        if (attestations.length < 1 || attestations.length > 50) {
          return yield* Effect.fail(
            new ExplorerLedgerError({
              status: 400,
              code: "invalid_batch_size",
              message: "POST /api/v1/explorer/ingest requires between 1 and 50 attestations."
            })
          )
        }

        const results: Array<{
          readonly txId: string
          readonly settlementAnchorKey: string
          readonly created: boolean
          readonly promoted: boolean
          readonly verificationTier: ExplorerVerificationTier
          readonly disclosureLevel: ExplorerDisclosureLevel
        }> = []

        for (const att of attestations) {
          const reporterPk = att.reporterPubkeyHex.trim().toLowerCase()
          if (!/^[0-9a-f]{64}$/.test(reporterPk)) {
            return yield* Effect.fail(
              new ExplorerLedgerError({
                status: 400,
                code: "invalid_reporter_pubkey",
                message: "reporterPubkeyHex must be 64 lowercase hex characters."
              })
            )
          }

          if (att.nostrSigEvent !== undefined && att.nostrSigEvent !== null) {
            const evObj = att.nostrSigEvent as Record<string, unknown>
            if (evObj["kind"] === 38005) {
              return yield* Effect.fail(
                new ExplorerLedgerError({
                  status: 422,
                  code: "nip_vault_forbidden",
                  message: "NIP-VAULT kind 38005 seed events are strictly forbidden on /explorer."
                })
              )
            }
            const sigOk = verifyNostrEvent(evObj)
            if (!sigOk.ok) {
              return yield* Effect.fail(
                new ExplorerLedgerError({
                  status: 422,
                  code: "invalid_nostr_signature",
                  message: `Attestation Nostr signature invalid: ${sigOk.reason}`
                })
              )
            }
            if (String(evObj["pubkey"] ?? "").toLowerCase() !== reporterPk) {
              return yield* Effect.fail(
                new ExplorerLedgerError({
                  status: 422,
                  code: "reporter_pubkey_mismatch",
                  message: "nostrSigEvent.pubkey does not match reporterPubkeyHex."
                })
              )
            }
          } else if (
            opts?.authenticatedPubkeyHex &&
            opts.authenticatedPubkeyHex.toLowerCase() !== reporterPk &&
            att.reporterRole !== "broker_daemon"
          ) {
            return yield* Effect.fail(
              new ExplorerLedgerError({
                status: 403,
                code: "reporter_auth_mismatch",
                message: "Authenticated NIP-98 pubkey must match reporterPubkeyHex."
              })
            )
          }

          const grossMsat = att.amountMsat + att.feeMsat
          const sats = Math.floor(att.amountMsat / 1000)
          const feeSats = Math.floor(att.feeMsat / 1000)
          const usd = att.amountUsdMicros ?? 0
          const primaryUnit = usd > 0 && grossMsat === 0 ? "usd_micros" : "sats"
          const isBtcRail =
            att.rail === "spark_l2" ||
            att.rail === "lightning_bolt11" ||
            att.rail === "bitcoin_l1_taproot"

          const legs: Array<RawExplorerTransactionLegInput> = [
            {
              direction: "debit",
              actorKey: att.payerActorKey,
              counterpartyActorKey: att.payeeActorKey,
              legDisclosureLevel: att.payerDisclosureLevel ?? att.disclosureLevel,
              role:
                att.txKind === "earn_trace_sale"
                  ? "trace_buyer"
                  : att.txKind === "sovereign_peer_bounty"
                    ? "bounty_poster"
                    : "peer_sender",
              shareBps: 10000,
              amountMsat: grossMsat,
              amountSats: sats + feeSats,
              amountUsdMicros: usd,
              status: "settled",
              workKind: att.workKind,
              artifactKey: att.artifactKey,
              memo: att.memo
            },
            {
              direction: "credit",
              actorKey: att.payeeActorKey,
              counterpartyActorKey: att.payerActorKey,
              legDisclosureLevel: att.payeeDisclosureLevel ?? att.disclosureLevel,
              role:
                att.txKind === "earn_trace_sale"
                  ? "trace_seller"
                  : att.txKind === "sovereign_peer_bounty"
                    ? "bounty_executor"
                    : att.txKind === "lightning_deposit"
                      ? "wallet_owner"
                      : "peer_recipient",
              shareBps: 10000,
              amountMsat: att.amountMsat,
              amountSats: sats,
              amountUsdMicros: usd,
              status: "settled",
              workKind: att.workKind,
              artifactKey: att.artifactKey,
              memo: att.memo
            }
          ]
          if (att.feeMsat > 0) {
            legs.push({
              direction: "fee",
              actorKey: "pool:network_fees",
              counterpartyActorKey: att.payerActorKey,
              legDisclosureLevel: "L0_public_full",
              role: "network_fee",
              shareBps: 0,
              amountMsat: att.feeMsat,
              amountSats: feeSats,
              amountUsdMicros: 0,
              status: "settled",
              workKind: att.workKind,
              artifactKey: null,
              memo: null
            })
          }

          const hasShare2OrRail =
            att.reporterRole === "share2_cosigner" || isRailProofPresent(att.proofs)
          const hasAnyRailProofKind = att.proofs.some(
            (p) =>
              p.kind === "spark_transfer" ||
              p.kind === "bolt11_preimage" ||
              p.kind === "bitcoin_l1_outpoint" ||
              p.kind === "nostr_kind_38004" ||
              p.kind === "capability_payout_v1"
          )
          const incomingTier: ExplorerVerificationTier = hasShare2OrRail
            ? "tier_3_rail_or_share2_verified"
            : att.reporterRole === "broker_daemon"
              ? "tier_2_bilateral_or_gateway_verified"
              : "tier_1_unilateral_signed_claim"

          const rawTx: RawExplorerTransactionInput = {
            settlementAnchorKey: att.settlementAnchorKey,
            parentTxId: att.parentTxId ?? null,
            txKind: att.txKind,
            status: "settled",
            rail: att.rail,
            primaryUnit,
            realBitcoinMoved:
              isBtcRail && hasAnyRailProofKind && att.settledAtMs > 0 && grossMsat > 0,
            verificationTier: incomingTier,
            disclosureLevel: att.disclosureLevel,
            createdAtMs: att.settledAtMs,
            settledAtMs: att.settledAtMs,
            summary:
              att.memo && att.memo.trim().length > 0
                ? att.memo
                : `${att.workKind} (${sats} sats)`,
            conservation: {
              grossInMsat: grossMsat,
              settledPayeesMsat: att.amountMsat,
              feeMsat: att.feeMsat,
              buyerRefundMsat: 0,
              carriedForwardMsat: 0,
              grossInUsdMicros: usd,
              settledPayeesUsdMicros: usd,
              feeUsdMicros: 0,
              buyerRefundUsdMicros: 0,
              conserved: true
            },
            work: {
              workKind: att.workKind,
              primaryArtifactKey: att.artifactKey,
              artifactLabel: att.artifactLabel ?? null,
              ...(att.workMetrics ? { metrics: att.workMetrics } : {})
            },
            legs,
            proofs: att.proofs
          }

          const rec = yield* recordTransactionOnDb(db, rawTx, {
            ingestionSource: opts?.ingestionSource ?? "http_ingest_v1",
            ownerAccountId: opts?.authenticatedAccountId ?? null,
            ownerPubkeyHex: reporterPk,
            hasSenderSig: att.reporterRole === "sender",
            hasRecipientSig: att.reporterRole === "recipient",
            senderPubkeyHex: att.reporterRole === "sender" ? reporterPk : null,
            recipientPubkeyHex: att.reporterRole === "recipient" ? reporterPk : null,
            hasRailOrShare2Proof: hasShare2OrRail,
            isGatewayAcid: att.reporterRole === "broker_daemon",
            nowMs: opts?.nowMs
          })

          results.push({
            txId: rec.tx.txId,
            settlementAnchorKey: rec.tx.settlementAnchorKey,
            created: rec.created,
            promoted: rec.promoted,
            verificationTier: rec.verificationTier,
            disclosureLevel: rec.tx.disclosureLevel
          })
        }

        return { accepted: results.length, results }
      }),

    flushClosedRollupEpochs: (nowMs) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const ts = nowMs ?? Math.round(yield* Clock.currentTimeMillis)
        const evaluated = yield* evaluateRollups(db, ts, true)
        return evaluated.filter((b) => b.isPrivateRollupPublished)
      }),

    getStats: (nowMs) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const q = db.quoteIdent
        const ts = nowMs ?? Math.round(yield* Clock.currentTimeMillis)
        const [{ extraSovereignKeys }, evaluatedRollups, royaltyRows] = yield* Effect.all([
          loadAllActorsFromSql(db),
          evaluateRollups(db, ts, false),
          db
            .query<Record<string, unknown>>(`SELECT * FROM ${q("explorer_royalty_ledger")}`, [], {
              role: "write"
            })
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        ])
        const { byTxId } = yield* loadEnvelopes(db, extraSovereignKeys)
        let royaltyMsatAccrued = 0
        for (const r of royaltyRows) {
          const d = decodeRowFromSql<Record<string, unknown>>(explorerRoyaltyLedgerTable, r)
          royaltyMsatAccrued += Number(d["lifetimeAccruedMsat"])
        }
        return computeExplorerStatsSnapshot({
          nowMs: ts,
          byTxId,
          evaluatedRollups,
          extraSovereignKeys,
          royaltyMsatAccrued
        })
      }),

    listTransactions: (query = {}) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const ts = query.nowMs ?? Math.round(yield* Clock.currentTimeMillis)
        const { extraSovereignKeys, resolveActorKey } = yield* loadAllActorsFromSql(db)
        const [{ byTxId }, evaluatedRollups] = yield* Effect.all([
          loadEnvelopes(db, extraSovereignKeys),
          query.includeRollups
            ? evaluateRollups(db, ts, false)
            : Effect.succeed([] as ReadonlyArray<ExplorerRollupBucket>)
        ])
        return queryExplorerTransactionsPage({
          query: { ...query, nowMs: ts },
          byTxId,
          resolveActorKey,
          evaluateRollupsAt: () => evaluatedRollups
        })
      }),

    getPublicTransaction: (txId, opts) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const { extraSovereignKeys } = yield* loadAllActorsFromSql(db)
        const { byTxId } = yield* loadEnvelopes(db, extraSovereignKeys)
        const st = byTxId.get(txId.trim())
        if (!st) return null
        const tx = st.projected.publicTx
        if (tx.disclosureLevel === "L3_aggregate_only") return null
        if (
          !tx.isPublicRowVisible &&
          opts?.includeUnconfirmed !== true &&
          tx.verificationTier !== "tier_1_unilateral_signed_claim"
        ) {
          return null
        }
        return tx
      }),

    listRollups: (query = {}) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const gran = query.granularity ?? "1h"
        const ts = query.nowMs ?? Math.round(yield* Clock.currentTimeMillis)
        const all = yield* evaluateRollups(db, ts, false)
        return all.filter(
          (b) =>
            b.granularity === gran &&
            (query.family === undefined || b.family === query.family) &&
            (query.rail === undefined || b.rail === query.rail)
        )
      }),

    getActor: (actorId, opts) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const { actorsByKey, extraSovereignKeys, resolveActorKey } = yield* loadAllActorsFromSql(db)
        const { byTxId } = yield* loadEnvelopes(db, extraSovereignKeys)
        return queryExplorerActorDetail({
          actorId,
          limit: opts?.limit,
          actorsByKey,
          byTxId,
          resolveActorKey
        })
      }),

    upsertSovereignActorMetadata: (input) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const ts = input.updatedAtMs ?? Math.round(yield* Clock.currentTimeMillis)
        const { actorsByKey } = yield* loadAllActorsFromSql(db)
        const rec = actorsByKey.get(input.actorKey) ?? makeDefaultActorRecord(input.actorKey, ts)
        if (input.actorKind) rec.actorKind = input.actorKind
        if (input.displayName) rec.displayName = scrubExplorerText(input.displayName, 64)
        if (input.slug !== undefined) rec.slug = input.slug
        if (input.npub !== undefined) rec.npub = input.npub
        if (input.pubkeyHex !== undefined) rec.pubkeyHex = input.pubkeyHex
        if (input.taprootAddress !== undefined) rec.taprootAddress = input.taprootAddress
        if (input.sparkAddress !== undefined) {
          rec.sparkAddressPrefix = input.sparkAddress ? input.sparkAddress.slice(0, 16) : null
          rec.sparkAddressHash = input.sparkAddress
            ? sha256Hex(input.sparkAddress.toLowerCase())
            : null
        }
        if (input.accountId !== undefined) rec.accountId = input.accountId
        if (input.treasuryBalanceSats !== undefined) {
          rec.treasuryBalanceSats = input.treasuryBalanceSats
        }
        if (input.latestKind38004EventId !== undefined) {
          rec.latestKind38004EventId = input.latestKind38004EventId
        }
        rec.lastActiveMs = Math.max(rec.lastActiveMs, ts)
        yield* persistActorToSql(db, rec, ts)
        return toExplorerActorSummary(rec)
      }),

    getArtifact: (artifactKey) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const { actorsByKey, extraSovereignKeys } = yield* loadAllActorsFromSql(db)
        const { byTxId } = yield* loadEnvelopes(db, extraSovereignKeys)
        return queryExplorerArtifactSummary({ artifactKey, byTxId, actorsByKey })
      }),

    getGraph: (query = {}) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const ts = query.nowMs ?? Math.round(yield* Clock.currentTimeMillis)
        const { extraSovereignKeys, resolveActorKey } = yield* loadAllActorsFromSql(db)
        const [{ byTxId }, evaluatedRollups] = yield* Effect.all([
          loadEnvelopes(db, extraSovereignKeys),
          evaluateRollups(db, ts, false)
        ])
        return queryExplorerGraph({
          window: query.window,
          center: query.center,
          nowMs: ts,
          byTxId,
          resolveActorKey,
          evaluateRollupsAt: () => evaluatedRollups
        })
      }),

    listOwnerTransactions: (owner) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const { extraSovereignKeys } = yield* loadAllActorsFromSql(db)
        const { byTxId } = yield* loadEnvelopes(db, extraSovereignKeys)
        return queryExplorerOwnerTransactions({
          accountId: owner.accountId,
          pubkeyHex: owner.pubkeyHex,
          limit: owner.limit,
          byTxId,
          sealSecret
        })
      }),

    changeDisclosure: ({ accountId, change, pubkeyHex }) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const res = yield* db
          .transaction(
            Effect.gen(function* () {
              const { extraSovereignKeys } = yield* loadAllActorsFromSql(db)
              const { byTxId } = yield* loadEnvelopes(db, extraSovereignKeys)
              const st = byTxId.get(change.txId.trim())
              if (!st) {
                return yield* Effect.fail(
                  new ExplorerLedgerError({
                    status: 404,
                    code: "tx_not_found",
                    message: `Transaction "${change.txId}" not found.`
                  })
                )
              }
              if (change.legIdx < 0 || change.legIdx >= st.raw.legs.length) {
                return yield* Effect.fail(
                  new ExplorerLedgerError({
                    status: 400,
                    code: "invalid_leg_index",
                    message: `Invalid legIdx ${change.legIdx}.`
                  })
                )
              }

              const targetLeg = st.raw.legs[change.legIdx]!
              if (isSovereignOrProtocolPoolActorKey(targetLeg.actorKey, extraSovereignKeys)) {
                if (change.targetDisclosureLevel !== "L0_public_full") {
                  return yield* Effect.fail(
                    new ExplorerLedgerError({
                      status: 403,
                      code: "sovereign_disclosure_downgrade_forbidden",
                      message:
                        "Sovereign Agents and protocol pools cannot downgrade below L0_public_full."
                    })
                  )
                }
              }

              const callerPk = (pubkeyHex ?? change.actorPubkeyHex ?? "").trim().toLowerCase()
              const legPk = extractPubkeyFromActorKey(targetLeg.actorKey)?.toLowerCase() ?? null
              const ownsViaAcct = Boolean(accountId && st.ownerAccountIds.has(accountId.trim()))
              const ownsViaPk = Boolean(
                callerPk && (legPk === callerPk || st.ownerPubkeys.has(callerPk))
              )
              if (!ownsViaAcct && !ownsViaPk) {
                return yield* Effect.fail(
                  new ExplorerLedgerError({
                    status: 403,
                    code: "disclosure_forbidden",
                    message: "Caller does not own the requested transaction leg."
                  })
                )
              }

              const updatedLegs = st.raw.legs.map((leg, idx) =>
                idx === change.legIdx
                  ? { ...leg, legDisclosureLevel: change.targetDisclosureLevel }
                  : {
                      ...leg,
                      legDisclosureLevel:
                        leg.legDisclosureLevel ?? st.raw.disclosureLevel ?? "L0_public_full"
                    }
              )
              const updatedRaw: RawExplorerTransactionInput = {
                ...st.raw,
                disclosureLevel:
                  updatedLegs.length === 1 ? change.targetDisclosureLevel : "L0_public_full",
                legs: updatedLegs
              }

              const nextProjected = yield* Effect.try({
                try: () =>
                  projectForPublicExplorer(updatedRaw, {
                    blindSaltSecret,
                    extraSovereignActorKeys: extraSovereignKeys
                  }),
                catch: (err) => mapDomainErr(err)
              })

              if (st.countedInKpis) {
                yield* applyRollupDeltaInSql(
                  db,
                  st.projected.publicTx,
                  st.raw.conservation,
                  -1,
                  change.requestedAtMs
                )
                yield* applyRollupDeltaInSql(
                  db,
                  nextProjected.publicTx,
                  updatedRaw.conservation,
                  1,
                  change.requestedAtMs
                )
              }

              const updatedState: StoredEnvelopeState = {
                ...st,
                raw: updatedRaw,
                projected: nextProjected,
                updatedAtMs: change.requestedAtMs
              }
              yield* persistEnvelopeStateToSql({
                db,
                state: updatedState,
                sealedMeta: nextProjected.sealedMeta ?? null,
                sealSecret
              })
              return nextProjected.publicTx
            }),
            { isolationLevel: "serializable", maxConflictRetries: 8 }
          )
          .pipe(Effect.mapError(mapDomainErr))

        yield* refreshDurableSnapshotString(db)
        return res
      }),

    accrueRoyaltyMsat: ({ authorPubkey, deltaMsat, nowMs, receiptId }) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const q = db.quoteIdent
        const cleanPk = authorPubkey.trim().toLowerCase()
        const add = Math.max(0, Math.trunc(deltaMsat))
        const ts = nowMs ?? Math.round(yield* Clock.currentTimeMillis)
        let actorKey = `author:${cleanPk}`
        if (/^[0-9a-f]{64}$/.test(cleanPk)) {
          try {
            actorKey = `npub:${pubkeyHexToNpub(cleanPk)}`
          } catch {
            actorKey = `author:${cleanPk}`
          }
        }

        const out = yield* db
          .transaction(
            Effect.gen(function* () {
              const rows = yield* db
                .query<Record<string, unknown>>(
                  `SELECT * FROM ${q("explorer_royalty_ledger")} WHERE ${q("author_pubkey")} = ? LIMIT 1`,
                  [cleanPk],
                  { role: "write" }
                )
                .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
              const prev = rows[0]
                ? decodeRowFromSql<Record<string, unknown>>(explorerRoyaltyLedgerTable, rows[0])
                : null

              const prevHeld = Number(prev?.["heldMsat"] ?? 0)
              const prevPending = Number(prev?.["pendingSweepMsat"] ?? 0)
              const prevLifetime = Number(prev?.["lifetimeAccruedMsat"] ?? 0)
              const prevSweptSats = Number(prev?.["lifetimeSweptSats"] ?? 0)
              const replayKeys =
                parseJsonSafe<ReadonlyArray<string>>(prev?.["sweptReplayKeysJson"]) ?? []
              const lastSweepTxId =
                prev?.["lastSweepTxId"] === null || prev?.["lastSweepTxId"] === undefined
                  ? null
                  : String(prev["lastSweepTxId"])

              const nextHeld = (prevHeld + add) % 1000
              const nextPending = prevPending + add
              const nextLifetime = prevLifetime + add

              yield* upsertDomainDoc(
                db,
                explorerRoyaltyLedgerTable,
                {
                  _id: `xroy_${cleanPk}`,
                  _creationTime: Number(prev?.["_creationTime"] ?? ts),
                  authorPubkey: cleanPk,
                  actorKey,
                  heldMsat: nextHeld,
                  pendingSweepMsat: nextPending,
                  lifetimeAccruedMsat: nextLifetime,
                  lifetimeSweptSats: prevSweptSats,
                  sweptReplayKeysJson: JSON.stringify(replayKeys),
                  lastReceiptId: receiptId,
                  lastSweepTxId,
                  updatedAtMs: Math.round(ts)
                },
                { nowMs: ts }
              )

              return {
                authorPubkey: cleanPk,
                actorKey,
                heldMsat: nextHeld,
                pendingSweepMsat: nextPending,
                lifetimeAccruedMsat: nextLifetime,
                lifetimeSweptSats: prevSweptSats,
                sweptReplayKeys: replayKeys,
                lastReceiptId: receiptId,
                lastSweepTxId,
                updatedAtMs: Math.round(ts)
              } satisfies ExplorerRoyaltyLedgerEntry
            }),
            { isolationLevel: "serializable", maxConflictRetries: 8 }
          )
          .pipe(Effect.orDie)

        yield* refreshDurableSnapshotString(db)
        return out
      }),

    recordRoyaltySweep: ({
      authorPubkey,
      heldAfterMsat,
      nowMs,
      parentTxId,
      receiptsDigest,
      sparkTransferId,
      sweptSats
    }) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const q = db.quoteIdent
        const cleanPk = authorPubkey.trim().toLowerCase()
        const replayKey = `${receiptsDigest}:${cleanPk}`
        const ts = nowMs ?? Math.round(yield* Clock.currentTimeMillis)
        let actorKey = `author:${cleanPk}`
        if (/^[0-9a-f]{64}$/.test(cleanPk)) {
          try {
            actorKey = `npub:${pubkeyHexToNpub(cleanPk)}`
          } catch {
            actorKey = `author:${cleanPk}`
          }
        }

        const existingRows = yield* db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("explorer_royalty_ledger")} WHERE ${q("author_pubkey")} = ? LIMIT 1`,
            [cleanPk],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        const prev = existingRows[0]
          ? decodeRowFromSql<Record<string, unknown>>(explorerRoyaltyLedgerTable, existingRows[0])
          : null
        const prevReplayKeys = new Set<string>(
          parseJsonSafe<ReadonlyArray<string>>(prev?.["sweptReplayKeysJson"]) ?? []
        )

        if (prevReplayKeys.has(replayKey) && prev) {
          const lastSweepTxId =
            prev["lastSweepTxId"] === null || prev["lastSweepTxId"] === undefined
              ? null
              : String(prev["lastSweepTxId"])
          const { extraSovereignKeys } = yield* loadAllActorsFromSql(db)
          const { byTxId } = yield* loadEnvelopes(db, extraSovereignKeys)
          return {
            alreadySwept: true,
            ledger: {
              authorPubkey: cleanPk,
              actorKey: String(prev["actorKey"]),
              heldMsat: Number(prev["heldMsat"]),
              pendingSweepMsat: Number(prev["pendingSweepMsat"]),
              lifetimeAccruedMsat: Number(prev["lifetimeAccruedMsat"]),
              lifetimeSweptSats: Number(prev["lifetimeSweptSats"]),
              sweptReplayKeys: Array.from(prevReplayKeys),
              lastReceiptId:
                prev["lastReceiptId"] === null || prev["lastReceiptId"] === undefined
                  ? null
                  : String(prev["lastReceiptId"]),
              lastSweepTxId,
              updatedAtMs: Number(prev["updatedAtMs"])
            },
            sweepTx: lastSweepTxId ? (byTxId.get(lastSweepTxId)?.projected.publicTx ?? null) : null
          }
        }

        let sweepTx: ExplorerTransactionV1 | null = null
        const nextHeld = Math.max(0, Math.min(999, Math.trunc(heldAfterMsat)))
        if (sweptSats > 0) {
          const xferRef = sparkTransferId ?? sha256Hex(`sweep:${replayKey}`).slice(0, 36)
          const msat = sweptSats * 1000
          const rec = yield* recordTransactionOnDb(
            db,
            {
              settlementAnchorKey: `spark:${xferRef.toLowerCase()}`,
              parentTxId: parentTxId ?? null,
              txKind: "author_royalty_sweep",
              status: "settled",
              rail: "spark_l2",
              primaryUnit: "sats",
              realBitcoinMoved: true,
              verificationTier: "tier_3_rail_or_share2_verified",
              disclosureLevel: "L0_public_full",
              createdAtMs: ts,
              settledAtMs: ts,
              summary: `Swept ${sweptSats} sats royalty payout (${nextHeld} msat carried forward)`,
              conservation: {
                grossInMsat: msat + nextHeld,
                settledPayeesMsat: msat,
                feeMsat: 0,
                buyerRefundMsat: 0,
                carriedForwardMsat: nextHeld,
                grossInUsdMicros: 0,
                settledPayeesUsdMicros: 0,
                feeUsdMicros: 0,
                buyerRefundUsdMicros: 0,
                conserved: true
              },
              work: {
                workKind: "royalty_sweep",
                primaryArtifactKey: `royalty:${receiptsDigest.slice(0, 24)}`,
                artifactLabel: "AuthorRoyaltySweeper Spark payout"
              },
              legs: [
                {
                  direction: "debit",
                  actorKey: "pool:openagents_royalty_clearing",
                  counterpartyActorKey: actorKey,
                  legDisclosureLevel: "L0_public_full",
                  role: "platform",
                  shareBps: 10000,
                  amountMsat: msat,
                  amountSats: sweptSats,
                  amountUsdMicros: 0,
                  status: "settled",
                  workKind: "royalty_sweep",
                  artifactKey: `royalty:${receiptsDigest.slice(0, 24)}`
                },
                {
                  direction: "credit",
                  actorKey,
                  counterpartyActorKey: "pool:openagents_royalty_clearing",
                  legDisclosureLevel: "L0_public_full",
                  role: "royalty_recipient",
                  shareBps: 10000,
                  amountMsat: msat,
                  amountSats: sweptSats,
                  amountUsdMicros: 0,
                  status: "settled",
                  workKind: "royalty_sweep",
                  artifactKey: `royalty:${receiptsDigest.slice(0, 24)}`
                }
              ],
              proofs: [
                {
                  kind: "capability_payout_v1",
                  ref: receiptsDigest,
                  verifiedAtMs: ts
                },
                {
                  kind: "spark_transfer",
                  ref: xferRef,
                  verifiedAtMs: ts
                }
              ]
            },
            {
              ingestionSource: "channel1_royalty_sweeper",
              ownerPubkeyHex: cleanPk,
              hasRailOrShare2Proof: true,
              isGatewayAcid: true,
              nowMs: ts
            }
          )
          sweepTx = rec.tx
        }

        prevReplayKeys.add(replayKey)
        const nextLifetimeAccrued =
          prev !== null ? Number(prev["lifetimeAccruedMsat"]) : sweptSats * 1000 + nextHeld
        const nextLifetimeSwept =
          Number(prev?.["lifetimeSweptSats"] ?? 0) + Math.max(0, Math.trunc(sweptSats))
        const lastReceiptId =
          prev?.["lastReceiptId"] === null || prev?.["lastReceiptId"] === undefined
            ? null
            : String(prev["lastReceiptId"])
        const lastSweepTxId =
          sweepTx?.txId ??
          (prev?.["lastSweepTxId"] === null || prev?.["lastSweepTxId"] === undefined
            ? null
            : String(prev["lastSweepTxId"]))

        const ledgerEntry: ExplorerRoyaltyLedgerEntry = {
          authorPubkey: cleanPk,
          actorKey,
          heldMsat: nextHeld,
          pendingSweepMsat: nextHeld,
          lifetimeAccruedMsat: nextLifetimeAccrued,
          lifetimeSweptSats: nextLifetimeSwept,
          sweptReplayKeys: Array.from(prevReplayKeys),
          lastReceiptId,
          lastSweepTxId,
          updatedAtMs: Math.round(ts)
        }

        yield* upsertDomainDoc(
          db,
          explorerRoyaltyLedgerTable,
          {
            _id: `xroy_${cleanPk}`,
            _creationTime: Number(prev?.["_creationTime"] ?? ts),
            authorPubkey: cleanPk,
            actorKey,
            heldMsat: ledgerEntry.heldMsat,
            pendingSweepMsat: ledgerEntry.pendingSweepMsat,
            lifetimeAccruedMsat: ledgerEntry.lifetimeAccruedMsat,
            lifetimeSweptSats: ledgerEntry.lifetimeSweptSats,
            sweptReplayKeysJson: JSON.stringify(ledgerEntry.sweptReplayKeys),
            lastReceiptId: ledgerEntry.lastReceiptId,
            lastSweepTxId: ledgerEntry.lastSweepTxId,
            updatedAtMs: ledgerEntry.updatedAtMs
          },
          { nowMs: ts }
        ).pipe(Effect.mapError(mapDomainErr))

        yield* refreshDurableSnapshotString(db)
        return {
          alreadySwept: false,
          ledger: ledgerEntry,
          sweepTx
        }
      }),

    getRoyaltyLedger: (authorPubkey) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const q = db.quoteIdent
        const rows =
          authorPubkey && authorPubkey.trim().length > 0
            ? yield* db
                .query<Record<string, unknown>>(
                  `SELECT * FROM ${q("explorer_royalty_ledger")} WHERE ${q("author_pubkey")} = ?`,
                  [authorPubkey.trim().toLowerCase()],
                  { role: "write" }
                )
                .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
            : yield* db
                .query<Record<string, unknown>>(
                  `SELECT * FROM ${q("explorer_royalty_ledger")} ORDER BY ${q("updated_at_ms")} DESC`,
                  [],
                  { role: "write" }
                )
                .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))

        return rows.map((r): ExplorerRoyaltyLedgerEntry => {
          const d = decodeRowFromSql<Record<string, unknown>>(explorerRoyaltyLedgerTable, r)
          return {
            authorPubkey: String(d["authorPubkey"]),
            actorKey: String(d["actorKey"]),
            heldMsat: Number(d["heldMsat"]),
            pendingSweepMsat: Number(d["pendingSweepMsat"]),
            lifetimeAccruedMsat: Number(d["lifetimeAccruedMsat"]),
            lifetimeSweptSats: Number(d["lifetimeSweptSats"]),
            sweptReplayKeys:
              parseJsonSafe<ReadonlyArray<string>>(d["sweptReplayKeysJson"]) ?? [],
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
      }),

    getIngestionCursor: (sourceId) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const q = db.quoteIdent
        const rows = yield* db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("explorer_ingestion_cursors")} WHERE ${q("source_id")} = ? LIMIT 1`,
            [sourceId.trim()],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        if (!rows[0]) return null
        const d = decodeRowFromSql<Record<string, unknown>>(explorerIngestionCursorsTable, rows[0])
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
      }),

    advanceIngestionCursor: (cursor) =>
      Effect.gen(function* () {
        const db = yield* ensureBootstrapReady
        const q = db.quoteIdent
        const clean = cursor.sourceId.trim()
        const out = yield* db
          .transaction(
            Effect.gen(function* () {
              const rows = yield* db
                .query<Record<string, unknown>>(
                  `SELECT * FROM ${q("explorer_ingestion_cursors")} WHERE ${q("source_id")} = ? LIMIT 1`,
                  [clean],
                  { role: "write" }
                )
                .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
              const prev = rows[0]
                ? decodeRowFromSql<Record<string, unknown>>(explorerIngestionCursorsTable, rows[0])
                : null
              const prevSec = Number(prev?.["lastEventCreatedAtSec"] ?? -1)
              const prevEventId =
                prev?.["lastEventId"] === null || prev?.["lastEventId"] === undefined
                  ? null
                  : String(prev["lastEventId"])
              const prevDigest =
                prev?.["ch103SetDigest"] === null || prev?.["ch103SetDigest"] === undefined
                  ? null
                  : String(prev["ch103SetDigest"])
              const next: ExplorerIngestionCursor = prev
                ? {
                    sourceId: clean,
                    lastEventCreatedAtSec: Math.max(prevSec, cursor.lastEventCreatedAtSec),
                    lastEventId:
                      cursor.lastEventCreatedAtSec >= prevSec
                        ? (cursor.lastEventId ?? prevEventId)
                        : prevEventId,
                    ch103SetDigest: cursor.ch103SetDigest ?? prevDigest,
                    processedCount: Math.max(
                      Number(prev["processedCount"] ?? 0),
                      cursor.processedCount
                    ),
                    updatedAtMs: Math.max(Number(prev["updatedAtMs"] ?? 0), cursor.updatedAtMs)
                  }
                : { ...cursor, sourceId: clean }

              yield* upsertDomainDoc(
                db,
                explorerIngestionCursorsTable,
                {
                  _id: `xcur_${clean}`,
                  _creationTime: Number(prev?.["_creationTime"] ?? next.updatedAtMs),
                  sourceId: next.sourceId,
                  lastEventCreatedAtSec: Math.trunc(next.lastEventCreatedAtSec),
                  lastEventId: next.lastEventId,
                  ch103SetDigest: next.ch103SetDigest,
                  processedCount: Math.trunc(next.processedCount),
                  updatedAtMs: Math.round(next.updatedAtMs)
                },
                { nowMs: next.updatedAtMs }
              )
              return next
            }),
            { isolationLevel: "serializable", maxConflictRetries: 8 }
          )
          .pipe(Effect.orDie)

        yield* refreshDurableSnapshotString(db)
        return out
      }),

    subscribeEvents: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    hydratePublicTransaction: (tx, meta) => {
      pendingPublicTxHydrations.push({ tx, meta })
    },

    exportDurableStateSnapshot: () => latestSnapshotJson,

    hydrateDurableStateSnapshot: (serialized) => {
      const parsed = parseJsonSafe<DurableSnapshotPayload>(serialized)
      if (parsed) {
        pendingHydratedPayloads.push(parsed)
        latestSnapshotJson = serialized
      }
    }
  }
}
