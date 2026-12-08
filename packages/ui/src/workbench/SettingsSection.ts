import type { Html } from "effect/ui/html"
import { Advanced } from "../Advanced.ts"
import type { IconName } from "../Icon.ts"
import { Row, RowList, type RowOptions } from "../Row.ts"
import type { UiSlot } from "../types.ts"
import { checkWordBudget } from "../WordBudget.ts"

/**
 * The settings section (docs/design/COMPONENT-LIBRARY.md §4.28).
 *
 * A title, then flat rows. No subtitle and no card. Technical fields (URLs,
 * environment variables, limits, protocol names) go in the `Advanced` fold at
 * the end. Explanation is a hint on each row, never a description.
 */
export interface SettingsSectionOptions<Msg, R = never> {
  readonly key?: string | undefined
  /** At most 4 words. Also the accessible name of the row list. */
  readonly title: string
  /** Hides the title when the surface already shows it, such as a page header. */
  readonly hideTitle?: boolean | undefined
  /** Rows. `null` entries are dropped. */
  readonly rows: ReadonlyArray<UiSlot<Msg, R> | null>
  /** Content after the rows: a note, or an `Advanced` fold. */
  readonly after?: ReadonlyArray<UiSlot<Msg, NoInfer<R>> | null> | undefined
  readonly testId?: string | undefined
  readonly attrs?: Readonly<Record<string, string | undefined>> | undefined
}

export const SETTINGS_TITLE_WORDS = 4

export const SettingsSection = <Msg, R = never>(
  h: Html.H<Msg>,
  options: SettingsSectionOptions<Msg, R>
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
export const SettingsRow = <Msg, R = never>(h: Html.H<Msg>, options: RowOptions<Msg, R>) =>
  Row(h, { size: "settings", ...options })

export interface SettingsAdvancedOptions<Msg, R = never> {
  /** A stable id. The host keeps the open ids. */
  readonly id: string
  readonly openIds: ReadonlyArray<string>
  readonly onToggle: (id: string, open: boolean) => Msg | undefined
  /** Rows shown when open. `null` entries are dropped. */
  readonly rows?: ReadonlyArray<UiSlot<Msg, R> | null> | undefined
  /** Fields and other content shown when open, after the rows. */
  readonly children?: ReadonlyArray<UiSlot<Msg, R> | null> | undefined
  /** One word. Defaults to `Advanced`. */
  readonly label?: string | undefined
  readonly testId?: string | undefined
}

/**
 * The `Advanced` fold of a settings section. The host holds which folds are
 * open as a list of ids, so one model field serves every fold on a surface.
 */
export const SettingsAdvanced = <Msg, R = never>(
  h: Html.H<Msg>,
  options: SettingsAdvancedOptions<Msg, R>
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

export interface SettingsFoldOptions<Msg, R = never> {
  /** The same id the row's `controls` names. */
  readonly id: string
  readonly open: boolean
  /** The accessible name of the rows, such as the row's label. */
  readonly label: string
  /** Rows shown when open. `null` entries are dropped. */
  readonly rows?: ReadonlyArray<UiSlot<Msg, R> | null> | undefined
  /** Fields and other content shown when open, after the rows. */
  readonly children?: ReadonlyArray<UiSlot<Msg, R> | null> | undefined
  readonly testId?: string | undefined
}

/**
 * The fold a row opens. The row is the button (`Row.expanded`), so a list of
 * such rows never repeats an `Advanced` line. Closed, it renders nothing.
 */
export const SettingsFold = <Msg, R = never>(
  h: Html.H<Msg>,
  options: SettingsFoldOptions<Msg, R>
) => {
  if (!options.open) return null
  const rows = (options.rows ?? []).filter((row) => row !== null)
  const children = (options.children ?? []).filter((node) => node !== null)
  return h.div
    .key(`fold-${options.id}`)
    .class("oa-settings-fold")
    .attrs({ id: options.id, "data-testid": options.testId })
    .children(
      rows.length > 0 ? RowList(h, { label: options.label, children: rows }) : null,
      children.length > 0 ? h.div.class("oa-settings-fields").children(...children) : null
    )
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

export interface SettingsShellSection {
  readonly id: string
  /** One or two words. The section's name everywhere. */
  readonly label: string
  readonly icon: IconName
  /** A value beside the label in the list, such as a balance. */
  readonly value?: string | undefined
}

export interface SettingsShellOptions<Msg, R = never> {
  /**
   * `split` shows the section list beside one section. `stack` shows every
   * section in one column, for a narrow pane. The sections are the same.
   */
  readonly layout: "split" | "stack"
  /** False when the window around a `stack` already shows the `Settings` title. */
  readonly titled?: boolean | undefined
  readonly sections: ReadonlyArray<SettingsShellSection>
  /** The section shown in `split`. */
  readonly activeId?: string | undefined
  readonly onSelect?: ((id: string) => Msg) | undefined
  /** A search field above the section list. */
  readonly search?: UiSlot<Msg, NoInfer<R>> | undefined
  /** Shown in place of the list when a search has no match. Two words. */
  readonly emptyLabel?: string | undefined
  /** The body of a section. `stack` calls it for every section. */
  readonly body: (section: SettingsShellSection) => UiSlot<Msg, R> | null
  /** Notices above the body in `split`. */
  readonly notices?: ReadonlyArray<UiSlot<Msg, NoInfer<R>> | null> | undefined
  readonly navTestId?: string | undefined
  readonly navItemTestId?: ((id: string) => string) | undefined
  readonly testId?: string | undefined
  readonly attrs?: Readonly<Record<string, string | undefined>> | undefined
}

/**
 * The one settings shell (docs/design/2026-12-07-TRANSITION-ROADMAP.md 3.3).
 * Web, desktop and phone render the same section list through it. Only the
 * layout differs.
 */
export const SettingsShell = <Msg, R = never>(
  h: Html.H<Msg>,
  options: SettingsShellOptions<Msg, R>
) => {
  const root = h.main
    .class("oa-settings-shell oa-settings-section")
    .attrs({
      "data-layout": options.layout,
      "data-testid": options.testId,
      ...options.attrs
    })
  if (options.layout === "stack") {
    const singleTitle =
      options.sections.length === 1 ? options.sections[0]!.label : "Settings"
    return root.children(
      h.div.class("oa-settings-shell-body").children(
        options.titled === false ? null : h.h1.class("oa-settings-shell-title").children(singleTitle),
        ...(options.notices ?? []),
        ...options.sections.map((section) => {
          const body = options.body(section)
          return body === null
            ? null
            : h.div
              .key(`settings-section-${section.id}`)
              .class("oa-settings-shell-section")
              .attrs({ "data-section": section.id })
              .children(body)
        })
      )
    )
  }
  const active = options.sections.find((section) => section.id === options.activeId)
    ?? options.sections[0]
  const onSelect = options.onSelect
  return root.children(
    h.nav
      .class("oa-settings-shell-nav")
      .attrs({ "aria-label": "Settings", "data-testid": options.navTestId })
      .children(
        options.search ?? null,
        options.sections.length === 0 && options.emptyLabel !== undefined
          ? h.p.class("oa-settings-note").attrs({ "data-testid": "settings-nav-empty" }).children(
            options.emptyLabel
          )
          : null,
        RowList(h, {
          label: "Settings",
          dividers: false,
          className: "oa-settings-shell-list",
          children: options.sections.map((section) =>
            Row(h, {
              key: `settings-nav-${section.id}`,
              icon: section.icon,
              ...(section.value !== undefined
                ? { pair: { primary: section.label, muted: section.value } }
                : { label: section.label }),
              selected: section.id === options.activeId,
              ...(onSelect !== undefined ? { onSelect: onSelect(section.id) } : {}),
              mainTestId: options.navItemTestId?.(section.id)
            })
          )
        })
      ),
    h.div.class("oa-settings-shell-body").children(
      active !== undefined
        ? h.h1.class("oa-settings-shell-title").children(active.label)
        : null,
      ...(options.notices ?? []),
      active !== undefined ? options.body(active) : null
    )
  )
}
