import { SARAH_EP289_KNOWLEDGE_FACTS } from "@openagentsinc/shared/sarah-ep289.ts"
import { control, defineStories } from "../library/story.ts"
import {
  SarahEp289KnowledgeView,
  SarahEp289PluginDeckView,
  SarahEp289RouterDeckView,
  SarahEp289RsiDeckView
} from "./SarahEp289Views.ts"

export default defineStories({
  group: "Patterns",
  title: "SarahEp289RouterDeckView",
  covers: [
    "SarahEp289RouterDeckView",
    "SarahEp289PluginDeckView",
    "SarahEp289RsiDeckView",
    "SarahEp289KnowledgeView"
  ],
  spec: "docs/architecture/2026-12-08-openagents-unified-local-cloud-spec.md",
  status: "stable",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-ink-primary", "--oa-ink-muted"],
  args: {
    deck: control.select(["router", "plugins", "rsi", "knowledge"], "router"),
    executionMode: control.select(["cloud", "local"], "cloud")
  },
  render: (h, args, ctx) => {
    if (args.deck === "plugins") {
      return SarahEp289PluginDeckView(h, {
        pluginPromptDraft: "Turn my meeting notes into Linear tickets",
        positiveRuleDraft: "One ticket per action item",
        negativeRuleDraft: "Ignore small talk",
        sampleInputDraft: "- [ ] Launch Sarah Episode 289",
        pluginBusy: false,
        pluginError: null,
        plugins: [
          {
            pluginId: "plugin_linear_notes",
            capabilityId: "plugin_linear_notes",
            slug: "meeting-notes-linear-tickets",
            title: "Meeting Notes -> Linear Tickets",
            sourcePrompt: "Turn my meeting notes into Linear tickets",
            status: "registered_live",
            positiveRule: "One ticket per action item",
            negativeRule: "Ignore small talk",
            evalCasesCount: 4,
            evalPassedCount: 4,
            quarantinePassed: true,
            manifestDigestSha256: "9b4f1d2e8c0a77112233445566778899aabbccddeeff00112233445566778899",
            creatorCreditDisplayUsd: "$0.02 USD / paid run",
            lastOutputSummary: "Promoted to OpenAgents Registry (4/4 evals passed).",
            updatedAtIso: "2026-12-09T21:30:00.000Z"
          }
        ],
        onChangePluginPrompt: (v) => ctx.action("changePluginPrompt", v),
        onChangePositiveRule: (v) => ctx.action("changePositiveRule", v),
        onChangeNegativeRule: (v) => ctx.action("changeNegativeRule", v),
        onChangeSampleInput: (v) => ctx.action("changeSampleInput", v),
        onDraftPlugin: () => ctx.action("draftPlugin"),
        onRunEvals: (id) => ctx.action("runEvals", id),
        onPromotePlugin: (id) => ctx.action("promotePlugin", id)
      })
    }
    if (args.deck === "rsi") {
      return SarahEp289RsiDeckView(h, {
        rsiGoalDraft: "Improve support triage accuracy",
        rsiCapUsd: 25,
        rsiBusy: false,
        rsiError: null,
        rsiLoops: [
          {
            loopId: "rsi:sarah-ep289-launch",
            goal: "Calibrate Sarah Episode 289 Routing & Plugin Synthesis",
            templateId: "T6_custom_scorer",
            status: "active",
            monthlyCapUsd: 10,
            spentUsd: 1.17,
            reserveFloorUsd: 5,
            baselineDisplay: "75.0%",
            championDisplay: "100.0%",
            confirmPValue: 0.00390625,
            rescues: 8,
            regressions: 0,
            updatedAtIso: "2026-12-09T23:25:14.000Z"
          }
        ],
        onChangeRsiGoal: (v) => ctx.action("changeRsiGoal", v),
        onSelectRsiCap: (c) => ctx.action("selectRsiCap", String(c)),
        onLaunchRsiLoop: () => ctx.action("launchRsiLoop")
      })
    }
    if (args.deck === "knowledge") {
      return SarahEp289KnowledgeView(h, {
        kbQuery: "",
        facts: SARAH_EP289_KNOWLEDGE_FACTS.slice(0, 3),
        onChangeKbQuery: (v) => ctx.action("changeKbQuery", v)
      })
    }
    return SarahEp289RouterDeckView(h, {
      executionMode: args.executionMode,
      latestReceipt: {
        route: "missing_capability",
        routeTitle: "Missing Capability Synthesis",
        executionMode: args.executionMode,
        badgeLabel: "Cloud · Routed -> Test-Time Plugin Synthesis",
        door: "gemini-decision-1",
        confidenceProb: 0.88,
        sureThreshold: 0.44,
        latencyMs: 9,
        toolHints: ["draft_test_time_plugin"],
        missingCapabilityDetected: true,
        suggestedPluginSlug: "meeting-notes-linear-tickets",
        quantumHandoffSuggested: false,
        costDisplayUsd: "$0.001 USD",
        decidedAtIso: "2026-12-09T21:30:00.000Z"
      },
      routeHistoryCount: 3,
      onSwitchMode: (m) => ctx.set("executionMode", m),
      onOpenTab: (t) => ctx.action("openTab", t),
      onDownloadBrief: () => ctx.action("downloadBrief")
    })
  },
  stories: {
    RouterDeck: {
      args: { deck: "router", executionMode: "cloud" },
      budget: { words: 260 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("sarah-ep289-router-deck")).toExist()
    },
    PluginStudio: {
      args: { deck: "plugins" },
      budget: { words: 160 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("sarah-ep289-plugin-deck")).toExist()
    },
    RsiLauncher: {
      args: { deck: "rsi" },
      budget: { words: 160 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("sarah-ep289-rsi-deck")).toExist()
    },
    KnowledgeDeck: {
      args: { deck: "knowledge" },
      budget: { words: 240 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("sarah-ep289-knowledge-deck")).toExist()
    }
  }
})
