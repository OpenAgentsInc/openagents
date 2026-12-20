import { control, defineStories } from "../library/story.ts"
import {
  DesktopApprovalDock,
  DesktopFindBar,
  DesktopQuickEntry
} from "./DesktopOverlays.ts"

export default defineStories({
  group: "Patterns",
  title: "DesktopQuickEntry",
  covers: ["DesktopApprovalDock", "DesktopFindBar"],
  tokens: ["--oa-surface-1", "--oa-surface-2", "--oa-ink-primary", "--oa-hairline"],
  args: {
    mode: control.select(["chat", "code"], "chat"),
    decision: control.select(["pending", "once", "session", "denied"], "pending"),
    risk: control.select(["low", "medium", "high"], "medium")
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "440px" }).children(
      DesktopQuickEntry(h, {
        prompt: "Check branch status",
        mode: args.mode,
        lastSubmitted: "Run tests",
        onInput: (value) => ctx.action("Input", value),
        onToggleMode: () => ctx.set("mode", args.mode === "chat" ? "code" : "chat"),
        onSubmit: () => ctx.action("Submit"),
        onClear: () => ctx.action("Clear")
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("dk-quick-entry")).toExist()
    },
    CodeMode: { args: { mode: "code" } },
    FindBar: {
      render: (h, _args, ctx) =>
        h.div.style({ width: "420px" }).children(
          DesktopFindBar(h, {
            query: "token",
            activeIndex: 0,
            sampleText: "Token check passed. Ready for next token check.",
            onQueryChange: (query) => ctx.action("Query", query),
            onPrev: () => ctx.action("Prev"),
            onNext: () => ctx.action("Next"),
            onClear: () => ctx.action("Clear")
          })
        ),
      budget: { words: 16 }
    },
    ApprovalDock: {
      render: (h, args, ctx) =>
        h.div.style({ width: "560px" }).children(
          DesktopApprovalDock(h, {
            toolName: "bash",
            command: "bun test",
            cwd: "packages/ui",
            risk: args.risk,
            decision: args.decision,
            questionTitle: "Target branch?",
            questionOptions: [
              { id: "main", label: "Main", hint: "Direct merge" },
              { id: "draft", label: "Draft branch", hint: "Safe review" }
            ],
            pickedOptionId: "main",
            onDecide: (decision) => ctx.set("decision", decision),
            onPickOption: (id) => ctx.action("PickOption", id)
          })
        ),
      budget: { words: 32 }
    }
  },
  budget: { words: 18 }
})
