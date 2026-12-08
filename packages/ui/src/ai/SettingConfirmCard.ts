import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { ChatSettingChange } from "@openagentsinc/shared/chat-control-tools.ts"
import { Icon } from "../Icon.ts"
import { Button } from "../primitives/index.ts"
import { RingGlyph } from "../RingGlyph.ts"

/**
 * Compact 1-row Darklit inline receipt card for settings changed via chat
 * (e.g. `Approvals` `Ask → Auto`), with an optional 1-click `Undo` action.
 *
 * Follows OpenAgents Darklit rules (`docs/design/DESIGN-SYSTEM.md`):
 * - Hairline obsidian row (`border-subtle`, `bg-surface-secondary`), zero drop shadow
 * - Ring-only semantic accent (`ok` emerald ring when applied, `idle` ring when undone)
 * - Two-tone inline typography (`primary` setting label + `secondary` value transition)
 */

export const SettingConfirmCardProps = Schema.Struct({
  change: ChatSettingChange,
  undoing: Schema.optional(Schema.Boolean),
  showUndo: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type SettingConfirmCardProps = typeof SettingConfirmCardProps.Type

const SettingConfirmCardModel = Schema.Struct({
  localUndone: Schema.Boolean
})
type SettingConfirmCardModel = typeof SettingConfirmCardModel.Type

const SettingConfirmCardMessage = UiSchema.TaggedEnum({
  ClickedUndo: {}
})
type SettingConfirmCardMessage = typeof SettingConfirmCardMessage.Type

export const SettingConfirmCardEvents = UiSchema.TaggedEnum({
  Undid: {
    id: Schema.String,
    key: Schema.String,
    setting: Schema.String,
    previousValue: Schema.String,
    nextValue: Schema.String,
    previousRaw: Schema.optional(Schema.Unknown)
  }
})
export type SettingConfirmCardEvents = typeof SettingConfirmCardEvents.Type

export const SettingConfirmCard = Html.component({
  name: "SettingConfirmCard",
  props: SettingConfirmCardProps,
  model: SettingConfirmCardModel,
  message: SettingConfirmCardMessage,
  events: SettingConfirmCardEvents,
  restore: false
}).make({
  init: ($) => ({
    localUndone: Boolean($.props.change.undone)
  }),
  update: {
    ClickedUndo: ($) => {
      const { change } = $.props
      if ($.props.undoing || $.model.localUndone || change.undone) return $.model
      return $.evolve({ localUndone: true }).emit(
        SettingConfirmCardEvents.Undid({
          id: change.id,
          key: change.key,
          setting: change.setting,
          previousValue: change.previousValue,
          nextValue: change.nextValue,
          ...(change.previousRaw !== undefined ? { previousRaw: change.previousRaw } : {})
        })
      )
    }
  },
  view: (h, model) => {
    const { change, undoing, showUndo, testId } = h.props
    const isUndone = Boolean(change.undone) || model.localUndone
    const canUndo =
      !isUndone &&
      showUndo !== false &&
      change.undoable !== false
    const transitionText = isUndone
      ? `Restored to ${change.previousValue}`
      : `${change.previousValue} → ${change.nextValue}`

    return h.div
      .attrs({
        role: "status",
        "aria-label": `${change.setting}: ${transitionText}`,
        "data-testid": testId ?? `setting-confirm-card-${change.id}`,
        "data-setting-key": change.key,
        "data-setting-undone": isUndone ? "true" : "false"
      })
      .class(
        "flex min-w-0 items-center justify-between gap-3 rounded-lg border border-subtle bg-surface-secondary px-3 py-2 text-[13px] leading-[18px]"
      )
      .children(
        h.div.class("flex min-w-0 items-center gap-2").children(
          RingGlyph(h, {
            size: 10,
            decorative: true,
            ...(isUndone
              ? { state: "idle" as const }
              : { state: "semantic" as const, tone: "ok" as const })
          }),
          h.span
            .attrs({ "data-testid": "setting-confirm-label" })
            .class("shrink-0 font-medium text-primary")
            .children(change.setting),
          h.span
            .attrs({ "data-testid": "setting-confirm-value" })
            .class("truncate text-secondary tabular-nums")
            .children(transitionText)
        ),
        canUndo
          ? Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              disabled: Boolean(undoing),
              loading: Boolean(undoing),
              attrs: {
                "data-testid": "setting-confirm-undo",
                "aria-label": `Undo ${change.setting} change`
              },
              onClick: SettingConfirmCardMessage.ClickedUndo(),
              children: [
                Icon(h, { name: "undo-2", size: 14 }),
                h.span(undoing ? "Undoing…" : "Undo")
              ]
            })
          : isUndone
            ? h.span
                .attrs({ "data-testid": "setting-confirm-undone-badge" })
                .class("shrink-0 text-xs text-tertiary")
                .children("Undone")
            : null
      )
  }
})
