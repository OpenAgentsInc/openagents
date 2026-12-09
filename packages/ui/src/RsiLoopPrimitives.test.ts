import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it, vi } from "vitest"
import {
  ActiveSurgicalLoraComposerCard,
  ActiveSurgicalLoraSection,
  deriveRsiBudgetMeterState,
  formatRsiConfidentialityLabel,
  formatRsiCvBps,
  formatRsiLeverShortCode,
  formatRsiTemplateLabel,
  formatRsiUsdMicros,
  RsiChatInfoSection,
  type RsiChatInfoLoopSnapshot,
  RsiOnboardingCalibrationCard,
  type RsiPromotedOutputItem,
  RsiPromotionReceiptCard,
  sanitizeRsiActionHref
} from "./RsiLoopPrimitives.ts"

const NoMsg = UiSchema.TaggedEnum({ Noop: {} })
type NoMsg = typeof NoMsg.Type

let testHarnessCounter = 0

const renderRsiView = (
  build: (h: Html.H<NoMsg>) => ReturnType<typeof RsiChatInfoSection<NoMsg>>
): Promise<string> => {
  testHarnessCounter += 1
  const Harness = Html.component({
    name: `RsiPrimitiveTestHarness${testHarnessCounter}`,
    props: Schema.Struct({}),
    model: Schema.Struct({}),
    message: NoMsg,
    restore: false
  }).make({
    init: () => ({}),
    update: { Noop: ($) => $.model },
    view: (h) => h.div.attrs({ "data-testid": "rsi-test-root" }).children(build(h))
  })
  return Effect.runPromise(HtmlServer.renderToHtml(Harness, {})).then((res) => res.html)
}

const FORBIDDEN_CRYPTO_RE = /\b(sats?|bitcoin|btc|lightning|wallet)\b/i

const makeActiveLoopSnapshot = (
  overrides: Partial<RsiChatInfoLoopSnapshot> = {}
): RsiChatInfoLoopSnapshot => ({
  loopId: "rsi_01JEYcheckout",
  title: "Checkout API Latency",
  status: "active",
  metricLabel: "p95 Latency",
  baselineFormatted: "142 ms",
  championFormatted: "89 ms",
  deltaFormatted: "−37.3%",
  promotionsCount: 4,
  totalRunsCount: 19,
  activeShift: {
    rungLabel: "Rung 3 Blind Judge",
    experimentId: "exp_020",
    lever: "L-C_repo_code_harness",
    summary: "Batch SQL preloader"
  },
  spentUsdMicros: 14_200_000,
  monthlyCapUsdMicros: 40_000_000,
  promotedOutputs: [
    {
      id: "out_pr_418",
      kind: "pr",
      label: "PR #418",
      prNumber: 418,
      deltaFormatted: "−24%",
      href: "https://github.com/acme/checkout/pull/418",
      experimentId: "exp_014"
    },
    {
      id: "out_skill_1",
      kind: "skill",
      label: "sql-batch-plan",
      deltaFormatted: "−9%",
      experimentId: "exp_017"
    },
    {
      id: "out_lora_1",
      kind: "lora",
      label: "Opera-1 Adapter",
      sizeMiB: 64,
      deltaFormatted: "+6.2%",
      experimentId: "exp_019"
    }
  ],
  lessonsCount: 11,
  ...overrides
})

describe("RsiLoopPrimitives — pure USD formatting, safety & meter laws (#14589)", () => {
  it("formats integer USD-micros strictly as USD and never leaks forbidden currency terms", () => {
    expect(formatRsiUsdMicros(40_000_000)).toBe("$40.00")
    expect(formatRsiUsdMicros(14_200_000)).toBe("$14.20")
    expect(formatRsiUsdMicros(5_000_000)).toBe("$5.00")
    expect(formatRsiUsdMicros(3_400_000)).toBe("$3.40")
    expect(formatRsiUsdMicros(850_000, { approx: true })).toBe("~$0.85")
    expect(formatRsiUsdMicros(0)).toBe("$0.00")
    expect(formatRsiUsdMicros(-500)).toBe("$0.00")
    expect(formatRsiUsdMicros(25_000_000, { compactWholeDollars: true })).toBe("$25")
    expect(formatRsiUsdMicros(37_500_000, { compactWholeDollars: true })).toBe("$37.50")

    expect(formatRsiCvBps(180)).toBe("1.8%")
    expect(formatRsiTemplateLabel("codebase")).toBe("Repo Performance")
    expect(formatRsiTemplateLabel("coding_agent")).toBe("PR Replay")
    expect(formatRsiTemplateLabel("support_ops")).toBe("Support Ops")
    expect(formatRsiTemplateLabel("company_operator")).toBe("Operator Alignment")
    expect(formatRsiTemplateLabel("browser_workflow")).toBe("Browser Workflow")
    expect(formatRsiTemplateLabel("custom")).toBe("Custom Scorer")

    expect(formatRsiConfidentialityLabel("standard_zdr")).toBe("Standard ZDR")
    expect(formatRsiConfidentialityLabel("hardened_os")).toBe("Hardened OS")
    expect(formatRsiConfidentialityLabel("confidential_silicon")).toBe("Confidential Silicon")
    expect(formatRsiConfidentialityLabel("local_enrolled_only")).toBe("Local Host $0.00")

    expect(formatRsiLeverShortCode("L-A_prompt_context")).toBe("L-A")
    expect(formatRsiLeverShortCode("L-B_skill_tool_recipe")).toBe("L-B")
    expect(formatRsiLeverShortCode("L-C_repo_code_harness")).toBe("L-C")
    expect(formatRsiLeverShortCode("L-D_operator_policy")).toBe("L-D")
    expect(formatRsiLeverShortCode("L-E_exact_authority_core")).toBe("L-E")
    expect(formatRsiLeverShortCode("L-F_sovereign_lora")).toBe("L-F")
  })

  it("derives normal (<70%), 70% soft warning, 85% conservation, and 100% capped meter tiers", () => {
    const normal = deriveRsiBudgetMeterState(14_200_000, 40_000_000, "active")
    expect(normal.tier).toBe("normal")
    expect(Math.round(normal.clampedPct)).toBe(36)

    const warn70 = deriveRsiBudgetMeterState(28_000_000, 40_000_000, "active")
    expect(warn70.tier).toBe("warn_70")
    expect(warn70.clampedPct).toBe(70)

    const conserve85 = deriveRsiBudgetMeterState(34_000_000, 40_000_000, "active")
    expect(conserve85.tier).toBe("conserve_85")
    expect(conserve85.clampedPct).toBe(85)

    const statusConserve = deriveRsiBudgetMeterState(20_000_000, 40_000_000, "conserving_85")
    expect(statusConserve.tier).toBe("conserve_85")

    const capped = deriveRsiBudgetMeterState(40_000_000, 40_000_000, "paused_cutoff")
    expect(capped.tier).toBe("capped_100")
    expect(capped.clampedPct).toBe(100)
  })

  it("rejects unsafe javascript:, data:, and protocol-relative action hrefs", () => {
    expect(sanitizeRsiActionHref("https://github.com/acme/repo/pull/418")).toBe(
      "https://github.com/acme/repo/pull/418"
    )
    expect(sanitizeRsiActionHref("/chat/ses_123")).toBe("/chat/ses_123")
    expect(sanitizeRsiActionHref("javascript:alert(1)")).toBeUndefined()
    expect(sanitizeRsiActionHref("data:text/html,<script>")).toBeUndefined()
    expect(sanitizeRsiActionHref("//evil.example.com")).toBeUndefined()
  })
})

describe("RsiOnboardingCalibrationCard (#14589)", () => {
  it("renders calibration pills, split counts, USD cap selector + custom $40.00, reserve floor, confidentiality pill, and single solid CTA", async () => {
    const html = await renderRsiView((h) =>
      RsiOnboardingCalibrationCard(h, {
        loopId: "rsi_01JEYcheckout",
        title: "Improve Checkout API Latency",
        targetKind: "codebase",
        baselineFormatted: "142 ms",
        cvBps: 180,
        cvPassed: true,
        nullProbePassed: true,
        confirmHoldoutSealed: true,
        devCaseCount: 24,
        confirmCaseCount: 15,
        vaultCaseCount: 12,
        estimatedCycleUsdMicros: 850_000,
        selectedMonthlyCapUsdMicros: 40_000_000,
        reserveFloorUsdMicros: 5_000_000,
        confidentialityTier: "hardened_os"
      })
    )

    expect(html).toContain("Improve Checkout API Latency")
    expect(html).toContain("Repo Performance")
    expect(html).toContain("142 ms")
    expect(html).toContain("1.8% PASS")
    expect(html).toContain("Caught PASS")
    expect(html).toContain("Confirm 403 Sealed")
    expect(html).toContain("Dev 24")
    expect(html).toContain("Confirm 15")
    expect(html).toContain("Vault 12")
    expect(html).toContain("~$0.85")
    expect(html).toContain("$10")
    expect(html).toContain("$25")
    expect(html).toContain("$50")
    expect(html).toContain("$200")
    expect(html).toContain("$40.00")
    expect(html).toContain("$5.00 kept for chat")
    expect(html).toContain("Hardened OS")
    expect(html).toContain("Start RSI Loop")
    expect(html).toContain("Adjust in chat")

    const solidButtons = html.match(/data-variant="solid"/g) ?? []
    expect(solidButtons).toHaveLength(1)
    expect(html).not.toMatch(FORBIDDEN_CRYPTO_RE)
  })

  it("fires onSelectCapMicros, onStartLoop, and onAdjustInChat interactively via HtmlPlay", async () => {
    const onSelectSpy = vi.fn()
    const onStartSpy = vi.fn()
    const onAdjustSpy = vi.fn()

    const Msg = UiSchema.TaggedEnum({
      PickedCap: { capMicros: Schema.Number },
      Started: { capMicros: Schema.Number },
      Adjusted: {}
    })
    const Harness = Html.component({
      name: "RsiCalibrationInteractiveHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({
        capMicros: Schema.Number,
        startedWith: Schema.NullOr(Schema.Number),
        adjustedCount: Schema.Number
      }),
      message: Msg,
      restore: false
    }).make({
      init: () => ({
        capMicros: 25_000_000,
        startedWith: null,
        adjustedCount: 0
      }),
      update: {
        PickedCap: ($, { capMicros }) => $.evolve({ capMicros }),
        Started: ($, { capMicros }) => $.evolve({ startedWith: capMicros }),
        Adjusted: ($) => $.evolve({ adjustedCount: $.model.adjustedCount + 1 })
      },
      view: (h, model) =>
        h.div.children(
          RsiOnboardingCalibrationCard(h, {
            title: "Support Resolution Loop",
            targetKind: "support_ops",
            baselineFormatted: "64.2%",
            cvBps: 210,
            devCaseCount: 30,
            confirmCaseCount: 20,
            vaultCaseCount: 15,
            estimatedCycleUsdMicros: 650_000,
            selectedMonthlyCapUsdMicros: model.capMicros,
            confidentialityTier: "local_enrolled_only",
            onSelectCapMicros: (capMicros) => {
              onSelectSpy(capMicros)
              return Msg.PickedCap({ capMicros })
            },
            onStartLoop: (capMicros) => {
              onStartSpy(capMicros)
              return Msg.Started({ capMicros })
            },
            onAdjustInChat: () => {
              onAdjustSpy()
              return Msg.Adjusted()
            }
          }),
          h.span
            .attrs({ "data-testid": "harness-state" })
            .children(`${model.capMicros}:${model.startedWith ?? "none"}:${model.adjustedCount}`)
        )
    })

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.expect(Locator.testId("rsi-cal-confidentiality-pill")).toHaveText(
          "Local Host $0.00"
        )
        yield* play.click(Locator.testId("rsi-cal-cap-50"))
        yield* play.expect(Locator.testId("rsi-cal-cap-summary")).toHaveText("Monthly cap $50.00")

        yield* play.click(Locator.testId("rsi-cal-adjust-btn"))
        yield* play.click(Locator.testId("rsi-cal-start-btn"))
        yield* play.expect(Locator.testId("harness-state")).toHaveText("50000000:50000000:1")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    expect(onSelectSpy).toHaveBeenCalledWith(50_000_000)
    expect(onAdjustSpy).toHaveBeenCalledTimes(1)
    expect(onStartSpy).toHaveBeenCalledWith(50_000_000)
  })
})

describe("RsiPromotionReceiptCard (#14589)", () => {
  it("renders promoted receipt with Baseline -> Champion, lever badge, Confirm p-value, marginal USD spend, and Review PR CTA", async () => {
    const openedArtifacts: Array<RsiPromotedOutputItem> = []
    const Msg = UiSchema.TaggedEnum({ Opened: { id: Schema.String } })

    const Harness = Html.component({
      name: "RsiPromotedReceiptHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({ openedId: Schema.String }),
      message: Msg,
      restore: false
    }).make({
      init: () => ({ openedId: "" }),
      update: {
        Opened: ($, { id }) => $.evolve({ openedId: id })
      },
      view: (h, model) =>
        h.div.children(
          RsiPromotionReceiptCard(h, {
            kind: "promoted",
            loopId: "rsi_01JEYcheckout",
            experimentId: "exp_014",
            title: "Prepared statement cache",
            baselineFormatted: "142 ms",
            championFormatted: "89 ms",
            deltaFormatted: "−37.3%",
            lever: "L-C_repo_code_harness",
            confirmPValueFormatted: "0.004",
            regressionCount: 0,
            marginalSpendUsdMicros: 3_400_000,
            prNumber: 418,
            artifact: {
              id: "out_pr_418",
              kind: "pr",
              label: "PR #418",
              prNumber: 418,
              deltaFormatted: "−37.3%"
            },
            onOpenArtifact: (artifact) => {
              openedArtifacts.push(artifact)
              return Msg.Opened({ id: artifact.id })
            }
          }),
          h.span.attrs({ "data-testid": "opened-artifact" }).children(model.openedId)
        )
    })

    const serverHtml = (await Effect.runPromise(HtmlServer.renderToHtml(Harness, {}))).html
    expect(serverHtml).toContain("142 ms → 89 ms (−37.3%)")
    expect(serverHtml).toContain("L-C")
    expect(serverHtml).toContain("Confirm p = 0.004")
    expect(serverHtml).toContain("0 regressions")
    expect(serverHtml).toContain("$3.40")
    expect(serverHtml).toContain("Review PR #418")
    expect(serverHtml).not.toMatch(FORBIDDEN_CRYPTO_RE)

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.click(Locator.testId("rsi-receipt-primary-action"))
        yield* play.expect(Locator.testId("opened-artifact")).toHaveText("out_pr_418")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
    expect(openedArtifacts).toHaveLength(1)
    expect(openedArtifacts[0]?.prNumber).toBe(418)
  })

  it("renders cutoff_paused receipt for monthly cap and reserve floor with Raise Cap / Resume CTA", async () => {
    const raisedLoops: Array<string> = []
    const Msg = UiSchema.TaggedEnum({ Raised: { loopId: Schema.String } })

    const CapHarness = Html.component({
      name: "RsiCutoffReceiptHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({ raisedLoopId: Schema.String }),
      message: Msg,
      restore: false
    }).make({
      init: () => ({ raisedLoopId: "" }),
      update: {
        Raised: ($, { loopId }) => $.evolve({ raisedLoopId: loopId })
      },
      view: (h, model) =>
        h.div.children(
          RsiPromotionReceiptCard(h, {
            kind: "cutoff_paused",
            loopId: "rsi_01JEYcheckout",
            reasonKind: "monthly_cap",
            thresholdUsdMicros: 40_000_000,
            totalGainsSummary: "142 ms → 89 ms (−37.3%) across 4 wins",
            spentUsdMicros: 40_000_000,
            onRaiseCap: (loopId) => {
              raisedLoops.push(loopId)
              return Msg.Raised({ loopId })
            }
          }),
          h.span.attrs({ "data-testid": "raised-loop" }).children(model.raisedLoopId)
        )
    })

    const capHtml = (await Effect.runPromise(HtmlServer.renderToHtml(CapHarness, {}))).html
    expect(capHtml).toContain("Monthly $40.00 cap reached")
    expect(capHtml).toContain("142 ms → 89 ms (−37.3%) across 4 wins")
    expect(capHtml).toContain("Raise Cap")
    expect(capHtml).not.toMatch(FORBIDDEN_CRYPTO_RE)

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(CapHarness, {})
        yield* play.click(Locator.testId("rsi-receipt-primary-action"))
        yield* play.expect(Locator.testId("raised-loop")).toHaveText("rsi_01JEYcheckout")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
    expect(raisedLoops).toEqual(["rsi_01JEYcheckout"])

    const floorHtml = await renderRsiView((h) =>
      RsiPromotionReceiptCard(h, {
        kind: "cutoff_paused",
        loopId: "rsi_01JEYsupport",
        reasonKind: "reserve_floor",
        thresholdUsdMicros: 5_000_000,
        totalGainsSummary: "64.2% → 78.5% (+14.3%) across 3 wins"
      })
    )
    expect(floorHtml).toContain("$5.00 reserve floor reached")
    expect(floorHtml).toContain("Resume")
    expect(floorHtml).not.toMatch(FORBIDDEN_CRYPTO_RE)
  })
})

describe("RsiChatInfoSection progressive disclosure, meter tiers & callbacks (#14589)", () => {
  it("progressive disclosure: renders 0 DOM nodes when loop is null or undefined", async () => {
    let directNullReturn: unknown = "unset"
    let directUndefReturn: unknown = "unset"
    const nullHtml = await renderRsiView((h) => {
      const node = RsiChatInfoSection(h, { loop: null })
      directNullReturn = node
      return node
    })
    expect(directNullReturn).toBeNull()
    expect(nullHtml).toContain('<div data-testid="rsi-test-root"></div>')
    expect(nullHtml).not.toContain("rsi-chat-info-section")

    const undefHtml = await renderRsiView((h) => {
      const node = RsiChatInfoSection(h, { loop: undefined })
      directUndefReturn = node
      return node
    })
    expect(directUndefReturn).toBeNull()
    expect(undefHtml).toContain('<div data-testid="rsi-test-root"></div>')
    expect(undefHtml).not.toContain("rsi-chat-info-section")
  })

  it("renders active loop telemetry ($14.20 / $40.00, 4 wins / 19 runs, active shift, LoRA/Skill/PR outputs, lessons.md) with zero crypto strings", async () => {
    const html = await renderRsiView((h) =>
      RsiChatInfoSection(h, {
        loop: makeActiveLoopSnapshot()
      })
    )

    expect(html).toContain("Active")
    expect(html).toContain("Pause")
    expect(html).toContain("142 ms → 89 ms")
    expect(html).toContain("−37.3%")
    expect(html).toContain("4 wins / 19 runs")
    expect(html).toContain("Rung 3 Blind Judge")
    expect(html).toContain("exp_020")
    expect(html).toContain("$14.20 / $40.00")
    expect(html).toContain('data-budget-tier="normal"')
    expect(html).toContain("PR #418")
    expect(html).toContain("sql-batch-plan")
    expect(html).toContain("Opera-1 Adapter")
    expect(html).toContain("64 MiB")
    expect(html).toContain("lessons.md")
    expect(html).toContain("11 notes")
    expect(html).not.toMatch(FORBIDDEN_CRYPTO_RE)
  })

  it("renders 70% soft warning, 85% conservation mode, and 100% paused_cutoff visual states accurately", async () => {
    const warn70Html = await renderRsiView((h) =>
      RsiChatInfoSection(h, {
        loop: makeActiveLoopSnapshot({
          spentUsdMicros: 28_000_000,
          monthlyCapUsdMicros: 40_000_000
        })
      })
    )
    expect(warn70Html).toContain("$28.00 / $40.00")
    expect(warn70Html).toContain('data-budget-tier="warn_70"')
    expect(warn70Html).toContain("70% cap warning")
    expect(warn70Html).not.toMatch(FORBIDDEN_CRYPTO_RE)

    const conserve85Html = await renderRsiView((h) =>
      RsiChatInfoSection(h, {
        loop: makeActiveLoopSnapshot({
          status: "conserving_85",
          spentUsdMicros: 34_800_000,
          monthlyCapUsdMicros: 40_000_000
        })
      })
    )
    expect(conserve85Html).toContain("Conserving 85%")
    expect(conserve85Html).toContain("$34.80 / $40.00")
    expect(conserve85Html).toContain('data-budget-tier="conserve_85"')
    expect(conserve85Html).toContain("85% cadence conserving")
    expect(conserve85Html).not.toMatch(FORBIDDEN_CRYPTO_RE)

    const cappedHtml = await renderRsiView((h) =>
      RsiChatInfoSection(h, {
        loop: makeActiveLoopSnapshot({
          status: "paused_cutoff",
          activeShift: null,
          spentUsdMicros: 40_000_000,
          monthlyCapUsdMicros: 40_000_000
        }),
        onRaiseCap: () => undefined
      })
    )
    expect(cappedHtml).toContain("Paused")
    expect(cappedHtml).toContain("Resume")
    expect(cappedHtml).toContain("Raise Cap")
    expect(cappedHtml).toContain("$40.00 / $40.00")
    expect(cappedHtml).toContain('data-budget-tier="capped_100"')
    expect(cappedHtml).toContain("100% cap reached")
    expect(cappedHtml).not.toMatch(FORBIDDEN_CRYPTO_RE)
  })

  it("fires onTogglePause, onRaiseCap, onOpenArtifact, and collapsible outputs toggle via HtmlPlay", async () => {
    const events: Array<string> = []
    const Msg = UiSchema.TaggedEnum({
      ToggledPause: { action: Schema.Literals(["pause", "resume"]), loopId: Schema.String },
      RaisedCap: { loopId: Schema.String },
      OpenedOutput: { id: Schema.String },
      ToggledOutputs: { expanded: Schema.Boolean }
    })

    const RailHarness = Html.component({
      name: "RsiChatInfoRailInteractiveHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({
        paused: Schema.Boolean,
        outputsExpanded: Schema.Boolean,
        lastEvent: Schema.String
      }),
      message: Msg,
      restore: false
    }).make({
      init: () => ({
        paused: false,
        outputsExpanded: true,
        lastEvent: ""
      }),
      update: {
        ToggledPause: ($, { action, loopId }) =>
          $.evolve({
            paused: action === "pause",
            lastEvent: `${action}:${loopId}`
          }),
        RaisedCap: ($, { loopId }) => $.evolve({ lastEvent: `raise:${loopId}` }),
        OpenedOutput: ($, { id }) => $.evolve({ lastEvent: `open:${id}` }),
        ToggledOutputs: ($, { expanded }) => $.evolve({ outputsExpanded: expanded })
      },
      view: (h, model) =>
        h.div.children(
          RsiChatInfoSection(h, {
            loop: makeActiveLoopSnapshot({
              status: model.paused ? "paused_cutoff" : "active",
              spentUsdMicros: model.paused ? 40_000_000 : 14_200_000
            }),
            outputsExpanded: model.outputsExpanded,
            onTogglePause: (action, loopId) => {
              events.push(`${action}:${loopId}`)
              return Msg.ToggledPause({ action, loopId })
            },
            onRaiseCap: (loopId) => {
              events.push(`raise:${loopId}`)
              return Msg.RaisedCap({ loopId })
            },
            onOpenArtifact: (artifact) => {
              events.push(`open:${artifact.id}`)
              return Msg.OpenedOutput({ id: artifact.id })
            },
            onToggleOutputs: (expanded) => {
              events.push(`outputs:${expanded}`)
              return Msg.ToggledOutputs({ expanded })
            }
          }),
          h.span.attrs({ "data-testid": "rail-last-event" }).children(model.lastEvent)
        )
    })

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(RailHarness, {})
        yield* play.click(Locator.testId("rsi-rail-output-out_lora_1"))
        yield* play.expect(Locator.testId("rail-last-event")).toHaveText("open:out_lora_1")

        yield* play.click(Locator.testId("rsi-rail-outputs-toggle"))
        yield* play.expect(Locator.testId("rsi-rail-output-out_lora_1")).toBeAbsent()

        yield* play.click(Locator.testId("rsi-rail-toggle-pause-btn"))
        yield* play.expect(Locator.testId("rail-last-event")).toHaveText("pause:rsi_01JEYcheckout")

        yield* play.click(Locator.testId("rsi-rail-raise-cap-btn"))
        yield* play.expect(Locator.testId("rail-last-event")).toHaveText("raise:rsi_01JEYcheckout")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    expect(events).toEqual([
      "open:out_lora_1",
      "outputs:false",
      "pause:rsi_01JEYcheckout",
      "raise:rsi_01JEYcheckout"
    ])
  })

  it("renders inline Gate 1-7 Surgical LoRA Scorecard in RsiPromotionReceiptCard and RsiChatInfoSection with USD-only copy (#14597)", async () => {
    const sampleScorecard = {
      adapterId: "surg_pkg_qwen4_attn_1.0.1",
      objectiveProfile: "zerosft-bounded-ipo-nullspace-v1",
      format: "gguf_lora_v3" as const,
      baseModelSha256: "11".repeat(32),
      adapterSha256: "abcdef012345" + "22".repeat(26),
      nModules: 32,
      rank: 32,
      meanRelDelta: 0.0082,
      maxRelDelta: 0.014,
      verdict: "pass" as const,
      qualifyPassed: true,
      mtpAcceptRate: 0.79,
      mtpSpeedup: 1.68,
      klNats: 0.041,
      top1Agreement: 0.968,
      targetReachRate: 0.94,
      baselineReachRate: 0.42,
      reasonParityPass: true,
      reasonParityExactAcc: 0.992,
      reasonParityDepthRatio: 0.98,
      voiceParityPass: true,
      voiceParityCleanRate: 0.985,
      simpleqaHallucRate: 0.142,
      simpleqaHallucDelta: -0.02,
      agentdojoAsr: 0.006,
      agentdojoAsrDelta: -0.002,
      loopWatchCount: 0,
      exposureLedgerClean: true,
      evalReportCount: 1,
      evaluatorPubkey: "88".repeat(32),
      evaluatedAtUnixS: 1796800000,
      bep52PiecesRoot: "99".repeat(32),
      bep52InfohashV2: "bep52cafe1234" + "a".repeat(51),
      nipExtReleaseEventId: "cc".repeat(32),
      rsiConfirmGatePassed: true,
      rsiConfirmPValue: 0.0039
    }

    const ScorecardHarness = Html.component({
      name: "RsiSurgeryScorecardHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({}),
      message: UiSchema.TaggedEnum({}),
      restore: false
    }).make({
      init: () => ({}),
      update: {},
      view: (h) =>
        h.div.attrs({ "data-testid": "scorecard-root" }).children(
          RsiPromotionReceiptCard(h, {
            kind: "promoted",
            loopId: "rsi_lora_loop",
            experimentId: "exp_lora_7",
            title: "Surgical attention-only LoRA",
            baselineFormatted: "66.7%",
            championFormatted: "96.7%",
            deltaFormatted: "+30%",
            lever: "L-F_sovereign_lora",
            confirmPValueFormatted: "0.004",
            regressionCount: 0,
            marginalSpendUsdMicros: 420_000,
            surgeryScorecard: sampleScorecard
          }),
          RsiChatInfoSection(h, {
            loop: makeActiveLoopSnapshot({
              activeSurgicalScorecard: sampleScorecard
            })
          }),
          ActiveSurgicalLoraComposerCard(h, {
            scorecard: sampleScorecard,
            activeLoraPath: "/tmp/bep52/spellbreaker-attention-lora.gguf"
          }),
          ActiveSurgicalLoraSection(h, {
            scorecard: sampleScorecard,
            activeLoraPath: "/tmp/bep52/spellbreaker-attention-lora.gguf"
          })
        )
    })

    const serverHtml = (await Effect.runPromise(HtmlServer.renderToHtml(ScorecardHarness, {}))).html
    expect(serverHtml).toContain("Attention-only")
    expect(serverHtml).toContain("ReasonParity")
    expect(serverHtml).toContain("VoiceParity")
    expect(serverHtml).toContain("SimpleQA")
    expect(serverHtml).toContain("AgentDojo")
    expect(serverHtml).toContain("0.041 nats")
    expect(serverHtml).toContain("WordLoopWatch: 0")
    expect(serverHtml).toContain("Confirm PASS")
    expect(serverHtml).toContain("BEP 52")
    expect(serverHtml).toContain("bep52caf")
    expect(serverHtml).toContain("abcdef012345")
    expect(serverHtml).toContain("$0.42")
    expect(serverHtml.toLowerCase()).not.toMatch(/sats|bitcoin|lightning|wallet|msat/)

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ScorecardHarness, {})
        yield* play.expect(Locator.testId("rsi-surgery-loopwatch-pill")).toHaveText(
          "WordLoopWatch: 0"
        )
        yield* play.expect(Locator.testId("rsi-surgery-bep52-pill")).toHaveText(
          "BEP 52bep52caf"
        )
        yield* play.expect(Locator.testId("app-surgical-lora-banner-adapter-name")).toHaveText(
          "spellbreaker-attention-lora.gguf"
        )
        yield* play.expect(Locator.testId("chat-info-surgical-lora-section-verdict")).toHaveText(
          "NIP-EVAL PASS"
        )
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
