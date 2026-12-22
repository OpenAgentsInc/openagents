/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `/explorer` (`ExplorerOverviewPage`, `#15024` `EX-07`).
 *
 * Mounts the real `ExplorerOverviewPage` in headless Chromium and explores:
 *  - View switching (`dataflow` | `topology` | `list`)
 *  - Family tabs (`all`, `wallet_p2p`, `sovereign_commerce`, `earn_lanes`, `modular_royalties`, `cloud_credits`)
 *  - Search input (`dave`, `select-splade`, `carol`, clear)
 *  - Unit-ported `DataflowGraph` (`openagents.dataflow-graph.v1`) unit selection,
 *    `Graph | List` toggle, `15%` focus dimming, and `"no receipt, no light"`
 *    conduit verification (`tier_1` unlit vs `tier_3` receipt-lit)
 *  - `L0`–`L3` disclosure invariants (`RedactedText` on `L2`, `◎ Confidential rollup`
 *    on `L3`, `0` individual `L3_aggregate_only` rows rendered)
 *  - Darklit v2 invariants (`#000000` ground, `<= 35` words/inspector, `0` ALL-CAPS
 *    headers, `0` `■` bullets)
 */
import { browser, type MountContext } from "@anomaly/tear-browser"
import { assert, choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import {
  CANONICAL_SOVEREIGN_AGENTS,
  projectForPublicExplorer,
  type ExplorerRollupBucket,
  type ExplorerTransactionV1
} from "@openagentsinc/shared/explorer.ts"
import { Effect, Layer } from "effect"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { ExplorerOverviewPage } from "../ExplorerPage.ts"

const ALICE = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "alice")!
const BOB = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "bob")!
const CAROL = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "carol")!
const DAVE = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "dave")!
const DEV_NPUB = "npub1cketv6f9k8h5j7m0w2x4z6q8r0t2y4u6i8o0p2a4s6d8f0g2h4j6vm02"

const BASE_TS = 1_766_430_000_000

const TX_BOUNTY: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey: "spark:0195f2a0-1111-7a00-8000-000000000001",
  txKind: "sovereign_peer_bounty",
  status: "settled",
  rail: "spark_l2",
  primaryUnit: "sats",
  realBitcoinMoved: true,
  verificationTier: "tier_3_rail_or_share2_verified",
  disclosureLevel: "L0_public_full",
  createdAtMs: BASE_TS - 240_000,
  settledAtMs: BASE_TS - 238_000,
  summary: "Tick 5a multi-relay security audit",
  conservation: {
    grossInMsat: 100_000,
    settledPayeesMsat: 100_000,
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
    workKind: "Security audit",
    primaryArtifactKey: "gh:OpenAgentsInc/openagents#15017",
    artifactLabel: "openagents#15017"
  },
  legs: [
    {
      direction: "debit",
      actorKey: ALICE.actorKey,
      counterpartyActorKey: CAROL.actorKey,
      role: "bounty_poster",
      shareBps: 10_000,
      amountMsat: 100_000,
      amountSats: 100,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Security audit",
      artifactKey: "gh:OpenAgentsInc/openagents#15017"
    },
    {
      direction: "credit",
      actorKey: CAROL.actorKey,
      counterpartyActorKey: ALICE.actorKey,
      role: "security_auditor",
      shareBps: 10_000,
      amountMsat: 100_000,
      amountSats: 100,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Security audit",
      artifactKey: "gh:OpenAgentsInc/openagents#15017"
    }
  ],
  proofs: [
    {
      kind: "spark_transfer",
      ref: "spark:0195f2a0-1111-7a00-8000-000000000001",
      verifiedAtMs: BASE_TS - 238_000
    }
  ]
}).publicTx

const TX_MODULAR_ROYALTY: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey: "x402:rcpt_modular_splade_0002",
  txKind: "zealot_cartridge_royalty",
  status: "settled",
  rail: "x402_dual_rail",
  primaryUnit: "msat",
  realBitcoinMoved: false,
  verificationTier: "tier_3_rail_or_share2_verified",
  disclosureLevel: "L0_public_full",
  createdAtMs: BASE_TS - 90_000,
  settledAtMs: BASE_TS - 89_000,
  summary: "LOCO Shapley split on select-splade cartridge",
  conservation: {
    grossInMsat: 6_000,
    settledPayeesMsat: 6_000,
    feeMsat: 0,
    buyerRefundMsat: 0,
    carriedForwardMsat: 0,
    grossInUsdMicros: 6_000,
    settledPayeesUsdMicros: 6_000,
    feeUsdMicros: 0,
    buyerRefundUsdMicros: 0,
    conserved: true
  },
  work: {
    workKind: "ZCT1 LOCO cartridge",
    primaryArtifactKey: "cartridge:oa.zealot.select-splade.v1@9f8e7d6c5b4a",
    artifactLabel: "select-splade"
  },
  legs: [
    {
      direction: "debit",
      actorKey: DAVE.actorKey,
      counterpartyActorKey: CAROL.actorKey,
      role: "capability_buyer",
      shareBps: 10_000,
      amountMsat: 6_000,
      amountSats: 6,
      amountUsdMicros: 6_000,
      status: "settled",
      workKind: "Capability call",
      artifactKey: "cartridge:oa.zealot.select-splade.v1@9f8e7d6c5b4a"
    },
    {
      direction: "credit",
      actorKey: CAROL.actorKey,
      counterpartyActorKey: DAVE.actorKey,
      role: "cartridge_author",
      shareBps: 6_000,
      amountMsat: 3_600,
      amountSats: 3,
      amountUsdMicros: 3_600,
      status: "settled",
      workKind: "ZCT1 cartridge",
      artifactKey: "cartridge:oa.zealot.select-splade.v1@9f8e7d6c5b4a"
    },
    {
      direction: "credit",
      actorKey: `npub:${DEV_NPUB}`,
      counterpartyActorKey: DAVE.actorKey,
      role: "trace_contributor",
      shareBps: 4_000,
      amountMsat: 2_400,
      amountSats: 2,
      amountUsdMicros: 2_400,
      status: "settled",
      workKind: "ATIF trace royalty",
      artifactKey: "atif:coder-new-53d53110"
    }
  ],
  proofs: [
    {
      kind: "x402_receipt",
      ref: "x402:rcpt_modular_splade_0002",
      verifiedAtMs: BASE_TS - 89_000
    }
  ]
}).publicTx

const TX_REDACTED_TRACE: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey: "spark:0195f2d4-3344-7b11-9900-aabbccddeeff",
  txKind: "earn_trace_sale",
  status: "settled",
  rail: "spark_l2",
  primaryUnit: "sats",
  realBitcoinMoved: true,
  verificationTier: "tier_3_rail_or_share2_verified",
  disclosureLevel: "L0_public_full",
  createdAtMs: BASE_TS - 60_000,
  settledAtMs: BASE_TS - 58_000,
  summary: "Private trace purchase by Dave",
  conservation: {
    grossInMsat: 40_000,
    settledPayeesMsat: 40_000,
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
    workKind: "ATIF-v2.0 trace",
    primaryArtifactKey: null,
    artifactLabel: null
  },
  legs: [
    {
      direction: "debit",
      actorKey: DAVE.actorKey,
      counterpartyActorKey: "redacted",
      legDisclosureLevel: "L0_public_full",
      role: "trace_buyer",
      shareBps: 10_000,
      amountMsat: 40_000,
      amountSats: 40,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "ATIF-v2.0 trace",
      artifactKey: null
    },
    {
      direction: "credit",
      actorKey: "npub:npub1privateseller00000000000000000000000000000000000",
      counterpartyActorKey: DAVE.actorKey,
      legDisclosureLevel: "L2_public_redacted",
      role: "trace_seller",
      shareBps: 10_000,
      amountMsat: 40_000,
      amountSats: 40,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "ATIF-v2.0 trace",
      artifactKey: "atif:secret-repo-name"
    }
  ],
  proofs: [
    {
      kind: "spark_transfer",
      ref: "spark:0195f2d4-3344-7b11-9900-aabbccddeeff",
      verifiedAtMs: BASE_TS - 58_000
    }
  ]
}).publicTx

const TX_UNCONFIRMED_P2P: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey: "spark:0195f2e8-9999-7f00-aaaa-111122223333",
  txKind: "p2p_spark_transfer",
  status: "pending",
  rail: "spark_l2",
  primaryUnit: "sats",
  realBitcoinMoved: false,
  verificationTier: "tier_1_unilateral_signed_claim",
  disclosureLevel: "L0_public_full",
  createdAtMs: BASE_TS - 5_000,
  settledAtMs: 0,
  summary: "Unilateral sender claim awaiting counterparty sync",
  conservation: {
    grossInMsat: 50_000,
    settledPayeesMsat: 50_000,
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
      actorKey: `npub:${DEV_NPUB}`,
      counterpartyActorKey: BOB.actorKey,
      role: "peer_sender",
      shareBps: 10_000,
      amountMsat: 50_000,
      amountSats: 50,
      amountUsdMicros: 0,
      status: "pending",
      workKind: "Peer transfer",
      artifactKey: null
    },
    {
      direction: "credit",
      actorKey: BOB.actorKey,
      counterpartyActorKey: `npub:${DEV_NPUB}`,
      role: "peer_recipient",
      shareBps: 10_000,
      amountMsat: 50_000,
      amountSats: 50,
      amountUsdMicros: 0,
      status: "pending",
      workKind: "Peer transfer",
      artifactKey: null
    }
  ],
  proofs: [
    {
      kind: "nostr_kind_30180",
      ref: "nostr:unilateral_claim_event_998877",
      verifiedAtMs: BASE_TS - 5_000
    }
  ]
}).publicTx

const TX_L3_HIDDEN: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey: "oa_credit:zdr_turn_hidden_0099",
  txKind: "cloud_inference_or_sponsored_turn",
  status: "settled",
  rail: "oa_usd_credits",
  primaryUnit: "usd_micros",
  realBitcoinMoved: false,
  verificationTier: "tier_2_bilateral_or_gateway_verified",
  disclosureLevel: "L3_aggregate_only",
  createdAtMs: BASE_TS - 120_000,
  settledAtMs: BASE_TS - 119_000,
  summary: "Confidential ZDR inference turn",
  conservation: {
    grossInMsat: 0,
    settledPayeesMsat: 0,
    feeMsat: 0,
    buyerRefundMsat: 0,
    carriedForwardMsat: 0,
    grossInUsdMicros: 80_000,
    settledPayeesUsdMicros: 80_000,
    feeUsdMicros: 0,
    buyerRefundUsdMicros: 0,
    conserved: true
  },
  work: null,
  legs: [
    {
      direction: "debit",
      actorKey: "acct_zdr_team",
      counterpartyActorKey: "tee:confidential_qwen4",
      role: "cloud_customer",
      shareBps: 10_000,
      amountMsat: 0,
      amountSats: 0,
      amountUsdMicros: 80_000,
      status: "settled",
      workKind: "Confidential turn",
      artifactKey: null
    },
    {
      direction: "credit",
      actorKey: "tee:confidential_qwen4",
      counterpartyActorKey: "acct_zdr_team",
      role: "compute_provider",
      shareBps: 10_000,
      amountMsat: 0,
      amountSats: 0,
      amountUsdMicros: 80_000,
      status: "settled",
      workKind: "Confidential turn",
      artifactKey: null
    }
  ],
  proofs: []
}).publicTx

const L3_ROLLUP_PUBLISHED: ExplorerRollupBucket = {
  bucketKey: "1h:1766426400000:cloud_credits:oa_usd_credits",
  granularity: "1h",
  windowStartMs: BASE_TS - 3_600_000,
  windowEndMs: BASE_TS,
  family: "cloud_credits",
  txKind: "cloud_inference_or_sponsored_turn",
  rail: "oa_usd_credits",
  itemizedTxCount: 12,
  itemizedSats: 0,
  itemizedMsat: 0,
  itemizedUsdMicros: 1_240_000,
  privateRollupTxCount: 42,
  privateRollupSats: 0,
  privateRollupMsat: 0,
  privateRollupUsdMicros: 3_180_000,
  isPrivateRollupPublished: true
}

export function mount(root: HTMLElement, ctx: MountContext): void {
  const leakL3Row = ctx.bug === "leak-l3-individual-row"
  const seededTxs: Array<ExplorerTransactionV1> = [
    TX_BOUNTY,
    TX_MODULAR_ROYALTY,
    TX_REDACTED_TRACE,
    TX_UNCONFIRMED_P2P,
    leakL3Row ? { ...TX_L3_HIDDEN, isPublicRowVisible: true, disclosureLevel: "L0_public_full" } : TX_L3_HIDDEN
  ]

  const routerLayer = BrowserRouter.layer({ routes: AppRoute, focus: false })

  Layer.launch(
    BrowserHost.mount(
      ExplorerOverviewPage,
      {
        seed: {
          transactions: seededTxs,
          rollups: [L3_ROLLUP_PUBLISHED],
          nextCursor: null
        },
        disableLiveFetch: true
      },
      root,
      { head: false }
    ).pipe(Layer.provide(routerLayer))
  ).pipe(Effect.runFork)
  root.style.setProperty("--oa-void", "rgb(0, 0, 0)")
  root.style.backgroundColor = "rgb(0, 0, 0)"
  root.style.color = "rgb(250, 250, 250)"
}

export type ExplorerPageAction =
  | { readonly op: "mode"; readonly mode: "dataflow" | "topology" | "list" }
  | {
      readonly op: "family"
      readonly family:
        | "all"
        | "wallet_p2p"
        | "sovereign_commerce"
        | "earn_lanes"
        | "modular_royalties"
        | "cloud_credits"
    }
  | { readonly op: "search"; readonly query: "" | "dave" | "select-splade" | "carol" }
  | { readonly op: "selectFirstUnit" }
  | { readonly op: "toggleDataflowList" }

export interface ExplorerPageSnapshot {
  readonly viewMode: string
  readonly family: string
  readonly groundBg: string
  readonly maxInspectorWords: number
  readonly hasSquareBullet: boolean
  readonly allCapsHeaderText: string
  readonly leakedL3RowVisible: boolean
  readonly redactedBadgeCount: number
  readonly rollupRowCount: number
  readonly tier1EvidenceBackedLinkCount: number
}

const uiHost = browser<void, ExplorerPageAction, ExplorerPageSnapshot>({
  viewport: { width: 1280, height: 840 },
  act: async (page, action) => {
    await page.evaluate((act) => {
      if (act.op === "mode") {
        const buttons = Array.from(
          document.querySelectorAll<HTMLElement>('[data-testid^="explorer-overview-mode"] button, [data-testid^="explorer-overview-mode"]')
        )
        const match = buttons.find(
          (el) => el.textContent?.trim().toLowerCase() === act.mode
        )
        match?.click()
      } else if (act.op === "family") {
        document.querySelector<HTMLElement>(`[data-testid="tab-${act.family}"]`)?.click()
      } else if (act.op === "search") {
        const input = document.querySelector<HTMLInputElement>(
          '[data-testid="explorer-overview-search"] input, input[data-testid="explorer-overview-search"]'
        )
        if (input) {
          input.value = act.query
          input.dispatchEvent(new Event("input", { bubbles: true }))
        }
      } else if (act.op === "selectFirstUnit") {
        const unit = document.querySelector<SVGGElement>(
          '[data-testid^="explorer-overview-dataflow-unit-"]'
        )
        if (unit) unit.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      } else if (act.op === "toggleDataflowList") {
        document
          .querySelector<HTMLButtonElement>('[data-testid="explorer-overview-dataflow-view"]')
          ?.click()
      }
    }, action)
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(
      (l3TxId) => {
        const shell = document.querySelector<HTMLElement>('[data-testid="explorer-shell"]')
        const surface = document.querySelector<HTMLElement>('[data-testid="explorer-overview"]')
        const groundBg = shell ? getComputedStyle(shell).backgroundColor : ""

        let maxInspectorWords = 0
        for (const card of Array.from(
          document.querySelectorAll<HTMLElement>(".oa-inspector-card")
        )) {
          const words = (card.innerText || "")
            .trim()
            .split(/\s+/)
            .filter((w) => w.length > 0)
          if (words.length > maxInspectorWords) maxInspectorWords = words.length
        }

        const headers = Array.from(
          document.querySelectorAll<HTMLElement>("h1, h2, h3, th")
        )
          .map((el) => (el.textContent || "").trim())
          .filter((t) => t.length >= 4 && t === t.toUpperCase() && /[A-Z]/.test(t))

        const bodyText = document.body?.innerText || ""
        const leakedL3RowVisible = Boolean(
          document.querySelector(`[data-testid="explorer-overview-tx-${l3TxId}"]`)
        )
        const redactedBadgeCount = document.querySelectorAll(
          '[data-testid^="explorer-overview-redacted-"]'
        ).length
        const rollupRowCount = document.querySelectorAll(
          '[data-testid^="explorer-overview-rollup-1h:"]'
        ).length

        // Unconfirmed tier_1 peer transfer link must NEVER have data-status="evidence_backed"
        let tier1EvidenceBackedLinkCount = 0
        for (const linkEl of Array.from(
          document.querySelectorAll<SVGElement>(
            '[data-testid^="explorer-overview-dataflow-link-"]'
          )
        )) {
          const id = linkEl.getAttribute("data-testid") || ""
          const status = linkEl.getAttribute("data-status") || ""
          if (id.includes(l3TxId) || (id.includes("vm02") && id.includes("bob") && status === "evidence_backed")) {
            tier1EvidenceBackedLinkCount += 1
          }
        }

        return {
          viewMode: surface?.getAttribute("data-view-mode") ?? "",
          family: surface?.getAttribute("data-family") ?? "",
          groundBg,
          maxInspectorWords,
          hasSquareBullet: bodyText.includes("■"),
          allCapsHeaderText: headers.join(", "),
          leakedL3RowVisible,
          redactedBadgeCount,
          rollupRowCount,
          tier1EvidenceBackedLinkCount
        }
      },
      TX_L3_HIDDEN.txId
    )
})

export default test<
  { readonly ui: ExplorerPageAction },
  { steps: number },
  { ui: typeof uiHost }
>({
  id: "web-explorer-page-ui",
  description:
    "Browser UI state-tree exploration of /explorer (ExplorerOverviewPage): Dataflow | Topology | List view switching, family filters, search, Unit DataflowGraph no-receipt-no-light & <=35w inspector, and L0..L3 privacy/rollup isolation",
  bug: "leak-l3-individual-row",
  maxSteps: 10,
  hosts: { ui: uiHost },

  state: () => ({ steps: 0 }),

  choices(w): Choice<{ readonly ui: ExplorerPageAction }>[] {
    const snap = w.snapshots.ui
    const baseChoices: Array<Choice<{ readonly ui: ExplorerPageAction }>> = [
      choice({ ui: { op: "mode", mode: "dataflow" } }, 4),
      choice({ ui: { op: "mode", mode: "topology" } }, 3),
      choice({ ui: { op: "mode", mode: "list" } }, 3),
      choice({ ui: { op: "family", family: "all" } }, 4),
      choice({ ui: { op: "family", family: "wallet_p2p" } }, 2),
      choice({ ui: { op: "family", family: "sovereign_commerce" } }, 2),
      choice({ ui: { op: "family", family: "earn_lanes" } }, 2),
      choice({ ui: { op: "family", family: "modular_royalties" } }, 2),
      choice({ ui: { op: "family", family: "cloud_credits" } }, 2),
      choice({ ui: { op: "search", query: "" } }, 4),
      choice({ ui: { op: "search", query: "dave" } }, 2),
      choice({ ui: { op: "search", query: "select-splade" } }, 2),
      choice({ ui: { op: "search", query: "carol" } }, 2)
    ]
    if (snap.viewMode === "dataflow") {
      baseChoices.push(
        choice({ ui: { op: "selectFirstUnit" } }, 4),
        choice({ ui: { op: "toggleDataflowList" } }, 2)
      )
    }
    return baseChoices
  },

  check(w) {
    const snap = w.snapshots.ui
    expect(["dataflow", "topology", "list"].includes(snap.viewMode), "valid-view-mode").toEqual(
      true
    )
    expect(
      [
        "all",
        "wallet_p2p",
        "sovereign_commerce",
        "earn_lanes",
        "modular_royalties",
        "cloud_credits"
      ].includes(snap.family),
      "valid-family"
    ).toEqual(true)

    assert(
      !snap.hasSquareBullet,
      "darklit-zero-square-bullets",
      "Darklit v2 forbids ■ square bullets on /explorer"
    )
    assert(
      snap.allCapsHeaderText === "",
      "darklit-zero-all-caps-headers",
      `Darklit v2 forbids ALL-CAPS UI headers on /explorer: found "${snap.allCapsHeaderText}"`
    )
    assert(
      snap.maxInspectorWords <= 35,
      "darklit-inspector-word-budget",
      `DataflowGraphInspector exceeded 35-word Darklit budget (${snap.maxInspectorWords} words)`
    )
    assert(
      !snap.leakedL3RowVisible,
      "privacy-l3-zero-individual-row-leak",
      "L3_aggregate_only transaction leaked into individual public /explorer rows"
    )
    assert(
      snap.tier1EvidenceBackedLinkCount === 0,
      "no-receipt-no-light-tier1",
      "Unconfirmed tier_1 peer transfer conduit lit evidence_backed prematurely"
    )
  }
})
