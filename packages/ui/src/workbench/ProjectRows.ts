import type { Html } from "effect/ui/html"
import { MoreMenu } from "../Menu.ts"
import type { RingGlyphOptions } from "../RingGlyph.ts"
import { Row, RowList } from "../Row.ts"

/**
 * One project in the flat list: a ring for its state, its name and one muted
 * value. The web page and the app pane both map their records into this.
 */
export interface ProjectRowItem {
  readonly id: string
  readonly name: string
  readonly current: boolean
  readonly paused: boolean
  readonly archived: boolean
  readonly repos: ReadonlyArray<string>
  /** The public page of a public project. */
  readonly publicHref: string | null
}

export type ProjectRowAction = "edit" | "archive" | "restore" | "delete" | "public"

/** The ring that states a project's state. */
export const projectRowRing = (item: ProjectRowItem): RingGlyphOptions =>
  item.archived
    ? { state: "idle", label: "Archived" }
    : item.paused
    ? { state: "semantic", tone: "warn", label: "Paused" }
    : item.current
    ? { state: "active", label: "Current" }
    : { state: "idle", settled: true, label: "Ready" }

/** The one muted value of a project row. */
export const projectRowValue = (item: ProjectRowItem): string | undefined =>
  item.archived
    ? "Archived"
    : item.paused
    ? "Paused"
    : item.repos.length === 1
    ? item.repos[0]
    : item.repos.length > 1
    ? `${item.repos.length} repos`
    : undefined

export interface ProjectRowsOptions<Msg> {
  readonly items: ReadonlyArray<ProjectRowItem>
  /** The prefix of each row's test id. */
  readonly testIdPrefix: string
  readonly busy?: boolean | undefined
  readonly onOpen: (projectId: string) => Msg
  readonly onPick: (projectId: string, action: ProjectRowAction) => Msg | undefined
}

const toRowAction = (raw: string): ProjectRowAction | null =>
  raw === "edit" || raw === "archive" || raw === "restore" || raw === "delete" || raw === "public"
    ? raw
    : null

/**
 * The projects list (docs/design/2026-12-07-TRANSITION-ROADMAP.md 6.4).
 * Selecting a row opens the project. Every other action is behind `···`.
 */
export const ProjectRows = <Msg>(h: Html.H<Msg>, options: ProjectRowsOptions<Msg>) =>
  RowList(h, {
    label: "Projects",
    testId: `${options.testIdPrefix}-list`,
    children: options.items.map((item) => {
      const value = projectRowValue(item)
      return Row(h, {
        key: item.id,
        size: "settings",
        ring: projectRowRing(item),
        pair: { primary: item.name, ...(value !== undefined ? { muted: value } : {}) },
        selected: item.current,
        onSelect: options.onOpen(item.id),
        testId: `${options.testIdPrefix}-${item.id}`,
        control: MoreMenu(h, {
          key: `${options.testIdPrefix}-more-${item.id}`,
          label: `More for ${item.name}`,
          testId: `${options.testIdPrefix}-more-${item.id}`,
          ...(options.busy !== undefined ? { disabled: options.busy } : {}),
          items: [
            { value: "edit", label: "Edit" },
            ...(item.publicHref !== null ? [{ value: "public", label: "Public page" }] : []),
            item.archived
              ? { value: "restore", label: "Restore" }
              : { value: "archive", label: "Archive" },
            { value: "delete", label: "Delete", separatorBefore: true }
          ],
          onPick: (raw) => {
            const action = toRowAction(raw)
            return action === null ? undefined : options.onPick(item.id, action)
          }
        })
      })
    })
  })
