import { control, defineStories } from "./library/story.ts"
import { ThemeProvider } from "./Theme.ts"
import { VoiceWaveformCanvas } from "./VoiceWaveformCanvas.ts"

const DEMO_SPEECH_SAMPLES: ReadonlyArray<number> = [
  0.14, 0.28, 0.52, 0.84, 0.66, 0.38, 0.74, 0.92,
  0.58, 0.31, 0.46, 0.88, 0.79, 0.44, 0.62, 0.91,
  0.72, 0.36, 0.54, 0.82, 0.49, 0.25, 0.18, 0.12
]

export default defineStories({
  group: "Patterns",
  title: "VoiceWaveformCanvas",
  covers: ["VoiceWaveformCanvas"],
  spec: "docs/mobile/coalesce-spec.md#41-the-boundary-law",
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-arcade-tint",
    "--oa-frame-line",
    "--oa-sem-warn",
    "--oa-radius-control",
    "--oa-dim"
  ],
  args: {
    theme: control.select(["darklit", "arcade", "psionic"], "darklit"),
    state: control.select(["idle", "listening", "speaking", "muted"], "listening"),
    level: control.number(0.7, { min: 0, max: 1, step: 0.05 }),
    barCount: control.select([16, 24, 32], 24),
    dimmed: control.boolean(false),
    gpu: control.boolean(true)
  },
  render: (h, args) =>
    ThemeProvider(h, { theme: "dark", colorTheme: args.theme })
      .style({ width: "280px", padding: "12px", background: "var(--oa-void)" })
      .children(
        VoiceWaveformCanvas(h, {
          state: args.state,
          level: args.level,
          samples: args.state === "idle" || args.state === "muted" ? undefined : DEMO_SPEECH_SAMPLES,
          barCount: args.barCount,
          dimmed: args.dimmed,
          gpu: args.gpu,
          label: "Voice waveform",
          testId: "story-voice-waveform"
        })
      ),
  stories: {
    DarklitListening: {
      args: { theme: "darklit", state: "listening", level: 0.7 },
      play: ({ play, Locator }) =>
        play
          .expect(Locator.testId("story-voice-waveform"))
          .toHaveAttribute("aria-label", "Voice waveform")
    },
    ArcadeSpeaking: {
      args: { theme: "arcade", state: "speaking", level: 0.85 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-voice-waveform")).toHaveAttribute("data-state", "speaking")
    },
    PsionicActive: {
      args: { theme: "psionic", state: "listening", level: 0.75 }
    },
    Idle: {
      args: { state: "idle", level: 0 }
    },
    Muted: {
      args: { state: "muted", level: 0 }
    }
  },
  budget: { words: 0 }
})
