import type { Html } from "effect/ui/html"
import { Advanced } from "../Advanced.ts"
import { Row, RowList, type RowOptions } from "../Row.ts"
import type { UiChild } from "../types.ts"
import { checkWordBudget } from "../WordBudget.ts"

/**
 * The settings section (docs/design/COMPONENT-LIBRARY.md §4.28).
 *
 * A title, then flat rows. No subtitle and no card. Technical fields (URLs,
 * environment variables, limits, protocol names) go in the `Advanced` fold at
 * the end. Explanation is a hint on each row, never a description.
 */
export interface SettingsSectionOptions<Msg> {
  readonly key?: string | undefined
  /** At most 4 words. Also the accessible name of the row list. */
  readonly title: string
  /** Hides the title when the surface already shows it, such as a page header. */
  readonly hideTitle?: boolean | undefined
  /** Rows. `null` entries are dropped. */
  readonly rows: ReadonlyArray<UiChild<Msg> | null>
  /** Content after the rows: a note, or an `Advanced` fold. */
  readonly after?: ReadonlyArray<UiChild<Msg> | null> | undefined
  readonly testId?: string | undefined
  readonly attrs?: Readonly<Record<string, string | undefined>> | undefined
}

export const SETTINGS_TITLE_WORDS = 4

export const SettingsSection = <Msg>(
  h: Html.H<Msg>,
  options: SettingsSectionOptions<Msg>
) => {
  checkWordBudget("SettingsSection", "title", options.title, SETTINGS_TITLE_WORDS)
  const rows = options.rows.filter((row) => row !== null)
  const after = (options.after ?? []).filter((node) => node !== null)
  const section = h.section
    .class("oa-settings-section")
    .attrs({ "data-testid": options.testId, ...options.attrs })
    .children(
      options.hideTitle === true
        ? null
        : h.h2.class("oa-settings-title").children(options.title),
      rows.length > 0 ? RowList(h, { label: options.title, children: rows }) : null,
      ...after
    )
  return options.key !== undefined ? section.key(options.key) : section
}

/** A 44px settings row: label or pair on the left, one control on the right. */
export const SettingsRow = <Msg>(h: Html.H<Msg>, options: RowOptions<Msg>) =>
  Row(h, { size: "settings", ...options })

export interface SettingsAdvancedOptions<Msg> {
  /** A stable id. The host keeps the open ids. */
  readonly id: string
  readonly openIds: ReadonlyArray<string>
  readonly onToggle: (id: string, open: boolean) => Msg | undefined
  /** Rows shown when open. `null` entries are dropped. */
  readonly rows?: ReadonlyArray<UiChild<Msg> | null> | undefined
  /** Fields and other content shown when open, after the rows. */
  readonly children?: ReadonlyArray<UiChild<Msg> | null> | undefined
  /** One word. Defaults to `Advanced`. */
  readonly label?: string | undefined
  readonly testId?: string | undefined
}

/**
 * The `Advanced` fold of a settings section. The host holds which folds are
 * open as a list of ids, so one model field serves every fold on a surface.
 */
export const SettingsAdvanced = <Msg>(
  h: Html.H<Msg>,
  options: SettingsAdvancedOptions<Msg>
) => {
  const rows = (options.rows ?? []).filter((row) => row !== null)
  const children = (options.children ?? []).filter((node) => node !== null)
  return Advanced(h, {
    key: `advanced-${options.id}`,
    open: options.openIds.includes(options.id),
    onOpenChange: (open) => options.onToggle(options.id, open),
    label: options.label,
    testId: options.testId ?? `advanced-${options.id}`,
    children: h.div.class("oa-settings-advanced").children(
      rows.length > 0 ? RowList(h, { label: options.label ?? "Advanced", children: rows }) : null,
      children.length > 0 ? h.div.class("oa-settings-fields").children(...children) : null
    )
  })
}

/** Toggles one id in a list of open fold ids. */
export const toggleSettingsAdvanced = (
  openIds: ReadonlyArray<string>,
  id: string,
  open: boolean
): Array<string> => {
  const rest = openIds.filter((entry) => entry !== id)
  return open ? [...rest, id] : rest
}

export interface SettingsNoteOptions {
  /** One sentence, at most 10 words where we write it. Errors pass through. */
  readonly text: string
  readonly tone?: "muted" | "alert" | undefined
  readonly testId?: string | undefined
}

/** One quiet line under a section: a result or an error. */
export const SettingsNote = <Msg>(h: Html.H<Msg>, options: SettingsNoteOptions) =>
  h.p
    .class("oa-settings-note")
    .attrs({
      "data-tone": options.tone ?? "muted",
      "data-testid": options.testId,
      role: options.tone === "alert" ? "alert" : undefined
    })
    .children(options.text)
