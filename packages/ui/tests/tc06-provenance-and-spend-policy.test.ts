import { formatCapabilityProvenancePill, type CapabilityProvenanceItem } from "@openagentsinc/shared/plugin-vnext.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import {
  formatUiCapabilityProvenancePill,
  renderCapabilityProvenancePills
} from "../src/ai/Message.ts"
import { renderMessageRow } from "../src/ai/MessageRow.ts"
import { renderTranscript } from "../src/ai/Transcript.ts"
import { WalletSpendPolicyView } from "../src/wallet/contracts.ts"
import { WalletSpendPolicyCard } from "../src/wallet/WalletSpendPolicyCard.ts"

const FORBIDDEN_V1_WEB_CHAT_CRYPTO_RE =
  /\b(sats?|msats?|millisatoshis?|satoshis?|bitcoin|btc|lightning|bolt11|lnbc|lntb|wallet|x402)\b/i

describe("TC-06 (#14959) — Cross-Surface Turn Provenance Parity & Bounded Spend Policy", () => {
  it("renders identical USD-only turn provenance badges across Desktop & Web Transcript/MessageRow with 0 crypto strings", async () => {
    const citationShortDigest = "6f56804f7ee2"
    const deepResearchShortDigest = "c3db3b3042d4"
    const parityItems: ReadonlyArray<CapabilityProvenanceItem> = [
      {
        kind: "tool",
        pillLabel: `tool:openagents/citation-graph-index.citation_graph_build@${citationShortDigest}`,
        pluginId: "openagents/citation-graph-index",
        capabilityId: "citation_graph_build",
        shortDigest: citationShortDigest,
        usdMicros: 2_000
      },
      {
        kind: "skill",
        pillLabel: "skill:openagents/postgres-k8s-ops/postgres-k8s-sre",
        pluginId: "openagents/postgres-k8s-ops",
        capabilityId: "postgres-k8s-sre"
      },
      {
        kind: "weights-only",
        pillLabel: "weights-only"
      }
    ]

    // 1. Exact canonical string parity between @openagentsinc/shared (TUI) and @openagentsinc/ui (Desktop/Web)
    for (const item of parityItems) {
      expect(formatUiCapabilityProvenancePill(item)).toBe(formatCapabilityProvenancePill(item))
    }

    // 2. Metered `-x402` plugin slug is automatically scrubbed to crypto-free USD provenance in v1.0 UI
    const x402Item: CapabilityProvenanceItem = {
      kind: "tool",
      pillLabel: `tool:openagents/deep-research-x402.deep_research_synthesize@${deepResearchShortDigest}`,
      pluginId: "openagents/deep-research-x402",
      capabilityId: "deep_research_synthesize",
      shortDigest: deepResearchShortDigest,
      usdMicros: 6_000
    }
    expect(formatUiCapabilityProvenancePill(x402Item)).toBe(
      formatCapabilityProvenancePill(x402Item)
    )
    expect(formatUiCapabilityProvenancePill(x402Item)).toBe(
      `tool:openagents/deep-research.deep_research_synthesize@${deepResearchShortDigest} · $0.006`
    )

    const items: ReadonlyArray<CapabilityProvenanceItem> = [x402Item, ...parityItems]

    const messages: ReadonlyArray<ChatMessage> = [
      {
        id: "u-tc06-1",
        role: "user",
        turn: 1,
        thinking: "",
        text: "Synthesize BEP-52 vs Blossom verification invariants.",
        tools: [],
        ending: null,
        streaming: false
      },
      {
        id: "a-tc06-1",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: "Both Blossom HTTP mirrors and BEP-52 swarms enforce identical SHA-256 + Ed25519 gates.",
        tools: [],
        ending: "finished",
        streaming: false,
        capabilityProvenance: items
      }
    ]

    const Harness = Html.component({
      name: "Tc06ProvenanceSurfaceHarness",
      model: Schema.Struct({}),
      message: UiSchema.TaggedEnum({}),
      restore: false
    }).make({
      init: () => ({}),
      update: {},
      view: (h) =>
        h.div.children(
          renderCapabilityProvenancePills(h, items, { testId: "tc06-direct-pills" }),
          renderMessageRow(h, messages[1]!),
          renderTranscript(h, messages, { sessionId: "sess-tc06-web" })
        )
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const ssr = yield* HtmlServer.renderToHtml(Harness, {})
        expect(ssr.html).toContain("tool:openagents/deep-research.deep_research_synthesize")
        expect(ssr.html).toContain("tool:openagents/citation-graph-index.citation_graph_build")
        expect(ssr.html).toContain(
          `<code class="tabular-nums text-tertiary">@${deepResearchShortDigest}</code>`
        )
        expect(ssr.html).toContain('<code class="tabular-nums text-secondary">$0.006</code>')
        expect(ssr.html).toContain('<code class="tabular-nums text-secondary">$0.002</code>')
        expect(ssr.html).toContain("skill:openagents/postgres-k8s-ops/postgres-k8s-sre")
        expect(ssr.html).toContain("weights-only")
        expect(ssr.html).not.toContain("■")
        expect(ssr.html).not.toMatch(FORBIDDEN_V1_WEB_CHAT_CRYPTO_RE)

        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.expect(Locator.testId("tc06-direct-pills")).toExist()
        yield* play.expect(Locator.testId("message-provenance-a-tc06-1")).toExist()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("interactive WalletSpendPolicyCard enforces bounded session policy updates and emits SavedPolicy", async () => {
    const PolicyHarnessMsg = UiSchema.TaggedEnum({
      RecordedPolicy: { policy: WalletSpendPolicyView }
    })
    const PolicyHarness = Html.component({
      name: "Tc06SpendPolicyHarness",
      model: Schema.Struct({
        savedJson: Schema.String
      }),
      message: PolicyHarnessMsg,
      restore: false
    }).make({
      init: () => ({ savedJson: "" }),
      update: {
        RecordedPolicy: ($, { policy }) => $.evolve({ savedJson: JSON.stringify(policy) })
      },
      view: (h, model) =>
        h.div.children(
          WalletSpendPolicyCard(h, {
            key: "policy-card",
            props: {
              policy: {
                autoApproveMaxSats: 100,
                maxSingleSendSats: 500,
                dailySpendLimitSats: 2_500,
                allowOnchainWithdraw: false
              },
              spentLast24hSats: 6,
              testId: "tc06-spend-policy"
            },
            onEmit: {
              SavedPolicy: ({ policy }) => PolicyHarnessMsg.RecordedPolicy({ policy })
            }
          }),
          h.span.attrs({ "data-testid": "tc06-saved-policy-json" }).children(model.savedJson)
        )
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PolicyHarness, {})

        yield* play.expect(Locator.testId("tc06-spend-policy")).toExist()
        yield* play.click(Locator.testId("tc06-spend-policy-onchain-switch"))
        yield* play.click(Locator.testId("tc06-spend-policy-save"))

        yield* play
          .expect(Locator.testId("tc06-saved-policy-json"))
          .toHaveText(
            JSON.stringify({
              autoApproveMaxSats: 100,
              maxSingleSendSats: 500,
              dailySpendLimitSats: 2_500,
              allowOnchainWithdraw: true
            })
          )
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
