/**
 * In-memory `ExplorerLedgerServiceApi` implementation (`makeExplorerLedgerMemory`, `#15019` `EX-02`).
 *
 * Kept free of `ConvexAdminClient` runtime imports so standalone Node 24 CLI scripts
 * (`node --experimental-strip-types scripts/explorer-backfill.ts`) run with zero bundler.
 */
import {
  canPublishExplorerL3Rollup,
  computeExplorerWindowBounds,
  EXPLORER_MIN_K_ANONYMITY,
  EXPLORER_ROLLUP_GRANULARITIES,
  isSovereignOrProtocolPoolActorKey,
  mergeExplorerVerificationTiers,
  projectForPublicExplorer,
  resolveKnownSovereignAgent,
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
import * as Effect from "effect/Effect"
import { shortActorLabel } from "./explorerGraphAndMarkdown.ts"
import {
  computeExplorerStatsSnapshot,
  hydrateExplorerPublicTransaction,
  queryExplorerActorDetail,
  queryExplorerArtifactSummary,
  queryExplorerGraph,
  queryExplorerOwnerTransactions,
  queryExplorerTransactionsPage,
  toExplorerActorSummary
} from "./explorerLedgerQueries.ts"
import {
  EARN_ROLES,
  encryptSealedPayload,
  ExplorerLedgerError,
  extractPubkeyFromActorKey,
  inferActorKind,
  isRailProofPresent,
  mapDomainErr,
  type ExplorerIngestionCursor,
  type ExplorerLedgerServiceApi,
  type ExplorerLedgerServiceOptions,
  type ExplorerSseEvent,
  type MutableActorRecord,
  type MutableRollupCell,
  type RecordExplorerTxOptions,
  type RecordExplorerTxResult,
  type StoredEnvelopeState
} from "./explorerLedgerTypes.ts"
import {
  GENESIS_ACTOR_PROFILES,
  GENESIS_CONSERVED_POOL_SATS,
  GENESIS_MAINNET_TRANSACTIONS
} from "./genesisBackfillData.ts"

export const makeExplorerLedgerMemory = (
  options: ExplorerLedgerServiceOptions = {}
): ExplorerLedgerServiceApi => {
  const blindSaltSecret = options.blindSaltSecret ?? "openagents-explorer-blind-salt-v1"
  const sealSecret = options.sealEncryptionSecret ?? "openagents-explorer-seal-key-v1"

  const byAnchor = new Map<string, StoredEnvelopeState>()
  const byTxId = new Map<string, StoredEnvelopeState>()
  const actorsByKey = new Map<string, MutableActorRecord>()
  const actorAliasToKey = new Map<string, string>()
  const rollupsByKey = new Map<string, MutableRollupCell>()
  const royaltyByPubkey = new Map<
    string,
    {
      authorPubkey: string
      actorKey: string
      heldMsat: number
      pendingSweepMsat: number
      lifetimeAccruedMsat: number
      lifetimeSweptSats: number
      sweptReplayKeys: Set<string>
      lastReceiptId: string | null
      lastSweepTxId: string | null
      updatedAtMs: number
    }
  >()
  const cursorsBySource = new Map<string, ExplorerIngestionCursor>()
  const listeners = new Set<(ev: ExplorerSseEvent) => void>()
  const extraSovereignKeys = new Set<string>()

  const emitEvent = (ev: ExplorerSseEvent): void => {
    for (const fn of listeners) {
      fn(ev)
    }
  }

  const ensureActor = (actorKey: string, atMs: number): MutableActorRecord => {
    const existing = actorsByKey.get(actorKey)
    if (existing) return existing
    const sov = resolveKnownSovereignAgent(actorKey)
    const npub = sov?.npub ?? (actorKey.startsWith("npub:npub1") ? actorKey.slice(5) : null)
    const pubkeyHex = sov?.pubkeyHex ?? extractPubkeyFromActorKey(actorKey)
    const created: MutableActorRecord = {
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
    actorsByKey.set(actorKey, created)
    actorAliasToKey.set(actorKey.toLowerCase(), actorKey)
    if (created.slug) actorAliasToKey.set(created.slug.toLowerCase(), actorKey)
    if (created.npub) actorAliasToKey.set(created.npub.toLowerCase(), actorKey)
    if (created.pubkeyHex) actorAliasToKey.set(created.pubkeyHex.toLowerCase(), actorKey)
    if (created.taprootAddress) {
      actorAliasToKey.set(created.taprootAddress.toLowerCase(), actorKey)
    }
    return created
  }

  const resolveActorKeyFromQuery = (rawQuery: string): string | null => {
    const clean = rawQuery.trim()
    if (!clean) return null
    const direct = actorsByKey.get(clean)
    if (direct) return direct.actorKey
    const alias = actorAliasToKey.get(clean.toLowerCase())
    if (alias) return alias
    const sov = resolveKnownSovereignAgent(clean)
    if (sov && actorsByKey.has(sov.actorKey)) return sov.actorKey
    if (clean.toLowerCase().startsWith("npub1")) {
      const key = `npub:${clean.toLowerCase()}`
      if (actorsByKey.has(key)) return key
    }
    if (/^[0-9a-f]{64}$/i.test(clean)) {
      try {
        const npub = pubkeyHexToNpub(clean.toLowerCase())
        const key = `npub:${npub}`
        if (actorsByKey.has(key)) return key
      } catch {
        return null
      }
    }
    return null
  }

  const applyRollupDelta = (
    pubTx: ExplorerTransactionV1,
    rawConservation: RawExplorerTransactionInput["conservation"],
    sign: 1 | -1
  ): void => {
    const sats = Math.floor(rawConservation.grossInMsat / 1000)
    const msat = rawConservation.grossInMsat
    const usd = rawConservation.grossInUsdMicros
    const isL3 = pubTx.disclosureLevel === "L3_aggregate_only"

    for (const gran of EXPLORER_ROLLUP_GRANULARITIES) {
      const bounds = computeExplorerWindowBounds(pubTx.settledAtMs, gran)
      const txKindCell = gran === "all_time" ? "all_in_family" : pubTx.txKind
      const bucketKey = `${gran}:${bounds.windowStartMs}:${pubTx.family}:${txKindCell}:${pubTx.rail}`
      let cell = rollupsByKey.get(bucketKey)
      if (!cell) {
        cell = {
          bucketKey,
          granularity: gran,
          windowStartMs: bounds.windowStartMs,
          windowEndMs: bounds.windowEndMs,
          family: pubTx.family,
          txKind: txKindCell,
          rail: pubTx.rail,
          itemizedTxCount: 0,
          itemizedSats: 0,
          itemizedMsat: 0,
          itemizedUsdMicros: 0,
          privateRollupTxCount: 0,
          privateRollupSats: 0,
          privateRollupMsat: 0,
          privateRollupUsdMicros: 0,
          emittedCloseEvent: false,
          coalescedInto24h: false
        }
        rollupsByKey.set(bucketKey, cell)
      }
      if (isL3) {
        cell.privateRollupTxCount = Math.max(0, cell.privateRollupTxCount + sign)
        cell.privateRollupSats = Math.max(0, cell.privateRollupSats + sign * sats)
        cell.privateRollupMsat = Math.max(0, cell.privateRollupMsat + sign * msat)
        cell.privateRollupUsdMicros = Math.max(0, cell.privateRollupUsdMicros + sign * usd)
      } else {
        cell.itemizedTxCount = Math.max(0, cell.itemizedTxCount + sign)
        cell.itemizedSats = Math.max(0, cell.itemizedSats + sign * sats)
        cell.itemizedMsat = Math.max(0, cell.itemizedMsat + sign * msat)
        cell.itemizedUsdMicros = Math.max(0, cell.itemizedUsdMicros + sign * usd)
      }
    }
  }

  const applyActorKpiDelta = (pubTx: ExplorerTransactionV1): void => {
    if (pubTx.disclosureLevel === "L3_aggregate_only") return
    const seenInTx = new Set<string>()
    for (const leg of pubTx.legs) {
      if (leg.actorKey === "redacted" || leg.actorKey.startsWith("anon_")) continue
      const rec = ensureActor(leg.actorKey, pubTx.settledAtMs)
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
    }
  }

  const evaluateRollupsAt = (
    nowMs: number,
    emitOnNewClose: boolean
  ): ReadonlyArray<ExplorerRollupBucket> => {
    for (const cell of rollupsByKey.values()) {
      if (
        (cell.granularity === "15m" || cell.granularity === "1h") &&
        !cell.coalescedInto24h &&
        cell.privateRollupTxCount > 0 &&
        cell.privateRollupTxCount < EXPLORER_MIN_K_ANONYMITY &&
        nowMs >= cell.windowEndMs
      ) {
        const bounds24 = computeExplorerWindowBounds(cell.windowStartMs, "24h")
        const targetKey = `24h:${bounds24.windowStartMs}:${cell.family}:all_in_family:${cell.rail}`
        let target = rollupsByKey.get(targetKey)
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
            emittedCloseEvent: false,
            coalescedInto24h: false
          }
          rollupsByKey.set(targetKey, target)
        }
        target.privateRollupTxCount += cell.privateRollupTxCount
        target.privateRollupSats += cell.privateRollupSats
        target.privateRollupMsat += cell.privateRollupMsat
        target.privateRollupUsdMicros += cell.privateRollupUsdMicros
        cell.coalescedInto24h = true
      }
    }

    const out: Array<ExplorerRollupBucket> = []
    const newlyClosed: Array<ExplorerRollupBucket> = []

    for (const cell of rollupsByKey.values()) {
      const isPub =
        cell.granularity === "all_time"
          ? false
          : canPublishExplorerL3Rollup(cell.privateRollupTxCount, cell.windowEndMs, nowMs)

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
      if (isPub && !cell.emittedCloseEvent && emitOnNewClose) {
        cell.emittedCloseEvent = true
        newlyClosed.push(bucket)
      }
    }

    for (const closed of newlyClosed) {
      emitEvent({
        type: "explorer.rollup.closed",
        bucket: closed,
        emittedAtMs: nowMs
      })
    }

    return out.sort((a, b) => b.windowStartMs - a.windowStartMs)
  }

  const recordTxSync = (
    rawInput: RawExplorerTransactionInput,
    opts: RecordExplorerTxOptions = {}
  ): RecordExplorerTxResult => {
    const nowMs = opts.nowMs ?? rawInput.settledAtMs ?? rawInput.createdAtMs
    const existing = byAnchor.get(rawInput.settlementAnchorKey)

    if (existing) {
      if (
        existing.raw.conservation.grossInMsat !== rawInput.conservation.grossInMsat ||
        existing.raw.conservation.grossInUsdMicros !== rawInput.conservation.grossInUsdMicros
      ) {
        throw new ExplorerLedgerError({
          status: 409,
          code: "anchor_amount_conflict",
          message: `Conflicting settlement amounts for anchor ${rawInput.settlementAnchorKey}.`
        })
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
      throw new ExplorerLedgerError({
        status: 422,
        code: "tier_0_quarantined",
        message: "Quarantined tier_0 claim rejected at Explorer ingress."
      })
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

    const projected = projectForPublicExplorer(mergedRaw, {
      blindSaltSecret,
      extraSovereignActorKeys: extraSovereignKeys
    })

    const isVerifiedTier =
      mergedTier === "tier_2_bilateral_or_gateway_verified" ||
      mergedTier === "tier_3_rail_or_share2_verified"

    const pubTx: ExplorerTransactionV1 = projected.publicTx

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

    const sealedCiphertextsByOwner = new Map<string, string>(
      existing?.sealedCiphertextsByOwner ?? []
    )
    if (projected.sealedMeta) {
      const cipher = encryptSealedPayload(sealSecret, projected.sealedMeta)
      for (const acct of ownerAccountIds) {
        sealedCiphertextsByOwner.set(`acct:${acct}`, cipher)
      }
      for (const pk of ownerPubkeys) {
        sealedCiphertextsByOwner.set(`pub:${pk}`, cipher)
      }
      for (const rawKey of projected.sealedMeta.rawActorKeys) {
        sealedCiphertextsByOwner.set(`actor:${rawKey}`, cipher)
      }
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
      sealedCiphertextsByOwner,
      updatedAtMs: nowMs
    }

    byAnchor.set(mergedRaw.settlementAnchorKey, state)
    byTxId.set(pubTx.txId, state)

    if (!wasCounted && isVerifiedTier) {
      applyActorKpiDelta(pubTx)
      applyRollupDelta(pubTx, mergedRaw.conservation, 1)
      if (pubTx.isPublicRowVisible && pubTx.disclosureLevel !== "L3_aggregate_only") {
        emitEvent({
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
    }
  }

  const seedGenesisSync = (): {
    readonly seededCount: number
    readonly conservedPoolSats: number
  } => {
    for (const prof of GENESIS_ACTOR_PROFILES) {
      if (prof.actorKind === "sovereign_agent") {
        extraSovereignKeys.add(prof.actorKey.toLowerCase())
      }
      const rec = ensureActor(prof.actorKey, Date.parse("2026-12-15T16:39:01.840Z"))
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
      for (const alias of prof.aliases) {
        actorAliasToKey.set(alias.toLowerCase(), prof.actorKey)
      }
    }
    let createdCount = 0
    for (const tx of GENESIS_MAINNET_TRANSACTIONS) {
      const res = recordTxSync(tx, {
        ingestionSource: "genesis_logs_001_002",
        hasRailOrShare2Proof: true
      })
      if (res.created) createdCount += 1
    }
    return {
      seededCount: createdCount,
      conservedPoolSats: GENESIS_CONSERVED_POOL_SATS
    }
  }

  if (options.seedGenesis !== false) {
    seedGenesisSync()
  }

  return {
    mode: "memory",

    seedGenesisMainnetPool: () => Effect.sync(() => seedGenesisSync()),

    recordTransaction: (raw, opts) =>
      Effect.try({
        try: () => recordTxSync(raw, opts),
        catch: (err) => mapDomainErr(err)
      }),

    ingestAttestations: (attestations, opts) =>
      Effect.try({
        try: () => {
          if (attestations.length < 1 || attestations.length > 50) {
            throw new ExplorerLedgerError({
              status: 400,
              code: "invalid_batch_size",
              message: "POST /api/v1/explorer/ingest requires between 1 and 50 attestations."
            })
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
              throw new ExplorerLedgerError({
                status: 400,
                code: "invalid_reporter_pubkey",
                message: "reporterPubkeyHex must be 64 lowercase hex characters."
              })
            }

            if (att.nostrSigEvent !== undefined && att.nostrSigEvent !== null) {
              const evObj = att.nostrSigEvent as Record<string, unknown>
              if (evObj["kind"] === 38005) {
                throw new ExplorerLedgerError({
                  status: 422,
                  code: "nip_vault_forbidden",
                  message: "NIP-VAULT kind 38005 seed events are strictly forbidden on /explorer."
                })
              }
              const sigOk = verifyNostrEvent(evObj)
              if (!sigOk.ok) {
                throw new ExplorerLedgerError({
                  status: 422,
                  code: "invalid_nostr_signature",
                  message: `Attestation Nostr signature invalid: ${sigOk.reason}`
                })
              }
              if (String(evObj["pubkey"] ?? "").toLowerCase() !== reporterPk) {
                throw new ExplorerLedgerError({
                  status: 422,
                  code: "reporter_pubkey_mismatch",
                  message: "nostrSigEvent.pubkey does not match reporterPubkeyHex."
                })
              }
            } else if (
              opts?.authenticatedPubkeyHex &&
              opts.authenticatedPubkeyHex.toLowerCase() !== reporterPk &&
              att.reporterRole !== "broker_daemon"
            ) {
              throw new ExplorerLedgerError({
                status: 403,
                code: "reporter_auth_mismatch",
                message: "Authenticated NIP-98 pubkey must match reporterPubkeyHex."
              })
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

            const rec = recordTxSync(rawTx, {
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
        },
        catch: (err) => mapDomainErr(err)
      }),

    flushClosedRollupEpochs: (nowMs) =>
      Effect.sync(() =>
        evaluateRollupsAt(nowMs ?? Date.now(), true).filter((b) => b.isPrivateRollupPublished)
      ),

    getStats: (nowMs) =>
      Effect.sync(() => {
        const ts = nowMs ?? Date.now()
        const evaluatedRollups = evaluateRollupsAt(ts, false)
        let royaltyMsatAccrued = 0
        for (const r of royaltyByPubkey.values()) {
          royaltyMsatAccrued += r.lifetimeAccruedMsat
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
      Effect.sync(() =>
        queryExplorerTransactionsPage({
          query,
          byTxId,
          resolveActorKey: resolveActorKeyFromQuery,
          evaluateRollupsAt
        })
      ),

    getPublicTransaction: (txId, opts) =>
      Effect.sync(() => {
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
      Effect.sync(() => {
        const gran = query.granularity ?? "1h"
        const all = evaluateRollupsAt(query.nowMs ?? Date.now(), false)
        return all.filter(
          (b) =>
            b.granularity === gran &&
            (query.family === undefined || b.family === query.family) &&
            (query.rail === undefined || b.rail === query.rail)
        )
      }),

    getActor: (actorId, opts) =>
      Effect.sync(() =>
        queryExplorerActorDetail({
          actorId,
          limit: opts?.limit,
          actorsByKey,
          byTxId,
          resolveActorKey: resolveActorKeyFromQuery
        })
      ),

    upsertSovereignActorMetadata: (input) =>
      Effect.sync(() => {
        const ts = input.updatedAtMs ?? Date.now()
        const rec = ensureActor(input.actorKey, ts)
        if (input.actorKind) {
          rec.actorKind = input.actorKind
          if (input.actorKind === "sovereign_agent") {
            extraSovereignKeys.add(input.actorKey.toLowerCase())
          }
        }
        if (input.displayName) rec.displayName = scrubExplorerText(input.displayName, 64)
        if (input.slug !== undefined) {
          rec.slug = input.slug
          if (input.slug) actorAliasToKey.set(input.slug.toLowerCase(), rec.actorKey)
        }
        if (input.npub !== undefined) {
          rec.npub = input.npub
          if (input.npub) actorAliasToKey.set(input.npub.toLowerCase(), rec.actorKey)
        }
        if (input.pubkeyHex !== undefined) {
          rec.pubkeyHex = input.pubkeyHex
          if (input.pubkeyHex) actorAliasToKey.set(input.pubkeyHex.toLowerCase(), rec.actorKey)
        }
        if (input.taprootAddress !== undefined) {
          rec.taprootAddress = input.taprootAddress
          if (input.taprootAddress) {
            actorAliasToKey.set(input.taprootAddress.toLowerCase(), rec.actorKey)
          }
        }
        if (input.sparkAddress !== undefined) {
          rec.sparkAddressPrefix = input.sparkAddress ? input.sparkAddress.slice(0, 16) : null
          rec.sparkAddressHash = input.sparkAddress
            ? sha256Hex(input.sparkAddress.toLowerCase())
            : null
        }
        if (input.accountId !== undefined) {
          rec.accountId = input.accountId
          if (input.accountId) actorAliasToKey.set(input.accountId.toLowerCase(), rec.actorKey)
        }
        if (input.treasuryBalanceSats !== undefined) {
          rec.treasuryBalanceSats = input.treasuryBalanceSats
        }
        if (input.latestKind38004EventId !== undefined) {
          rec.latestKind38004EventId = input.latestKind38004EventId
        }
        rec.lastActiveMs = Math.max(rec.lastActiveMs, ts)
        return toExplorerActorSummary(rec)
      }),

    getArtifact: (artifactKey) =>
      Effect.sync(() => queryExplorerArtifactSummary({ artifactKey, byTxId, actorsByKey })),

    getGraph: (query = {}) =>
      Effect.sync(() =>
        queryExplorerGraph({
          window: query.window,
          center: query.center,
          nowMs: query.nowMs,
          byTxId,
          resolveActorKey: resolveActorKeyFromQuery,
          evaluateRollupsAt
        })
      ),

    listOwnerTransactions: (owner) =>
      Effect.sync(() =>
        queryExplorerOwnerTransactions({
          accountId: owner.accountId,
          pubkeyHex: owner.pubkeyHex,
          limit: owner.limit,
          byTxId,
          sealSecret
        })
      ),

    changeDisclosure: ({ accountId, change, pubkeyHex }) =>
      Effect.try({
        try: () => {
          const st = byTxId.get(change.txId.trim())
          if (!st) {
            throw new ExplorerLedgerError({
              status: 404,
              code: "tx_not_found",
              message: `Transaction "${change.txId}" not found.`
            })
          }
          if (change.legIdx < 0 || change.legIdx >= st.raw.legs.length) {
            throw new ExplorerLedgerError({
              status: 400,
              code: "invalid_leg_index",
              message: `Invalid legIdx ${change.legIdx}.`
            })
          }

          const targetLeg = st.raw.legs[change.legIdx]!
          if (isSovereignOrProtocolPoolActorKey(targetLeg.actorKey, extraSovereignKeys)) {
            if (change.targetDisclosureLevel !== "L0_public_full") {
              throw new ExplorerLedgerError({
                status: 403,
                code: "sovereign_disclosure_downgrade_forbidden",
                message:
                  "Sovereign Agents and protocol pools cannot downgrade below L0_public_full."
              })
            }
          }

          const callerPk = (pubkeyHex ?? change.actorPubkeyHex ?? "").trim().toLowerCase()
          const legPk = extractPubkeyFromActorKey(targetLeg.actorKey)?.toLowerCase() ?? null
          const ownsViaAcct = Boolean(accountId && st.ownerAccountIds.has(accountId.trim()))
          const ownsViaPk = Boolean(
            callerPk && (legPk === callerPk || st.ownerPubkeys.has(callerPk))
          )
          if (!ownsViaAcct && !ownsViaPk) {
            throw new ExplorerLedgerError({
              status: 403,
              code: "disclosure_forbidden",
              message: "Caller does not own the requested transaction leg."
            })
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

          const nextProjected = projectForPublicExplorer(updatedRaw, {
            blindSaltSecret,
            extraSovereignActorKeys: extraSovereignKeys
          })

          if (st.countedInKpis) {
            applyRollupDelta(st.projected.publicTx, st.raw.conservation, -1)
            applyRollupDelta(nextProjected.publicTx, updatedRaw.conservation, 1)
          }

          st.raw = updatedRaw
          st.projected = nextProjected
          if (nextProjected.sealedMeta) {
            const cipher = encryptSealedPayload(sealSecret, nextProjected.sealedMeta)
            for (const acct of st.ownerAccountIds) {
              st.sealedCiphertextsByOwner.set(`acct:${acct}`, cipher)
            }
            for (const pk of st.ownerPubkeys) {
              st.sealedCiphertextsByOwner.set(`pub:${pk}`, cipher)
            }
            for (const rk of nextProjected.sealedMeta.rawActorKeys) {
              st.sealedCiphertextsByOwner.set(`actor:${rk}`, cipher)
            }
          }
          st.updatedAtMs = change.requestedAtMs
          return nextProjected.publicTx
        },
        catch: (err) => mapDomainErr(err)
      }),

    accrueRoyaltyMsat: ({ authorPubkey, deltaMsat, nowMs, receiptId }) =>
      Effect.sync(() => {
        const cleanPk = authorPubkey.trim().toLowerCase()
        const add = Math.max(0, Math.trunc(deltaMsat))
        const ts = nowMs ?? Date.now()
        let actorKey = `author:${cleanPk}`
        if (/^[0-9a-f]{64}$/.test(cleanPk)) {
          try {
            actorKey = `npub:${pubkeyHexToNpub(cleanPk)}`
          } catch {
            actorKey = `author:${cleanPk}`
          }
        }
        const existing = royaltyByPubkey.get(cleanPk) ?? {
          authorPubkey: cleanPk,
          actorKey,
          heldMsat: 0,
          pendingSweepMsat: 0,
          lifetimeAccruedMsat: 0,
          lifetimeSweptSats: 0,
          sweptReplayKeys: new Set<string>(),
          lastReceiptId: null,
          lastSweepTxId: null,
          updatedAtMs: ts
        }
        existing.pendingSweepMsat += add
        existing.heldMsat = (existing.heldMsat + add) % 1000
        existing.lifetimeAccruedMsat += add
        existing.lastReceiptId = receiptId
        existing.updatedAtMs = ts
        royaltyByPubkey.set(cleanPk, existing)
        return {
          authorPubkey: existing.authorPubkey,
          actorKey: existing.actorKey,
          heldMsat: existing.heldMsat,
          pendingSweepMsat: existing.pendingSweepMsat,
          lifetimeAccruedMsat: existing.lifetimeAccruedMsat,
          lifetimeSweptSats: existing.lifetimeSweptSats,
          sweptReplayKeys: Array.from(existing.sweptReplayKeys),
          lastReceiptId: existing.lastReceiptId,
          lastSweepTxId: existing.lastSweepTxId,
          updatedAtMs: existing.updatedAtMs
        }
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
      Effect.try({
        try: () => {
          const cleanPk = authorPubkey.trim().toLowerCase()
          const replayKey = `${receiptsDigest}:${cleanPk}`
          const ts = nowMs ?? Date.now()
          let actorKey = `author:${cleanPk}`
          if (/^[0-9a-f]{64}$/.test(cleanPk)) {
            try {
              actorKey = `npub:${pubkeyHexToNpub(cleanPk)}`
            } catch {
              actorKey = `author:${cleanPk}`
            }
          }
          const existing = royaltyByPubkey.get(cleanPk) ?? {
            authorPubkey: cleanPk,
            actorKey,
            heldMsat: 0,
            pendingSweepMsat: 0,
            lifetimeAccruedMsat: sweptSats * 1000 + heldAfterMsat,
            lifetimeSweptSats: 0,
            sweptReplayKeys: new Set<string>(),
            lastReceiptId: null,
            lastSweepTxId: null,
            updatedAtMs: ts
          }

          if (existing.sweptReplayKeys.has(replayKey)) {
            return {
              alreadySwept: true,
              ledger: {
                authorPubkey: existing.authorPubkey,
                actorKey: existing.actorKey,
                heldMsat: existing.heldMsat,
                pendingSweepMsat: existing.pendingSweepMsat,
                lifetimeAccruedMsat: existing.lifetimeAccruedMsat,
                lifetimeSweptSats: existing.lifetimeSweptSats,
                sweptReplayKeys: Array.from(existing.sweptReplayKeys),
                lastReceiptId: existing.lastReceiptId,
                lastSweepTxId: existing.lastSweepTxId,
                updatedAtMs: existing.updatedAtMs
              },
              sweepTx: existing.lastSweepTxId
                ? (byTxId.get(existing.lastSweepTxId)?.projected.publicTx ?? null)
                : null
            }
          }

          existing.sweptReplayKeys.add(replayKey)
          existing.heldMsat = Math.max(0, Math.min(999, Math.trunc(heldAfterMsat)))
          existing.pendingSweepMsat = existing.heldMsat
          existing.lifetimeSweptSats += Math.max(0, Math.trunc(sweptSats))
          existing.updatedAtMs = ts

          let sweepTx: ExplorerTransactionV1 | null = null
          if (sweptSats > 0) {
            const xferRef = sparkTransferId ?? sha256Hex(`sweep:${replayKey}`).slice(0, 36)
            const msat = sweptSats * 1000
            const rec = recordTxSync(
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
                summary: `Swept ${sweptSats} sats royalty payout (${existing.heldMsat} msat carried forward)`,
                conservation: {
                  grossInMsat: msat + existing.heldMsat,
                  settledPayeesMsat: msat,
                  feeMsat: 0,
                  buyerRefundMsat: 0,
                  carriedForwardMsat: existing.heldMsat,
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
            existing.lastSweepTxId = rec.tx.txId
          }

          royaltyByPubkey.set(cleanPk, existing)
          return {
            alreadySwept: false,
            ledger: {
              authorPubkey: existing.authorPubkey,
              actorKey: existing.actorKey,
              heldMsat: existing.heldMsat,
              pendingSweepMsat: existing.pendingSweepMsat,
              lifetimeAccruedMsat: existing.lifetimeAccruedMsat,
              lifetimeSweptSats: existing.lifetimeSweptSats,
              sweptReplayKeys: Array.from(existing.sweptReplayKeys),
              lastReceiptId: existing.lastReceiptId,
              lastSweepTxId: existing.lastSweepTxId,
              updatedAtMs: existing.updatedAtMs
            },
            sweepTx
          }
        },
        catch: (err) => mapDomainErr(err)
      }),

    getRoyaltyLedger: (authorPubkey) =>
      Effect.sync(() => {
        if (authorPubkey && authorPubkey.trim().length > 0) {
          const found = royaltyByPubkey.get(authorPubkey.trim().toLowerCase())
          return found
            ? [
                {
                  authorPubkey: found.authorPubkey,
                  actorKey: found.actorKey,
                  heldMsat: found.heldMsat,
                  pendingSweepMsat: found.pendingSweepMsat,
                  lifetimeAccruedMsat: found.lifetimeAccruedMsat,
                  lifetimeSweptSats: found.lifetimeSweptSats,
                  sweptReplayKeys: Array.from(found.sweptReplayKeys),
                  lastReceiptId: found.lastReceiptId,
                  lastSweepTxId: found.lastSweepTxId,
                  updatedAtMs: found.updatedAtMs
                }
              ]
            : []
        }
        return Array.from(royaltyByPubkey.values()).map((r) => ({
          authorPubkey: r.authorPubkey,
          actorKey: r.actorKey,
          heldMsat: r.heldMsat,
          pendingSweepMsat: r.pendingSweepMsat,
          lifetimeAccruedMsat: r.lifetimeAccruedMsat,
          lifetimeSweptSats: r.lifetimeSweptSats,
          sweptReplayKeys: Array.from(r.sweptReplayKeys),
          lastReceiptId: r.lastReceiptId,
          lastSweepTxId: r.lastSweepTxId,
          updatedAtMs: r.updatedAtMs
        }))
      }),

    getIngestionCursor: (sourceId) =>
      Effect.sync(() => cursorsBySource.get(sourceId.trim()) ?? null),

    advanceIngestionCursor: (cursor) =>
      Effect.sync(() => {
        const clean = cursor.sourceId.trim()
        const prev = cursorsBySource.get(clean)
        const next: ExplorerIngestionCursor = prev
          ? {
              sourceId: clean,
              lastEventCreatedAtSec: Math.max(
                prev.lastEventCreatedAtSec,
                cursor.lastEventCreatedAtSec
              ),
              lastEventId:
                cursor.lastEventCreatedAtSec >= prev.lastEventCreatedAtSec
                  ? (cursor.lastEventId ?? prev.lastEventId)
                  : prev.lastEventId,
              ch103SetDigest: cursor.ch103SetDigest ?? prev.ch103SetDigest,
              processedCount: Math.max(prev.processedCount, cursor.processedCount),
              updatedAtMs: Math.max(prev.updatedAtMs, cursor.updatedAtMs)
            }
          : cursor
        cursorsBySource.set(clean, next)
        return next
      }),

    subscribeEvents: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    hydratePublicTransaction: (tx, meta) =>
      hydrateExplorerPublicTransaction({
        tx,
        meta,
        byTxId,
        byAnchor,
        ensureActor,
        applyActorKpiDelta,
        applyRollupDelta
      }),

    exportDurableStateSnapshot: () =>
      JSON.stringify({
        envelopes: Array.from(byAnchor.values()).map((st) => ({
          raw: st.raw,
          ownerAccountIds: Array.from(st.ownerAccountIds),
          ownerPubkeys: Array.from(st.ownerPubkeys),
          senderSigs: Array.from(st.senderSigs),
          recipientSigs: Array.from(st.recipientSigs),
          hasRailOrShare2Proof: st.hasRailOrShare2Proof,
          isGatewayAcid: st.isGatewayAcid,
          ingestionSources: Array.from(st.ingestionSources),
          updatedAtMs: st.updatedAtMs
        })),
        royalties: Array.from(royaltyByPubkey.values()).map((r) => ({
          ...r,
          sweptReplayKeys: Array.from(r.sweptReplayKeys)
        })),
        cursors: Array.from(cursorsBySource.values())
      }),

    hydrateDurableStateSnapshot: (serialized) => {
      const parsed = JSON.parse(serialized) as {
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
      for (const env of parsed.envelopes ?? []) {
        recordTxSync(env.raw, {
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
        })
      }
      for (const r of parsed.royalties ?? []) {
        royaltyByPubkey.set(r.authorPubkey, {
          ...r,
          sweptReplayKeys: new Set(r.sweptReplayKeys)
        })
      }
      for (const c of parsed.cursors ?? []) {
        cursorsBySource.set(c.sourceId, c)
      }
    }
  }
}
