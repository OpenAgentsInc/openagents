import { defineStories } from "../library/story.ts"
import { SettingConfirmCard } from "./SettingConfirmCard.ts"

export default defineStories({
  group: "Patterns",
  title: "SettingConfirmCard",
  spec: "docs/audits/2026-12-08-ui-simplification-audit.md",
  status: "stable",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-ink-primary", "--oa-ink-muted", "--oa-sem-ok"],
  args: {},
  render: (h, _args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
      SettingConfirmCard(h, {
        key: ctx.key,
        props: {
          change: {
            id: "chg_approvals_demo",
            setting: "Approvals",
            key: "approvals",
            previousValue: "Ask",
            nextValue: "Auto",
            previousRaw: "ask",
            undoable: true
          }
        }
      })
    ),
  stories: {
    Default: {},
    Undone: {
      render: (h, _args, ctx) =>
        h.div.attrs({ style: "width: 100%; max-width: 520px" }).children(
          SettingConfirmCard(h, {
            key: ctx.key,
            props: {
              change: {
                id: "chg_approvals_undone",
                setting: "Approvals",
                key: "approvals",
                previousValue: "Ask",
                nextValue: "Auto",
                previousRaw: "ask",
                undoable: true,
                undone: true
              }
            }
          })
        )
    }
  }
})
