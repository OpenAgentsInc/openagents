import { control, defineStories } from "../library/story.ts"
import {
  ComposerFoot,
  ComposerFootChip,
  ComposerIconControl,
  ComposerSendButton,
  ComposerStopButton,
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea
} from "./PromptInput.ts"

export default defineStories({
  group: "Patterns",
  title: "InputGroup",
  covers: [
    "InputGroupAddon",
    "InputGroupTextarea",
    "ComposerIconControl",
    "ComposerSendButton",
    "ComposerStopButton",
    "ComposerFoot",
    "ComposerFootChip"
  ],
  spec: "COMPONENT-LIBRARY.md#423-composer",
  status: "stable",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-ink-primary", "--oa-ink-muted"],
  args: {
    value: control.text("Fix login redirect"),
    running: control.boolean(false),
    mode: control.select(["Build", "Plan"], "Build")
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      InputGroup(h, { testId: "story-input-group" }).children(
        InputGroupTextarea(h, {
          value: args.value,
          placeholder: "Ask anything",
          onInput: (next) => ctx.set("value", next)
        }),
        InputGroupAddon(h, {
          align: "block-end",
          children: [
            ComposerIconControl(h, {
              icon: "paperclip",
              label: "Attach file",
              testId: "story-attach",
              onClick: ctx.action("Attach")
            }),
            args.running
              ? ComposerStopButton(h, { onClick: ctx.action("Stop") })
              : ComposerSendButton(h, { disabled: args.value.trim().length === 0 })
          ]
        })
      ),
      ComposerFoot(h, {
        left: [
          ComposerFootChip(h, {
            icon: "sparkles",
            label: args.mode,
            active: true,
            onClick: ctx.action("Mode", args.mode)
          })
        ],
        right: [
          ComposerFootChip(h, {
            icon: "folder",
            label: "openagents",
            onClick: ctx.action("Workspace")
          })
        ]
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("story-input-group")).toExist()
    },
    Running: { args: { running: true } },
    Empty: { args: { value: "" } }
  },
  budget: { words: 12 }
})
