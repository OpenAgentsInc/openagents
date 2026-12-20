import { control, defineStories } from "../library/story.ts"
import {
  DesktopAssistantTurn,
  DesktopMessageActions,
  DesktopThinkingDisclosure,
  DesktopToolCallDisclosure,
  DesktopUserBubble
} from "./DesktopMessages.ts"

export default defineStories({
  group: "Patterns",
  title: "DesktopAssistantTurn",
  covers: [
    "DesktopMessageActions",
    "DesktopThinkingDisclosure",
    "DesktopToolCallDisclosure",
    "DesktopUserBubble"
  ],
  tokens: ["--oa-surface-0", "--oa-surface-1", "--oa-ink-primary", "--oa-ink-muted"],
  args: {
    thinkingOpen: control.boolean(false),
    toolOpen: control.boolean(false),
    streaming: control.boolean(false),
    copied: control.boolean(false),
    vote: control.select(["none", "up", "down"], "none")
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "520px", display: "flex", flexDirection: "column", gap: "12px" }).children(
      DesktopUserBubble(h, {
        id: "u1",
        text: "Fix token refresh.",
        attachmentLabel: "auth.ts",
        onEdit: () => ctx.action("EditUser", "u1")
      }),
      DesktopAssistantTurn(h, {
        id: "a1",
        children: [
          DesktopThinkingDisclosure(h, {
            id: "th1",
            summary: "Checked auth flow",
            content: "Token refreshes cleanly.",
            open: args.thinkingOpen,
            streaming: args.streaming,
            onToggle: () => ctx.set("thinkingOpen", !args.thinkingOpen)
          }),
          DesktopToolCallDisclosure(h, {
            id: "tc1",
            name: "read_file",
            summary: "auth.ts",
            status: "done",
            durationMs: 42,
            diffAdded: 2,
            diffRemoved: 1,
            inputJson: "{\"path\":\"auth.ts\"}",
            outputText: "ok",
            open: args.toolOpen,
            onToggle: () => ctx.set("toolOpen", !args.toolOpen)
          }),
          h.p.children("Patch applied.")
        ],
        actions: {
          id: "m1",
          copied: args.copied,
          vote: args.vote,
          meta: "1.2s",
          alwaysVisible: true,
          onCopy: () => ctx.set("copied", true),
          onRetry: () => ctx.action("Retry", "a1"),
          onVote: (nextVote) => ctx.set("vote", nextVote)
        }
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("dk-assistant-turn-a1")).toExist()
    },
    Expanded: { args: { thinkingOpen: true, toolOpen: true } },
    Streaming: { args: { streaming: true } },
    UserBubbleOnly: {
      render: (h, _args, ctx) =>
        h.div.style({ width: "420px" }).children(
          DesktopUserBubble(h, {
            id: "u2",
            text: "Run unit suite.",
            attachmentLabel: "test.ts",
            onEdit: () => ctx.action("EditUser", "u2")
          })
        ),
      budget: { words: 8 }
    },
    ActionsOnly: {
      render: (h, args, ctx) =>
        DesktopMessageActions(h, {
          id: "m2",
          copied: args.copied,
          vote: args.vote,
          meta: "0.8s",
          alwaysVisible: true,
          onCopy: () => ctx.set("copied", true),
          onRetry: () => ctx.action("Retry", "m2"),
          onVote: (nextVote) => ctx.set("vote", nextVote)
        }),
      budget: { words: 6 }
    }
  },
  budget: { words: 36 }
})
