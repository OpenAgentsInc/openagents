import {
  CANONICAL_SOVEREIGN_AGENTS,
  projectForPublicExplorer,
  type ExplorerActorSummary,
  type ExplorerArtifactSummary,
  type ExplorerRollupBucket,
  type ExplorerTransactionV1
} from "@openagentsinc/shared/explorer.ts"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import {
  computeDataflowGraphLayout,
  DATAFLOW_GRAPH_INITIAL_STATE,
  DataflowGraphSpec
} from "./DataflowGraph.ts"
import {
  extractSafeExplorerEvidenceRefs,
  ExplorerActorSurface,
  ExplorerArtifactSurface,
  ExplorerOverviewSurface,
  ExplorerTxDetailSurface,
  formatExplorerConservationEquation,
  projectExplorerActorToDataflowGraph,
  projectExplorerArtifactToDataflowGraph,
  projectExplorerOverviewToDataflowGraph,
  projectExplorerToSplineTopology,
  projectExplorerTxToDataflowGraph,
  toSafeExplorerProofRef
} from "./explorer/index.ts"
import { countWords } from "./library/story.ts"
import { SPLINE_GRAPH_INITIAL_STATE } from "./SplineGraph.ts"

const ALICE = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "alice")!
const BOB = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "bob")!
const CAROL = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "carol")!
const DAVE = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "dave")!

const TS = 1_766_430_000_000

const makeVerifiedDaveTx = (): ExplorerTransactionV1 =>
  projectForPublicExplorer({
    settlementAnchorKey: "spark:0195f300-1111-7a00-8888-abcdef012345",
    txKind: "earn_trace_sale",
    status: "settled",
    rail: "spark_l2",
    primaryUnit: "sats",
    realBitcoinMoved: true,
    verificationTier: "tier_3_rail_or_share2_verified",
    disclosureLevel: "L0_public_full",
    createdAtMs: TS,
    settledAtMs: TS + 500,
    summary: "ATIF-v2.0 trace purchase",
    conservation: {
      grossInMsat: 25_000,
      settledPayeesMsat: 25_000,
      feeMsat: 0,
      buyerRefundMsat: 0,
      carriedForwardMsat: 0,
      grossInUsdMicros: 0,
      settledPayeesUsdMicros: 0,
      feeUsdMicros: 0,
      buyerRefundUsdMicros: 0,
      conserved: true
    },
    work: {
      workKind: "ATIF trace",
      primaryArtifactKey: "atif:coder-new-53d53110",
      artifactLabel: "atif:coder-new-53d53110"
    },
    legs: [
      {
        direction: "debit",
        actorKey: DAVE.actorKey,
        counterpartyActorKey: ALICE.actorKey,
        role: "trace_buyer",
        shareBps: 10_000,
        amountMsat: 25_000,
        amountSats: 25,
        amountUsdMicros: 0,
        status: "settled",
        workKind: "ATIF trace",
        artifactKey: "atif:coder-new-53d53110"
      },
      {
        direction: "credit",
        actorKey: ALICE.actorKey,
        counterpartyActorKey: DAVE.actorKey,
        role: "trace_seller",
        shareBps: 10_000,
        amountMsat: 25_000,
        amountSats: 25,
        amountUsdMicros: 0,
        status: "settled",
        workKind: "ATIF trace",
        artifactKey: "atif:coder-new-53d53110"
      }
    ],
    proofs: [
      {
        kind: "spark_transfer",
        ref: "spark:0195f300-1111-7a00-8888-abcdef012345",
        verifiedAtMs: TS + 500
      }
    ]
  }).publicTx

describe("explorerDataflowProjection & ExplorerSurface (#15023)", () => {
  it("enforces strict 'No Receipt, No Light' and rejects raw BOLT11, secrets, and paths", () => {
    expect(
      toSafeExplorerProofRef({
        kind: "spark_transfer",
        ref: "spark:0195f300-1111-7a00-8888-abcdef012345",
        verifiedAtMs: TS
      })
    ).toBe("spark:0195f300-1111-7a00-8888-abcdef012345")

    expect(
      toSafeExplorerProofRef({
        kind: "bolt11_preimage",
        ref: "a".repeat(64),
        verifiedAtMs: TS
      })
    ).toBe(`ln:${"a".repeat(64)}`)

    expect(
      toSafeExplorerProofRef({
        kind: "oa_credit_ledger_entry",
        ref: "led_0195f300",
        verifiedAtMs: TS
      })
    ).toBe("credit:led_0195f300")

    // Rejects raw BOLT11 invoices (even when prefixed with ln:), nsec, local paths, and emails
    expect(
      toSafeExplorerProofRef({
        kind: "bolt11_preimage",
        ref: "lnbc250n1p3xyz987654321",
        verifiedAtMs: TS
      })
    ).toBeNull()
    expect(
      toSafeExplorerProofRef({
        kind: "bolt11_preimage",
        ref: "ln:lnbc250n1p3xyz987654321",
        verifiedAtMs: TS
      })
    ).toBeNull()
    expect(
      toSafeExplorerProofRef({
        kind: "spark_transfer",
        ref: "/Users/alice/.openagents/wallet.db",
        verifiedAtMs: TS
      })
    ).toBeNull()
    expect(
      toSafeExplorerProofRef({
        kind: "oa_credit_ledger_entry",
        ref: "alice@openagents.com",
        verifiedAtMs: TS
      })
    ).toBeNull()

    const verified = makeVerifiedDaveTx()
    expect(extractSafeExplorerEvidenceRefs(verified)).toEqual([
      "spark:0195f300-1111-7a00-8888-abcdef012345"
    ])

    // tier_1 unilateral claims NEVER emit evidenceRefs -> status: "warn", flowRate: 0
    const tier1: ExplorerTransactionV1 = {
      ...verified,
      verificationTier: "tier_1_unilateral_signed_claim"
    }
    expect(extractSafeExplorerEvidenceRefs(tier1)).toEqual([])
    const tier1Spec = projectExplorerTxToDataflowGraph(tier1)
    const tier1Layout = computeDataflowGraphLayout(tier1Spec)
    for (const placedLink of tier1Layout.links) {
      expect(placedLink.status).toBe("warn")
      expect(placedLink.link.flowRate).toBe(0)
      expect(placedLink.flowing).toBe(false)
    }

    // tier_2 without dereferenceable proofs stays inactive (flowRate: 0)
    const noProofTx: ExplorerTransactionV1 = {
      ...verified,
      verificationTier: "tier_2_bilateral_or_gateway_verified",
      proofs: []
    }
    const noProofLayout = computeDataflowGraphLayout(projectExplorerTxToDataflowGraph(noProofTx))
    for (const placedLink of noProofLayout.links) {
      expect(placedLink.status).toBe("inactive")
      expect(placedLink.flowing).toBe(false)
    }
  })

  it("projects PA_VERDICT_STRIKE as blocked coral conduits and refunds/sweeps as feedback arcs", () => {
    const base = makeVerifiedDaveTx()
    const refundAndStrikeTx: ExplorerTransactionV1 = {
      ...base,
      txKind: "earn_trace_refund",
      legs: [
        base.legs[0]!,
        {
          ...base.legs[1]!,
          legIdx: 1,
          actorKey: BOB.actorKey,
          role: "diloco_worker",
          amountMsat: 0,
          amountSats: 0,
          shareBps: 0,
          status: "withheld_strike"
        },
        {
          ...base.legs[1]!,
          legIdx: 2,
          direction: "refund",
          actorKey: DAVE.actorKey,
          role: "buyer_refund",
          status: "settled"
        }
      ]
    }

    const spec = projectExplorerTxToDataflowGraph(refundAndStrikeTx)
    expect(Schema.decodeUnknownSync(DataflowGraphSpec)(spec).id).toContain(base.txId)

    const strikeLink = spec.links.find((l) => l.to.unitId === "payee:1")!
    expect(strikeLink.status).toBe("blocked")
    expect(strikeLink.flowRate).toBe(0)

    const feedbackLinks = spec.links.filter((l) => l.feedback === true)
    expect(feedbackLinks.length).toBeGreaterThanOrEqual(1)
    expect(feedbackLinks.some((l) => l.to.unitId === "payer:0")).toBe(true)

    const sweepTx: ExplorerTransactionV1 = {
      ...base,
      txKind: "author_royalty_sweep"
    }
    const sweepSpec = projectExplorerTxToDataflowGraph(sweepTx)
    expect(sweepSpec.links.some((l) => l.feedback === true)).toBe(true)
  })

  it("projects Overview composite groups (including L3 Confidential Rollup) and radial SplineGraph topology", () => {
    const daveTx = makeVerifiedDaveTx()
    const l2Tx = projectForPublicExplorer({
      settlementAnchorKey: "spark:0195f309-2222-7b00-9999-fedcba987654",
      txKind: "p2p_spark_transfer",
      status: "settled",
      rail: "spark_l2",
      primaryUnit: "sats",
      realBitcoinMoved: true,
      verificationTier: "tier_3_rail_or_share2_verified",
      disclosureLevel: "L0_public_full",
      createdAtMs: TS,
      settledAtMs: TS + 200,
      summary: "Private peer send",
      conservation: {
        grossInMsat: 30_000,
        settledPayeesMsat: 30_000,
        feeMsat: 0,
        buyerRefundMsat: 0,
        carriedForwardMsat: 0,
        grossInUsdMicros: 0,
        settledPayeesUsdMicros: 0,
        feeUsdMicros: 0,
        buyerRefundUsdMicros: 0,
        conserved: true
      },
      work: null,
      legs: [
        {
          direction: "debit",
          actorKey: CAROL.actorKey,
          counterpartyActorKey: "npub:npub1hiddenpeer0000000000000000000000000000000000000000",
          legDisclosureLevel: "L0_public_full",
          role: "peer_sender",
          shareBps: 10_000,
          amountMsat: 30_000,
          amountSats: 30,
          amountUsdMicros: 0,
          status: "settled",
          workKind: "Transfer",
          artifactKey: null
        },
        {
          direction: "credit",
          actorKey: "npub:npub1hiddenpeer0000000000000000000000000000000000000000",
          counterpartyActorKey: CAROL.actorKey,
          legDisclosureLevel: "L2_public_redacted",
          role: "peer_recipient",
          shareBps: 10_000,
          amountMsat: 30_000,
          amountSats: 30,
          amountUsdMicros: 0,
          status: "settled",
          workKind: "Transfer",
          artifactKey: null
        }
      ],
      proofs: [
        {
          kind: "spark_transfer",
          ref: "spark:0195f309-2222-7b00-9999-fedcba987654",
          verifiedAtMs: TS + 200
        }
      ]
    }).publicTx

    const rollup: ExplorerRollupBucket = {
      bucketKey: "1h:1766426400000:cloud_credits:oa_usd_credits",
      granularity: "1h",
      windowStartMs: TS - 3_600_000,
      windowEndMs: TS,
      family: "cloud_credits",
      txKind: "cloud_inference_or_sponsored_turn",
      rail: "oa_usd_credits",
      itemizedTxCount: 5,
      itemizedSats: 0,
      itemizedMsat: 0,
      itemizedUsdMicros: 500_000,
      privateRollupTxCount: 18,
      privateRollupSats: 0,
      privateRollupMsat: 0,
      privateRollupUsdMicros: 1_800_000,
      isPrivateRollupPublished: true
    }

    const overviewSpec = projectExplorerOverviewToDataflowGraph({
      transactions: [daveTx, l2Tx],
      rollups: [rollup]
    })
    expect(Schema.decodeUnknownSync(DataflowGraphSpec)(overviewSpec).units.length).toBeGreaterThan(4)
    expect(overviewSpec.units.some((u) => u.id === "group:sovereign")).toBe(true)
    expect(overviewSpec.units.some((u) => u.id === "group:confidential-rollup")).toBe(true)

    // Determinism check
    expect(
      projectExplorerOverviewToDataflowGraph({ transactions: [daveTx, l2Tx], rollups: [rollup] })
    ).toEqual(overviewSpec)

    // Spline topology collapses L2 redacted into Private peers and L3 into Confidential pool
    const topo = projectExplorerToSplineTopology([daveTx, l2Tx], undefined, [rollup])
    expect(topo.nodes.some((n) => n.label === "Private peers")).toBe(true)
    expect(topo.nodes.some((n) => n.label === "Confidential pool")).toBe(true)
    expect(topo.nodes.some((n) => n.label === "Dave")).toBe(true)
    expect(topo.edges.length).toBeGreaterThanOrEqual(2)
  })

  it("projects Actor and Artifact DataflowGraphSpecs and renders all 4 surfaces within Darklit inspector word budget (<= 35w)", async () => {
    const daveTx = makeVerifiedDaveTx()
    expect(formatExplorerConservationEquation(daveTx)).toBe("25 = 25 sats · Conserved")

    const actor: ExplorerActorSummary = {
      actorKey: DAVE.actorKey,
      actorKind: "sovereign_agent",
      displayName: "Dave",
      slug: "dave",
      npub: DAVE.npub,
      pubkeyHex: DAVE.pubkeyHex,
      taprootAddress: DAVE.taprootAddress,
      sparkAddressPrefix: DAVE.sparkAddress.slice(0, 18),
      linkedGithubHandle: null,
      treasuryBalanceSats: 475,
      totalSentSats: 25,
      totalReceivedSats: 500,
      totalEarnedSats: 500,
      totalSpentUsdMicros: 0,
      totalEarnedUsdMicros: 0,
      txCount: 2,
      lastActiveMs: TS
    }
    const actorSpec = projectExplorerActorToDataflowGraph(actor, daveTx.legs)
    expect(Schema.decodeUnknownSync(DataflowGraphSpec)(actorSpec).units.length).toBeGreaterThanOrEqual(2)

    const artifact: ExplorerArtifactSummary = {
      artifactKey: "cartridge:oa.zealot.select-splade.v1@9f8e7d6c",
      workKind: "ZCT1 cartridge",
      label: "select-splade",
      txCount: 12,
      totalSats: 14,
      totalMsat: 14_400,
      totalUsdMicros: 14_400,
      contributors: [
        {
          actorKey: CAROL.actorKey,
          displayName: "Carol",
          role: "cartridge_author",
          shareBps: 6_000,
          earnedSats: 8,
          earnedMsat: 8_640,
          earnedUsdMicros: 8_640
        },
        {
          actorKey: "redacted",
          displayName: "Redacted party",
          role: "trace_contributor",
          shareBps: 4_000,
          earnedSats: 5,
          earnedMsat: 5_760,
          earnedUsdMicros: 5_760
        }
      ],
      lastSettledAtMs: TS
    }
    const artSpec = projectExplorerArtifactToDataflowGraph(artifact)
    expect(Schema.decodeUnknownSync(DataflowGraphSpec)(artSpec).units).toHaveLength(4)

    const NoopMsg = UiSchema.TaggedEnum({ Noop: {} })
    const SurfaceHarness = Html.component({
      name: "ExplorerSurfaceTestHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({}),
      message: NoopMsg,
      restore: false
    }).make({
      init: () => ({}),
      update: { Noop: ($) => $.model },
      view: (h) =>
        h.div.children(
          ExplorerOverviewSurface(h, {
            viewMode: "dataflow",
            onViewModeChange: () => NoopMsg.Noop(),
            family: "all",
            onFamilyChange: () => NoopMsg.Noop(),
            searchQuery: "",
            onSearchInput: () => NoopMsg.Noop(),
            transactions: [daveTx],
            dataflowState: { ...DATAFLOW_GRAPH_INITIAL_STATE, selectedId: "source:dave" },
            onDataflowState: () => NoopMsg.Noop(),
            topologyState: SPLINE_GRAPH_INITIAL_STATE,
            onTopologyState: () => NoopMsg.Noop(),
            testId: "test-ov"
          }),
          ExplorerTxDetailSurface(h, {
            tx: daveTx,
            dataflowState: { ...DATAFLOW_GRAPH_INITIAL_STATE, selectedId: "gate:conservation" },
            onDataflowState: () => NoopMsg.Noop(),
            advancedOpen: true,
            onAdvancedOpenChange: () => NoopMsg.Noop(),
            testId: "test-tx"
          }),
          ExplorerActorSurface(h, {
            actor,
            legs: daveTx.legs,
            dataflowState: DATAFLOW_GRAPH_INITIAL_STATE,
            onDataflowState: () => NoopMsg.Noop(),
            advancedOpen: false,
            onAdvancedOpenChange: () => NoopMsg.Noop(),
            testId: "test-actor"
          }),
          ExplorerArtifactSurface(h, {
            artifact,
            dataflowState: DATAFLOW_GRAPH_INITIAL_STATE,
            onDataflowState: () => NoopMsg.Noop(),
            advancedOpen: false,
            onAdvancedOpenChange: () => NoopMsg.Noop(),
            testId: "test-art"
          })
        )
    })

    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(SurfaceHarness, {}))
    expect(html).toContain('data-testid="test-ov"')
    expect(html).toContain('data-testid="test-tx"')
    expect(html).toContain('data-testid="test-actor"')
    expect(html).toContain('data-testid="test-art"')
    expect(html).toContain("Who paid whom")
    expect(html).toContain("25 = 25 sats · Conserved")

    // Verify selected DataflowGraphInspector visible words <= 35w
    const inspectStart = html.indexOf('data-testid="test-ov-dataflow-inspect"')
    expect(inspectStart).toBeGreaterThan(0)
    const inspectSlice = html.slice(inspectStart, inspectStart + 1400)
    const cardEnd = inspectSlice.indexOf("</aside>")
    expect(cardEnd).toBeGreaterThan(0)
    expect(countWords(inspectSlice.slice(0, cardEnd + 8))).toBeLessThanOrEqual(35)
  })
})
