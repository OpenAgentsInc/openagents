/**
 * ThreadInboxSidebar — Darklit v2 port of the multi-shelf, token-driven
 * thread inbox sidebar (Drafts, Pinned, Working, Thread Groups with tree
 * connectors, Snoozed, Settled, 3-line configurable cards, slim/folder/outline
 * variants, and hover-swap status-slot actions), plus OpenAgents Hybrid
 * compositions combining our current Sidebar chrome, RingGlyph status rings,
 * team switcher, nav places, and USD credits footer.
 */
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon, type IconName } from "../Icon.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import { Sidebar, SidebarProfileRow, SidebarTeamSwitcher, type SidebarThreadState } from "../Sidebar.ts"
import { primitiveButton, primitiveInput } from "../primitives/ControlPrimitives.ts"
import type { UiSlot } from "../types.ts"

export type InboxSidebarVariant = "card" | "slim" | "folder" | "hybrid" | "hybrid-folders"
export type InboxShelfId = "pinned" | "working" | "snoozed" | "settled"
export type InboxThreadStatus = "working" | "waiting" | "failed" | "done" | "idle"

export type InboxRowTokenId =
  | "title"
  | "projectIcon"
  | "projectName"
  | "environment"
  | "branch"
  | "terminals"
  | "subagents"
  | "pullRequest"
  | "issues"
  | "agents"
  | "time"
  | "spacer"

export interface InboxRowLayout {
  readonly top: ReadonlyArray<InboxRowTokenId>
  readonly middle: ReadonlyArray<InboxRowTokenId>
  readonly bottom: ReadonlyArray<InboxRowTokenId>
}

export const FULL_CARD_LAYOUT: InboxRowLayout = {
  top: ["projectIcon", "projectName", "spacer", "time"],
  middle: ["title"],
  bottom: ["environment", "spacer", "terminals", "subagents", "pullRequest", "issues", "agents"]
}

export const HYBRID_DARKLIT_LAYOUT: InboxRowLayout = {
  top: ["title", "spacer", "time"],
  middle: [],
  bottom: ["projectName", "environment", "branch", "spacer", "terminals", "pullRequest"]
}

export const InboxThreadSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  projectId: Schema.String,
  projectName: Schema.String,
  projectIcon: Schema.String,
  environment: Schema.String,
  environmentKind: Schema.Literals(["local", "cloud"]),
  branch: Schema.NullOr(Schema.String),
  status: Schema.Literals(["working", "waiting", "failed", "done", "idle"]),
  statusLabel: Schema.NullOr(Schema.String),
  timeAgo: Schema.String,
  providerLabel: Schema.String,
  terminals: Schema.Number,
  subagents: Schema.Number,
  prNumber: Schema.NullOr(Schema.Number),
  prState: Schema.NullOr(Schema.Literals(["open", "merged", "draft"])),
  issueKey: Schema.NullOr(Schema.String),
  hasDraft: Schema.Boolean,
  unread: Schema.Boolean,
  shelf: Schema.Literals(["pinned", "working", "snoozed", "settled"]),
  groupId: Schema.NullOr(Schema.String),
  groupTitle: Schema.NullOr(Schema.String)
})

export type InboxThread = typeof InboxThreadSchema.Type

export const InboxDraftSchema = Schema.Struct({
  id: Schema.String,
  projectName: Schema.String,
  preview: Schema.String,
  timeAgo: Schema.String
})

export type InboxDraft = typeof InboxDraftSchema.Type

export const DEFAULT_INBOX_DRAFTS: ReadonlyArray<InboxDraft> = [
  {
    id: "draft-1",
    projectName: "openagents",
    preview: "Draft: tighten mobile composer padding",
    timeAgo: "now"
  }
]

export const DEFAULT_INBOX_THREADS: ReadonlyArray<InboxThread> = [
  {
    id: "thr-pin-1",
    title: "Stack composer into full-width body and footer",
    projectId: "proj-oa",
    projectName: "openagents",
    projectIcon: "layers",
    environment: "MacBook Pro",
    environmentKind: "local",
    branch: "feat/composer-layout",
    status: "working",
    statusLabel: "Working 2m",
    timeAgo: "2m",
    providerLabel: "Agent Q",
    terminals: 2,
    subagents: 1,
    prNumber: 14712,
    prState: "open",
    issueKey: "OA-412",
    hasDraft: false,
    unread: false,
    shelf: "pinned",
    groupId: null,
    groupTitle: null
  },
  {
    id: "thr-pin-2",
    title: "Verify Convex production schema parity",
    projectId: "proj-site",
    projectName: "openagents.com",
    projectIcon: "globe",
    environment: "Cloud sandbox",
    environmentKind: "cloud",
    branch: "main",
    status: "waiting",
    statusLabel: "Waiting",
    timeAgo: "9m",
    providerLabel: "Psionic",
    terminals: 0,
    subagents: 0,
    prNumber: 904,
    prState: "draft",
    issueKey: null,
    hasDraft: true,
    unread: true,
    shelf: "pinned",
    groupId: null,
    groupTitle: null
  },
  {
    id: "thr-grp-1",
    title: "Port thread row token layout engine",
    projectId: "proj-oa",
    projectName: "openagents",
    projectIcon: "layers",
    environment: "MacBook Pro",
    environmentKind: "local",
    branch: "feat/sidebar-inbox",
    status: "working",
    statusLabel: "Working 48s",
    timeAgo: "1m",
    providerLabel: "Agent Q",
    terminals: 1,
    subagents: 2,
    prNumber: 14719,
    prState: "open",
    issueKey: "OA-428",
    hasDraft: false,
    unread: false,
    shelf: "working",
    groupId: "grp-sidebar",
    groupTitle: "Sidebar exploration"
  },
  {
    id: "thr-grp-2",
    title: "Add tree connector lines for grouped threads",
    projectId: "proj-oa",
    projectName: "openagents",
    projectIcon: "layers",
    environment: "MacBook Pro",
    environmentKind: "local",
    branch: "feat/sidebar-inbox",
    status: "done",
    statusLabel: "Done",
    timeAgo: "6m",
    providerLabel: "Agent Q",
    terminals: 0,
    subagents: 0,
    prNumber: 14719,
    prState: "open",
    issueKey: null,
    hasDraft: false,
    unread: true,
    shelf: "working",
    groupId: "grp-sidebar",
    groupTitle: "Sidebar exploration"
  },
  {
    id: "thr-work-3",
    title: "Fix flaky Metal 4 preemption test on 19301",
    projectId: "proj-psionic",
    projectName: "psionic",
    projectIcon: "cpu",
    environment: "Studio M4",
    environmentKind: "local",
    branch: "fix/metal-preempt",
    status: "failed",
    statusLabel: "Failed",
    timeAgo: "14m",
    providerLabel: "Agent Q",
    terminals: 1,
    subagents: 0,
    prNumber: null,
    prState: null,
    issueKey: "PS-89",
    hasDraft: false,
    unread: true,
    shelf: "working",
    groupId: null,
    groupTitle: null
  },
  {
    id: "thr-work-4",
    title: "Expose Inkling 2 Mini in model picker",
    projectId: "proj-oa",
    projectName: "openagents",
    projectIcon: "layers",
    environment: "Cloud sandbox",
    environmentKind: "cloud",
    branch: "feat/inkling-mini",
    status: "idle",
    statusLabel: null,
    timeAgo: "28m",
    providerLabel: "Psionic",
    terminals: 0,
    subagents: 0,
    prNumber: 14705,
    prState: "merged",
    issueKey: null,
    hasDraft: false,
    unread: false,
    shelf: "working",
    groupId: null,
    groupTitle: null
  },
  {
    id: "thr-snz-1",
    title: "Audit iOS WKWebView offline draft sync",
    projectId: "proj-oa",
    projectName: "openagents",
    projectIcon: "layers",
    environment: "MacBook Pro",
    environmentKind: "local",
    branch: "ios/offline-drafts",
    status: "idle",
    statusLabel: null,
    timeAgo: "2h",
    providerLabel: "Agent Q",
    terminals: 0,
    subagents: 0,
    prNumber: null,
    prState: null,
    issueKey: "OA-390",
    hasDraft: false,
    unread: false,
    shelf: "snoozed",
    groupId: null,
    groupTitle: null
  },
  {
    id: "thr-set-1",
    title: "Hover-only assistant model and copy row",
    projectId: "proj-oa",
    projectName: "openagents",
    projectIcon: "layers",
    environment: "MacBook Pro",
    environmentKind: "local",
    branch: "main",
    status: "idle",
    statusLabel: null,
    timeAgo: "4h",
    providerLabel: "Agent Q",
    terminals: 0,
    subagents: 0,
    prNumber: 14698,
    prState: "merged",
    issueKey: null,
    hasDraft: false,
    unread: false,
    shelf: "settled",
    groupId: null,
    groupTitle: null
  },
  {
    id: "thr-set-2",
    title: "Ship Darklit status page telemetry",
    projectId: "proj-site",
    projectName: "openagents.com",
    projectIcon: "globe",
    environment: "Cloud sandbox",
    environmentKind: "cloud",
    branch: "main",
    status: "idle",
    statusLabel: null,
    timeAgo: "1d",
    providerLabel: "Psionic",
    terminals: 0,
    subagents: 0,
    prNumber: 891,
    prState: "merged",
    issueKey: null,
    hasDraft: false,
    unread: false,
    shelf: "settled",
    groupId: null,
    groupTitle: null
  }
]

const ThreadInboxSidebarPropsSchema = Schema.Struct({
  variant: Schema.Literals(["card", "slim", "folder", "hybrid", "hybrid-folders"]),
  initialActiveId: Schema.optional(Schema.String),
  creditsAmount: Schema.optional(Schema.String),
  showSearch: Schema.optional(Schema.Boolean),
  showDrafts: Schema.optional(Schema.Boolean),
  showRowLayoutToggle: Schema.optional(Schema.Boolean),
  height: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})

const ThreadInboxModelSchema = Schema.Struct({
  activeId: Schema.String,
  searchQuery: Schema.String,
  searchOpen: Schema.Boolean,
  drafts: Schema.Array(InboxDraftSchema),
  threads: Schema.Array(InboxThreadSchema),
  collapsedShelves: Schema.Array(Schema.String),
  collapsedGroups: Schema.Array(Schema.String),
  collapsedFolders: Schema.Array(Schema.String),
  activeVariant: Schema.Literals(["card", "slim", "folder", "hybrid", "hybrid-folders"]),
  activeNav: Schema.String
})

const ThreadInboxMsg = UiSchema.TaggedEnum({
  SelectedThread: { id: Schema.String },
  SelectedNav: { id: Schema.String },
  ToggledSearch: {},
  ChangedSearch: { query: Schema.String },
  ToggledShelf: { shelf: Schema.String },
  ToggledGroup: { groupId: Schema.String },
  ToggledFolder: { projectId: Schema.String },
  ToggledPin: { id: Schema.String },
  SnoozedThread: { id: Schema.String },
  SettledThread: { id: Schema.String },
  DiscardedDraft: { id: Schema.String },
  DiscardedThreadDraft: { id: Schema.String },
  AddedDraft: {},
  ChangedVariant: { variant: Schema.Literals(["card", "slim", "folder", "hybrid", "hybrid-folders"]) }
})
type ThreadInboxMsg = typeof ThreadInboxMsg.Type

const ringOptsFor = (status: InboxThreadStatus, active: boolean): RingGlyphOptions => {
  switch (status) {
    case "working":
      return { state: "working", size: 10 }
    case "waiting":
      return { state: "semantic", tone: "warn", size: 10 }
    case "failed":
      return { state: "semantic", tone: "alert", size: 10 }
    default:
      return { state: active ? "active" : "idle", size: 10 }
  }
}

const safeProjectIcon = (name: string): IconName => {
  if (name === "globe" || name === "cpu" || name === "folder" || name === "code" || name === "box") {
    return name
  }
  return "layers"
}

const toggleInList = (list: ReadonlyArray<string>, id: string): Array<string> =>
  list.includes(id) ? list.filter((item) => item !== id) : [...list, id]

const renderStatusSlot = (
  h: Html.H<ThreadInboxMsg>,
  thread: InboxThread,
  active: boolean,
  isHybrid: boolean
) => {
  const isSettled = thread.shelf === "settled"
  const isSnoozed = thread.shelf === "snoozed"
  const isPinned = thread.shelf === "pinned"

  const statusText = thread.statusLabel ?? thread.timeAgo
  const statusTone =
    thread.status === "working"
      ? "working"
      : thread.status === "waiting"
        ? "warn"
        : thread.status === "failed"
          ? "alert"
          : thread.status === "done"
            ? "done"
            : "muted"

  return h.span
    .class("oa-inbox-status-slot")
    .attrs({ "data-slot": "inbox-status-slot" })
    .children(
      h.span
        .class("oa-inbox-status-rest")
        .attrs({ "data-tone": statusTone })
        .children(
          !isHybrid && (thread.status === "working" || thread.status === "waiting" || thread.status === "failed")
            ? RingGlyph(h, ringOptsFor(thread.status, active))
            : null,
          h.span(statusText)
        ),
      h.span
        .class("oa-inbox-status-actions")
        .children(
          thread.hasDraft
            ? primitiveButton(h)
                .class("oa-inbox-row-action")
                .attrs({
                  type: "button",
                  "aria-label": `Discard draft on ${thread.title}`,
                  title: "Discard draft"
                })
                .on("click", () => ThreadInboxMsg.DiscardedThreadDraft({ id: thread.id }))
                .children(Icon(h, { name: "x", size: 14 }))
            : null,
          primitiveButton(h)
            .class("oa-inbox-row-action")
            .attrs({
              type: "button",
              "aria-label": isPinned ? `Unpin ${thread.title}` : `Pin ${thread.title}`,
              title: isPinned ? "Unpin" : "Pin"
            })
            .on("click", () => ThreadInboxMsg.ToggledPin({ id: thread.id }))
            .children(Icon(h, { name: "pin", size: 14 })),
          !isSettled
            ? primitiveButton(h)
                .class("oa-inbox-row-action")
                .attrs({
                  type: "button",
                  "aria-label": isSnoozed ? `Wake ${thread.title}` : `Snooze ${thread.title}`,
                  title: isSnoozed ? "Wake" : "Snooze"
                })
                .on("click", () => ThreadInboxMsg.SnoozedThread({ id: thread.id }))
                .children(Icon(h, { name: "clock", size: 14 }))
            : null,
          primitiveButton(h)
            .class("oa-inbox-row-action oa-inbox-row-action-settle")
            .attrs({
              type: "button",
              "aria-label": isSettled ? `Restore ${thread.title}` : `Settle ${thread.title}`,
              title: isSettled ? "Restore" : "Settle"
            })
            .on("click", () => ThreadInboxMsg.SettledThread({ id: thread.id }))
            .children(Icon(h, { name: "check", size: 14 }))
        )
    )
}

const renderMetaBadges = (
  h: Html.H<ThreadInboxMsg>,
  thread: InboxThread,
  opts: {
    readonly showProject?: boolean
    readonly showEnv?: boolean
    readonly showBranch?: boolean
    readonly showProvider?: boolean
  }
) => {
  const leftNodes = [
    opts.showProject
      ? h.span.class("oa-inbox-meta-item").children(h.span(thread.projectName))
      : null,
    opts.showEnv
      ? h.span
          .class("oa-inbox-meta-item")
          .children(
            Icon(h, { name: thread.environmentKind === "local" ? "laptop" : "globe", size: 14 }),
            h.span.class("oa-inbox-truncate").children(thread.environment)
          )
      : null,
    opts.showBranch && thread.branch !== null
      ? h.span
          .class("oa-inbox-meta-item")
          .children(
            Icon(h, { name: "git-branch", size: 14 }),
            h.span.class("oa-inbox-truncate").children(thread.branch)
          )
      : null
  ].filter((n) => n !== null)

  const rightNodes = [
    thread.terminals > 0
      ? h.span
          .class("oa-inbox-badge")
          .attrs({ title: `${thread.terminals} running terminal(s)` })
          .children(Icon(h, { name: "terminal", size: 14 }), h.span(String(thread.terminals)))
      : null,
    thread.subagents > 0
      ? h.span
          .class("oa-inbox-badge")
          .attrs({ title: `${thread.subagents} running subagent(s)` })
          .children(Icon(h, { name: "sparkles", size: 14 }), h.span(String(thread.subagents)))
      : null,
    thread.prNumber !== null
      ? h.span
          .class("oa-inbox-badge")
          .attrs({ "data-pr-state": thread.prState ?? "open" })
          .children(
            Icon(h, { name: "git-pull-request", size: 14 }),
            h.span(`#${thread.prNumber}`)
          )
      : null,
    thread.issueKey !== null
      ? h.span.class("oa-inbox-badge").children(h.span(thread.issueKey))
      : null,
    opts.showProvider
      ? h.span.class("oa-inbox-provider-tag").children(thread.providerLabel)
      : null
  ].filter((n) => n !== null)

  if (leftNodes.length === 0 && rightNodes.length === 0) return null

  return h.div.class("oa-inbox-meta-line").children(
    h.div.class("oa-inbox-meta-left").children(...leftNodes),
    h.div.class("oa-inbox-meta-right").children(...rightNodes)
  )
}

const renderThreadItem = (
  h: Html.H<ThreadInboxMsg>,
  thread: InboxThread,
  opts: {
    readonly active: boolean
    readonly rowKind: "card" | "slim" | "folder" | "outline" | "hybrid"
    readonly lastInGroup?: boolean
  }
) => {
  const { active, rowKind } = opts
  const isHybrid = rowKind === "hybrid"
  const isCard = rowKind === "card"
  const isSlim = rowKind === "slim"
  const isFolder = rowKind === "folder"
  const isOutline = rowKind === "outline"
  const settled = thread.shelf === "settled"

  const draftIcon = thread.hasDraft
    ? h.span
        .class("oa-inbox-draft-pen")
        .attrs({ title: "Unsent draft" })
        .children(Icon(h, { name: "square-pen", size: 14 }))
    : null

  const pinIcon =
    thread.shelf === "pinned"
      ? h.span.class("oa-inbox-pin-mark").children(Icon(h, { name: "pin", size: 14 }))
      : null

  const cardInner = isCard
    ? h.div.class("oa-inbox-card-inner").children(
        // Top line: projectIcon + projectName + draft + pin + spacer + status/time slot
        h.div.class("oa-inbox-top-line").children(
          h.div.class("oa-inbox-top-left").children(
            h.span
              .class("oa-inbox-project-icon")
              .children(Icon(h, { name: safeProjectIcon(thread.projectIcon), size: 14 })),
            h.span.class("oa-inbox-project-name").children(thread.projectName),
            draftIcon,
            pinIcon
          ),
          renderStatusSlot(h, thread, active, false)
        ),
        // Middle line: title
        h.div
          .class("oa-inbox-title-line")
          .attrs({ "data-unread": thread.unread ? "true" : undefined })
          .children(h.span.class("oa-inbox-title").children(thread.title)),
        // Bottom line: environment + badges + provider
        renderMetaBadges(h, thread, { showEnv: true, showProvider: true })
      )
    : isHybrid
      ? h.div.class("oa-inbox-hybrid-inner").children(
          // Line 1: OpenAgents RingGlyph + draft + title + pin + hover-swap status/time slot
          h.div.class("oa-inbox-top-line").children(
            h.div.class("oa-inbox-top-left").children(
              RingGlyph(h, ringOptsFor(thread.status, active)),
              draftIcon,
              h.span
                .class("oa-inbox-title")
                .attrs({ "data-unread": thread.unread ? "true" : undefined })
                .children(thread.title),
              pinIcon
            ),
            renderStatusSlot(h, thread, active, true)
          ),
          // Line 2: quiet Darklit metadata strip (project, env, PR, terminals)
          renderMetaBadges(h, thread, { showProject: true, showEnv: true, showProvider: false })
        )
      : isSlim
        ? h.div.class("oa-inbox-slim-inner").children(
            h.span
              .class("oa-inbox-project-icon")
              .children(Icon(h, { name: safeProjectIcon(thread.projectIcon), size: 14 })),
            draftIcon,
            h.span.class("oa-inbox-title").children(thread.title),
            pinIcon,
            thread.terminals > 0
              ? h.span
                  .class("oa-inbox-badge")
                  .children(Icon(h, { name: "terminal", size: 14 }), h.span(String(thread.terminals)))
              : null,
            renderStatusSlot(h, thread, active, false)
          )
        : // folder or outline row
          h.div.class("oa-inbox-folder-inner").children(
            h.div.class("oa-inbox-top-line").children(
              h.div.class("oa-inbox-top-left").children(
                isOutline ? RingGlyph(h, ringOptsFor(thread.status, active)) : null,
                draftIcon,
                h.span.class("oa-inbox-title").children(thread.title),
                pinIcon
              ),
              renderStatusSlot(h, thread, active, isOutline)
            ),
            renderMetaBadges(h, thread, {
              showEnv: !isFolder,
              showBranch: isFolder,
              showProvider: isOutline
            })
          )

  return h.li
    .key(thread.id)
    .class("oa-inbox-li")
    .attrs({
      "data-row-kind": rowKind,
      "data-last-in-group": opts.lastInGroup ? "true" : undefined
    })
    .children(
      isOutline
        ? h.span
            .class("oa-inbox-tree-connector")
            .attrs({ "aria-hidden": "true" })
            .children(
              opts.lastInGroup ? null : h.span.class("oa-inbox-tree-trunk"),
              h.span.class("oa-inbox-tree-elbow")
            )
        : null,
      h.div
        .class("oa-inbox-row")
        .attrs({
          role: "button",
          tabindex: "0",
          "aria-current": active ? "page" : undefined,
          "data-active": active ? "true" : undefined,
          "data-settled": settled ? "true" : undefined,
          "data-row-kind": rowKind,
          "data-testid": `inbox-row-${thread.id}`
        })
        .on("click", () => ThreadInboxMsg.SelectedThread({ id: thread.id }))
        .children(cardInner)
    )
}

const renderShelfHeader = (
  h: Html.H<ThreadInboxMsg>,
  shelf: InboxShelfId,
  label: string,
  count: number,
  collapsed: boolean
) =>
  primitiveButton(h)
    .key(`shelf-${shelf}`)
    .class("oa-inbox-shelf-header")
    .attrs({
      type: "button",
      "aria-expanded": collapsed ? "false" : "true",
      "data-testid": `inbox-shelf-${shelf}`
    })
    .on("click", () => ThreadInboxMsg.ToggledShelf({ shelf }))
    .children(
      h.span.class("oa-inbox-shelf-left").children(
        Icon(h, { name: collapsed ? "chevron-right" : "chevron-down", size: 14 }),
        h.span(label)
      ),
      h.span.class("oa-inbox-shelf-count").children(String(count))
    )

export const ThreadInboxSidebar = Html.component({
  name: "ThreadInboxSidebar",
  props: ThreadInboxSidebarPropsSchema,
  model: ThreadInboxModelSchema,
  message: ThreadInboxMsg,
  restore: false
}).make({
  init: ($) => ({
    activeId: $.props.initialActiveId ?? "thr-pin-1",
    searchQuery: "",
    searchOpen: false,
    drafts: [...DEFAULT_INBOX_DRAFTS],
    threads: [...DEFAULT_INBOX_THREADS],
    collapsedShelves: [],
    collapsedGroups: [],
    collapsedFolders: [],
    activeVariant: $.props.variant,
    activeNav: "home"
  }),
  update: {
    SelectedThread: ($, { id }) => ({ ...$.model, activeId: id }),
    SelectedNav: ($, { id }) => ({ ...$.model, activeNav: id }),
    ToggledSearch: ($) => ({
      ...$.model,
      searchOpen: !$.model.searchOpen,
      searchQuery: $.model.searchOpen ? "" : $.model.searchQuery
    }),
    ChangedSearch: ($, { query }) => ({ ...$.model, searchQuery: query }),
    ToggledShelf: ($, { shelf }) => ({
      ...$.model,
      collapsedShelves: toggleInList($.model.collapsedShelves, shelf)
    }),
    ToggledGroup: ($, { groupId }) => ({
      ...$.model,
      collapsedGroups: toggleInList($.model.collapsedGroups, groupId)
    }),
    ToggledFolder: ($, { projectId }) => ({
      ...$.model,
      collapsedFolders: toggleInList($.model.collapsedFolders, projectId)
    }),
    ToggledPin: ($, { id }) => ({
      ...$.model,
      threads: $.model.threads.map((t) =>
        t.id === id ? { ...t, shelf: t.shelf === "pinned" ? ("working" as const) : ("pinned" as const) } : t
      )
    }),
    SnoozedThread: ($, { id }) => ({
      ...$.model,
      threads: $.model.threads.map((t) =>
        t.id === id ? { ...t, shelf: t.shelf === "snoozed" ? ("working" as const) : ("snoozed" as const) } : t
      )
    }),
    SettledThread: ($, { id }) => ({
      ...$.model,
      threads: $.model.threads.map((t) =>
        t.id === id
          ? {
              ...t,
              shelf: t.shelf === "settled" ? ("working" as const) : ("settled" as const),
              status: t.shelf === "settled" ? t.status : ("idle" as const),
              statusLabel: t.shelf === "settled" ? t.statusLabel : null
            }
          : t
      )
    }),
    DiscardedDraft: ($, { id }) => ({
      ...$.model,
      drafts: $.model.drafts.filter((d) => d.id !== id)
    }),
    DiscardedThreadDraft: ($, { id }) => ({
      ...$.model,
      threads: $.model.threads.map((t) => (t.id === id ? { ...t, hasDraft: false } : t))
    }),
    AddedDraft: ($) => ({
      ...$.model,
      drafts: [
        {
          id: `draft-${$.model.drafts.length + 1}`,
          projectName: "openagents",
          preview: "New unsent prompt",
          timeAgo: "now"
        },
        ...$.model.drafts
      ]
    }),
    ChangedVariant: ($, { variant }) => ({ ...$.model, activeVariant: variant })
  },
  view: (h, model) => {
    const props = h.props
    const variant = props.showRowLayoutToggle ? model.activeVariant : props.variant
    const isHybrid = variant === "hybrid" || variant === "hybrid-folders"
    const isFolderMode = variant === "folder" || variant === "hybrid-folders"
    const needle = model.searchQuery.trim().toLowerCase()
    const visibleThreads =
      needle.length === 0
        ? model.threads
        : model.threads.filter(
            (t) =>
              t.title.toLowerCase().includes(needle) ||
              t.projectName.toLowerCase().includes(needle) ||
              (t.branch?.toLowerCase().includes(needle) ?? false)
          )

    const renderShelfThreads = (shelfThreads: ReadonlyArray<InboxThread>) => {
      const renderedGroups = new Set<string>()
      const nodes: Array<ReturnType<typeof renderThreadItem> | ReturnType<typeof h.li.children>> = []
      const rowKind: "card" | "slim" | "hybrid" =
        variant === "slim" ? "slim" : isHybrid ? "hybrid" : "card"

      for (const thread of shelfThreads) {
        if (thread.groupId !== null && !isFolderMode) {
          if (renderedGroups.has(thread.groupId)) continue
          renderedGroups.add(thread.groupId)
          const members = shelfThreads.filter((m) => m.groupId === thread.groupId)
          const groupCollapsed = model.collapsedGroups.includes(thread.groupId)
          const groupHasWorking = members.some((m) => m.status === "working")
          nodes.push(
            h.li
              .key(`group-${thread.groupId}`)
              .class("oa-inbox-group")
              .children(
                primitiveButton(h)
                  .class("oa-inbox-group-header")
                  .attrs({
                    type: "button",
                    "aria-expanded": groupCollapsed ? "false" : "true",
                    "data-testid": `inbox-group-${thread.groupId}`
                  })
                  .on("click", () => ThreadInboxMsg.ToggledGroup({ groupId: thread.groupId! }))
                  .children(
                    h.span.class("oa-inbox-group-left").children(
                      Icon(h, { name: groupCollapsed ? "chevron-right" : "chevron-down", size: 14 }),
                      RingGlyph(h, { state: groupHasWorking ? "working" : "idle", size: 10 }),
                      h.span.class("oa-inbox-group-title").children(thread.groupTitle ?? "Group")
                    ),
                    h.span.class("oa-inbox-shelf-count").children(String(members.length))
                  ),
                groupCollapsed
                  ? null
                  : h.ul
                      .class("oa-inbox-group-list")
                      .children(
                        ...members.map((member, idx) =>
                          renderThreadItem(h, member, {
                            active: member.id === model.activeId,
                            rowKind: "outline",
                            lastInGroup: idx === members.length - 1
                          })
                        )
                      )
              )
          )
        } else {
          nodes.push(
            renderThreadItem(h, thread, {
              active: thread.id === model.activeId,
              rowKind
            })
          )
        }
      }
      return nodes
    }

    const renderProjectFolders = () => {
      const byProject = new Map<string, { name: string; icon: string; items: Array<InboxThread> }>()
      for (const t of visibleThreads) {
        const existing = byProject.get(t.projectId)
        if (existing) {
          existing.items.push(t)
        } else {
          byProject.set(t.projectId, { name: t.projectName, icon: t.projectIcon, items: [t] })
        }
      }
      return Array.from(byProject.entries()).map(([projectId, group]) => {
        const collapsed = model.collapsedFolders.includes(projectId)
        return h.div
          .key(`folder-${projectId}`)
          .class("oa-inbox-folder-block")
          .children(
            primitiveButton(h)
              .class("oa-inbox-folder-header")
              .attrs({
                type: "button",
                "aria-expanded": collapsed ? "false" : "true",
                "data-testid": `inbox-folder-${projectId}`
              })
              .on("click", () => ThreadInboxMsg.ToggledFolder({ projectId }))
              .children(
                h.span.class("oa-inbox-folder-left").children(
                  Icon(h, { name: collapsed ? "chevron-right" : "chevron-down", size: 14 }),
                  Icon(h, { name: safeProjectIcon(group.icon), size: 14 }),
                  h.span.class("oa-inbox-folder-name").children(group.name)
                ),
                h.span.class("oa-inbox-shelf-count").children(String(group.items.length))
              ),
            collapsed
              ? null
              : h.ul
                  .class("oa-inbox-list")
                  .children(
                    ...group.items.map((thread) =>
                      renderThreadItem(h, thread, {
                        active: thread.id === model.activeId,
                        rowKind: "folder"
                      })
                    )
                  )
          )
      })
    }

    const shelves: ReadonlyArray<readonly [InboxShelfId, string]> = [
      ["pinned", "Pinned"],
      ["working", "Working"],
      ["snoozed", "Snoozed"],
      ["settled", "Settled"]
    ]

    return h.aside
      .class("oa-inbox-sidebar")
      .attrs({
        "aria-label": "Thread inbox",
        "data-variant": variant,
        "data-testid": props.testId ?? "thread-inbox-sidebar"
      })
      .style(props.height ? { height: props.height } : {})
      .children(
        // Top header: Hybrid uses OpenAgents Team Switcher + icon bar; Pure inbox uses title + actions
        h.div.class("oa-inbox-header").children(
          isHybrid
            ? h.div.class("oa-inbox-header-brand").children(
                RingGlyph(h, { state: "active", size: 12 }),
                h.span.class("oa-inbox-header-title").children("Personal"),
                Icon(h, { name: "chevron-down", size: 14 })
              )
            : h.div.class("oa-inbox-header-brand").children(
                h.span.class("oa-inbox-header-title").children("Threads")
              ),
          h.div.class("oa-inbox-header-actions").children(
            props.showSearch !== false
              ? primitiveButton(h)
                  .class("oa-inbox-icon-btn")
                  .attrs({
                    type: "button",
                    "aria-label": "Search threads",
                    "aria-pressed": model.searchOpen ? "true" : "false"
                  })
                  .on("click", () => ThreadInboxMsg.ToggledSearch())
                  .children(Icon(h, { name: "search", size: 16 }))
              : null,
            primitiveButton(h)
              .class("oa-inbox-icon-btn")
              .attrs({ type: "button", "aria-label": "New thread" })
              .on("click", () => ThreadInboxMsg.AddedDraft())
              .children(Icon(h, { name: "square-pen", size: 16 }))
          )
        ),

        // Optional live variant switcher bar
        props.showRowLayoutToggle
          ? h.div.class("oa-inbox-mode-bar").children(
              ...(
                [
                  ["card", "Cards"],
                  ["hybrid", "Hybrid"],
                  ["folder", "Folders"],
                  ["slim", "Slim"]
                ] as const
              ).map(([id, label]) =>
                primitiveButton(h)
                  .key(`mode-${id}`)
                  .class("oa-inbox-mode-chip")
                  .attrs({
                    type: "button",
                    "data-active": variant === id ? "true" : undefined
                  })
                  .on("click", () => ThreadInboxMsg.ChangedVariant({ variant: id }))
                  .children(label)
              )
            )
          : null,

        // Search input
        model.searchOpen
          ? h.div.class("oa-inbox-search-wrap").children(
              Icon(h, { name: "search", size: 14 }),
              primitiveInput(h)
                .class("oa-inbox-search-input")
                .attrs({
                  type: "search",
                  placeholder: "Filter threads",
                  "aria-label": "Filter threads"
                })
                .value(model.searchQuery)
                .on("input", ({ value }) => ThreadInboxMsg.ChangedSearch({ query: value }))
            )
          : null,

        // Hybrid OpenAgents nav places (Home / Projects)
        isHybrid
          ? h.nav.class("oa-inbox-nav").attrs({ "aria-label": "Workspace" }).children(
              primitiveButton(h)
                .class("oa-inbox-nav-item")
                .attrs({
                  type: "button",
                  "data-active": model.activeNav === "home" ? "true" : undefined
                })
                .on("click", () => ThreadInboxMsg.SelectedNav({ id: "home" }))
                .children(Icon(h, { name: "home", size: 14 }), h.span("Home")),
              primitiveButton(h)
                .class("oa-inbox-nav-item")
                .attrs({
                  type: "button",
                  "data-active": model.activeNav === "projects" ? "true" : undefined
                })
                .on("click", () => ThreadInboxMsg.SelectedNav({ id: "projects" }))
                .children(Icon(h, { name: "briefcase", size: 14 }), h.span("Projects"))
            )
          : null,

        // Scrollable thread list
        h.div.class("oa-inbox-scroll").children(
          // Drafts block
          props.showDrafts !== false && model.drafts.length > 0 && needle.length === 0
            ? h.div.class("oa-inbox-drafts-block").children(
                ...model.drafts.map((draft) =>
                  h.div
                    .key(draft.id)
                    .class("oa-inbox-draft-row")
                    .children(
                      h.span.class("oa-inbox-draft-main").children(
                        Icon(h, { name: "square-pen", size: 14 }),
                        h.span.class("oa-inbox-truncate").children(draft.preview)
                      ),
                      primitiveButton(h)
                        .class("oa-inbox-row-action")
                        .attrs({
                          type: "button",
                          "aria-label": `Discard ${draft.preview}`
                        })
                        .on("click", () => ThreadInboxMsg.DiscardedDraft({ id: draft.id }))
                        .children(Icon(h, { name: "x", size: 14 }))
                    )
                )
              )
            : null,

          isFolderMode
            ? h.div.class("oa-inbox-folders").children(...renderProjectFolders())
            : h.div.class("oa-inbox-shelves").children(
                ...shelves.map(([shelfId, label]) => {
                  const shelfThreads = visibleThreads.filter((t) => t.shelf === shelfId)
                  if (shelfThreads.length === 0) return null
                  const collapsed = model.collapsedShelves.includes(shelfId)
                  return h.section
                    .key(`section-${shelfId}`)
                    .class("oa-inbox-shelf")
                    .children(
                      renderShelfHeader(h, shelfId, label, shelfThreads.length, collapsed),
                      collapsed
                        ? null
                        : h.ul.class("oa-inbox-list").children(...renderShelfThreads(shelfThreads))
                    )
                })
              )
        ),

        // Footer: OpenAgents Settings + USD credits
        h.div.class("oa-inbox-footer").children(
          h.div.class("oa-inbox-footer-item").children(
            Icon(h, { name: "settings", size: 14 }),
            h.span("Settings")
          ),
          h.span.class("oa-inbox-credits").children(props.creditsAmount ?? "$48.72")
        )
      )
  }
})

const currentSidebarTitles: ReadonlyArray<readonly [string, string, SidebarThreadState]> = [
  ["thr-1", "Stack composer layout", "working"],
  ["thr-2", "Convex schema parity", "waiting"],
  ["thr-3", "Metal 4 preemption test", "failed"],
  ["thr-4", "Inkling 2 Mini picker", "idle"],
  ["thr-5", "Darklit status telemetry", "idle"]
]

/** Side-by-side comparison gallery: Current OpenAgents vs Full Card Port vs Hybrid Darklit vs Hybrid Folders. */
export const renderSidebarComparisonGallery = <Msg>(
  h: Html.H<Msg>,
  onNoop: () => Msg
) =>
  h.div.class("oa-inbox-gallery").attrs({ "data-testid": "sidebar-comparison-gallery" }).children(
    // Column 1: Current OpenAgents sidebar
    h.div.class("oa-inbox-gallery-col").children(
      h.div.class("oa-inbox-gallery-label").children(
        h.span.class("oa-inbox-gallery-title").children("Current OpenAgents"),
        h.span.class("oa-inbox-gallery-sub").children("Flat list + rings")
      ),
      h.div.class("oa-inbox-gallery-frame").children(
        Sidebar(h, {
          label: "Current OpenAgents threads",
          onNew: onNoop(),
          team: SidebarTeamSwitcher(h, {
            key: "gallery-current-team",
            teams: [{ id: "northstar", label: "Northstar" }],
            activeTeamId: null,
            onPickTeam: () => onNoop(),
            onAction: () => onNoop()
          }),
          nav: [
            { key: "home", label: "Home", icon: "home", current: true, onSelect: onNoop() },
            { key: "projects", label: "Projects", icon: "briefcase", onSelect: onNoop() }
          ],
          threads: currentSidebarTitles.map(([id, title, state], index) => ({
            key: id,
            title,
            state,
            current: index === 0,
            onSelect: onNoop()
          })),
          profile: SidebarProfileRow(h, { onSelect: onNoop() }),
          settings: { onSelect: onNoop() },
          credits: { amount: "$48.72", onSelect: onNoop() }
        })
      )
    ),

    // Column 2: Full Card Inbox Port
    h.div.class("oa-inbox-gallery-col").children(
      h.div.class("oa-inbox-gallery-label").children(
        h.span.class("oa-inbox-gallery-title").children("Full Card Inbox"),
        h.span.class("oa-inbox-gallery-sub").children("Shelves + 3-line cards + groups")
      ),
      h.div.class("oa-inbox-gallery-frame").children(
        ThreadInboxSidebar(h, {
          key: "gallery-full-card",
          props: {
            variant: "card",
            height: "680px",
            testId: "gallery-sidebar-card"
          }
        })
      )
    ),

    // Column 3: OpenAgents Hybrid (Rings + Shelves + 2-line Darklit rows + Nav)
    h.div.class("oa-inbox-gallery-col").children(
      h.div.class("oa-inbox-gallery-label").children(
        h.span.class("oa-inbox-gallery-title").children("OpenAgents Hybrid"),
        h.span.class("oa-inbox-gallery-sub").children("Rings + shelves + 2-line rows")
      ),
      h.div.class("oa-inbox-gallery-frame").children(
        ThreadInboxSidebar(h, {
          key: "gallery-hybrid",
          props: {
            variant: "hybrid",
            height: "680px",
            testId: "gallery-sidebar-hybrid"
          }
        })
      )
    ),

    // Column 4: Hybrid + Project Folders
    h.div.class("oa-inbox-gallery-col").children(
      h.div.class("oa-inbox-gallery-label").children(
        h.span.class("oa-inbox-gallery-title").children("Hybrid Folders"),
        h.span.class("oa-inbox-gallery-sub").children("Project folders + hover actions")
      ),
      h.div.class("oa-inbox-gallery-frame").children(
        ThreadInboxSidebar(h, {
          key: "gallery-hybrid-folders",
          props: {
            variant: "hybrid-folders",
            height: "680px",
            testId: "gallery-sidebar-folders"
          }
        })
      )
    )
  )

// ---------------------------------------------------------------------------
// Controlled live sidebar meat (connects real conversations without touching
// the host sidebar's top header bar or bottom footer bar).
// ---------------------------------------------------------------------------

export interface LiveInboxThreadItem<Msg, R = never> {
  readonly id: string
  readonly title: string
  readonly current?: boolean | undefined
  readonly unread?: boolean | undefined
  readonly status: InboxThreadStatus
  readonly statusLabel?: string | null | undefined
  readonly shelf: InboxShelfId
  readonly timeAgo?: string | null | undefined
  readonly projectName?: string | null | undefined
  readonly environment?: string | null | undefined
  readonly environmentKind?: "local" | "cloud" | undefined
  readonly branch?: string | null | undefined
  readonly parentId?: string | null | undefined
  // PR / GitHub / issue / terminal / subagent badges intentionally omitted until
  // wired to live backend data:
  // readonly prNumber?: number | null | undefined
  // readonly issueKey?: string | null | undefined
  // readonly terminals?: number | undefined
  // readonly subagents?: number | undefined
  readonly onSelect: Msg
  readonly onTogglePin?: Msg | undefined
  readonly onToggleSnooze?: Msg | undefined
  readonly onToggleSettle?: Msg | undefined
  readonly menu?: UiSlot<Msg, R> | undefined
  readonly below?: UiSlot<Msg, R> | undefined
  readonly testId?: string | undefined
}

export interface LiveInboxFolderItem<Msg, R = never> {
  readonly id: string
  readonly name: string
  readonly expanded: boolean
  readonly active?: boolean | undefined
  readonly threads: ReadonlyArray<LiveInboxThreadItem<Msg, R>>
  readonly onToggle: Msg
  readonly onNewChat?: Msg | undefined
  readonly testId?: string | undefined
  readonly newChatTestId?: string | undefined
}

export interface RenderSidebarThreadListOptions<Msg, R = never> {
  readonly threads: ReadonlyArray<LiveInboxThreadItem<Msg, R>>
  readonly folders?: ReadonlyArray<LiveInboxFolderItem<Msg, R>> | undefined
  readonly collapsedShelves?: ReadonlyArray<string> | undefined
  readonly onToggleShelf?: ((shelf: InboxShelfId) => Msg) | undefined
  readonly emptyLabel?: string | undefined
  readonly testId?: string | undefined
}

const renderLiveInboxRow = <Msg, R = never>(
  h: Html.H<Msg>,
  item: LiveInboxThreadItem<Msg, R>,
  opts: { readonly rowKind: "hybrid" | "folder" | "outline"; readonly lastInGroup?: boolean }
) => {
  const active = item.current === true
  const isSettled = item.shelf === "settled"
  const isSnoozed = item.shelf === "snoozed"
  const isPinned = item.shelf === "pinned"
  const statusText = item.statusLabel ?? item.timeAgo ?? ""
  const statusTone =
    item.status === "working"
      ? "working"
      : item.status === "waiting"
        ? "warn"
        : item.status === "failed"
          ? "alert"
          : item.status === "done"
            ? "done"
            : "muted"

  const hasActions =
    item.onTogglePin !== undefined ||
    item.onToggleSnooze !== undefined ||
    item.onToggleSettle !== undefined ||
    item.menu !== undefined

  const metaLeft = [
    opts.rowKind !== "folder" && item.projectName
      ? h.span.class("oa-inbox-meta-item").children(h.span.class("oa-inbox-truncate").children(item.projectName))
      : null,
    item.environment
      ? h.span
          .class("oa-inbox-meta-item")
          .children(
            Icon(h, { name: item.environmentKind === "local" ? "laptop" : "globe", size: 14 }),
            h.span.class("oa-inbox-truncate").children(item.environment)
          )
      : null,
    item.branch
      ? h.span
          .class("oa-inbox-meta-item")
          .children(
            Icon(h, { name: "git-branch", size: 14 }),
            h.span.class("oa-inbox-truncate").children(item.branch)
          )
      : null
  ].filter((n) => n !== null)

  // PR / GitHub / issue / terminal / subagent badges stay empty until backend provides them.
  const metaLine =
    metaLeft.length > 0
      ? h.div.class("oa-inbox-meta-line").children(h.div.class("oa-inbox-meta-left").children(...metaLeft))
      : null

  const row = h.div
    .class("oa-inbox-row")
    .attrs({
      "data-active": active ? "true" : undefined,
      "data-selected": active ? "true" : undefined,
      "data-settled": isSettled ? "true" : undefined,
      "data-row-kind": opts.rowKind,
      "data-testid": item.testId
    })
    .children(
      primitiveButton(h)
        .class("oa-inbox-row-hit")
        .attrs({
          type: "button",
          "aria-label": item.title,
          "aria-current": active ? "page" : undefined,
          "data-testid": item.testId !== undefined ? `${item.testId}-hit` : undefined
        })
        .on("click", item.onSelect),
      h.div
        .class(opts.rowKind === "hybrid" ? "oa-inbox-hybrid-inner" : "oa-inbox-folder-inner")
        .children(
          h.div.class("oa-inbox-top-line").children(
            h.div.class("oa-inbox-top-left").children(
              RingGlyph(h, ringOptsFor(item.status, active)),
              h.span
                .class("oa-inbox-title")
                .attrs({ "data-unread": item.unread ? "true" : undefined })
                .children(item.title),
              isPinned
                ? h.span.class("oa-inbox-pin-mark").children(Icon(h, { name: "pin", size: 14 }))
                : null
            ),
            statusText.length > 0 || hasActions
              ? h.span
                  .class("oa-inbox-status-slot")
                  .attrs({
                    "data-slot": "inbox-status-slot",
                    "data-has-actions": hasActions ? "true" : undefined
                  })
                  .children(
                    statusText.length > 0
                      ? h.span
                          .class("oa-inbox-status-rest")
                          .attrs({ "data-tone": statusTone })
                          .children(h.span(statusText))
                      : null,
                    hasActions
                      ? h.span.class("oa-inbox-status-actions").children(
                          item.onTogglePin !== undefined
                            ? primitiveButton(h)
                                .class("oa-inbox-row-action")
                                .attrs({
                                  type: "button",
                                  "aria-label": isPinned ? `Unpin ${item.title}` : `Pin ${item.title}`,
                                  title: isPinned ? "Unpin" : "Pin"
                                })
                                .on("click", item.onTogglePin)
                                .children(Icon(h, { name: "pin", size: 14 }))
                            : null,
                          !isSettled && item.onToggleSnooze !== undefined
                            ? primitiveButton(h)
                                .class("oa-inbox-row-action")
                                .attrs({
                                  type: "button",
                                  "aria-label": isSnoozed ? `Wake ${item.title}` : `Snooze ${item.title}`,
                                  title: isSnoozed ? "Wake" : "Snooze"
                                })
                                .on("click", item.onToggleSnooze)
                                .children(Icon(h, { name: "clock", size: 14 }))
                            : null,
                          item.onToggleSettle !== undefined
                            ? primitiveButton(h)
                                .class("oa-inbox-row-action oa-inbox-row-action-settle")
                                .attrs({
                                  type: "button",
                                  "aria-label": isSettled ? `Restore ${item.title}` : `Settle ${item.title}`,
                                  title: isSettled ? "Restore" : "Settle"
                                })
                                .on("click", item.onToggleSettle)
                                .children(Icon(h, { name: "check", size: 14 }))
                            : null,
                          item.menu ?? null
                        )
                      : null
                  )
              : null
          ),
          metaLine
        )
    )

  return h.li
    .key(item.id)
    .class("oa-inbox-li")
    .attrs({
      "data-row-kind": opts.rowKind,
      "data-last-in-group": opts.lastInGroup ? "true" : undefined
    })
    .children(
      opts.rowKind === "outline"
        ? h.span
            .class("oa-inbox-tree-connector")
            .attrs({ "aria-hidden": "true" })
            .children(
              opts.lastInGroup ? null : h.span.class("oa-inbox-tree-trunk"),
              h.span.class("oa-inbox-tree-elbow")
            )
        : null,
      row,
      item.below ?? null
    )
}

/**
 * Renders only the scrollable thread inbox meat (collapsible Pinned / Working /
 * Snoozed / Settled shelves, optional Project Folders, and tree-connected
 * sub-threads) so it plugs directly into our existing sidebars without
 * modifying their top or bottom bars.
 */
export const renderSidebarThreadList = <Msg, R = never>(
  h: Html.H<Msg>,
  options: RenderSidebarThreadListOptions<Msg, R>
) => {
  const collapsed = new Set(options.collapsedShelves ?? [])
  const folders = options.folders ?? []
  const shelves: ReadonlyArray<readonly [InboxShelfId, string]> = [
    ["pinned", "Pinned"],
    ["working", "Threads"],
    ["snoozed", "Snoozed"],
    ["settled", "Settled"]
  ]

  const nonEmptyShelves = shelves
    .map(([id, label]) => ({
      id,
      label,
      items: options.threads.filter((t) => t.shelf === id)
    }))
    .filter((s) => s.items.length > 0)

  if (nonEmptyShelves.length === 0 && folders.length === 0) {
    return h.div
      .class("oa-sr-only")
      .attrs({ role: "status", "data-testid": options.testId ? `${options.testId}-empty` : undefined })
      .children(options.emptyLabel ?? "No threads")
  }

  const renderShelfItems = (items: ReadonlyArray<LiveInboxThreadItem<Msg, R>>) => {
    const idSet = new Set(items.map((t) => t.id))
    const childrenByParent = new Map<string, Array<LiveInboxThreadItem<Msg, R>>>()
    const roots: Array<LiveInboxThreadItem<Msg, R>> = []
    for (const item of items) {
      if (item.parentId && idSet.has(item.parentId)) {
        const list = childrenByParent.get(item.parentId) ?? []
        list.push(item)
        childrenByParent.set(item.parentId, list)
      } else {
        roots.push(item)
      }
    }
    const out: Array<ReturnType<typeof renderLiveInboxRow<Msg, R>>> = []
    for (const root of roots) {
      out.push(renderLiveInboxRow(h, root, { rowKind: "hybrid" }))
      const kids = childrenByParent.get(root.id)
      if (kids && kids.length > 0) {
        kids.forEach((kid, idx) => {
          out.push(
            renderLiveInboxRow(h, kid, {
              rowKind: "outline",
              lastInGroup: idx === kids.length - 1
            })
          )
        })
      }
    }
    return out
  }

  return h.div
    .class("oa-inbox-thread-list")
    .attrs({ "data-testid": options.testId ?? "sidebar-thread-list" })
    .children(
      folders.length > 0
        ? h.div.key("inbox-folders").class("oa-inbox-folders").children(
            ...folders.map((folder) =>
              h.div
                .key(`inbox-folder-${folder.id}`)
                .class("oa-inbox-folder-block")
                .attrs({
                  "data-expanded": folder.expanded ? "true" : "false",
                  "data-active": folder.active ? "true" : undefined
                })
                .children(
                  h.div.class("oa-inbox-folder-row").children(
                    primitiveButton(h)
                      .class("oa-inbox-folder-header")
                      .attrs({
                        type: "button",
                        "aria-label": `${folder.name} folder`,
                        "aria-expanded": folder.expanded ? "true" : "false",
                        "data-testid": folder.testId
                      })
                      .on("click", folder.onToggle)
                      .children(
                        h.span.class("oa-inbox-folder-left").children(
                          Icon(h, {
                            name: folder.expanded ? "chevron-down" : "chevron-right",
                            size: 14
                          }),
                          Icon(h, { name: "folder", size: 14 }),
                          h.span.class("oa-inbox-folder-name").children(folder.name)
                        ),
                        h.span.class("oa-inbox-shelf-count").children(String(folder.threads.length))
                      ),
                    folder.onNewChat !== undefined
                      ? primitiveButton(h)
                          .class("oa-inbox-row-action")
                          .attrs({
                            type: "button",
                            "aria-label": `New chat in ${folder.name}`,
                            title: `New chat in ${folder.name}`,
                            "data-testid": folder.newChatTestId
                          })
                          .on("click", folder.onNewChat)
                          .children(Icon(h, { name: "plus", size: 14 }))
                      : null
                  ),
                  folder.expanded
                    ? folder.threads.length > 0
                      ? h.ul
                          .class("oa-inbox-list")
                          .children(
                            ...folder.threads.map((thread) =>
                              renderLiveInboxRow(h, thread, { rowKind: "folder" })
                            )
                          )
                      : h.div.class("oa-inbox-folder-empty").children("No chats")
                    : null
                )
            )
          )
        : null,
      nonEmptyShelves.length > 0
        ? h.div.key("inbox-shelves").class("oa-inbox-shelves").children(
            ...nonEmptyShelves.map((shelf) => {
              const isCollapsed = collapsed.has(shelf.id)
              const showHeader =
                nonEmptyShelves.length > 1 ||
                folders.length > 0 ||
                options.onToggleShelf !== undefined
              const header = !showHeader
                ? null
                : options.onToggleShelf !== undefined
                  ? primitiveButton(h)
                      .class("oa-inbox-shelf-header")
                      .attrs({
                        type: "button",
                        "aria-expanded": isCollapsed ? "false" : "true",
                        "data-testid": `sidebar-shelf-${shelf.id}`
                      })
                      .on("click", options.onToggleShelf(shelf.id))
                      .children(
                        h.span.class("oa-inbox-shelf-left").children(
                          Icon(h, {
                            name: isCollapsed ? "chevron-right" : "chevron-down",
                            size: 14
                          }),
                          h.span(shelf.label)
                        ),
                        h.span.class("oa-inbox-shelf-count").children(String(shelf.items.length))
                      )
                  : h.div
                      .class("oa-inbox-shelf-header oa-inbox-shelf-static")
                      .children(
                        h.span.class("oa-inbox-shelf-left").children(h.span(shelf.label)),
                        h.span.class("oa-inbox-shelf-count").children(String(shelf.items.length))
                      )
              return h.section
                .key(`live-shelf-${shelf.id}`)
                .class("oa-inbox-shelf")
                .children(
                  header,
                  isCollapsed
                    ? null
                    : h.ul.class("oa-inbox-list").children(...renderShelfItems(shelf.items))
                )
            })
          )
        : null
    )
}
