import { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import { RingGlyph } from "@openagentsinc/ui"
import { ThreadStructure, ThreadViewDock, ThreadViewPane } from "@openagentsinc/ui/ai"
import { LazyTerminalWorkspace } from "@openagentsinc/ui/terminal"
import { ThreadWorkspaceView } from "../../components/ThreadWorkspaceView.ts"
import { IdeWorkspaceQueries } from "../../services/IdeWorkspace.ts"
import { isElectronLocalModelHost } from "../bridge.ts"
import { AppMsg } from "../msg.ts"
import { type AppModel } from "../schemas.ts"
import { renderAppDocsPane } from "./docsView.ts"
import {
  activeAppThreadView,
  appThreadViews,
  isAppThreadViewDockAvailable,
  isAppThreadViewSplitWidth,
  toStructureMessages
} from "../threadViews.ts"

/** Changes and Files, with their queries answered by this host's IDE bridge. */
const IdeThreadWorkspaceView = Component.provide(ThreadWorkspaceView, IdeWorkspaceQueries)

/** True when the view sits beside the stream instead of replacing it. */
export const appThreadViewIsColumn = (model: AppModel, rightPaneOpen: boolean): boolean =>
  model.threadViewSplit &&
  !rightPaneOpen &&
  isAppThreadViewSplitWidth() &&
  activeAppThreadView(model) !== "thread"

/**
 * The dock: at the right of the header on desktop, above the composer on a
 * phone. Only the views this host backs have a tile. `Split` is in the
 * header's `···`, so the dock has no menu of its own.
 */
export const renderAppThreadViewDock = (h: Html.H<AppMsg>, model: AppModel) =>
  isAppThreadViewDockAvailable(model)
    ? ThreadViewDock(h, {
        menu: false,
        testId: "app-thread-view",
        view: activeAppThreadView(model),
        views: appThreadViews(model.threadViewCaps),
        onSelect: (view) => AppMsg.SelectedThreadView({ view })
      })
    : null

/** The view on screen, or null when it is the stream. */
export const renderAppThreadViewPane = (h: Html.H<AppMsg>, model: AppModel, column: boolean) => {
  const view = activeAppThreadView(model)
  if (view === "thread" || view === "preview") return null
  const sessionId = model.conversationId

  const content = () => {
    switch (view) {
      case "structure":
        return h.div.class("oa-thread-view-scroll").children(
          ThreadStructure(h, {
            messages: toStructureMessages(model.messages),
            onOpen: ({ messageId, messageIndex }) =>
              AppMsg.OpenedStructurePoint({ messageId, messageIndex }),
            testId: "app-thread-structure"
          })
        )
      case "changes":
      case "files":
        return h.div.class("oa-thread-view-scroll").children(
          IdeThreadWorkspaceView(h, {
            // A new folder is a new workspace: the view starts over.
            key: `app-thread-workspace-${sessionId}-${model.cwd}`,
            props: {
              sessionId,
              view,
              source: "ide",
              canEdit: true,
              isDesktop: isElectronLocalModelHost()
            },
            onEmit: {
              RequestedFilesView: () => AppMsg.SelectedThreadView({ view: "files" })
            }
          })
        )
      case "terminal":
        return LazyTerminalWorkspace(h, {
          key: `app-view-pty-${sessionId}`,
          // This shell has no bottom drawer to move the terminal to.
          props: { sessionId, dockMode: "inspector", dockToggle: false },
          onEmit: (ev) =>
            ev._tag === "SentSelectionToComposer" ? AppMsg.SentThreadTerminalSelection(ev) : undefined,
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
      case "doc": {
        const teamId = model.docs.teamId.length > 0 ? model.docs.teamId : (model.tp.activeTeamId ?? "")
        return teamId.length > 0
          ? renderAppDocsPane(h, { ...model, docs: { ...model.docs, teamId } })
          : h.div
              .class("oa-thread-view-note")
              .attrs({ "data-testid": "app-thread-doc-no-team" })
              .children(h.span("Choose a team in the sidebar to open or create Docs."))
      }
    }
  }

  return ThreadViewPane(h, {
    view,
    column,
    onClose: AppMsg.SelectedThreadView({ view: "thread" }),
    children: content(),
    testId: "app-thread-view"
  })
}
