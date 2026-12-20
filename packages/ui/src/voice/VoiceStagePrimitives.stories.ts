import { control, defineStories } from "../library/story.ts"
import {
  LiveVoiceTranscript,
  VoiceActionRail,
  VoiceControlDock,
  VoiceStageOrb
} from "./VoiceStagePrimitives.ts"

export default defineStories({
  group: "Patterns",
  title: "VoiceStageOrb",
  covers: ["LiveVoiceTranscript", "VoiceActionRail", "VoiceControlDock"],
  tokens: ["--oa-void", "--oa-surface-1", "--oa-ink-primary", "--oa-ink-muted"],
  args: {
    orbState: control.select(["idle", "listening", "speaking"], "listening"),
    isConnecting: control.boolean(false),
    muted: control.boolean(false),
    isSpeaking: control.boolean(false)
  },
  render: (h, args) =>
    VoiceStageOrb(h, {
      orbState: args.orbState,
      inputLevel: args.muted ? 0 : 0.45,
      outputLevel: args.isSpeaking ? 0.65 : 0.1,
      isConnecting: args.isConnecting,
      muted: args.muted,
      isSpeaking: args.isSpeaking,
      heading: args.isSpeaking ? "Speaking" : args.muted ? "Muted" : "Listening",
      subtitle: "Ready for voice",
      testId: "story-voice-orb"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-voice-orb")).toExist()
    },
    Speaking: { args: { orbState: "speaking", isSpeaking: true } },
    ActionRail: {
      render: (h, _args, ctx) =>
        h.div.style({ width: "340px" }).children(
          VoiceActionRail(h, {
            testIdPrefix: "story-voice",
            onOpenTarget: (target) => ctx.action("OpenTarget", target.conversationId ?? "none"),
            actions: [
              {
                id: "a1",
                toolName: "git_status",
                title: "Check branch",
                summary: "Clean tree",
                status: "done",
                targetView: "chat",
                targetProjectId: null,
                targetConversationId: "c1"
              },
              {
                id: "a2",
                toolName: "run_tests",
                title: "Run tests",
                summary: "Running suite",
                status: "running",
                targetView: null,
                targetProjectId: null,
                targetConversationId: null
              }
            ]
          })
        ),
      budget: { words: 16 }
    },
    Transcript: {
      render: (h) =>
        h.div.style({ width: "340px" }).children(
          LiveVoiceTranscript(h, {
            testIdPrefix: "story-voice",
            assistantSpeakerName: "Sarah",
            emptyLabel: "No turns",
            transcripts: [
              { id: "t1", role: "user", text: "Run checks.", final: true, timestampMs: 1 },
              { id: "t2", role: "assistant", text: "All checks green.", final: true, timestampMs: 2 }
            ]
          })
        ),
      budget: { words: 12 }
    },
    EmptyTranscript: {
      render: (h, _args, ctx) =>
        h.div.style({ width: "340px" }).children(
          LiveVoiceTranscript(h, {
            transcripts: [],
            testIdPrefix: "story-voice-empty",
            assistantSpeakerName: "Sarah",
            emptyLabel: "Ask anything",
            showQuickChips: true,
            quickChips: [
              { label: "Status", text: "Check status" },
              { label: "Diff", text: "Show diff" }
            ],
            onQuickPrompt: (text) => ctx.action("QuickPrompt", text)
          })
        ),
      budget: { words: 8 }
    },
    ControlDock: {
      render: (h, args, ctx) =>
        h.div.style({ width: "380px" }).children(
          VoiceControlDock(h, {
            isConnected: !args.isConnecting,
            isConnecting: args.isConnecting,
            isSpeaking: args.isSpeaking,
            muted: args.muted,
            connectLabel: "Start voice",
            disconnectLabel: "End",
            promptDraft: "Run checks",
            promptPlaceholder: "Message Sarah",
            allowTextWhenDisconnected: true,
            testIdPrefix: "story-voice",
            onConnect: () => ctx.action("Connect"),
            onDisconnect: () => ctx.action("Disconnect"),
            onToggleMute: () => ctx.set("muted", !args.muted),
            onInterrupt: () => ctx.action("Interrupt"),
            onChangePromptDraft: (value) => ctx.action("Draft", value),
            onSendPrompt: () => ctx.action("Send")
          })
        ),
      budget: { words: 10 }
    }
  },
  budget: { words: 8 }
})
