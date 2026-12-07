/**
 * The screens around the doc editor (docs/team-docs/README.md, "Screens"):
 * the page column with its title, the flat list of a team's docs and the
 * share sheet.
 */
import type { Html } from "effect/ui/html"
import type { TeamDocAccess, TeamDocSummary } from "@openagentsinc/shared/team-docs.ts"
import { TEAM_DOC_TITLE_MAX } from "@openagentsinc/shared/team-docs.ts"
import { Button } from "../Button.ts"
import { Checkbox } from "../Checkbox.ts"
import { Dialog } from "../Dialog.ts"
import { Icon } from "../Icon.ts"
import { primitiveInput } from "../primitives/ControlPrimitives.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { Row, RowList } from "../Row.ts"
import type { UiSlot } from "../types.ts"
import { WordSwitcher } from "../WordSwitcher.ts"

// ---------------------------------------------------------------------------
// DocPage
// ---------------------------------------------------------------------------

export interface DocPageOptions<Msg, R = never> {
  readonly title: string
  readonly canWrite: boolean
  readonly onTitleInput: (value: string) => Msg
  /** The title field lost focus or the person pressed Enter. */
  readonly onTitleCommit: Msg
  /** A `DocEditor`. */
  readonly editor: UiSlot<Msg, R>
  readonly testId?: string | undefined
}

/** The page: a 720px column with the title, then the document. No toolbar. */
export const DocPage = <Msg, R = never>(h: Html.H<Msg>, options: DocPageOptions<Msg, R>) =>
  h.div
    .class("oa-doc-page")
    .attrs({ "data-testid": options.testId })
    .children(
      h.div.class("oa-doc-column").children(
        options.canWrite
          ? primitiveInput(h)
            .key("doc-title")
            .class("oa-doc-title")
            .attrs({
              type: "text",
              "aria-label": "Title",
              placeholder: "Untitled",
              maxlength: String(TEAM_DOC_TITLE_MAX),
              autocomplete: "off",
              "data-testid": "doc-title"
            })
            .value(options.title)
            .on("input", ({ value }) => options.onTitleInput(value))
            .on("change", () => options.onTitleCommit)
          : h.h1
            .key("doc-title")
            .class("oa-doc-title")
            .attrs({ "data-testid": "doc-title" })
            .children(options.title),
        options.editor
      )
    )

// ---------------------------------------------------------------------------
// DocsList
// ---------------------------------------------------------------------------

/** `now`, `5m`, `3h`, `2d`, then a date. Both times are passed in, so a story is stable. */
export const formatDocTime = (updatedMs: number, nowMs: number): string => {
  const seconds = Math.max(0, Math.floor((nowMs - updatedMs) / 1000))
  if (seconds < 60) return "now"
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  const date = new Date(updatedMs)
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getMonth()]
  return `${month} ${date.getDate()}`
}

export interface DocsListOptions<Msg> {
  readonly docs: ReadonlyArray<TeamDocSummary>
  /** The time the relative times are measured from. */
  readonly nowMs: number
  readonly loading?: boolean | undefined
  /** False for a viewer: the `+` is not shown. */
  readonly canCreate?: boolean | undefined
  readonly creating?: boolean | undefined
  readonly onOpen: (docId: string) => Msg
  readonly onCreate: Msg
  readonly testId?: string | undefined
}

/** A team's docs as flat rows: title, last editor, when. One `+` creates. */
export const DocsList = <Msg>(h: Html.H<Msg>, options: DocsListOptions<Msg>) => {
  const create = options.canCreate === false
    ? null
    : Button(h, {
      key: "docs-new",
      size: "sm",
      variant: "ghost",
      color: "secondary",
      uniform: true,
      disabled: options.creating === true,
      attrs: { "aria-label": "New doc", title: "New doc", "data-testid": "docs-new" },
      onClick: options.onCreate,
      children: Icon(h, { name: "plus", size: 16 })
    })
  return h.div
    .class("oa-docs-list")
    .attrs({ "data-testid": options.testId ?? "docs-list" })
    .children(
      h.div.class("oa-docs-list-head").children(
        options.docs.length === 0 && options.loading !== true
          ? h.span.class("oa-docs-list-empty").attrs({ "data-testid": "docs-empty" }).children("No docs")
          : h.span,
        options.loading === true && options.docs.length === 0
          ? RingGlyph(h, { state: "working", size: 12, label: "Loading docs" })
          : create
      ),
      options.docs.length === 0
        ? null
        : RowList(h, {
          label: "Docs",
          testId: "docs-rows",
          children: options.docs.map((doc) =>
            Row(h, {
              key: doc.docId,
              size: "settings",
              title: doc.title,
              onSelect: options.onOpen(doc.docId),
              testId: `docs-row-${doc.docId}`,
              mainTestId: `docs-open-${doc.docId}`,
              control: h.span.class("oa-docs-row-meta").children(
                doc.updatedByName !== null
                  ? h.span.class("oa-docs-row-editor").children(doc.updatedByName)
                  : null,
                h.span.class("oa-docs-row-time").children(formatDocTime(doc.updatedMs, options.nowMs))
              )
            })
          )
        })
    )
}

// ---------------------------------------------------------------------------
// DocShareSheet
// ---------------------------------------------------------------------------

export interface DocShareMember {
  readonly accountId: string
  /** Display name or email. */
  readonly name: string
}

export interface DocShareSheetOptions<Msg> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly access: TeamDocAccess
  readonly members: ReadonlyArray<DocShareMember>
  /** The accounts that see a `people` doc. */
  readonly memberAccountIds: ReadonlyArray<string>
  /** Always included, so their box stays checked. */
  readonly creatorAccountId: string
  /** False for a viewer: the sheet shows who sees the doc and changes nothing. */
  readonly canWrite: boolean
  readonly onClose: Msg
  readonly onAccess: (access: TeamDocAccess) => Msg
  readonly onMember: (accountId: string, included: boolean) => Msg
  readonly testId?: string | undefined
}

/** Who sees a doc: the whole team, or the people checked. Each change applies at once. */
export const DocShareSheet = <Msg>(h: Html.H<Msg>, options: DocShareSheetOptions<Msg>) =>
  Dialog(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    open: options.open,
    onClose: options.onClose,
    title: "Share",
    size: "sm",
    testId: options.testId ?? "doc-share-sheet",
    children: h.div.class("oa-doc-share").children(
      WordSwitcher<Msg, TeamDocAccess>(h, {
        key: "doc-share-access",
        label: "Who sees this doc",
        words: [
          { value: "team", word: "Team", disabled: !options.canWrite && options.access !== "team" },
          { value: "people", word: "People", disabled: !options.canWrite && options.access !== "people" }
        ],
        value: options.access,
        onSelect: (access) => options.onAccess(access),
        testId: "doc-share-access"
      }),
      options.access === "people"
        ? h.div
          .class("oa-doc-share-people")
          .attrs({ role: "group", "aria-label": "People", "data-testid": "doc-share-people" })
          .children(
            ...options.members.map((member) =>
              Checkbox<Msg>(h, {
                key: `doc-share-${member.accountId}`,
                checked:
                  member.accountId === options.creatorAccountId ||
                  options.memberAccountIds.includes(member.accountId),
                disabled: !options.canWrite || member.accountId === options.creatorAccountId,
                label: member.name,
                testId: `doc-share-member-${member.accountId}`,
                onCheckedChange: (checked) => options.onMember(member.accountId, checked)
              })
            )
          )
        : null
    )
  })
