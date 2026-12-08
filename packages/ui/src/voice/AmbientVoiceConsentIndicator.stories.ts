import { control, defineStories } from "../library/story.ts"
import { AmbientVoiceConsentIndicator } from "./AmbientVoiceConsentIndicator.ts"

export default defineStories({
  group: "Patterns",
  title: "AmbientVoiceConsentIndicator",
  covers: ["AmbientVoiceConsentIndicator"],
  spec: "docs/pro/COMPANY_ALIGNED_OPERATORS_SPEC.md#102-two-tier-ambientvoicecontroller",
  status: "stable",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-ink-primary", "--oa-ink-muted"],
  args: {
    state: control.select(
      ["dormant", "ambient_local_buffer", "duplex_active", "async_tool_handoff"],
      "dormant"
    ),
    roomConsentGranted: control.boolean(false),
    ringBufferChunkCount: control.number(4, { min: 0, max: 50, step: 1 }),
    pendingToolActionCount: control.number(1, { min: 0, max: 10, step: 1 }),
    operatorName: control.text("Nova")
  },
  render: (h, args, ctx) =>
    AmbientVoiceConsentIndicator(h, {
      state: args.state,
      roomConsentGranted: args.roomConsentGranted,
      ringBufferChunkCount: args.ringBufferChunkCount,
      cloudAudioBytesSentInTier1: 0,
      pendingToolActionCount: args.pendingToolActionCount,
      operatorName: args.operatorName,
      onConfirmConsent: ctx.set("roomConsentGranted", true),
      onMuteAndPurge: ctx.set("roomConsentGranted", false),
      onEscalateDuplex: ctx.set("state", "duplex_active"),
      testIdPrefix: "story-ambient"
    }),
  stories: {
    ConsentGate: {
      args: { state: "dormant", roomConsentGranted: false },
      budget: { words: 18 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-ambient-confirm-consent-btn")).toExist()
    },
    Tier1Local: {
      args: { state: "ambient_local_buffer", roomConsentGranted: true, ringBufferChunkCount: 6 },
      budget: { words: 16 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-ambient-tier-badge")).toHaveText("Tier 1 · Local")
    },
    Tier2Duplex: {
      args: { state: "duplex_active", roomConsentGranted: true, ringBufferChunkCount: 6 },
      budget: { words: 14 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-ambient-tier-badge")).toHaveText("Tier 2 · Duplex")
    },
    AsyncTools: {
      args: { state: "async_tool_handoff", roomConsentGranted: true, pendingToolActionCount: 2 },
      budget: { words: 14 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-ambient-mute-purge-btn")).toExist()
    }
  }
})
