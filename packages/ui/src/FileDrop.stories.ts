import { FileDrop } from "./FileDrop.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "FileDrop",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    label: control.text("Drop files here"),
    hint: control.text("Images or logs"),
    buttonLabel: control.text("Choose files"),
    disabled: control.boolean(false),
    multiple: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 440px" }).children(
      FileDrop(h, {
        key: `${ctx.key}-drop`,
        accept: ["image/png", "text/plain"],
        multiple: args.multiple,
        disabled: args.disabled,
        label: args.label,
        hint: args.hint || undefined,
        buttonLabel: args.buttonLabel,
        testId: `${ctx.key}-file-drop`,
        onPicked: (files) => ctx.action("Picked", String(files.length)),
        onRejected: ({ reason }) => ctx.action("Rejected", String(reason))
      })
    ),
  stories: {
    Default: {},
    Compact: { args: { hint: "" } },
    Disabled: { args: { disabled: true } }
  },
  budget: { words: 12 }
})
