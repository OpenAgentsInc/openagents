/**
 * Shared leaf types, schemas, default fixtures, and live controlled thread-inbox
 * list renderer used by both `Sidebar` and `ThreadInboxSidebar` (zero cycles).
 */
import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { Icon, type IconName } from "../Icon.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"
import type { UiSlot } from "../types.ts"

export type InboxSidebarVariant = "card" | "slim" | "folder" | "hybrid" | "hybrid-folders"
export type InboxShelfId = "pinned" | "working" | "snoozed" | "settled"
export type InboxThreadStatus =
  | "working"
  | "waiting"
  | "ready_for_review"
  | "review"
  | "failed"
  | "done"
  | "idle"
export type TriageInboxBucket = "needs_input" | "working" | "ready_for_review" | "idle"
export type TriageFilterId = "all" | "needs_input" | "working" | "ready_for_review"

export interface InboxTriageCounts {
  readonly needs_input: number
  readonly working: number
  readonly ready_for_review: number
  readonly idle: number
}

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
  status: Schema.Literals([
    "working",
    "waiting",
    "ready_for_review",
    "review",
    "failed",
    "done",
    "idle"
  ]),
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
    preview: "Tighten composer padding",
    timeAgo: "now"
  }
]

export const DEFAULT_INBOX_THREADS: ReadonlyArray<InboxThread> = [
  {
    id: "thr-pin-1",
    title: "Stack composer layout",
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
    title: "Convex schema parity",
    projectId: "proj-site",
    projectName: "openagents.com",
    projectIcon: "globe",
    environment: "Cloud",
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
    title: "Port row layout",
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
    groupTitle: "Sidebar"
  },
  {
    id: "thr-grp-2",
    title: "Add tree connectors",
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
    groupTitle: "Sidebar"
  },
  {
    id: "thr-work-3",
    title: "Fix Metal preemption",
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
    title: "Inkling Mini picker",
    projectId: "proj-oa",
    projectName: "openagents",
    projectIcon: "layers",
    environment: "Cloud",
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
    title: "Audit offline sync",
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
    title: "Assistant hover actions",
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
    title: "Darklit status telemetry",
    projectId: "proj-site",
    projectName: "openagents.com",
    projectIcon: "globe",
    environment: "Cloud",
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

export const ringOptsFor = (status: InboxThreadStatus, active: boolean): RingGlyphOptions => {
  switch (status) {
    case "working":
      return { state: "working", size: 10 }
    case "waiting":
      return { state: "semantic", tone: "warn", size: 10 }
    case "ready_for_review":
    case "review":
      return { state: "semantic", tone: "ok", size: 10 }
    case "failed":
      return { state: "semantic", tone: "alert", size: 10 }
    default:
      return { state: active ? "active" : "idle", size: 10 }
  }
}

export const resolveInboxTriageBucket = (
  status: InboxThreadStatus,
  explicitBucket?: TriageInboxBucket | undefined
): TriageInboxBucket => {
  if (explicitBucket !== undefined) return explicitBucket
  if (status === "waiting" || status === "failed") return "needs_input"
  if (status === "working") return "working"
  if (status === "ready_for_review" || status === "review" || status === "done") {
    return "ready_for_review"
  }
  return "idle"
}

export const computeInboxTriageCounts = <Msg, R = never>(
  threads: ReadonlyArray<Pick<LiveInboxThreadItem<Msg, R>, "status" | "triageBucket">>
): InboxTriageCounts => {
  let needsInput = 0
  let working = 0
  let readyForReview = 0
  let idle = 0
  for (const thread of threads) {
    const bucket = resolveInboxTriageBucket(thread.status, thread.triageBucket)
    if (bucket === "needs_input") needsInput += 1
    else if (bucket === "working") working += 1
    else if (bucket === "ready_for_review") readyForReview += 1
    else idle += 1
  }
  return {
    needs_input: needsInput,
    working,
    ready_for_review: readyForReview,
    idle
  }
}

export const safeProjectIcon = (name: string): IconName => {
  if (name === "globe" || name === "cpu" || name === "folder" || name === "code" || name === "box") {
    return name
  }
  return "layers"
}

export const toggleInList = (list: ReadonlyArray<string>, id: string): Array<string> =>
  list.includes(id) ? list.filter((item) => item !== id) : [...list, id]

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
  readonly triageBucket?: TriageInboxBucket | undefined
  readonly statusLabel?: string | null | undefined
  readonly shelf: InboxShelfId
  readonly timeAgo?: string | null | undefined
  readonly projectName?: string | null | undefined
  readonly environment?: string | null | undefined
  readonly environmentKind?: "local" | "cloud" | undefined
  readonly branch?: string | null | undefined
  readonly parentId?: string | null | undefined
  readonly approvalToken?: string | null | undefined
  readonly onSelect: Msg
  readonly onQuickApprove?: Msg | undefined
  readonly onQuickReject?: Msg | undefined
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
  readonly triageFilter?: TriageFilterId | undefined
  readonly onSelectTriageFilter?: ((filter: TriageFilterId) => Msg) | undefined
  readonly triageLabels?: Readonly<Record<string, string>> | undefined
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
          : item.status === "ready_for_review" || item.status === "review" || item.status === "done"
            ? "done"
            : "muted"

  const hasActions =
    item.onQuickApprove !== undefined ||
    item.onQuickReject !== undefined ||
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
                          item.onQuickApprove !== undefined
                            ? primitiveButton(h)
                                .class("oa-inbox-row-action oa-inbox-row-action-approve")
                                .attrs({
                                  type: "button",
                                  "aria-label": `Approve ${item.title}`,
                                  title: "Approve",
                                  "data-approval-token": item.approvalToken ?? undefined,
                                  "data-testid": `sidebar-row-approve-${item.id}`
                                })
                                .on("click", item.onQuickApprove)
                                .children(Icon(h, { name: "check", size: 14 }))
                            : null,
                          item.onQuickReject !== undefined
                            ? primitiveButton(h)
                                .class("oa-inbox-row-action oa-inbox-row-action-reject")
                                .attrs({
                                  type: "button",
                                  "aria-label": `Reject ${item.title}`,
                                  title: "Reject",
                                  "data-approval-token": item.approvalToken ?? undefined,
                                  "data-testid": `sidebar-row-reject-${item.id}`
                                })
                                .on("click", item.onQuickReject)
                                .children(Icon(h, { name: "x", size: 14 }))
                            : null,
                          item.onTogglePin !== undefined
                            ? primitiveButton(h)
                                .class("oa-inbox-row-action")
                                .attrs({
                                  type: "button",
                                  "aria-label": isPinned ? `Unpin ${item.title}` : `Pin ${item.title}`,
                                  title: isPinned ? "Unpin" : "Pin",
                                  "data-testid": `sidebar-row-pin-${item.id}`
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
                                  title: isSnoozed ? "Wake" : "Snooze",
                                  "data-testid": `sidebar-row-snooze-${item.id}`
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
                                  title: isSettled ? "Restore" : "Settle",
                                  "data-testid": isSettled
                                    ? `sidebar-row-restore-${item.id}`
                                    : `sidebar-row-settle-${item.id}`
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
  const activeFilter = options.triageFilter ?? "all"
  const showTriageBar =
    options.onSelectTriageFilter !== undefined || options.triageFilter !== undefined
  const allThreadsForCounts: Array<LiveInboxThreadItem<Msg, R>> = [
    ...options.threads,
    ...folders.flatMap((f) => f.threads)
  ]
  const triageCounts = computeInboxTriageCounts(allThreadsForCounts)
  const matchesTriageFilter = (item: LiveInboxThreadItem<Msg, R>): boolean =>
    activeFilter === "all" ||
    resolveInboxTriageBucket(item.status, item.triageBucket) === activeFilter

  const visibleThreads =
    activeFilter === "all" ? options.threads : options.threads.filter(matchesTriageFilter)
  const visibleFolders =
    activeFilter === "all"
      ? folders
      : folders
          .map((f) => ({ ...f, threads: f.threads.filter(matchesTriageFilter) }))
          .filter((f) => f.threads.length > 0)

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
      items: visibleThreads.filter((t) => t.shelf === id)
    }))
    .filter((s) => s.items.length > 0)

  const labels = options.triageLabels
  const triageTabs: ReadonlyArray<readonly [TriageFilterId, string, number]> = [
    ["needs_input", labels?.["waiting_on_user"] ?? "Needs input", triageCounts.needs_input],
    ["working", labels?.["working"] ?? "Working", triageCounts.working],
    ["ready_for_review", labels?.["ready_for_review"] ?? "Ready for review", triageCounts.ready_for_review]
  ]
  const baseTestId = options.testId ?? "sidebar-thread-list"
  const triageBar = showTriageBar
    ? h.div
        .key("inbox-triage-bar")
        .class("oa-inbox-triage-bar")
        .attrs({ role: "toolbar", "aria-label": "Triage filters", "data-testid": `${baseTestId}-triage-bar` })
        .children(
          ...triageTabs.map(([filterId, label, count]) => {
            const selected = activeFilter === filterId
            const nextFilter: TriageFilterId = selected ? "all" : filterId
            return options.onSelectTriageFilter !== undefined
              ? primitiveButton(h)
                  .key(`triage-tab-${filterId}`)
                  .class("oa-inbox-triage-pill")
                  .attrs({
                    type: "button",
                    "aria-pressed": selected ? "true" : "false",
                    "data-active": selected ? "true" : undefined,
                    "data-triage-bucket": filterId,
                    "data-testid": `${baseTestId}-triage-${filterId}`
                  })
                  .on("click", options.onSelectTriageFilter(nextFilter))
                  .children(
                    h.span.class("oa-inbox-triage-label").children(label),
                    h.span.class("oa-inbox-shelf-count").children(String(count))
                  )
              : h.span
                  .key(`triage-tab-${filterId}`)
                  .class("oa-inbox-triage-pill")
                  .attrs({
                    "data-active": selected ? "true" : undefined,
                    "data-triage-bucket": filterId,
                    "data-testid": `${baseTestId}-triage-${filterId}`
                  })
                  .children(
                    h.span.class("oa-inbox-triage-label").children(label),
                    h.span.class("oa-inbox-shelf-count").children(String(count))
                  )
          })
        )
    : null

  if (nonEmptyShelves.length === 0 && visibleFolders.length === 0 && !showTriageBar) {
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
    .attrs({ "data-testid": baseTestId })
    .children(
      triageBar,
      visibleFolders.length > 0
        ? h.div.key("inbox-folders").class("oa-inbox-folders").children(
            ...visibleFolders.map((folder) =>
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
