// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import {
  CANONICAL_SOVEREIGN_AGENTS,
  projectForPublicExplorer,
  type ExplorerActorSummary,
  type ExplorerArtifactSummary
} from "@openagentsinc/shared/explorer.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import {
  ExplorerActorPage,
  ExplorerArtifactPage,
  ExplorerOverviewPage,
  ExplorerTxPage
} from "../client/pages/ExplorerPage.ts"

const ALICE = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "alice")!
const CAROL = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "carol")!
const DAVE = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "dave")!

const SAMPLE_TX = projectForPublicExplorer({
  settlementAnchorKey: "spark:0195f2a0-1111-7a00-8000-000000000001",
  txKind: "sovereign_peer_bounty",
  status: "settled",
  rail: "spark_l2",
  primaryUnit: "sats",
  realBitcoinMoved: true,
  verificationTier: "tier_3_rail_or_share2_verified",
  disclosureLevel: "L0_public_full",
  createdAtMs: 1_766_429_760_000,
  settledAtMs: 1_766_429_762_000,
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
      verifiedAtMs: 1_766_429_762_000
    }
  ]
}).publicTx

describe("EX-07: /explorer* AppRoute & Live Client Surfaces", () => {
  it("prints and matches /explorer, /explorer/tx/:txId, /explorer/actor/:actorId, and /explorer/artifact/:artifactKey", () => {
    assert.strictEqual(AppRoute.print(AppRoute.Explorer({})), "/explorer")
    assert.strictEqual(
      AppRoute.print(AppRoute.Explorer({ search: { family: "earn_lanes", q: "dave" } })),
      "/explorer?q=dave&family=earn_lanes"
    )
    assert.strictEqual(
      AppRoute.print(AppRoute.ExplorerTx({ params: { txId: SAMPLE_TX.txId } })),
      `/explorer/tx/${SAMPLE_TX.txId}`
    )
    assert.strictEqual(
      AppRoute.print(AppRoute.ExplorerActor({ params: { actorId: "dave" } })),
      "/explorer/actor/dave"
    )
    assert.strictEqual(
      AppRoute.print(
        AppRoute.ExplorerArtifact({
          params: { artifactKey: "cartridge:oa.zealot.select-splade.v1" }
        })
      ),
      "/explorer/artifact/cartridge%3Aoa.zealot.select-splade.v1"
    )
  })

  it.effect("renders ExplorerOverviewPage, ExplorerTxPage, ExplorerActorPage, and ExplorerArtifactPage cleanly", () =>
    Effect.gen(function* () {
      const overview = yield* HtmlPlay.make(ExplorerOverviewPage, {
        seed: { transactions: [SAMPLE_TX], nextCursor: null },
        disableLiveFetch: true
      })
      yield* TestHost.settle
      yield* overview.expect(Locator.testId("explorer-overview")).toExist()
      yield* overview.expect(Locator.testId("explorer-overview-stage-dataflow")).toExist()
      yield* overview.click(Locator.testId("tab-sovereign_commerce"))
      yield* overview.expect(Locator.testId(`explorer-overview-tx-${SAMPLE_TX.txId}`)).toExist()

      const txPlay = yield* HtmlPlay.make(ExplorerTxPage, {
        txId: SAMPLE_TX.txId,
        seedTx: SAMPLE_TX
      })
      yield* TestHost.settle
      yield* txPlay.expect(Locator.testId("explorer-tx-detail")).toExist()
      yield* txPlay.expect(Locator.testId("explorer-tx-detail-legs")).toExist()

      const actorSummary: ExplorerActorSummary = {
        actorKey: DAVE.actorKey,
        actorKind: "sovereign_agent",
        displayName: "Dave",
        slug: "dave",
        npub: DAVE.npub,
        pubkeyHex: DAVE.pubkeyHex,
        taprootAddress: DAVE.taprootAddress,
        sparkAddressPrefix: DAVE.sparkAddress.slice(0, 20),
        linkedGithubHandle: null,
        treasuryBalanceSats: 475,
        totalSentSats: 65,
        totalReceivedSats: 540,
        totalEarnedSats: 540,
        totalSpentUsdMicros: 0,
        totalEarnedUsdMicros: 0,
        txCount: 4,
        lastActiveMs: 1_766_429_762_000
      }
      const actorPlay = yield* HtmlPlay.make(ExplorerActorPage, {
        actorId: "dave",
        seedActor: actorSummary,
        seedLegs: SAMPLE_TX.legs
      })
      yield* TestHost.settle
      yield* actorPlay.expect(Locator.testId("explorer-actor")).toExist()

      const artifactSummary: ExplorerArtifactSummary = {
        artifactKey: "cartridge:oa.zealot.select-splade.v1",
        workKind: "ZCT1 LOCO cartridge",
        label: "select-splade",
        txCount: 12,
        totalSats: 24,
        totalMsat: 24_000,
        totalUsdMicros: 24_000,
        contributors: [
          {
            actorKey: CAROL.actorKey,
            displayName: "Carol",
            role: "cartridge_author",
            shareBps: 10_000,
            earnedSats: 24,
            earnedMsat: 24_000,
            earnedUsdMicros: 24_000
          }
        ],
        lastSettledAtMs: 1_766_429_762_000
      }
      const artPlay = yield* HtmlPlay.make(ExplorerArtifactPage, {
        artifactKey: artifactSummary.artifactKey,
        seedArtifact: artifactSummary
      })
      yield* TestHost.settle
      yield* artPlay.expect(Locator.testId("explorer-artifact")).toExist()
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
