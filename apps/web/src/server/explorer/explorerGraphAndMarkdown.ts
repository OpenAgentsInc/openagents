/**
 * Pure Unit-ported `DataflowGraph` (`openagents.dataflow-graph.v1`), radial `SplineGraph`
 * topology, and deterministic `.md` agent mirrors for `/explorer*` (`#15022` `EX-05`).
 *
 * Strict invariants:
 *   - Bounded graph (`<= 48` units/nodes, `<= 96` links/edges).
 *   - Evidence-bound lighting ("no receipt, no light"): verified conduits emit structured
 *     dereferenceable refs (`spark:...`, `nostr:...`, `x402:...`, `ln:...`, `oa_credit:...`).
 *   - Collapses `L1`/`L2` parties into `"Private peers"` and closed `L3` buckets into
 *     `"Confidential pool"` so topology never deanonymizes non-`L0` actors.
 */
import {
  EXPLORER_TX_KIND_LABELS,
  resolveKnownSovereignAgent,
  type ExplorerActorSummary,
  type ExplorerArtifactSummary,
  type ExplorerProofRef,
  type ExplorerRollupBucket,
  type ExplorerStatsSnapshot,
  type ExplorerTransactionV1
} from "@openagentsinc/shared/explorer.ts"

export const EXPLORER_DATAFLOW_SCHEMA_VERSION = "openagents.dataflow-graph.v1" as const
export const EXPLORER_MAX_GRAPH_UNITS = 48 as const
export const EXPLORER_MAX_GRAPH_LINKS = 96 as const

export interface ExplorerDataflowPin {
  readonly id: string
  readonly name: string
  readonly type: string
}

export interface ExplorerDataflowUnit {
  readonly id: string
  readonly label: string
  readonly subtitle?: string | undefined
  readonly kind?: "source" | "process" | "gate" | "composite" | "sink" | undefined
  readonly ring?: "idle" | "working" | "ok" | "alert" | "warn" | "info" | "current" | undefined
  readonly parent?: string | undefined
  readonly column?: number | undefined
  readonly inputs?: ReadonlyArray<ExplorerDataflowPin> | undefined
  readonly outputs?: ReadonlyArray<ExplorerDataflowPin> | undefined
  readonly datum?: ReadonlyArray<{
    readonly label: string
    readonly value: string | number | boolean
    readonly unit?: string | undefined
  }> | undefined
  readonly evidenceRefs?: ReadonlyArray<string> | undefined
}

export interface ExplorerDataflowLink {
  readonly id: string
  readonly label?: string | undefined
  readonly from: { readonly unitId: string; readonly pinId: string }
  readonly to: { readonly unitId: string; readonly pinId: string }
  readonly status?: "inactive" | "active" | "blocked" | "evidence_backed" | "warn" | undefined
  readonly feedback?: boolean | undefined
  readonly flowRate?: number | undefined
  readonly evidenceRefs?: ReadonlyArray<string> | undefined
}

export interface ExplorerDataflowGraphSpec {
  readonly schemaVersion: typeof EXPLORER_DATAFLOW_SCHEMA_VERSION
  readonly id: string
  readonly title: string
  readonly units: ReadonlyArray<ExplorerDataflowUnit>
  readonly links: ReadonlyArray<ExplorerDataflowLink>
}

export interface ExplorerTopologyNode {
  readonly id: string
  readonly label: string
  readonly ring?: "idle" | "working" | "ok" | "alert" | "warn" | "info" | "current" | undefined
  readonly kind?: "person" | "agent" | "thing" | undefined
  readonly group?: string | undefined
}

export interface ExplorerTopologyEdge {
  readonly from: string
  readonly to: string
}

export interface ExplorerGraphResponse {
  readonly window: "24h" | "7d" | "all"
  readonly center: string | null
  readonly dataflow: ExplorerDataflowGraphSpec
  readonly topology: {
    readonly nodes: ReadonlyArray<ExplorerTopologyNode>
    readonly edges: ReadonlyArray<ExplorerTopologyEdge>
  }
}

export const shortActorLabel = (actorKey: string): string => {
  const sov = resolveKnownSovereignAgent(actorKey)
  if (sov) return sov.displayName
  if (actorKey === "sovereign:compute_dvm") return "Compute DVM"
  if (actorKey === "sovereign:x402_compute_broker") return "X402 Broker"
  if (actorKey === "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02") {
    return "Psionic Code"
  }
  if (actorKey === "redacted" || actorKey.startsWith("anon_")) return "Private peers"
  if (actorKey.startsWith("npub:npub1")) {
    const npub = actorKey.slice(5)
    return `${npub.slice(0, 9)}…${npub.slice(-4)}`
  }
  if (actorKey.startsWith("acct_")) return actorKey.slice(0, 11)
  if (actorKey.startsWith("pool:")) return actorKey.slice(5).replace(/_/g, " ").slice(0, 20)
  if (actorKey.startsWith("external_btc:")) return "External BTC"
  return actorKey.slice(0, 20)
}

const proofToEvidenceRef = (proof: ExplorerProofRef): string => {
  switch (proof.kind) {
    case "spark_transfer":
      return `spark:${proof.ref}`
    case "bolt11_preimage":
      return `ln:${proof.ref}`
    case "bitcoin_l1_outpoint":
      return `btc:${proof.ref}`
    case "x402_capability_receipt":
      return `x402:${proof.ref}`
    case "oa_credit_ledger_entry":
      return `oa_credit:${proof.ref}`
    case "oa_gateway_usage_receipt":
      return `oa_receipt:${proof.ref}`
    default:
      return `nostr:${proof.ref}`
  }
}

const gateUnitForFamily = (family: ExplorerTransactionV1["family"]): {
  readonly id: string
  readonly label: string
} => {
  switch (family) {
    case "wallet_p2p":
    case "sovereign_commerce":
    case "earn_lanes":
      return { id: "gate-share2", label: "Share-2 Gate" }
    case "modular_royalties":
      return { id: "gate-quarantine", label: "Quarantine Gate" }
    case "cloud_credits":
      return { id: "gate-cloud", label: "Cloud Ledger" }
  }
}

export const buildExplorerGraphPayload = (input: {
  readonly window: "24h" | "7d" | "all"
  readonly center: string | null
  readonly transactions: ReadonlyArray<ExplorerTransactionV1>
  readonly rollups: ReadonlyArray<ExplorerRollupBucket>
}): ExplorerGraphResponse => {
  const unitsById = new Map<string, ExplorerDataflowUnit>()
  const links: Array<ExplorerDataflowLink> = []
  const topoNodesById = new Map<string, ExplorerTopologyNode>()
  const topoEdgeKeys = new Set<string>()
  const topoEdges: Array<ExplorerTopologyEdge> = []

  const ensureTopoNode = (actorKey: string): string => {
    const isPrivate =
      actorKey === "redacted" || actorKey.startsWith("anon_") || actorKey.startsWith("acct_")
    const id = isPrivate ? "private-peers" : actorKey
    if (!topoNodesById.has(id) && topoNodesById.size < EXPLORER_MAX_GRAPH_UNITS) {
      const sov = resolveKnownSovereignAgent(actorKey)
      topoNodesById.set(id, {
        id,
        label: isPrivate ? "Private peers" : shortActorLabel(actorKey),
        ring:
          input.center && id.toLowerCase().includes(input.center.toLowerCase())
            ? "current"
            : isPrivate
              ? "idle"
              : "ok",
        kind: sov || actorKey.startsWith("sovereign:") ? "agent" : isPrivate ? "thing" : "person",
        group: sov ? "sovereign" : isPrivate ? "private" : "ecosystem"
      })
    }
    return id
  }

  // Composite sink containers in Column 2
  unitsById.set("comp-sovereign", {
    id: "comp-sovereign",
    label: "Sovereign & Earn",
    kind: "composite",
    ring: "ok",
    column: 2
  })
  unitsById.set("comp-royalties", {
    id: "comp-royalties",
    label: "Module Stack",
    kind: "composite",
    ring: "info",
    column: 2
  })

  for (const tx of input.transactions.slice(0, 32)) {
    if (tx.disclosureLevel === "L3_aggregate_only") continue
    const evidence = tx.proofs.slice(0, 3).map(proofToEvidenceRef)
    const gate = gateUnitForFamily(tx.family)

    if (!unitsById.has(gate.id) && unitsById.size < EXPLORER_MAX_GRAPH_UNITS) {
      unitsById.set(gate.id, {
        id: gate.id,
        label: gate.label,
        kind: "gate",
        ring: "ok",
        column: 1,
        inputs: [{ id: "in", name: "in", type: tx.primaryUnit }],
        outputs: [{ id: "out", name: "out", type: tx.primaryUnit }],
        datum: [{ label: "Conservation", value: "10,000 bps" }],
        ...(evidence.length > 0 ? { evidenceRefs: evidence } : {})
      })
    }

    const debitLeg = tx.legs.find((l) => l.direction === "debit") ?? tx.legs[0]
    const creditLegs = tx.legs.filter((l) => l.direction !== "debit")
    if (!debitLeg) continue

    const payerPrivate =
      debitLeg.actorKey === "redacted" || debitLeg.actorKey.startsWith("anon_")
    const srcUnitId = `src:${payerPrivate ? "private-peers" : debitLeg.actorKey}`
    if (!unitsById.has(srcUnitId) && unitsById.size < EXPLORER_MAX_GRAPH_UNITS) {
      unitsById.set(srcUnitId, {
        id: srcUnitId,
        label: payerPrivate ? "Private peers" : shortActorLabel(debitLeg.actorKey),
        kind: "source",
        ring: payerPrivate ? "idle" : "ok",
        column: 0,
        outputs: [{ id: "out", name: tx.primaryUnit, type: tx.primaryUnit }],
        ...(evidence.length > 0 ? { evidenceRefs: evidence } : {})
      })
    }

    const isUnconfirmed = tx.verificationTier === "tier_1_unilateral_signed_claim"
    if (
      unitsById.has(srcUnitId) &&
      unitsById.has(gate.id) &&
      links.length < EXPLORER_MAX_GRAPH_LINKS
    ) {
      const inLinkId = `lnk:${tx.txId}:in`
      links.push({
        id: inLinkId,
        from: { unitId: srcUnitId, pinId: "out" },
        to: { unitId: gate.id, pinId: "in" },
        status: isUnconfirmed ? "warn" : evidence.length > 0 ? "evidence_backed" : "inactive",
        flowRate: isUnconfirmed ? 0 : Math.max(1, debitLeg.amountSats ?? 1),
        ...(isUnconfirmed || evidence.length === 0 ? {} : { evidenceRefs: evidence })
      })
    }

    const fromTopo = ensureTopoNode(debitLeg.actorKey)

    for (const cLeg of creditLegs) {
      const payeePrivate =
        cLeg.actorKey === "redacted" || cLeg.actorKey.startsWith("anon_")
      const sinkUnitId = `sink:${payeePrivate ? "private-peers" : cLeg.actorKey}`
      const parentId =
        tx.family === "modular_royalties" ? "comp-royalties" : "comp-sovereign"
      if (!unitsById.has(sinkUnitId) && unitsById.size < EXPLORER_MAX_GRAPH_UNITS) {
        unitsById.set(sinkUnitId, {
          id: sinkUnitId,
          label: payeePrivate ? "Private peers" : shortActorLabel(cLeg.actorKey),
          kind: "sink",
          parent: parentId,
          ring:
            cLeg.status === "withheld_strike"
              ? "alert"
              : tx.family === "modular_royalties"
                ? "info"
                : "ok",
          column: 2,
          inputs: [{ id: "in", name: cLeg.role, type: tx.primaryUnit }],
          ...(evidence.length > 0 ? { evidenceRefs: evidence } : {})
        })
      }

      const isRefundOrSweep =
        cLeg.role === "buyer_refund" ||
        tx.txKind === "earn_trace_refund" ||
        tx.txKind === "author_royalty_sweep"
      const isStrike = cLeg.status === "withheld_strike"

      if (
        unitsById.has(gate.id) &&
        unitsById.has(sinkUnitId) &&
        links.length < EXPLORER_MAX_GRAPH_LINKS
      ) {
        links.push({
          id: `lnk:${tx.txId}:${cLeg.legIdx}`,
          from: { unitId: gate.id, pinId: "out" },
          to: { unitId: sinkUnitId, pinId: "in" },
          status: isStrike
            ? "blocked"
            : isUnconfirmed
              ? "warn"
              : evidence.length > 0
                ? "evidence_backed"
                : "inactive",
          ...(isRefundOrSweep ? { feedback: true } : {}),
          flowRate: isStrike || isUnconfirmed ? 0 : Math.max(1, cLeg.amountSats ?? 1),
          ...(isUnconfirmed || evidence.length === 0 ? {} : { evidenceRefs: evidence })
        })
      }

      const toTopo = ensureTopoNode(cLeg.actorKey)
      if (fromTopo !== toTopo && topoEdges.length < EXPLORER_MAX_GRAPH_LINKS) {
        const ek = `${fromTopo}->${toTopo}`
        if (!topoEdgeKeys.has(ek)) {
          topoEdgeKeys.add(ek)
          topoEdges.push({ from: fromTopo, to: toTopo })
        }
      }
    }
  }

  // Fold published closed-epoch L3 rollups into a single Confidential pool node if present
  const publishedPrivateCount = input.rollups
    .filter((r) => r.isPrivateRollupPublished && r.privateRollupTxCount > 0)
    .reduce((acc, r) => acc + r.privateRollupTxCount, 0)
  if (publishedPrivateCount > 0 && unitsById.size < EXPLORER_MAX_GRAPH_UNITS) {
    unitsById.set("sink:confidential-pool", {
      id: "sink:confidential-pool",
      label: "Confidential pool",
      kind: "sink",
      ring: "info",
      column: 2,
      inputs: [{ id: "in", name: "rollup", type: "usd_micros" }],
      datum: [{ label: "Turns", value: publishedPrivateCount }]
    })
    if (topoNodesById.size < EXPLORER_MAX_GRAPH_UNITS) {
      topoNodesById.set("confidential-pool", {
        id: "confidential-pool",
        label: "Confidential pool",
        ring: "info",
        kind: "thing",
        group: "private"
      })
    }
  }

  // Prune empty composite containers so layout stays crisp
  const childParents = new Set(
    Array.from(unitsById.values())
      .map((u) => u.parent)
      .filter((p): p is string => typeof p === "string")
  )
  for (const compId of ["comp-sovereign", "comp-royalties"]) {
    if (!childParents.has(compId)) {
      unitsById.delete(compId)
    }
  }

  return {
    window: input.window,
    center: input.center,
    dataflow: {
      schemaVersion: EXPLORER_DATAFLOW_SCHEMA_VERSION,
      id: input.center ? `explorer-${input.center.slice(0, 24)}` : "explorer-overview",
      title: "Explorer",
      units: Array.from(unitsById.values()).slice(0, EXPLORER_MAX_GRAPH_UNITS),
      links: links.slice(0, EXPLORER_MAX_GRAPH_LINKS)
    },
    topology: {
      nodes: Array.from(topoNodesById.values()).slice(0, EXPLORER_MAX_GRAPH_UNITS),
      edges: topoEdges.slice(0, EXPLORER_MAX_GRAPH_LINKS)
    }
  }
}

const formatUsdMicros = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`

const formatTxAmountLabel = (tx: ExplorerTransactionV1): string => {
  if (tx.amountBand && !tx.conservation) return tx.amountBand
  if (tx.primaryUnit === "usd_micros") {
    return formatUsdMicros(tx.conservation?.grossInUsdMicros ?? 0)
  }
  if (tx.primaryUnit === "msat") {
    return `${(tx.conservation?.grossInMsat ?? 0).toLocaleString("en-US")} msat`
  }
  const sats = Math.floor((tx.conservation?.grossInMsat ?? 0) / 1000)
  return `${sats.toLocaleString("en-US")} sats`
}

export const renderExplorerOverviewMarkdown = (input: {
  readonly origin: string
  readonly stats: ExplorerStatsSnapshot
  readonly transactions: ReadonlyArray<ExplorerTransactionV1>
  readonly rollups: ReadonlyArray<ExplorerRollupBucket>
}): string => {
  const lines: Array<string> = [
    "# OpenAgents Transaction Explorer (`/explorer`)",
    "",
    `- **Settled Transactions:** ${input.stats.settledTxCount} (${input.stats.itemizedTxCount} itemized + ${input.stats.privateRollupTxCount} confidential rollup)`,
    `- **Settled Bitcoin Volume:** ${input.stats.settledBitcoinSats.toLocaleString("en-US")} sats (\`realBitcoinMoved: true\`)`,
    `- **Accrued Module Royalties:** ${input.stats.royaltyMsatAccrued.toLocaleString("en-US")} msat`,
    `- **Settled Cloud Credits:** ${formatUsdMicros(input.stats.settledCloudUsdMicros)}`,
    `- **Active Sovereign Agents:** ${input.stats.activeSovereignAgents} · **Traces Purchased:** ${input.stats.tracesPurchasedCount}`,
    `- **JSON API:** \`${input.origin}/api/v1/explorer/transactions\` · \`${input.origin}/api/v1/explorer/stats\` · \`${input.origin}/api/v1/explorer/graph\``,
    "",
    "## Recent Verified Settlements",
    "",
    "| Tx ID | Kind | Rail | Amount | Summary |",
    "| --- | --- | --- | ---: | --- |"
  ]
  for (const tx of input.transactions.slice(0, 25)) {
    lines.push(
      `| [\`${tx.txId}\`](${input.origin}/explorer/tx/${tx.txId}.md) | ${EXPLORER_TX_KIND_LABELS[tx.txKind]} | \`${tx.rail}\` | ${formatTxAmountLabel(tx)} | ${tx.summary} |`
    )
  }
  const pubRollups = input.rollups.filter(
    (r) => r.isPrivateRollupPublished && r.privateRollupTxCount > 0
  )
  if (pubRollups.length > 0) {
    lines.push("", "## Closed Confidential Rollup Buckets (`k >= 5`)", "")
    for (const r of pubRollups.slice(0, 10)) {
      lines.push(
        `- \`${r.bucketKey}\` (${r.granularity}): ${r.privateRollupTxCount} private turns · ${r.privateRollupSats} sats · ${formatUsdMicros(r.privateRollupUsdMicros)}`
      )
    }
  }
  lines.push("")
  return lines.join("\n")
}

export const renderExplorerTxMarkdown = (
  origin: string,
  tx: ExplorerTransactionV1
): string => {
  const lines: Array<string> = [
    `# ${EXPLORER_TX_KIND_LABELS[tx.txKind]} — \`${tx.txId}\``,
    "",
    `- **Anchor:** \`${tx.settlementAnchorKey}\``,
    `- **Family / Kind:** \`${tx.family}\` / \`${tx.txKind}\``,
    `- **Rail / Status:** \`${tx.rail}\` · \`${tx.status}\` · \`realBitcoinMoved: ${String(tx.realBitcoinMoved)}\``,
    `- **Verification / Disclosure:** \`${tx.verificationTier}\` · \`${tx.disclosureLevel}\` · \`conservationVerified: ${String(tx.conservationVerified)}\``,
    `- **Summary:** ${tx.summary}`,
    "",
    "## Who Got Paid For What (Legs)",
    "",
    "| # | Direction | Actor | Role | Share (bps) | Amount | Artifact |",
    "| ---: | --- | --- | --- | ---: | ---: | --- |"
  ]
  for (const leg of tx.legs) {
    const amt =
      leg.amountBand ??
      (tx.primaryUnit === "usd_micros"
        ? formatUsdMicros(leg.amountUsdMicros ?? 0)
        : tx.primaryUnit === "msat"
          ? `${leg.amountMsat ?? 0} msat`
          : `${leg.amountSats ?? 0} sats`)
    lines.push(
      `| ${leg.legIdx} | \`${leg.direction}\` | \`${leg.actorKey}\` | \`${leg.role}\` | ${leg.shareBps} | ${amt} | ${leg.artifactKey ? `\`${leg.artifactKey}\`` : "—"} |`
    )
  }
  lines.push("", "## Cryptographic Proofs", "")
  for (const p of tx.proofs) {
    lines.push(`- \`${p.kind}\`: \`${p.ref}\`${p.relayHint ? ` (${p.relayHint})` : ""}`)
  }
  lines.push("", `Back to Explorer: [\`${origin}/explorer.md\`](${origin}/explorer.md)`, "")
  return lines.join("\n")
}

export const renderExplorerActorMarkdown = (
  origin: string,
  actor: ExplorerActorSummary,
  recentTxs: ReadonlyArray<ExplorerTransactionV1>
): string => {
  const lines: Array<string> = [
    `# Actor — ${actor.displayName} (\`${actor.actorKey}\`)`,
    "",
    `- **Kind:** \`${actor.actorKind}\``,
    ...(actor.npub ? [`- **Nostr Identity (\`npub\`):** \`${actor.npub}\``] : []),
    ...(actor.taprootAddress ? [`- **Taproot Treasury:** \`${actor.taprootAddress}\``] : []),
    ...(actor.treasuryBalanceSats !== null
      ? [`- **Verified Treasury Balance:** ${actor.treasuryBalanceSats.toLocaleString("en-US")} sats`]
      : []),
    `- **Totals:** Sent ${actor.totalSentSats.toLocaleString("en-US")} sats · Received ${actor.totalReceivedSats.toLocaleString("en-US")} sats · Earned ${actor.totalEarnedSats.toLocaleString("en-US")} sats · Transactions ${actor.txCount}`,
    "",
    "## Recent Settlements",
    ""
  ]
  for (const tx of recentTxs.slice(0, 20)) {
    lines.push(
      `- [\`${tx.txId}\`](${origin}/explorer/tx/${tx.txId}.md) · ${EXPLORER_TX_KIND_LABELS[tx.txKind]} · ${formatTxAmountLabel(tx)} — ${tx.summary}`
    )
  }
  lines.push("", `Back to Explorer: [\`${origin}/explorer.md\`](${origin}/explorer.md)`, "")
  return lines.join("\n")
}

export const renderExplorerArtifactMarkdown = (
  origin: string,
  artifact: ExplorerArtifactSummary
): string => {
  const lines: Array<string> = [
    `# Artifact — ${artifact.label} (\`${artifact.artifactKey}\`)`,
    "",
    `- **Work Kind:** \`${artifact.workKind}\``,
    `- **Settlements:** ${artifact.txCount}`,
    `- **Cumulative Earned:** ${artifact.totalSats.toLocaleString("en-US")} sats (${artifact.totalMsat.toLocaleString("en-US")} msat) · ${formatUsdMicros(artifact.totalUsdMicros)}`,
    "",
    "## Contributors",
    "",
    "| Contributor | Role | Share (bps) | Earned Sats | Earned msat |",
    "| --- | --- | ---: | ---: | ---: |"
  ]
  for (const c of artifact.contributors) {
    lines.push(
      `| \`${c.actorKey}\` (${c.displayName}) | \`${c.role}\` | ${c.shareBps} | ${c.earnedSats} | ${c.earnedMsat} |`
    )
  }
  lines.push("", `Back to Explorer: [\`${origin}/explorer.md\`](${origin}/explorer.md)`, "")
  return lines.join("\n")
}
