import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { AmbientVoiceConsentIndicator } from "../src/voice/AmbientVoiceConsentIndicator.ts"
import { renderView } from "./darklit-helpers.ts"

const HarnessModel = Schema.Struct({
  state: Schema.Literals([
    "dormant",
    "ambient_local_buffer",
    "duplex_active",
    "async_tool_handoff"
  ]),
  roomConsentGranted: Schema.Boolean,
  ringBufferChunkCount: Schema.Number
})

const HarnessMessage = UiSchema.TaggedEnum({
  Confirm: {},
  Escalate: {},
  Mute: {}
})

const InteractiveHarness = Html.component({
  name: "AmbientVoiceConsentHarness",
  props: Schema.Struct({}),
  model: HarnessModel,
  message: HarnessMessage,
  restore: false
}).make({
  init: () => ({
    state: "dormant" as const,
    roomConsentGranted: false,
    ringBufferChunkCount: 0
  }),
  update: {
    Confirm: () => ({
      state: "ambient_local_buffer" as const,
      roomConsentGranted: true,
      ringBufferChunkCount: 5
    }),
    Escalate: ($) => ({
      ...$.model,
      state: "duplex_active" as const
    }),
    Mute: () => ({
      state: "dormant" as const,
      roomConsentGranted: false,
      ringBufferChunkCount: 0
    })
  },
  view: (h, model) =>
    AmbientVoiceConsentIndicator(h, {
      state: model.state,
      roomConsentGranted: model.roomConsentGranted,
      ringBufferChunkCount: model.ringBufferChunkCount,
      cloudAudioBytesSentInTier1: 0,
      onConfirmConsent: { _tag: "Confirm" },
      onEscalateDuplex: { _tag: "Escalate" },
      onMuteAndPurge: { _tag: "Mute" },
      testIdPrefix: "play-voice"
    })
})

describe("AmbientVoiceConsentIndicator (Phase O6 — #14568)", () => {
  it("renders consent confirmation banner when dormant or unconsented", async () => {
    const html = await renderView((h) =>
      AmbientVoiceConsentIndicator(h, {
        state: "dormant",
        roomConsentGranted: false,
        ringBufferChunkCount: 0,
        testIdPrefix: "room-voice"
      })
    )
    expect(html).toContain('data-testid="room-voice-consent-banner"')
    expect(html).toContain('data-room-consent="false"')
    expect(html).toContain("Room voice consent")
    expect(html).toContain("Confirm consent")
    expect(html).not.toContain("room-voice-mute-purge-btn")
  })

  it("renders Tier-1 Local and Tier-2 Duplex live indicators with 1-click Mute & Purge", async () => {
    const tier1Html = await renderView((h) =>
      AmbientVoiceConsentIndicator(h, {
        state: "ambient_local_buffer",
        roomConsentGranted: true,
        ringBufferChunkCount: 7,
        cloudAudioBytesSentInTier1: 0,
        operatorName: "Nova",
        testIdPrefix: "room-voice"
      })
    )
    expect(tier1Html).toContain('data-ambient-state="ambient_local_buffer"')
    expect(tier1Html).toContain("Tier 1 · Local")
    expect(tier1Html).toContain("Nova · 0 cloud bytes, 7 buffered")
    expect(tier1Html).toContain('data-testid="room-voice-mute-purge-btn"')

    const tier2Html = await renderView((h) =>
      AmbientVoiceConsentIndicator(h, {
        state: "duplex_active",
        roomConsentGranted: true,
        ringBufferChunkCount: 7,
        operatorName: "Nova",
        testIdPrefix: "room-voice"
      })
    )
    expect(tier2Html).toContain('data-ambient-state="duplex_active"')
    expect(tier2Html).toContain("Tier 2 · Duplex")
    expect(tier2Html).toContain("Live cloud voice")
  })

  it("handles interactive Confirm consent -> Speak -> Mute & purge transitions", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(InteractiveHarness, {})
        yield* play.expect(Locator.testId("play-voice-consent-banner")).toExist()
        yield* play.click(Locator.testId("play-voice-confirm-consent-btn"))
        yield* play.expect(Locator.testId("play-voice-tier-badge")).toHaveText("Tier 1 · Local")
        yield* play.expect(Locator.testId("play-voice-detail")).toHaveText(
          "0 cloud bytes, 5 buffered"
        )

        yield* play.click(Locator.testId("play-voice-escalate-btn"))
        yield* play.expect(Locator.testId("play-voice-tier-badge")).toHaveText("Tier 2 · Duplex")

        yield* play.click(Locator.testId("play-voice-mute-purge-btn"))
        yield* play.expect(Locator.testId("play-voice-consent-banner")).toExist()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
