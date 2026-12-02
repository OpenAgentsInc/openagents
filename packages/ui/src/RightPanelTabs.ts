import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  PinnedReferenceTab,
  resolveAdaptiveWorkbenchTabs,
  RightPanelTab,
  RightPanelTabKind
} from "@openagentsinc/shared/right-panel.ts"
import { Icon, type IconName } from "./Icon.ts"
import { Kbd } from "./Kbd.ts"

export { resolveAdaptiveWorkbenchTabs }

const ADDABLE_TAB_ITEMS: ReadonlyArray<{
  readonly kind: RightPanelTabKind
  readonly label: string
  readonly description: string
}> = [
  { kind: "diff", label: "Diffs & Git", description: "4-source workspace diffs and Git actions" },
  { kind: "files", label: "Files", description: "Browse workspace files and open file tabs" },
  { kind: "terminal", label: "Terminal", description: "Interactive PTY terminal and logs" },
  { kind: "preview", label: "Preview", description: "Live web preview with click-to-context" },
  { kind: "remote-session", label: "Remote Session", description: "External runtime status, session link, and PRs" },
  { kind: "pull-request", label: "Linked PR", description: "Review PR diff, checks, and comments" },
  { kind: "artifacts", label: "Artifacts", description: "Outputs and artifacts from this session" },
  { kind: "sources", label: "Sources", description: "Ingested URLs, arXiv papers, PDFs, and citations" },
  { kind: "canvas", label: "Canvas", description: "Rendered visual explainers and 5-version perspectives" },
  { kind: "drafts", label: "Drafts", description: "Pending replies, notes, and structured drafts" },
  { kind: "side-chat", label: "Side Chat (/side)", description: "Quick tangential chat with shared context" },
  { kind: "activity", label: "Activity & Checkpoints", description: "Turn checkpoints, rewind, and telemetry" }
]

const iconForTabKind = (kind: RightPanelTabKind): IconName => {
  switch (kind) {
    case "diff":
      return "git-diff"
    case "files":
      return "folder"
    case "file":
      return "file-code"
    case "terminal":
      return "terminal"
    case "preview":
      return "globe"
    case "pull-request":
      return "git-pull-request"
    case "side-chat":
      return "message-square"
    case "activity":
      return "activity"
    case "remote-session":
      return "cloud"
    case "artifacts":
      return "layers"
    case "sources":
      return "bookmark"
    case "canvas":
      return "layers"
    case "drafts":
      return "file-text"
  }
}

export const RightPanelTabsProps = Schema.Struct({
  tabs: Schema.Array(RightPanelTab),
  activeTabId: Schema.NullOr(Schema.String),
  canReopenClosed: Schema.Boolean,
  maximized: Schema.Boolean,
  allowedAddKinds: Schema.optional(Schema.Array(RightPanelTabKind)),
  pinnedReferenceTabs: Schema.optional(Schema.Array(PinnedReferenceTab)),
  activePinnedRefId: Schema.optional(Schema.NullOr(Schema.String)),
  activeTabPinned: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type RightPanelTabsProps = typeof RightPanelTabsProps.Type

export const RightPanelTabsEvents = UiSchema.TaggedEnum({
  SelectedTab: { tabId: Schema.String },
  ClosedTab: { tabId: Schema.String },
  ReorderedTabs: { fromIndex: Schema.Number, toIndex: Schema.Number },
  AddedTab: { kind: RightPanelTabKind },
  ReopenedClosedTab: {},
  ToggledPinActiveTab: {},
  SelectedPinnedReferenceTab: { pinId: Schema.String },
  UnpinnedReferenceTab: { pinId: Schema.String },
  ToggledMaximize: {},
  ClosedPanel: {}
})
export type RightPanelTabsEvents = typeof RightPanelTabsEvents.Type

const RightPanelTabsModel = Schema.Struct({
  addMenuOpen: Schema.Boolean,
  draggingIndex: Schema.NullOr(Schema.Number),
  dragOverIndex: Schema.NullOr(Schema.Number)
})

const RightPanelTabsMessage = UiSchema.TaggedEnum({
  ClickedTab: { tabId: Schema.String },
  ClickedCloseTab: { tabId: Schema.String },
  KeyDownOnTab: {
    tabId: Schema.String,
    index: Schema.Number,
    key: Schema.String,
    altKey: Schema.Boolean
  },
  DragStarted: { index: Schema.Number },
  DragEntered: { index: Schema.Number },
  DragDropped: { toIndex: Schema.Number },
  DragEnded: {},
  ToggledAddMenu: {},
  ClosedAddMenu: {},
  SelectedAddKind: { kind: RightPanelTabKind },
  ClickedReopenClosed: {},
  ClickedTogglePinActiveTab: {},
  ClickedPinnedReferenceTab: { pinId: Schema.String },
  ClickedUnpinReferenceTab: { pinId: Schema.String },
  ClickedToggleMaximize: {},
  ClickedClosePanel: {}
})

/**
 * Monochrome multi-tab header bar for the per-thread right panel.
 * Supports drag-and-drop and keyboard (`Alt+Left/Right`) tab reordering,
 * per-tab close buttons, a `+` add-tab menu covering all panel tab kinds,
 * closed-tab reopen (`mod+shift+t`), maximize/restore, and panel close.
 */
export const RightPanelTabs = Html.component({
  name: "RightPanelTabs",
  props: RightPanelTabsProps,
  model: RightPanelTabsModel,
  message: RightPanelTabsMessage,
  events: RightPanelTabsEvents,
  restore: false
}).make({
  init: () => ({
    addMenuOpen: false,
    draggingIndex: null,
    dragOverIndex: null
  }),
  update: {
    ClickedTab: ($, { tabId }) =>
      $.evolve({ addMenuOpen: false }).emit(RightPanelTabsEvents.SelectedTab({ tabId })),
    ClickedCloseTab: ($, { tabId }) =>
      $.evolve({ addMenuOpen: false }).emit(RightPanelTabsEvents.ClosedTab({ tabId })),
    KeyDownOnTab: ($, { tabId, index, key, altKey }) => {
      const tabs = $.props.tabs
      if (altKey && (key === "ArrowLeft" || key === "ArrowRight")) {
        const delta = key === "ArrowLeft" ? -1 : 1
        const nextIdx = index + delta
        if (nextIdx >= 0 && nextIdx < tabs.length) {
          return $.emit(RightPanelTabsEvents.ReorderedTabs({ fromIndex: index, toIndex: nextIdx }))
        }
        return $.model
      }
      if (key === "ArrowLeft" || key === "ArrowRight") {
        if (tabs.length <= 1) return $.model
        const delta = key === "ArrowLeft" ? -1 : 1
        const target = tabs[(index + delta + tabs.length) % tabs.length]
        return target ? $.emit(RightPanelTabsEvents.SelectedTab({ tabId: target.id })) : $.model
      }
      if (key === "Delete" || key === "Backspace") {
        if (tabs[index]) {
          return $.emit(RightPanelTabsEvents.ClosedTab({ tabId }))
        }
      }
      return $.model
    },
    DragStarted: ($, { index }) => $.evolve({ draggingIndex: index, dragOverIndex: index }),
    DragEntered: ($, { index }) =>
      $.model.draggingIndex === null ? $.model : $.evolve({ dragOverIndex: index }),
    DragDropped: ($, { toIndex }) => {
      const fromIndex = $.model.draggingIndex
      if (fromIndex === null || fromIndex === toIndex) {
        return $.evolve({ draggingIndex: null, dragOverIndex: null })
      }
      return $.evolve({ draggingIndex: null, dragOverIndex: null }).emit(
        RightPanelTabsEvents.ReorderedTabs({ fromIndex, toIndex })
      )
    },
    DragEnded: ($) => $.evolve({ draggingIndex: null, dragOverIndex: null }),
    ToggledAddMenu: ($) => $.evolve({ addMenuOpen: !$.model.addMenuOpen }),
    ClosedAddMenu: ($) => $.evolve({ addMenuOpen: false }),
    SelectedAddKind: ($, { kind }) =>
      $.evolve({ addMenuOpen: false }).emit(RightPanelTabsEvents.AddedTab({ kind })),
    ClickedReopenClosed: ($) =>
      $.evolve({ addMenuOpen: false }).emit(RightPanelTabsEvents.ReopenedClosedTab()),
    ClickedTogglePinActiveTab: ($) =>
      $.evolve({ addMenuOpen: false }).emit(RightPanelTabsEvents.ToggledPinActiveTab()),
    ClickedPinnedReferenceTab: ($, { pinId }) =>
      $.evolve({ addMenuOpen: false }).emit(
        RightPanelTabsEvents.SelectedPinnedReferenceTab({ pinId })
      ),
    ClickedUnpinReferenceTab: ($, { pinId }) =>
      $.evolve({ addMenuOpen: false }).emit(
        RightPanelTabsEvents.UnpinnedReferenceTab({ pinId })
      ),
    ClickedToggleMaximize: ($) =>
      $.evolve({ addMenuOpen: false }).emit(RightPanelTabsEvents.ToggledMaximize()),
    ClickedClosePanel: ($) =>
      $.evolve({ addMenuOpen: false }).emit(RightPanelTabsEvents.ClosedPanel())
  },
  view: (h, model) => {
    const { tabs, activeTabId, canReopenClosed, maximized } = h.props
    const pinnedRefs = h.props.pinnedReferenceTabs ?? []
    const activePinnedRefId = h.props.activePinnedRefId ?? null
    const activeTabPinned = Boolean(h.props.activeTabPinned)
    return h.div
      .class("oa-rp-tabs-bar flex items-center border-b border-subtle bg-surface h-9 shrink-0 relative min-w-0")
      .attrs({
        "data-slot": "right-panel-tabs",
        "data-testid": h.props.testId ?? "right-panel-tabs"
      })
      .children(
        h.div
          .class("oa-rp-tabs-strip flex items-center gap-0.5 min-w-0 flex-1 overflow-x-auto overflow-y-hidden no-scrollbar pl-1.5 pr-2 py-1")
          .attrs({
            role: "tablist",
            "aria-label": "Right panel tabs",
            "data-slot": "right-panel-tabs-strip",
            "data-testid": "right-panel-tabs-strip"
          })
          .children(
            ...tabs.map((tab, idx) => {
              const isActive = activePinnedRefId === null && tab.id === activeTabId
              const isDragTarget =
                model.draggingIndex !== null &&
                model.dragOverIndex === idx &&
                model.draggingIndex !== idx
              const legacyTestId =
                tab.kind === "diff"
                  ? "tab-diffs"
                  : tab.kind === "files" ||
                      tab.kind === "terminal" ||
                      tab.kind === "preview" ||
                      tab.kind === "activity" ||
                      tab.kind === "side-chat" ||
                      tab.kind === "remote-session" ||
                      tab.kind === "artifacts" ||
                      tab.kind === "sources" ||
                      tab.kind === "canvas" ||
                      tab.kind === "drafts"
                    ? `tab-${tab.kind}`
                    : `inspector-tab-${tab.kind}`
              return h.div
                .key(tab.id)
                .class(
                  [
                    "oa-rp-tab group inline-flex items-center gap-1 h-7 px-2 py-1 rounded-md text-xs shrink-0 whitespace-nowrap select-none border transition-colors",
                    isActive
                      ? "bg-surface-secondary text-primary border-default font-medium"
                      : "bg-transparent text-secondary border-transparent hover:text-primary hover:bg-surface-secondary/60",
                    isDragTarget ? "border-strong" : ""
                  ]
                    .filter(Boolean)
                    .join(" ")
                )
                .attrs({
                  role: "presentation",
                  draggable: "true",
                  "data-slot": "right-panel-tab",
                  "data-tab-kind": tab.kind,
                  "data-active": isActive ? "true" : undefined,
                  "data-testid": `right-panel-tab-${tab.id}`
                })
                .on("dragstart", () => RightPanelTabsMessage.DragStarted({ index: idx }))
                .on("dragover", () => RightPanelTabsMessage.DragEntered({ index: idx }), {
                  preventDefault: true
                })
                .on("drop", () => RightPanelTabsMessage.DragDropped({ toIndex: idx }), {
                  preventDefault: true
                })
                .on("dragend", () => RightPanelTabsMessage.DragEnded())
                .children(
                  h.button
                    .class("inline-flex items-center gap-1 min-w-0 max-w-[132px] whitespace-nowrap cursor-pointer focus-visible:outline-none")
                    .attrs({
                      type: "button",
                      role: "tab",
                      "aria-selected": isActive ? "true" : "false",
                      tabindex: isActive ? "0" : "-1",
                      title: tab.path ? `${tab.title} (${tab.path})` : tab.title,
                      "data-testid": legacyTestId
                    })
                    .on("click", RightPanelTabsMessage.ClickedTab({ tabId: tab.id }))
                    .on("keydown", ({ key, alt }) => {
                      if (
                        key === "ArrowLeft" ||
                        key === "ArrowRight" ||
                        key === "Delete" ||
                        key === "Backspace"
                      ) {
                        return RightPanelTabsMessage.KeyDownOnTab({
                          tabId: tab.id,
                          index: idx,
                          key,
                          altKey: alt
                        })
                      }
                      return undefined
                    })
                    .children(
                      Icon(h, { name: iconForTabKind(tab.kind), size: 12, className: "shrink-0" }),
                      h.span.class("truncate").children(tab.title)
                    ),
                  h.button
                    .class("inline-flex items-center justify-center w-3.5 h-3.5 rounded shrink-0 text-tertiary opacity-65 group-hover:opacity-100 hover:text-primary hover:bg-surface cursor-pointer")
                    .attrs({
                      type: "button",
                      "aria-label": `Close ${tab.title} tab`,
                      title: `Close ${tab.title}`,
                      "data-testid": `right-panel-tab-close-${tab.id}`
                    })
                    .on("click", RightPanelTabsMessage.ClickedCloseTab({ tabId: tab.id }))
                    .children(Icon(h, { name: "x", size: 10 }))
                )
            }),
            ...(pinnedRefs.length > 0
              ? [
                  h.div
                    .key("pinned-refs-sep")
                    .class("mx-1 h-4 w-px shrink-0 bg-border-subtle")
                    .attrs({ "aria-hidden": "true" }),
                  ...pinnedRefs.map((ref) => {
                    const isPinnedActive = activePinnedRefId === ref.pinId
                    const safeSlug = ref.pinId.replace(/[^a-zA-Z0-9._:-]+/g, "-")
                    return h.div
                      .key(`pinned-ref-${ref.pinId}`)
                      .class(
                        [
                          "oa-rp-tab group inline-flex items-center gap-1 h-7 px-2 py-1 rounded-md text-xs shrink-0 whitespace-nowrap select-none border transition-colors",
                          isPinnedActive
                            ? "bg-surface-secondary text-primary border-strong font-medium"
                            : "bg-surface-secondary/40 text-secondary border-subtle hover:text-primary hover:bg-surface-secondary"
                        ].join(" ")
                      )
                      .attrs({
                        role: "presentation",
                        "data-slot": "pinned-reference-tab",
                        "data-pinned-source-session": ref.sourceSessionId,
                        "data-active": isPinnedActive ? "true" : undefined,
                        "data-testid": `pinned-reference-tab-${safeSlug}`
                      })
                      .children(
                        h.button
                          .class(
                            "inline-flex items-center gap-1 min-w-0 max-w-[164px] whitespace-nowrap cursor-pointer focus-visible:outline-none"
                          )
                          .attrs({
                            type: "button",
                            role: "tab",
                            "aria-selected": isPinnedActive ? "true" : "false",
                            title: `Pinned ${ref.tab.title} from ${ref.sourceThreadTitle}`,
                            "data-testid": `pinned-reference-tab-btn-${safeSlug}`
                          })
                          .on(
                            "click",
                            RightPanelTabsMessage.ClickedPinnedReferenceTab({ pinId: ref.pinId })
                          )
                          .children(
                            Icon(h, { name: "pin", size: 10, className: "shrink-0 text-tertiary" }),
                            Icon(h, {
                              name: iconForTabKind(ref.tab.kind),
                              size: 11,
                              className: "shrink-0"
                            }),
                            h.span.class("truncate").children(ref.tab.title),
                            h.span
                              .class("truncate max-w-[56px] text-[10px] text-tertiary")
                              .children(`· ${ref.sourceThreadTitle}`)
                          ),
                        h.button
                          .class(
                            "inline-flex items-center justify-center w-3.5 h-3.5 rounded shrink-0 text-tertiary opacity-70 group-hover:opacity-100 hover:text-primary hover:bg-surface cursor-pointer"
                          )
                          .attrs({
                            type: "button",
                            "aria-label": `Unpin ${ref.tab.title} reference tab`,
                            title: `Unpin ${ref.tab.title}`,
                            "data-testid": `unpin-reference-tab-${safeSlug}`
                          })
                          .on(
                            "click",
                            RightPanelTabsMessage.ClickedUnpinReferenceTab({ pinId: ref.pinId })
                          )
                          .children(Icon(h, { name: "x", size: 10 }))
                      )
                  })
                ]
              : [])
          ),

        h.div
          .class("oa-rp-tabs-actions flex items-center gap-0.5 shrink-0 self-stretch border-l border-subtle bg-surface px-1")
          .attrs({
            "data-slot": "right-panel-tabs-actions",
            "data-testid": "right-panel-tabs-actions"
          })
          .children(
            activeTabId !== null || activePinnedRefId !== null
              ? h.button
                  .class(
                    [
                      "inline-flex items-center justify-center w-6 h-6 rounded cursor-pointer transition-colors",
                      activeTabPinned || activePinnedRefId !== null
                        ? "bg-surface-secondary text-primary"
                        : "text-tertiary hover:text-primary hover:bg-surface-secondary"
                    ].join(" ")
                  )
                  .attrs({
                    type: "button",
                    "aria-label":
                      activeTabPinned || activePinnedRefId !== null
                        ? "Unpin reference tab"
                        : "Pin reference tab across threads",
                    "aria-pressed": activeTabPinned || activePinnedRefId !== null ? "true" : "false",
                    "data-pinned": activeTabPinned || activePinnedRefId !== null ? "true" : "false",
                    title:
                      activeTabPinned || activePinnedRefId !== null
                        ? "Unpin reference tab"
                        : "Pin tab across threads",
                    "data-testid": "inspector-pin-tab-btn"
                  })
                  .on("click", RightPanelTabsMessage.ClickedTogglePinActiveTab())
                  .children(Icon(h, { name: "pin", size: 12 }))
              : null,
            canReopenClosed
              ? h.button
                  .class("inline-flex items-center justify-center w-6 h-6 rounded text-tertiary hover:text-primary hover:bg-surface-secondary cursor-pointer")
                  .attrs({
                    type: "button",
                    "aria-label": "Reopen closed tab",
                    title: "Reopen closed tab (⌘⇧T)",
                    "data-testid": "right-panel-reopen-tab"
                  })
                  .on("click", RightPanelTabsMessage.ClickedReopenClosed())
                  .children(Icon(h, { name: "undo-2", size: 13 }))
              : null,
            h.button
              .class("inline-flex items-center justify-center w-6 h-6 rounded text-tertiary hover:text-primary hover:bg-surface-secondary cursor-pointer")
              .attrs({
                type: "button",
                "aria-label": "Add right panel tab",
                "aria-expanded": model.addMenuOpen ? "true" : "false",
                "aria-haspopup": "menu",
                title: "Add tab",
                "data-testid": "right-panel-add-tab-btn"
              })
              .on("click", RightPanelTabsMessage.ToggledAddMenu())
              .children(Icon(h, { name: "plus", size: 13 })),
            h.button
              .class("inline-flex items-center justify-center w-6 h-6 rounded text-tertiary hover:text-primary hover:bg-surface-secondary cursor-pointer")
              .attrs({
                type: "button",
                "aria-label": maximized ? "Restore right panel width" : "Maximize right panel",
                title: maximized ? "Restore panel" : "Maximize panel",
                "data-testid": "right-panel-maximize-btn"
              })
              .on("click", RightPanelTabsMessage.ClickedToggleMaximize())
              .children(Icon(h, { name: maximized ? "minimize-2" : "maximize-2", size: 13 })),
            h.button
              .class("inline-flex items-center justify-center w-6 h-6 rounded text-tertiary hover:text-primary hover:bg-surface-secondary cursor-pointer")
              .attrs({
                type: "button",
                "aria-label": "Close right panel",
                title: "Close panel",
                "data-testid": "right-panel-close-btn"
              })
              .on("click", RightPanelTabsMessage.ClickedClosePanel())
              .children(Icon(h, { name: "x", size: 13 }))
          ),

        model.addMenuOpen
          ? h.div
              .class("oa-rp-add-menu absolute right-2 top-9 z-40 w-56 rounded-lg border border-default bg-surface-elevated p-1 shadow-lg")
              .attrs({
                role: "menu",
                "aria-label": "Add tab to right panel",
                "data-testid": "right-panel-add-menu"
              })
              .children(
                ...(h.props.allowedAddKinds !== undefined && h.props.allowedAddKinds.length > 0
                  ? ADDABLE_TAB_ITEMS.filter((item) => h.props.allowedAddKinds!.includes(item.kind))
                  : ADDABLE_TAB_ITEMS.filter(
                      (item) =>
                        item.kind !== "remote-session" &&
                        item.kind !== "artifacts" &&
                        item.kind !== "sources" &&
                        item.kind !== "canvas" &&
                        item.kind !== "drafts"
                    )
                ).map((item) =>
                  h.button
                    .key(item.kind)
                    .class("w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-xs text-primary hover:bg-surface-secondary cursor-pointer")
                    .attrs({
                      type: "button",
                      role: "menuitem",
                      "data-testid": `right-panel-add-${item.kind}`
                    })
                    .on("click", RightPanelTabsMessage.SelectedAddKind({ kind: item.kind }))
                    .children(
                      Icon(h, { name: iconForTabKind(item.kind), size: 13 }),
                      h.div.class("min-w-0 flex-1").children(
                        h.div.class("font-medium text-primary leading-tight").children(item.label),
                        h.div.class("text-[11px] text-tertiary truncate").children(item.description)
                      )
                    )
                ),
                canReopenClosed
                  ? h.div.class("mt-1 pt-1 border-t border-subtle").children(
                      h.button
                        .class("w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left text-xs text-secondary hover:text-primary hover:bg-surface-secondary cursor-pointer")
                        .attrs({
                          type: "button",
                          role: "menuitem",
                          "data-testid": "right-panel-menu-reopen"
                        })
                        .on("click", RightPanelTabsMessage.ClickedReopenClosed())
                        .children(
                          h.span.class("inline-flex items-center gap-1.5").children(
                            Icon(h, { name: "undo-2", size: 12 }),
                            "Reopen closed tab"
                          ),
                          Kbd(h, "⌘⇧T")
                        )
                    )
                  : null
              )
          : null
      )
  }
})
