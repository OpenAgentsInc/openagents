import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  ChatActionCardPayload,
  type ChatActionCardKind,
  sanitizeActionCardHref
} from "@openagentsinc/shared/chat-control-tools.ts"
import { Button, ButtonLink } from "../Button.ts"
import { Icon, IconName, type IconName as IconNameType } from "../Icon.ts"
import { RingGlyph } from "../RingGlyph.ts"

/**
 * Compact Darklit inline OS / security-boundary action card rendered inside
 * chat messages (e.g., `Connect Google Drive`, `Choose folder`, `Add credits`,
 * `Pair device`, `Sign in`).
 *
 * Follows OpenAgents Darklit design system rules (`docs/design/DESIGN-SYSTEM.md`):
 * - Monochrome obsidian card with specular hairline border, zero drop shadows
 * - At most one inverted primary action button (`--oa-ink-primary` fill)
 * - Strictly validated safe `href` (or callback emit); never exposes secrets
 * - OpenAgents v1.0 USD-credits-only (never Bitcoin/Lightning/sats)
 */

const decodeIconName = Schema.decodeUnknownOption(IconName)

export const resolveActionCardIcon = (
  kind: ChatActionCardKind,
  requested?: string | undefined
): IconNameType => {
  if (requested !== undefined) {
    const parsed = decodeIconName(requested)
    if (parsed._tag === "Some") return parsed.value
  }
  switch (kind) {
    case "oauth":
      return "plug"
    case "folder":
      return "folder"
    case "credits":
      return "gauge"
    case "pair_device":
      return "laptop"
    case "sign_in":
      return "user"
    case "app_update":
      return "download"
    default:
      return "external-link"
  }
}

export const ActionCardProps = Schema.Struct({
  action: ChatActionCardPayload,
  busy: Schema.optional(Schema.Boolean),
  /** When true, always render a callback button even if `action.href` is set. */
  useCallback: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type ActionCardProps = typeof ActionCardProps.Type

const ActionCardModel = Schema.Struct({
  triggered: Schema.Boolean
})
type ActionCardModel = typeof ActionCardModel.Type

const ActionCardMessage = UiSchema.TaggedEnum({
  ClickedAction: {}
})
type ActionCardMessage = typeof ActionCardMessage.Type

export const ActionCardEvents = UiSchema.TaggedEnum({
  Triggered: {
    id: Schema.String,
    kind: Schema.String,
    actionId: Schema.String,
    href: Schema.NullOr(Schema.String),
    provider: Schema.NullOr(Schema.String)
  }
})
export type ActionCardEvents = typeof ActionCardEvents.Type

export const ActionCard = Html.component({
  name: "ActionCard",
  props: ActionCardProps,
  model: ActionCardModel,
  message: ActionCardMessage,
  events: ActionCardEvents,
  restore: false
}).make({
  init: () => ({
    triggered: false
  }),
  update: {
    ClickedAction: ($) => {
      const { action } = $.props
      if ($.props.busy || action.completed) return $.model
      const safeHref = sanitizeActionCardHref(action.href) ?? null
      return $.evolve({ triggered: true }).emit(
        ActionCardEvents.Triggered({
          id: action.id,
          kind: action.kind,
          actionId: action.actionId ?? action.id,
          href: safeHref,
          provider: action.provider ?? null
        })
      )
    }
  },
  view: (h) => {
    const { action, busy, useCallback, testId } = h.props
    const iconName = resolveActionCardIcon(action.kind, action.icon)
    const safeHref = sanitizeActionCardHref(action.href)
    const isCompleted = Boolean(action.completed)
    const detail = action.detail?.trim() ?? ""
    const renderLink = !useCallback && safeHref !== undefined && !isCompleted

    return h.section
      .attrs({
        role: "region",
        "aria-label": action.title,
        "data-testid": testId ?? `action-card-${action.id}`,
        "data-action-kind": action.kind,
        "data-action-completed": isCompleted ? "true" : "false"
      })
      .class(
        "flex min-w-0 items-center justify-between gap-3 rounded-xl border border-default bg-surface-secondary px-3.5 py-2.5"
      )
      .children(
        h.div.class("flex min-w-0 items-center gap-2.5").children(
          h.span
            .attrs({ "aria-hidden": "true" })
            .class(
              "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-subtle bg-surface-elevated text-primary"
            )
            .children(Icon(h, { name: iconName, size: 16 })),
          h.div.class("flex min-w-0 flex-col gap-0.5").children(
            h.span
              .attrs({ "data-testid": "action-card-title" })
              .class("truncate text-[13px] font-medium leading-[18px] text-primary")
              .children(action.title),
            detail.length > 0
              ? h.span
                  .attrs({ "data-testid": "action-card-detail" })
                  .class("truncate text-xs leading-4 text-secondary")
                  .children(detail)
              : null
          )
        ),
        isCompleted
          ? h.span
              .attrs({
                role: "status",
                "data-testid": "action-card-completed"
              })
              .class("inline-flex shrink-0 items-center gap-1.5 text-xs text-secondary")
              .children(
                RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
                h.span(action.completedLabel ?? "Done")
              )
          : renderLink
            ? ButtonLink(h, {
                href: safeHref,
                external: action.external === true,
                color: "primary",
                variant: "solid",
                size: "xs",
                attrs: {
                  "data-testid": "action-card-primary-link",
                  "aria-label": action.actionLabel
                },
                children: [
                  h.span(action.actionLabel),
                  action.external === true
                    ? Icon(h, { name: "arrow-up-right", size: 14 })
                    : null
                ]
              })
            : Button(h, {
                color: "primary",
                variant: "solid",
                size: "xs",
                disabled: Boolean(busy),
                loading: Boolean(busy),
                attrs: {
                  "data-testid": "action-card-primary-btn",
                  "aria-label": action.actionLabel
                },
                onClick: ActionCardMessage.ClickedAction(),
                children: action.actionLabel
              })
      )
  }
})
