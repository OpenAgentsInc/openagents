import { Button } from "../Button.ts"
import { control, defineStories } from "../library/story.ts"
import { DocShareSheet } from "./DocViews.ts"

const members = [
  { accountId: "acct_ada", name: "Ada" },
  { accountId: "acct_ben", name: "Ben" },
  { accountId: "acct_cara", name: "Cara" }
]

export default defineStories({
  group: "Patterns",
  title: "DocShareSheet",
  spec: "../team-docs/README.md",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-ink-primary", "--oa-ink-faint"],
  args: {
    open: control.boolean(true),
    access: control.select(["team", "people"], "team"),
    ben: control.boolean(true),
    cara: control.boolean(false),
    canWrite: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.children(
      Button(h, {
        color: "secondary",
        variant: "outline",
        size: "sm",
        onClick: ctx.set("open", true),
        attrs: { "data-testid": "story-share-open" },
        children: "Share"
      }),
      DocShareSheet(h, {
        key: ctx.key,
        open: args.open,
        access: args.access,
        members,
        memberAccountIds: ["acct_ada", ...(args.ben ? ["acct_ben"] : []), ...(args.cara ? ["acct_cara"] : [])],
        creatorAccountId: "acct_ada",
        canWrite: args.canWrite,
        onClose: ctx.set("open", false),
        onAccess: (access) => ctx.set("access", access),
        onMember: (accountId, included) =>
          accountId === "acct_ben" ? ctx.set("ben", included) : ctx.set("cara", included)
      })
    ),
  stories: {
    Default: {},
    People: { args: { access: "people" } },
    Viewer: { args: { access: "people", canWrite: false } },
    Closed: { args: { open: false } }
  },
  // The trigger, the title, two words and three names.
  budget: { words: 7 }
})
