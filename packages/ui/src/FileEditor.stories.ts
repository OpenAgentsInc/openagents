import { FileEditor } from "./FileEditor.ts"
import { control, defineStories } from "./library/story.ts"

const tsSample = `export const host = "localhost"
export const port = 8787`

const jsonSample = `{"name":"ui","private":true}`

export default defineStories({
  group: "Patterns",
  title: "FileEditor",
  tokens: ["--oa-surface-0", "--oa-surface-1", "--oa-hairline"],
  args: {
    kind: control.select(["typescript", "json"], "typescript"),
    canEdit: control.boolean(true),
    saving: control.boolean(false),
    truncated: control.boolean(false),
    isDesktop: control.boolean(true)
  },
  render: (h, args, ctx) => {
    const isJson = args.kind === "json"
    const content = isJson ? jsonSample : tsSample
    return h.div.attrs({ style: "width: 100%; max-width: 680px" }).children(
      FileEditor(h, {
        key: `${ctx.key}-${args.kind}`,
        props: {
          path: isJson ? "packages/ui/package.json" : "src/server/config.ts",
          content,
          language: args.kind,
          bytes: content.length,
          truncated: args.truncated,
          canEdit: args.canEdit,
          saving: args.saving,
          isDesktop: args.isDesktop,
          testId: `${ctx.key}-editor`
        },
        onEmit: {
          RequestedSave: ({ path }) => ctx.action("Save", path),
          RequestedOpenInEditor: ({ path }) => ctx.action("OpenInEditor", path),
          RequestedMentionLine: ({ line }) => ctx.action("MentionLine", String(line))
        }
      })
    )
  },
  stories: {
    Default: {},
    JsonPreview: { args: { kind: "json" } },
    ReadOnly: { args: { canEdit: false } }
  }
})
