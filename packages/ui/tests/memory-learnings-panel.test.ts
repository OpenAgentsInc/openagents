import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import {
  formatLearningScopeSummary,
  MemoryLearningsPanel,
  type MemoryLearningRuleItem
} from "../src/MemoryLearningsPanel.ts"

const sampleCeoRule: MemoryLearningRuleItem = {
  factId: "mf_ceo_001",
  scope: "team",
  ownerKey: "team_acme",
  key: "operator/cs/learned/concise_brevity/abc12345",
  text: "Keep CEO outbound status updates to 2 concise bullets.",
  state: "current",
  predicate: {
    audiences: ["role:ceo"],
    surfaces: ["email_outbound"],
    taskKinds: ["status_update"],
    channelIds: [],
    inferredWhy: "CEO skims executive updates; decision up front.",
    generalizationScope: "predicate_scoped",
    confidence: 0.84,
    evidenceEventIds: ["ifb_ceo_001"],
    feedbackKind: "implicit_draft_diff"
  },
  evidenceLinks: [
    {
      id: "ifb_ceo_001",
      label: "Diff #1",
      href: "https://slack.com/archives/C01/p1700000000"
    }
  ],
  updatedMs: 1_700_000_000_000
}

describe("MemoryLearningsPanel (Phase O3, #14565)", () => {
  it("renders Scope Badges, inferredWhy, evidence links, and Narrow / Broaden / Forget actions", async () => {
    expect(formatLearningScopeSummary(sampleCeoRule)).toBe(
      "CEO · Outbound Email · Status Update"
    )

    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(MemoryLearningsPanel, {
        operatorName: "Nova",
        rules: [sampleCeoRule]
      })
    )

    expect(html).toContain("Memory &amp; Learnings")
    expect(html).toContain("Nova")
    expect(html).toContain("CEO · Outbound Email · Status Update")
    expect(html).toContain(">CEO<")
    expect(html).toContain(">Outbound Email<")
    expect(html).toContain(">Status Update<")
    expect(html).toContain("Why: CEO skims executive updates; decision up front.")
    expect(html).toContain("Diff #1")
    expect(html).toContain("https://slack.com/archives/C01/p1700000000")
    expect(html).toContain('data-testid="memory-narrow-mf_ceo_001"')
    expect(html).toContain('data-testid="memory-broaden-mf_ceo_001"')
    expect(html).toContain('data-testid="memory-forget-mf_ceo_001"')
    expect(html).toContain(">Narrow<")
    expect(html).toContain(">Broaden<")
    expect(html).toContain(">Forget<")
  })

  it("renders empty state when no rules are present", async () => {
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(MemoryLearningsPanel, {
        rules: []
      })
    )

    expect(html).toContain("No learned rules")
  })

  it("disables Narrow for narrow_instance and Broaden for team_wide", async () => {
    const narrowRule: MemoryLearningRuleItem = {
      ...sampleCeoRule,
      factId: "mf_narrow_1",
      predicate: {
        ...sampleCeoRule.predicate!,
        generalizationScope: "narrow_instance"
      }
    }
    const teamRule: MemoryLearningRuleItem = {
      ...sampleCeoRule,
      factId: "mf_team_1",
      predicate: {
        ...sampleCeoRule.predicate!,
        generalizationScope: "team_wide"
      }
    }

    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(MemoryLearningsPanel, {
        rules: [narrowRule, teamRule]
      })
    )

    expect(html).toContain('aria-disabled="true" data-testid="memory-narrow-mf_narrow_1"')
    expect(html).toContain('aria-disabled="true" data-testid="memory-broaden-mf_team_1"')
  })
})
