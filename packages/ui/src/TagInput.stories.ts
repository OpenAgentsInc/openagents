import { control, defineStories } from "./library/story.ts"
import { TagInput } from "./TagInput.ts"

export default defineStories({
  group: "Primitives",
  title: "TagInput",
  spec: "COMPONENT-LIBRARY.md#411-input-and-textarea",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-control"],
  args: {
    placeholder: control.text("design"),
    disabled: control.boolean(false),
    filled: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 320px" }).children(
      TagInput(h, {
        key: `${ctx.key}/${args.filled ? "filled" : "empty"}`,
        props: {
          tags: args.filled ? ["web", "desktop"] : [],
          placeholder: args.placeholder,
          disabled: args.disabled,
          ariaLabel: "Tags",
          testId: "story-tags"
        },
        onEmit: { Changed: ({ tags }) => ctx.action("Changed", tags.join(" ")) }
      })
    ),
  stories: {
    Default: {},
    Empty: { args: { filled: false } },
    Disabled: { args: { disabled: true } }
  },
  budget: { words: 5 }
})
