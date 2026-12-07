import { RingGlyph, type UiSlot } from "@openagentsinc/ui"
import { ThreadStructure, ThreadViewDock, ThreadViewPane } from "@openagentsinc/ui/ai"
import { LazyTerminalWorkspace } from "@openagentsinc/ui/terminal"
import { PreviewPane } from "@openagentsinc/ui/workbench"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import { ThreadWorkspaceView } from "../components/ThreadWorkspaceView.ts"
import { TeamDocsPage } from "../pages/TeamDocsPage.ts"
import {
  AppMessage,
  type AppModel,
  type AppViewH,
  defineAppUpdateHandlers,
  type ThreadViewName
} from "./AppTypes.ts"

export interface ThreadViewContext {
  /** False on an empty or loading thread and in zen mode: no dock, the stream only. */
  readonly available: boolean
  readonly messages: ReadonlyArray<ChatMessage>
  readonly canEdit: boolean
  readonly isDesktop: boolean
}

/** The view on screen. The stream is the only view when the dock is hidden. */
export const activeThreadView = (model: AppModel, ctx: ThreadViewContext): ThreadViewName =>
  ctx.available || model.threadView === "doc" ? model.threadView : "thread"

/** True when the view sits beside the stream instead of replacing it. */
export const threadViewIsColumn = (model: AppModel, ctx: ThreadViewContext): boolean =>
  model.threadViewSplit && model.isWide && !model.isMobile && activeThreadView(model, ctx) !== "thread"

/** The dock: at the right of the header on desktop, above the composer on a phone. */
export const renderThreadViewDock = (
  h: AppViewH,
  model: AppModel,
  ctx: ThreadViewContext,
  // The header has its own `···`, which holds Preview and Split.
  options?: { readonly menu?: boolean }
) =>
  ctx.available
    ? ThreadViewDock(h, {
        ...(options?.menu === false ? { menu: false } : {}),
        view: activeThreadView(model, ctx),
        onSelect: (view) => AppMessage.SelectedThreadView({ view }),
        canSplit: model.isWide && !model.isMobile,
        split: model.threadViewSplit,
        onToggleSplit: AppMessage.ToggledThreadViewSplit(),
        ...(model.isMobile ? { menuSide: "top" as const } : {}),
        more: [
          { value: "side-chat", label: "Side chat", icon: "message-square", testId: "thread-view-side-chat" },
          { value: "environment", label: "Environment", icon: "box", testId: "thread-view-environment" }
        ],
        onMore: (value) =>
          value === "side-chat"
            ? AppMessage.OpenedBtw()
            : value === "environment"
              ? AppMessage.OpenedEnvironments()
              : undefined
      })
    : null

/** The view on screen, or null when it is the stream. */
export const renderThreadViewPane = (h: AppViewH, model: AppModel, ctx: ThreadViewContext) => {
  const view = activeThreadView(model, ctx)
  if (view === "thread") return null
  const sessionId = model.sessionId

  const wrap = <R>(children: UiSlot<AppMessage, R>) =>
    ThreadViewPane(h, {
      view,
      column: threadViewIsColumn(model, ctx),
      onClose: AppMessage.SelectedThreadView({ view: "thread" }),
      children
    })

  switch (view) {
    case "structure":
      return wrap(
        h.div.class("oa-thread-view-scroll").children(
          ThreadStructure(h, {
            messages: ctx.messages,
            onOpen: ({ messageId, messageIndex }) =>
              AppMessage.OpenedStructurePoint({ messageId, messageIndex })
          })
        )
      )
    case "changes":
    case "files":
      return wrap(
        h.div.class("oa-thread-view-scroll").children(
          ThreadWorkspaceView(h, {
            key: `thread-workspace-${sessionId}`,
            props: { sessionId, view, canEdit: ctx.canEdit, isDesktop: ctx.isDesktop },
            onEmit: {
              RequestedFilesView: () => AppMessage.SelectedThreadView({ view: "files" })
            }
          })
        )
      )
    case "terminal":
      return wrap(
        LazyTerminalWorkspace(h, {
          key: `view-pty-${sessionId}`,
          props: { sessionId, dockMode: "inspector" },
          onEmit: (ev) => {
            if (ev._tag === "SentSelectionToComposer") return AppMessage.SentDrawerTerminalSelection(ev)
            if (ev._tag === "RequestedToggleDock") return AppMessage.ToggledTerminalDrawer()
            return undefined
          },
          fallback: (result) =>
            h.div
              .class("oa-thread-view-note")
              .attrs({ role: result._tag === "Failure" ? "alert" : "status" })
              .children(
                RingGlyph(
                  h,
                  result._tag === "Failure"
                    ? { state: "semantic", tone: "alert", decorative: true }
                    : { state: "working", decorative: true }
                ),
                h.span(result._tag === "Failure" ? "The terminal didn't load. Reload." : "Loading")
              )
        })
      )
    case "preview":
      return wrap(
        PreviewPane(h, {
          key: `view-preview-${sessionId}`,
          props: { sessionId, floating: model.previewMiniPlayerOpen },
          onEmit: {
            AttachedContextChip: () => undefined,
            ToggledFloating: ({ floating, session }) =>
              AppMessage.ToggledFloatingPreview({ floating, session }),
            UpdatedSession: ({ session }) => AppMessage.UpdatedPreviewSession({ session })
          }
        })
      )
    case "doc":
      return wrap(
        model.activeTeamId !== null
          ? TeamDocsPage(h, {
              key: `thread-doc-${model.activeTeamId}-${model.threadDocId ?? "list"}`,
              props: {
                teamId: model.activeTeamId,
                docId: model.threadDocId,
                shareOpen: model.teamDocShareOpen
              },
              onEmit: {
                OpenedDoc: (opened) => AppMessage.OpenedThreadDoc({ docId: opened.docId }),
                ChangedHeader: ({ title, sync }) => AppMessage.ChangedTeamDocHeader({ title, sync }),
                ClosedShare: () => AppMessage.SetTeamDocShare({ open: false })
              }
            })
          : h.div
              .class("oa-thread-view-note")
              .attrs({ "data-testid": "thread-doc-no-team" })
              .children(h.span("Choose a team in the sidebar to open or create Docs."))
      )
  }
}

export const threadViewsUpdateHandlers = defineAppUpdateHandlers({
  SelectedThreadView: ($, { view }) => $.evolve({ threadView: view }),
  ToggledThreadViewSplit: ($) => $.evolve({ threadViewSplit: !$.model.threadViewSplit }),
  OpenedThreadDoc: ($, { docId }) =>
    $.evolve({
      threadView: "doc" as const,
      threadDocId: docId,
      teamDocShareOpen: false
    }),
  // `>` on a Structure row opens that point in the stream.
  OpenedStructurePoint: ($, { messageId, messageIndex }) =>
    $.evolve({
      ...($.model.threadViewSplit && $.model.isWide ? {} : { threadView: "thread" as const }),
      activeMinimapMessageId: messageId,
      scrollToMessageIndex: messageIndex
    })
})
