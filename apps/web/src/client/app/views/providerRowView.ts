import { Html } from "effect/ui/html"
import { RowList, type RingGlyphOptions, type RowHint, type UiSlot } from "@openagentsinc/ui"
import { Button } from "@openagentsinc/ui/primitives"
import { SettingsFold, SettingsNote, SettingsRow } from "@openagentsinc/ui/workbench"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"

/**
 * One provider in the settings "Providers" section: one row. Clicking the row
 * opens its fold. A failure shows as the row's ring and one muted reason.
 */

export type ProviderRingState = "ok" | "warn" | "alert" | "idle" | "working"

/** A status ring that names its state. The old status badge test id rides on it. */
export const providerRing = (
  state: ProviderRingState,
  label: string,
  testId: string
): RingGlyphOptions => ({
  ...(state === "working"
    ? { state: "working" as const }
    : state === "idle"
      ? { state: "idle" as const }
      : { state: "semantic" as const, tone: state }),
  size: 12,
  decorative: false,
  label,
  testId
})

/** A quiet text action at the right of a provider row or in its fold. */
export const providerAction = (
  h: Html.H<AppMsg>,
  options: {
    readonly label: string
    readonly onClick: AppMsg
    readonly testId: string
    readonly disabled?: boolean | undefined
    readonly loading?: boolean | undefined
    readonly selected?: boolean | undefined
  }
) =>
  Button(h, {
    color: "secondary",
    variant: options.selected === true ? "outline" : "ghost",
    size: "xs",
    ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
    ...(options.loading !== undefined ? { loading: options.loading } : {}),
    attrs: {
      "data-testid": options.testId,
      ...(options.selected !== undefined
        ? { "aria-pressed": options.selected ? "true" : "false" }
        : {})
    },
    onClick: options.onClick,
    children: options.label
  })

/** A choice between a few values, as quiet buttons. */
export const providerChoice = <V extends string>(
  h: Html.H<AppMsg>,
  options: {
    readonly value: V
    readonly items: ReadonlyArray<readonly [V, string]>
    readonly testId: (value: V) => string
    readonly onPick: (value: V) => AppMsg
    readonly disabled?: boolean | undefined
  }
) =>
  h.span.class("flex flex-wrap items-center justify-end gap-1").children(
    ...options.items.map(([value, label]) =>
      providerAction(h, {
        label,
        onClick: options.onPick(value),
        testId: options.testId(value),
        disabled: options.disabled,
        selected: options.value === value
      })
    )
  )

/** The opener for a provider's fold, for a row that has no switch yet. */
export const openProviderFold = (id: string) =>
  AppMsg.SettingsToggledAdvanced({ id, open: true })

export interface ProviderBlockOptions {
  readonly key: string
  /** The provider's test id, kept from its old card. */
  readonly testId: string
  /** The short name, such as `Fireworks`. */
  readonly name: string
  readonly ring: RingGlyphOptions
  /** A short muted value, at most 3 words, such as a model name. */
  readonly value?: string | null | undefined
  readonly valueTestId?: string | undefined
  readonly control: UiSlot<AppMsg>
  readonly hint: RowHint
  /** The fold id, such as `provider-fireworks`. */
  readonly foldId: string
  readonly foldRows?: ReadonlyArray<UiSlot<AppMsg> | null> | undefined
  readonly foldChildren?: ReadonlyArray<UiSlot<AppMsg> | null> | undefined
  readonly error?: string | null | undefined
  /**
   * `reach` (default) names a provider we couldn't reach. `general` is for a
   * local tool, where the failure isn't a connection.
   */
  readonly errorKind?: "reach" | "general" | undefined
  readonly errorTestId: string
}

/**
 * Why a provider failed, in plain words. The provider's own message stays in
 * the fold.
 */
export const providerReason = (name: string, error: string): string =>
  /\b40[13]\b|unauthor|forbidden|invalid[^.]*key/i.test(error)
    ? "Key not accepted"
    : `Can't reach ${name}`

export const ProviderBlock = (h: Html.H<AppMsg>, model: AppModel, options: ProviderBlockOptions) => {
  const open = model.settingsAdvancedOpen.includes(options.foldId)
  const error = options.error ? options.error : null
  const foldDomId = `settings-fold-${options.foldId}`
  return h.div
    .key(options.key)
    .class("oa-settings-foldrow oa-settings-provider")
    .attrs({ "data-testid": options.testId })
    .children(
      RowList(h, {
        label: options.name,
        children: [
          SettingsRow(h, {
            key: `${options.key}-row`,
            ring: options.ring,
            // A failure is the row's state: a coral ring and one muted reason.
            pair:
              error !== null
                ? {
                    primary: options.name,
                    muted:
                      options.errorKind === "general"
                        ? "Not working"
                        : providerReason(options.name, error),
                    testId: options.errorTestId
                  }
                : { primary: options.name },
            hint: options.hint,
            expanded: open,
            controls: foldDomId,
            onSelect: AppMsg.SettingsToggledAdvanced({ id: options.foldId, open: !open }),
            mainTestId: `advanced-${options.foldId}`,
            control: h.span.class("oa-settings-value").children(
              options.value
                ? h.span
                    .class("oa-inline-pair-muted")
                    .attrs({ "data-testid": options.valueTestId })
                    .children(options.value)
                : null,
              options.control
            )
          })
        ]
      }),
      SettingsFold(h, {
        id: foldDomId,
        open,
        label: options.name,
        rows: options.foldRows ?? [],
        children: [
          ...(options.foldChildren ?? []),
          error !== null
            ? SettingsNote(h, { text: error, testId: `${options.errorTestId}-detail` })
            : null
        ]
      })
    )
}

/** A full-width line in a fold: a field and its buttons. */
export const providerFieldLine = (
  h: Html.H<AppMsg>,
  field: UiSlot<AppMsg>,
  ...actions: ReadonlyArray<UiSlot<AppMsg> | null>
) =>
  h.div.class("flex items-center gap-2").children(
    h.div.class("min-w-0 flex-1").children(field),
    ...actions
  )

/** A line of buttons in a fold. */
export const providerActionLine = (
  h: Html.H<AppMsg>,
  ...actions: ReadonlyArray<UiSlot<AppMsg> | null>
) => h.div.class("flex flex-wrap items-center gap-2").children(...actions)
