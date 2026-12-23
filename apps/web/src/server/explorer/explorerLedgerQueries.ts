/**
 * Pure read/query projections over in-memory Explorer ledger state (`#15019` `EX-02`, `#15022` `EX-05`).
 */
import {
  CANONICAL_SOVEREIGN_AGENTS,
  computeExplorerPairKey,
  computeExplorerWindowBounds,
  EXPLORER_TX_FAMILIES,
  isSovereignOrProtocolPoolActorKey,
  type ExplorerActorSummary,
  type ExplorerArtifactSummary,
  type ExplorerRollupBucket,
  type ExplorerSealedMetaRecord,
  type ExplorerStatsSnapshot,
  type ExplorerTransactionLeg,
  type ExplorerTransactionV1,
  type ExplorerVerificationTier,
  type RawExplorerTransactionInput,
  type RawExplorerTransactionLegInput
} from "@openagentsinc/shared/explorer.ts"
import { pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  buildExplorerGraphPayload,
  shortActorLabel,
  type ExplorerGraphResponse
} from "./explorerGraphAndMarkdown.ts"
import {
  decryptSealedPayload,
  extractPubkeyFromActorKey,
  isRailProofPresent,
  type ExplorerActorDetail,
  type ExplorerTransactionsPage,
  type ExplorerTransactionsQuery,
  type MutableActorRecord,
  type StoredEnvelopeState
} from "./explorerLedgerTypes.ts"
import { GENESIS_CONSERVED_POOL_SATS } from "./genesisBackfillData.ts"

export const toExplorerActorSummary = (rec: MutableActorRecord): ExplorerActorSummary => ({
  actorKey: rec.actorKey,
  actorKind: rec.actorKind,
  displayName: rec.displayName,
  slug: rec.slug,
  npub: rec.npub,
  pubkeyHex: rec.pubkeyHex,
  taprootAddress: rec.taprootAddress,
  sparkAddressPrefix: rec.sparkAddressPrefix,
  linkedGithubHandle: rec.linkedGithubHandle,
  treasuryBalanceSats: rec.treasuryBalanceSats,
  totalSentSats: rec.totalSentSats,
  totalReceivedSats: rec.totalReceivedSats,
  totalEarnedSats: rec.totalEarnedSats,
  totalSpentUsdMicros: rec.totalSpentUsdMicros,
  totalEarnedUsdMicros: rec.totalEarnedUsdMicros,
  txCount: rec.txCount,
  lastActiveMs: rec.lastActiveMs
})

export const computeExplorerStatsSnapshot = (input: {
  readonly nowMs: number
  readonly byTxId: ReadonlyMap<string, StoredEnvelopeState>
  readonly evaluatedRollups: ReadonlyArray<ExplorerRollupBucket>
  readonly extraSovereignKeys: ReadonlySet<string>
  readonly royaltyMsatAccrued: number
}): ExplorerStatsSnapshot => {
  const { byTxId, evaluatedRollups, extraSovereignKeys, nowMs: ts, royaltyMsatAccrued } = input

  let itemizedTxCount = 0
  let itemizedBitcoinSats = 0
  let itemizedCloudUsdMicros = 0
  let tracesPurchasedCount = 0
  const perFamilyCounts: Record<string, number> = {}
  for (const fam of EXPLORER_TX_FAMILIES) perFamilyCounts[fam] = 0
  const activeNpubs = new Set<string>()
  const allVerifiedNpubs = new Set<string>()
  const activeSovereigns = new Set<string>()
  const cutoff24h = ts - 24 * 60 * 60 * 1000

  for (const st of byTxId.values()) {
    const tx = st.projected.publicTx
    if (!st.countedInKpis) continue
    if (tx.disclosureLevel !== "L3_aggregate_only") {
      itemizedTxCount += 1
      perFamilyCounts[tx.family] = (perFamilyCounts[tx.family] ?? 0) + 1
      if (tx.realBitcoinMoved) {
        itemizedBitcoinSats += Math.floor(st.raw.conservation.grossInMsat / 1000)
      }
      itemizedCloudUsdMicros += st.raw.conservation.grossInUsdMicros
      if (tx.txKind === "earn_trace_sale" && tx.status === "settled") {
        const tc = tx.work?.metrics?.["traceCount"]
        tracesPurchasedCount += typeof tc === "number" && tc > 0 ? tc : 1
      }
      for (const leg of tx.legs) {
        if (leg.actorKey.startsWith("npub:")) {
          allVerifiedNpubs.add(leg.actorKey)
          if (tx.settledAtMs >= cutoff24h) {
            activeNpubs.add(leg.actorKey)
          }
        }
        if (
          isSovereignOrProtocolPoolActorKey(leg.actorKey, extraSovereignKeys) &&
          !leg.actorKey.startsWith("pool:")
        ) {
          activeSovereigns.add(leg.actorKey)
        }
      }
    }
  }

  let privateRollupTxCount = 0
  let privateRollupBitcoinSats = 0
  let privateRollupCloudUsdMicros = 0
  const covered24hWindows = new Set<string>()
  for (const r of evaluatedRollups) {
    if (r.granularity === "24h" && r.isPrivateRollupPublished) {
      privateRollupTxCount += r.privateRollupTxCount
      privateRollupBitcoinSats += r.privateRollupSats
      privateRollupCloudUsdMicros += r.privateRollupUsdMicros
      perFamilyCounts[r.family] = (perFamilyCounts[r.family] ?? 0) + r.privateRollupTxCount
      covered24hWindows.add(`${r.windowStartMs}:${r.family}:${r.rail}`)
    }
  }
  for (const r of evaluatedRollups) {
    if (r.granularity === "1h" && r.isPrivateRollupPublished) {
      const b24 = computeExplorerWindowBounds(r.windowStartMs, "24h")
      if (!covered24hWindows.has(`${b24.windowStartMs}:${r.family}:${r.rail}`)) {
        privateRollupTxCount += r.privateRollupTxCount
        privateRollupBitcoinSats += r.privateRollupSats
        privateRollupCloudUsdMicros += r.privateRollupUsdMicros
        perFamilyCounts[r.family] = (perFamilyCounts[r.family] ?? 0) + r.privateRollupTxCount
      }
    }
  }

  return {
    generatedAtMs: ts,
    settledTxCount: itemizedTxCount + privateRollupTxCount,
    itemizedTxCount,
    privateRollupTxCount,
    settledBitcoinSats: itemizedBitcoinSats + privateRollupBitcoinSats,
    itemizedBitcoinSats,
    privateRollupBitcoinSats,
    settledCloudUsdMicros: itemizedCloudUsdMicros + privateRollupCloudUsdMicros,
    itemizedCloudUsdMicros,
    privateRollupCloudUsdMicros,
    royaltyMsatAccrued,
    tracesPurchasedCount,
    activeNpubs24h: activeNpubs.size > 0 ? activeNpubs.size : allVerifiedNpubs.size,
    activeSovereignAgents: Math.max(CANONICAL_SOVEREIGN_AGENTS.length, activeSovereigns.size),
    perFamilyCounts
  }
}

export const queryExplorerTransactionsPage = (input: {
  readonly query: ExplorerTransactionsQuery
  readonly byTxId: ReadonlyMap<string, StoredEnvelopeState>
  readonly resolveActorKey: (raw: string) => string | null
  readonly evaluateRollupsAt: (
    nowMs: number,
    emitOnNewClose: boolean
  ) => ReadonlyArray<ExplorerRollupBucket>
}): ExplorerTransactionsPage => {
  const { byTxId, evaluateRollupsAt, query, resolveActorKey } = input
  const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 50)))
  const cursorMs = query.cursor ? Number(query.cursor) : undefined
  const actorResolved = query.actor ? resolveActorKey(query.actor) ?? query.actor : undefined
  const cpResolved = query.counterparty
    ? resolveActorKey(query.counterparty) ?? query.counterparty
    : undefined
  const pairFilter =
    actorResolved && cpResolved ? computeExplorerPairKey(actorResolved, cpResolved) : null

  const matched: Array<ExplorerTransactionV1> = []
  for (const st of byTxId.values()) {
    const tx = st.projected.publicTx
    if (tx.disclosureLevel === "L3_aggregate_only") continue
    if (!tx.isPublicRowVisible && query.includeUnconfirmed !== true) continue
    if (cursorMs !== undefined && Number.isFinite(cursorMs) && tx.settledAtMs >= cursorMs) {
      continue
    }
    if (query.family && tx.family !== query.family) continue
    if (query.txKind && tx.txKind !== query.txKind) continue
    if (query.rail && tx.rail !== query.rail) continue
    if (query.disclosure && tx.disclosureLevel !== query.disclosure) continue
    if (query.realBitcoinOnly && !tx.realBitcoinMoved) continue
    if (query.artifact) {
      const artMatch =
        tx.work?.primaryArtifactKey === query.artifact ||
        tx.legs.some((l) => l.artifactKey === query.artifact)
      if (!artMatch) continue
    }
    if (pairFilter) {
      const hasPair = tx.legs.some(
        (l) => computeExplorerPairKey(l.actorKey, l.counterpartyActorKey) === pairFilter
      )
      if (!hasPair) continue
    } else if (actorResolved) {
      const hasActor = tx.legs.some((l) => l.actorKey === actorResolved)
      if (!hasActor) continue
    }
    matched.push(tx)
  }

  matched.sort((a, b) => b.settledAtMs - a.settledAtMs)
  const page = matched.slice(0, limit)
  const nextCursor =
    matched.length > limit && page.length > 0 ? String(page[page.length - 1]!.settledAtMs) : null

  const rollups = query.includeRollups
    ? evaluateRollupsAt(query.nowMs ?? Date.now(), false).filter(
        (r) => r.isPrivateRollupPublished
      )
    : undefined

  return {
    items: page,
    ...(rollups !== undefined ? { rollups } : {}),
    nextCursor,
    conservedGenesisPoolSats: GENESIS_CONSERVED_POOL_SATS
  }
}

export const queryExplorerActorDetail = (input: {
  readonly actorId: string
  readonly limit?: number | undefined
  readonly actorsByKey: ReadonlyMap<string, MutableActorRecord>
  readonly byTxId: ReadonlyMap<string, StoredEnvelopeState>
  readonly resolveActorKey: (raw: string) => string | null
}): ExplorerActorDetail | null => {
  const key = input.resolveActorKey(input.actorId)
  if (!key) return null
  const rec = input.actorsByKey.get(key)
  if (!rec) return null
  const maxRows = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 50)))

  const recentTransactions: Array<ExplorerTransactionV1> = []
  const recentLegs: Array<
    ExplorerTransactionLeg & { readonly txId: string; readonly settledAtMs: number }
  > = []
  const cpMap = new Map<string, { txCount: number; totalSats: number }>()

  const sortedStates = Array.from(input.byTxId.values()).sort(
    (a, b) => b.projected.publicTx.settledAtMs - a.projected.publicTx.settledAtMs
  )

  for (const st of sortedStates) {
    const tx = st.projected.publicTx
    if (!tx.isPublicRowVisible || tx.disclosureLevel === "L3_aggregate_only") continue
    const matchingLegs = tx.legs.filter((l) => l.actorKey === key)
    if (matchingLegs.length === 0) continue
    if (recentTransactions.length < maxRows) {
      recentTransactions.push(tx)
    }
    for (const leg of matchingLegs) {
      if (recentLegs.length < maxRows) {
        recentLegs.push({ ...leg, txId: tx.txId, settledAtMs: tx.settledAtMs })
      }
      const cp = leg.counterpartyActorKey
      if (cp && cp !== "redacted" && !cp.startsWith("anon_")) {
        const prev = cpMap.get(cp) ?? { txCount: 0, totalSats: 0 }
        prev.txCount += 1
        prev.totalSats += leg.amountSats ?? Math.floor((leg.amountMsat ?? 0) / 1000)
        cpMap.set(cp, prev)
      }
    }
  }

  const topCounterparties = Array.from(cpMap.entries())
    .map(([actorKey, v]) => ({
      actorKey,
      displayName: input.actorsByKey.get(actorKey)?.displayName ?? shortActorLabel(actorKey),
      txCount: v.txCount,
      totalSats: v.totalSats
    }))
    .sort((a, b) => b.totalSats - a.totalSats)
    .slice(0, 12)

  return {
    actor: toExplorerActorSummary(rec),
    latestKind38004EventId: rec.latestKind38004EventId,
    topCounterparties,
    authoredArtifacts: Array.from(rec.authoredArtifacts),
    recentTransactions,
    recentLegs
  }
}

export const queryExplorerArtifactSummary = (input: {
  readonly artifactKey: string
  readonly byTxId: ReadonlyMap<string, StoredEnvelopeState>
  readonly actorsByKey: ReadonlyMap<string, MutableActorRecord>
}): ExplorerArtifactSummary | null => {
  const clean = input.artifactKey.trim()
  if (!clean) return null
  let txCount = 0
  let totalSats = 0
  let totalMsat = 0
  let totalUsdMicros = 0
  let lastSettledAtMs = 0
  let workKind = "artifact"
  let label = clean
  const contribMap = new Map<
    string,
    {
      actorKey: string
      displayName: string
      role: ExplorerTransactionLeg["role"]
      shareBps: number
      earnedSats: number
      earnedMsat: number
      earnedUsdMicros: number
    }
  >()

  for (const st of input.byTxId.values()) {
    const tx = st.projected.publicTx
    if (!tx.isPublicRowVisible || tx.disclosureLevel === "L3_aggregate_only") continue
    const matchesWork = tx.work?.primaryArtifactKey === clean
    const matchingCreditLegs = tx.legs.filter(
      (l) =>
        l.direction === "credit" &&
        l.status === "settled" &&
        (l.artifactKey === clean || matchesWork)
    )
    if (!matchesWork && matchingCreditLegs.length === 0) continue

    txCount += 1
    lastSettledAtMs = Math.max(lastSettledAtMs, tx.settledAtMs)
    if (tx.work?.workKind) workKind = tx.work.workKind
    if (tx.work?.artifactLabel) label = tx.work.artifactLabel

    for (const leg of matchingCreditLegs) {
      const s = leg.amountSats ?? Math.floor((leg.amountMsat ?? 0) / 1000)
      const m = leg.amountMsat ?? s * 1000
      const u = leg.amountUsdMicros ?? 0
      totalSats += s
      totalMsat += m
      totalUsdMicros += u
      const cKey = `${leg.actorKey}:${leg.role}`
      const prev = contribMap.get(cKey) ?? {
        actorKey: leg.actorKey,
        displayName:
          input.actorsByKey.get(leg.actorKey)?.displayName ?? shortActorLabel(leg.actorKey),
        role: leg.role,
        shareBps: leg.shareBps,
        earnedSats: 0,
        earnedMsat: 0,
        earnedUsdMicros: 0
      }
      prev.shareBps = leg.shareBps
      prev.earnedSats += s
      prev.earnedMsat += m
      prev.earnedUsdMicros += u
      contribMap.set(cKey, prev)
    }
  }

  if (txCount === 0) return null
  return {
    artifactKey: clean,
    workKind,
    label,
    txCount,
    totalSats,
    totalMsat,
    totalUsdMicros,
    contributors: Array.from(contribMap.values()).sort(
      (a, b) => b.earnedMsat - a.earnedMsat || b.earnedUsdMicros - a.earnedUsdMicros
    ),
    lastSettledAtMs
  }
}

export const queryExplorerGraph = (input: {
  readonly window?: "24h" | "7d" | "all" | undefined
  readonly center?: string | null | undefined
  readonly nowMs?: number | undefined
  readonly byTxId: ReadonlyMap<string, StoredEnvelopeState>
  readonly resolveActorKey: (raw: string) => string | null
  readonly evaluateRollupsAt: (
    nowMs: number,
    emitOnNewClose: boolean
  ) => ReadonlyArray<ExplorerRollupBucket>
}): ExplorerGraphResponse => {
  const window = input.window ?? "all"
  const nowMs = input.nowMs ?? Date.now()
  const minMs =
    window === "24h"
      ? nowMs - 24 * 60 * 60 * 1000
      : window === "7d"
        ? nowMs - 7 * 24 * 60 * 60 * 1000
        : 0
  const centerRaw = input.center?.trim() || null
  const resolvedCenterActor = centerRaw ? input.resolveActorKey(centerRaw) : null

  const txs = Array.from(input.byTxId.values())
    .map((s) => s.projected.publicTx)
    .filter((tx) => {
      if (!tx.isPublicRowVisible || tx.disclosureLevel === "L3_aggregate_only") return false
      if (tx.settledAtMs < minMs) return false
      if (!centerRaw) return true
      if (tx.txId === centerRaw || tx.work?.primaryArtifactKey === centerRaw) return true
      const targetActor = resolvedCenterActor ?? centerRaw
      return tx.legs.some((l) => l.actorKey === targetActor || l.artifactKey === centerRaw)
    })
    .sort((a, b) => b.settledAtMs - a.settledAtMs)

  const rollups = input.evaluateRollupsAt(nowMs, false)
  return buildExplorerGraphPayload({
    window,
    center: centerRaw,
    transactions: txs,
    rollups
  })
}

export const queryExplorerOwnerTransactions = (input: {
  readonly accountId?: string | null | undefined
  readonly pubkeyHex?: string | null | undefined
  readonly limit?: number | undefined
  readonly byTxId: ReadonlyMap<string, StoredEnvelopeState>
  readonly sealSecret: string
}): ReadonlyArray<{
  readonly txId: string
  readonly publicTx: ExplorerTransactionV1
  readonly unredacted: ExplorerSealedMetaRecord | null
}> => {
  const acct = input.accountId?.trim() || null
  const pk = input.pubkeyHex?.trim().toLowerCase() || null
  const npubActor =
    pk && /^[0-9a-f]{64}$/.test(pk)
      ? (() => {
          try {
            return `npub:${pubkeyHexToNpub(pk)}`
          } catch {
            return null
          }
        })()
      : null
  const limit = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 50)))

  const out: Array<{
    readonly txId: string
    readonly publicTx: ExplorerTransactionV1
    readonly unredacted: ExplorerSealedMetaRecord | null
  }> = []

  const sorted = Array.from(input.byTxId.values()).sort(
    (a, b) => b.raw.settledAtMs - a.raw.settledAtMs
  )
  for (const st of sorted) {
    if (out.length >= limit) break
    const ownsByAcct = acct !== null && st.ownerAccountIds.has(acct)
    const ownsByPk = pk !== null && st.ownerPubkeys.has(pk)
    const ownsByLeg = npubActor !== null && st.raw.legs.some((l) => l.actorKey === npubActor)
    if (!ownsByAcct && !ownsByPk && !ownsByLeg) continue

    const cipher =
      (acct ? st.sealedCiphertextsByOwner.get(`acct:${acct}`) : undefined) ??
      (pk ? st.sealedCiphertextsByOwner.get(`pub:${pk}`) : undefined) ??
      (npubActor ? st.sealedCiphertextsByOwner.get(`actor:${npubActor}`) : undefined)
    const unredacted = cipher ? decryptSealedPayload(input.sealSecret, cipher) : null

    out.push({
      txId: st.projected.publicTx.txId,
      publicTx: st.projected.publicTx,
      unredacted
    })
  }
  return out
}

const VERIFICATION_TIER_RANK: Readonly<Record<ExplorerVerificationTier, number>> = {
  tier_0_quarantined: 0,
  tier_1_unilateral_signed_claim: 1,
  tier_2_bilateral_or_gateway_verified: 2,
  tier_3_rail_or_share2_verified: 3
}

export const hydrateExplorerPublicTransaction = (input: {
  readonly tx: ExplorerTransactionV1
  readonly meta?:
    | {
        readonly updatedAtMs?: number | undefined
        readonly ingestionSources?: ReadonlyArray<string> | undefined
      }
    | undefined
  readonly byTxId: Map<string, StoredEnvelopeState>
  readonly byAnchor: Map<string, StoredEnvelopeState>
  readonly ensureActor: (actorKey: string, atMs: number) => MutableActorRecord
  readonly applyActorKpiDelta: (pubTx: ExplorerTransactionV1) => void
  readonly applyRollupDelta: (
    pubTx: ExplorerTransactionV1,
    rawConservation: RawExplorerTransactionInput["conservation"],
    sign: 1 | -1
  ) => void
}): void => {
  const { applyActorKpiDelta, applyRollupDelta, byAnchor, byTxId, ensureActor, meta, tx } = input
  const incomingUpdatedAtMs = meta?.updatedAtMs ?? tx.settledAtMs
  const existing = byTxId.get(tx.txId) ?? byAnchor.get(tx.settlementAnchorKey)

  if (existing) {
    const existingTx = existing.projected.publicTx
    const existingRank = VERIFICATION_TIER_RANK[existingTx.verificationTier]
    const incomingRank = VERIFICATION_TIER_RANK[tx.verificationTier]
    if (incomingRank < existingRank) return
    if (incomingRank === existingRank) {
      if (incomingUpdatedAtMs < existing.updatedAtMs) return
      const unchanged =
        incomingUpdatedAtMs === existing.updatedAtMs &&
        existingTx.disclosureLevel === tx.disclosureLevel &&
        existingTx.status === tx.status &&
        existingTx.isPublicRowVisible === tx.isPublicRowVisible &&
        existingTx.summary === tx.summary &&
        existingTx.proofs.length === tx.proofs.length &&
        existingTx.legs.length === tx.legs.length &&
        existingTx.legs.every(
          (l, idx) =>
            l.legDisclosureLevel === tx.legs[idx]?.legDisclosureLevel &&
            l.actorKey === tx.legs[idx]?.actorKey &&
            l.amountSats === tx.legs[idx]?.amountSats
        )
      if (unchanged) return
    }
  }

  const sumMsat = (ls: ReadonlyArray<ExplorerTransactionLeg>): number =>
    ls.reduce(
      (acc, l) => acc + (l.amountMsat ?? (l.amountSats !== null ? l.amountSats * 1000 : 0)),
      0
    )
  const sumUsd = (ls: ReadonlyArray<ExplorerTransactionLeg>): number =>
    ls.reduce((acc, l) => acc + (l.amountUsdMicros ?? 0), 0)

  const debitLegs = tx.legs.filter((l) => l.direction === "debit")
  const creditLegs = tx.legs.filter((l) => l.direction === "credit")
  const feeLegs = tx.legs.filter((l) => l.direction === "fee")
  const refundLegs = tx.legs.filter((l) => l.direction === "refund")
  const grossInMsat = sumMsat(debitLegs)
  const settledPayeesMsat = sumMsat(creditLegs)
  const feeMsat = sumMsat(feeLegs)
  const buyerRefundMsat = sumMsat(refundLegs)

  const rawConservation =
    tx.conservation ??
    existing?.raw.conservation ?? {
      grossInMsat,
      settledPayeesMsat,
      feeMsat,
      buyerRefundMsat,
      carriedForwardMsat: Math.max(0, grossInMsat - settledPayeesMsat - feeMsat - buyerRefundMsat),
      grossInUsdMicros: sumUsd(debitLegs),
      settledPayeesUsdMicros: sumUsd(creditLegs),
      feeUsdMicros: sumUsd(feeLegs),
      buyerRefundUsdMicros: sumUsd(refundLegs),
      conserved: tx.conservationVerified
    }

  const rawLegs: ReadonlyArray<RawExplorerTransactionLegInput> = tx.legs.map((leg) => ({
    direction: leg.direction,
    actorKey: leg.actorKey,
    counterpartyActorKey: leg.counterpartyActorKey,
    legDisclosureLevel: leg.legDisclosureLevel,
    role: leg.role,
    shareBps: leg.shareBps,
    amountMsat: leg.amountMsat ?? (leg.amountSats !== null ? leg.amountSats * 1000 : 0),
    amountSats:
      leg.amountSats ?? (leg.amountMsat !== null ? Math.floor(leg.amountMsat / 1000) : 0),
    amountUsdMicros: leg.amountUsdMicros ?? 0,
    status: leg.status,
    workKind: leg.workKind,
    artifactKey: leg.artifactKey,
    memo: leg.memo
  }))

  const hydratedRaw: RawExplorerTransactionInput = {
    settlementAnchorKey: tx.settlementAnchorKey,
    parentTxId: tx.parentTxId,
    txKind: tx.txKind,
    status: tx.status,
    rail: tx.rail,
    primaryUnit: tx.primaryUnit,
    realBitcoinMoved: tx.realBitcoinMoved,
    verificationTier: tx.verificationTier,
    disclosureLevel: tx.disclosureLevel,
    createdAtMs: tx.createdAtMs,
    settledAtMs: tx.settledAtMs,
    summary: tx.summary,
    conservation: rawConservation,
    work: tx.work ?? {
      workKind: "transfer",
      primaryArtifactKey: null,
      artifactLabel: null
    },
    legs: rawLegs,
    proofs: tx.proofs
  }

  const ownerPubkeys = new Set<string>(existing?.ownerPubkeys ?? [])
  for (const leg of tx.legs) {
    const pk = extractPubkeyFromActorKey(leg.actorKey)
    if (pk) ownerPubkeys.add(pk.toLowerCase())
  }

  const isVerifiedTier =
    tx.verificationTier === "tier_2_bilateral_or_gateway_verified" ||
    tx.verificationTier === "tier_3_rail_or_share2_verified"
  const wasCounted = existing?.countedInKpis ?? false

  const sources = new Set<string>(existing?.ingestionSources ?? [])
  for (const src of meta?.ingestionSources ?? []) {
    if (src) sources.add(src)
  }
  if (sources.size === 0) sources.add("convex_hydrated")

  const state: StoredEnvelopeState = {
    raw: existing
      ? {
          ...existing.raw,
          status: tx.status,
          realBitcoinMoved: existing.raw.realBitcoinMoved || tx.realBitcoinMoved,
          verificationTier: tx.verificationTier,
          disclosureLevel: tx.disclosureLevel,
          settledAtMs: Math.max(existing.raw.settledAtMs, tx.settledAtMs),
          proofs: tx.proofs.length >= existing.raw.proofs.length ? tx.proofs : existing.raw.proofs
        }
      : hydratedRaw,
    projected: {
      publicTx: tx,
      sealedMeta: existing?.projected.sealedMeta ?? null,
      isPrivateRollupOnly: tx.disclosureLevel === "L3_aggregate_only"
    },
    ownerAccountIds: new Set<string>(existing?.ownerAccountIds ?? []),
    ownerPubkeys,
    senderSigs: new Set<string>(existing?.senderSigs ?? []),
    recipientSigs: new Set<string>(existing?.recipientSigs ?? []),
    hasRailOrShare2Proof:
      Boolean(existing?.hasRailOrShare2Proof) || isRailProofPresent(tx.proofs),
    isGatewayAcid: Boolean(existing?.isGatewayAcid),
    countedInKpis: wasCounted || isVerifiedTier,
    ingestionSources: sources,
    sealedCiphertextsByOwner: new Map<string, string>(existing?.sealedCiphertextsByOwner ?? []),
    updatedAtMs: Math.max(existing?.updatedAtMs ?? 0, incomingUpdatedAtMs)
  }

  byAnchor.set(tx.settlementAnchorKey, state)
  byTxId.set(tx.txId, state)

  if (!wasCounted && isVerifiedTier) {
    applyActorKpiDelta(tx)
    applyRollupDelta(tx, state.raw.conservation, 1)
  } else if (wasCounted && isVerifiedTier && existing) {
    if (existing.projected.publicTx.disclosureLevel !== tx.disclosureLevel) {
      applyRollupDelta(existing.projected.publicTx, existing.raw.conservation, -1)
      applyRollupDelta(tx, state.raw.conservation, 1)
    }
    for (const leg of tx.legs) {
      if (leg.actorKey !== "redacted" && !leg.actorKey.startsWith("anon_")) {
        ensureActor(leg.actorKey, tx.settledAtMs)
      }
    }
  }
}
