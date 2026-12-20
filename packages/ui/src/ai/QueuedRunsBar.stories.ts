import type { QueuedTurnItem } from "@openagentsinc/shared/wire.ts"
import { control, defineStories } from "../library/story.ts"
import { QueuedRunsBar } from "./QueuedRunsBar.ts"

const sampleQueue: ReadonlyArray<QueuedTurnItem> = [
  {
    id: "q-1",
    text: "Verify server types",
    createdAtMs: 1_766_220_000_000,
    updatedAtMs: 1_766_220_000_000
  },
  {
    id: "q-2",
    text: "Update release changelog",
    createdAtMs: 1_766_220_001_000,
    updatedAtMs: 1_766_220_001_000
  }
]

export default defineStories({
  group: "Patterns",
  title: "QueuedRunsBar",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    running: control.boolean(true),
    editing: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      QueuedRunsBar(h, {
        key: `${ctx.key}-queued`,
        props: {
          items: sampleQueue,
          editingId: args.editing ? "q-1" : null,
          running: args.running
        },
        onEmit: {
          RequestedSendNow: ({ id }) => ctx.action("SendNow", id),
          RequestedEdit: ({ id }) => ctx.action("Edit", id),
          RequestedCancelEdit: () => ctx.action("CancelEdit"),
          RequestedRemove: ({ id }) => ctx.action("Remove", id)
        }
      })
    ),
  stories: {
    Default: {},
    Editing: { args: { editing: true } },
    Idle: { args: { running: false } }
  },
  budget: { words: 30 }
})
