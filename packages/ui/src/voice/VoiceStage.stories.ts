import { Alert } from "../Alert.ts"
import { control, defineStories } from "../library/story.ts"
import { Row, RowList } from "../Row.ts"
import { LiveVoiceTranscript } from "./VoiceStagePrimitives.ts"
import { VoicePanel, VoiceStage } from "./VoiceStage.ts"

export default defineStories({
  group: "Screens",
  title: "VoiceStage",
  covers: ["VoicePanel"],
  spec: "DESIGN-SYSTEM.md#52-idle--voice-presence-screen-oa-devicepng-center",
  status: "stable",
  tokens: ["--oa-void", "--oa-surface-1", "--oa-hairline", "--oa-ink-primary", "--oa-dim", "--oa-dur-base"],
  args: {
    state: control.select(["idle", "listening", "thinking", "speaking", "muted"], "idle"),
    level: control.number(0.5, { min: 0, max: 1, step: 0.05 }),
    connected: control.boolean(false),
    moreOpen: control.boolean(false),
    error: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div
      .style({ display: "flex", width: "100%", height: ctx.viewport === 390 ? "640px" : "560px" })
      .children(
        VoiceStage(h, {
          state: args.state,
          level: args.level,
          moreOpen: args.moreOpen,
          onToggleMore: ctx.set("moreOpen", !args.moreOpen),
          voiceTile: args.connected
            ? {
                icon: args.state === "muted" ? "mic-off" : "audio-lines",
                label: args.state === "muted" ? "Unmute" : "Mute",
                onPress: ctx.set("state", args.state === "muted" ? "listening" : "muted"),
                testId: "voice-tile"
              }
            : {
                icon: "audio-lines",
                label: "Start voice",
                onPress: ctx.set("connected", true),
                testId: "voice-tile"
              },
          notice: args.error
            ? Alert(h, { color: "danger", description: "Voice disconnected — try again." })
            : undefined,
          panel: VoicePanel(h, {
            onClose: ctx.set("moreOpen", false),
            testId: "voice-panel",
            children: [
              RowList(h, {
                label: "Voice options",
                dividers: true,
                children: [
                  Row(h, { key: "voice", pair: { primary: "Voice", muted: "Sarah" }, size: "settings" }),
                  Row(h, { key: "thinking", pair: { primary: "Thinking", muted: "Fast" }, size: "settings" })
                ]
              }),
              LiveVoiceTranscript(h, {
                transcripts: args.connected
                  ? [
                      { id: "t1", role: "user", text: "Check git status.", final: true, timestampMs: 1 },
                      { id: "t2", role: "assistant", text: "Two files changed on main.", final: true, timestampMs: 2 }
                    ]
                  : [],
                assistantSpeakerName: "Sarah",
                emptyLabel: "No transcript",
                testIdPrefix: "story-voice"
              })
            ]
          }),
          testIdPrefix: "story-voice"
        })
      ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.attr("role", "status")).toHaveText("Ready")
    },
    Listening: { args: { state: "listening", connected: true } },
    Speaking: { args: { state: "speaking", connected: true, level: 0.8 } },
    Muted: {
      args: { state: "muted", connected: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("voice-tile")).toHaveAttribute("aria-label", "Unmute")
    },
    Starts: { play: ({ play, Locator }) => play.click(Locator.testId("voice-tile")) },
    Error: { args: { error: true }, budget: { words: 4 } },
    More: {
      args: { moreOpen: true, connected: true, state: "listening" },
      budget: { words: 20 },
      play: ({ play, Locator }) => play.expect(Locator.testId("voice-panel")).toExist()
    },
    Matrix: { matrix: { state: "*", connected: "*" } }
  },
  budget: { words: 0 }
})
