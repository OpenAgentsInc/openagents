import type { Html } from "effect/ui/html"
import { Badge } from "../Badge.ts"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { RingGlyph } from "../RingGlyph.ts"

export interface OfflineOutboxIndicatorItem {
  readonly id: string
  readonly kind: "send_message" | "steer_message" | "approval_reply" | "triage_mutation"
  readonly label: string
  readonly status: "pending" | "syncing" | "failed"
  readonly attempts: number
  readonly lastError: string | null
}

export interface OfflineOutboxIndicatorOptions<M> {
  readonly online: boolean
  readonly syncing: boolean
  readonly items: ReadonlyArray<OfflineOutboxIndicatorItem>
  readonly testId?: string | undefined
  readonly onSyncNow?: M | undefined
  readonly onRetryItem?: ((id: string) => M) | undefined
  readonly onDiscardItem?: ((id: string) => M) | undefined
}

/**
 * Quiet monochrome pending-sync indicator for durable offline outbox items.
 * Renders nothing when online with zero queued items so normal sessions carry zero extra chrome.
 */
export const OfflineOutboxIndicator = <M>(
  h: Html.H<M>,
  options: OfflineOutboxIndicatorOptions<M>
) => {
  const count = options.items.length
  if (options.online && count === 0) return null

  const failedCount = options.items.filter((i) => i.status === "failed").length
  const headline = !options.online
    ? count > 0
      ? `Offline · ${count} pending sync`
      : "Offline · changes will queue locally"
    : options.syncing
      ? `Syncing ${count} queued ${count === 1 ? "change" : "changes"}…`
      : failedCount > 0
        ? `${failedCount} queued ${failedCount === 1 ? "change" : "changes"} failed to sync`
        : `${count} pending sync`

  return h.section
    .attrs({
      role: "status",
      "aria-live": "polite",
      "data-testid": options.testId ?? "offline-outbox-indicator",
      "data-online": String(options.online),
      "data-pending-count": String(count)
    })
    .class(
      "mx-auto flex w-full max-w-3xl flex-col gap-1.5 rounded-xl border border-subtle bg-surface-secondary px-3 py-2 text-xs text-secondary"
    )
    .children(
      h.div.class("flex flex-wrap items-center justify-between gap-2").children(
        h.div.class("flex min-w-0 items-center gap-2").children(
          options.syncing
            ? RingGlyph(h, { state: "working", size: 12, decorative: true })
            : Icon(h, {
                name: "clock",
                size: 14,
                className: "text-secondary"
              }),
          h.span.class("truncate font-medium text-primary").children(headline),
          Badge(h, {
            color: failedCount > 0 ? "danger" : "secondary",
            variant: "outline",
            size: "sm",
            pill: true,
            attrs: { "data-testid": "offline-outbox-badge" },
            children: !options.online
              ? "Offline"
              : options.syncing
                ? "Syncing"
                : failedCount > 0
                  ? "Retry needed"
                  : "Pending sync"
          })
        ),
        options.online && count > 0 && options.onSyncNow !== undefined
          ? Button(h, {
              color: "secondary",
              variant: "outline",
              size: "2xs",
              disabled: options.syncing,
              attrs: { "data-testid": "offline-outbox-sync-btn" },
              onClick: options.onSyncNow,
              children: [Icon(h, { name: "refresh", size: 14 }), h.span("Sync now")]
            })
          : null
      ),
      count > 0
        ? h.div.class("flex flex-col gap-1 border-t border-subtle pt-1.5").children(
            ...options.items.slice(0, 5).map((item) =>
              h.div
                .key(`outbox-row-${item.id}`)
                .attrs({
                  "data-testid": `offline-outbox-item-${item.id}`,
                  "data-outbox-status": item.status
                })
                .class("flex items-center justify-between gap-2")
                .children(
                  h.div.class("flex min-w-0 items-center gap-1.5").children(
                    h.span.class("truncate text-xs text-primary").children(item.label),
                    item.lastError
                      ? h.span.class("truncate text-xs text-tertiary").children(
                          `· ${item.lastError}`
                        )
                      : null
                  ),
                  h.div.class("flex shrink-0 items-center gap-1").children(
                    item.status === "failed" && options.onRetryItem
                      ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          attrs: { "data-testid": `offline-outbox-retry-${item.id}` },
                          onClick: options.onRetryItem(item.id),
                          children: "Retry"
                        })
                      : null,
                    options.onDiscardItem
                      ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          attrs: { "data-testid": `offline-outbox-discard-${item.id}` },
                          onClick: options.onDiscardItem(item.id),
                          children: "Discard"
                        })
                      : null
                  )
                )
            )
          )
        : null
    )
}
