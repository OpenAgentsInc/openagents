import { control, defineStories } from "../library/story.ts"
import {
  OfflineOutboxIndicator,
  type OfflineOutboxIndicatorItem
} from "./OfflineOutboxIndicator.ts"

const makeItems = (
  status: OfflineOutboxIndicatorItem["status"]
): ReadonlyArray<OfflineOutboxIndicatorItem> => [
  {
    id: "out-1",
    kind: "send_message",
    label: "Run unit checks",
    status,
    attempts: status === "failed" ? 2 : 1,
    lastError: status === "failed" ? "Network unreachable" : null
  }
]

export default defineStories({
  group: "Patterns",
  title: "OfflineOutboxIndicator",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    online: control.boolean(false),
    syncing: control.boolean(false),
    status: control.select(["pending", "syncing", "failed"], "pending")
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      OfflineOutboxIndicator(h, {
        online: args.online,
        syncing: args.syncing,
        items: makeItems(args.status),
        testId: `${ctx.key}-outbox`,
        onSyncNow: ctx.action("SyncNow"),
        onRetryItem: (id) => ctx.action("Retry", id),
        onDiscardItem: (id) => ctx.action("Discard", id)
      })
    ),
  stories: {
    Default: {},
    Syncing: { args: { online: true, syncing: true, status: "syncing" } },
    Failed: { args: { online: true, status: "failed" } }
  },
  budget: { words: 30 }
})
