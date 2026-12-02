import type { Html } from "effect/ui/html"
import {
  type PushHooksApprovalDetailsData,
  pushHooksApprovalRows
} from "@openagentsinc/shared/git-push-hooks.ts"
import { type SupportedLocale, t } from "@openagentsinc/shared/i18n.ts"
import { Icon } from "../Icon.ts"

export interface PushHooksApprovalDetailsOptions {
  readonly pushHooks: PushHooksApprovalDetailsData
  readonly locale?: SupportedLocale | undefined
  readonly showNote?: boolean | undefined
  readonly className?: string | undefined
}

/**
 * Monochrome `@effect/ui` definition-list displaying the branch, covered hook
 * files, Git-configured push hook commands, and SHA-256 digest beneath a push
 * approval prompt.
 */
export const PushHooksApprovalDetails = <Msg>(
  h: Html.H<Msg>,
  options: PushHooksApprovalDetailsOptions
) => {
  const rows = pushHooksApprovalRows(options.pushHooks, options.locale)
  const showNote = options.showNote !== false

  return h.div
    .attrs({
      "data-approval-detail": "push-hooks",
      "data-testid": "push-hooks-approval-details",
      "data-hook-digest": options.pushHooks.digest
    })
    .class(
      options.className
        ? `flex min-w-0 flex-col gap-2 rounded-lg border border-default bg-surface-secondary px-3 py-2.5 ${options.className}`
        : "flex min-w-0 flex-col gap-2 rounded-lg border border-default bg-surface-secondary px-3 py-2.5"
    )
    .children(
      h.dl
        .class("grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-secondary")
        .children(
          ...rows.map((row, index) =>
            h.div.key(`push-hook-row-${index}`).class("contents").children(
              h.dt.class("font-medium text-secondary whitespace-nowrap").children(row.label),
              h.dd.class("min-w-0 select-text break-words text-primary").children(
                row.name
                  ? h.span.class("mr-2 font-medium text-primary").children(row.name)
                  : null,
                h.code.class("font-mono text-[11px] text-primary").children(row.code)
              )
            )
          )
        ),
      showNote
        ? h.p
            .class("flex items-center gap-1.5 text-[11px] text-tertiary")
            .children(
              Icon(h, { name: "shield", size: 12 }),
              h.span(t("pushHooks.nonBypassNote", undefined, options.locale))
            )
        : null
    )
}
