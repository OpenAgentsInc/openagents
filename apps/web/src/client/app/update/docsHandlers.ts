// The Docs place of the desktop and phone shells: opening it, what the open
// doc reports for the header, and the header's Share, Copy link and Archive.
import { Command, Component } from "effect/ui"
import { Effect, Schema } from "effect"
import { DEFAULT_LIVE_APP_ORIGIN } from "@openagentsinc/shared/electron-bridge.ts"
import { invokeNativeRpc } from "../bridge.ts"
import { callAppCloudApi } from "../teamsProjectsState.ts"
import { isNarrowViewport } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import { defineAppUpdateHandlers } from "./types.ts"

/** Copies the doc's web address. It opens the doc only for people who can see it. */
const CopyAppDocLink = Command.make(
  "openagents/CopyAppDocLink",
  { args: { teamId: Schema.String, docId: Schema.String }, mode: "switch" },
  ({ teamId, docId }) =>
    Effect.promise(async () => {
      const link = `${DEFAULT_LIVE_APP_ORIGIN}/teams/${encodeURIComponent(teamId)}/docs/${encodeURIComponent(docId)}`
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(link)
        }
      } catch {
        // The host refused the clipboard: nothing to copy to.
      }
      return Component.noop
    })
)

const ArchiveAppDoc = Command.make(
  "openagents/ArchiveAppDoc",
  { args: { teamId: Schema.String, docId: Schema.String }, mode: "queue" },
  ({ teamId, docId }) =>
    Effect.promise(async () => {
      const reply = await callAppCloudApi(
        invokeNativeRpc,
        "PATCH",
        `/api/teams/${encodeURIComponent(teamId)}/docs/${encodeURIComponent(docId)}`,
        { archived: true }
      )
      // An archive that failed leaves the doc open.
      return reply.ok ? AppMsg.DocsOpened({ docId: null }) : Component.noop
    })
)

export const docsHandlers = defineAppUpdateHandlers({
  DocsOpened: ($, { docId }) => {
    // Docs belong to a team: the open doc's team for a doc, the chosen team for the list.
    const openTeamId =
      $.model.activeView === "docs" || $.model.threadView === "doc" ? $.model.docs.teamId : ""
    const teamId = docId !== null && openTeamId.length > 0
      ? openTeamId
      : ($.model.tp.activeTeamId ?? openTeamId)
    if (teamId.length === 0) return $.model
    // Stay inside the docked thread side panel when opening a doc beside an active chat.
    if ($.model.activeView === "chat" && $.model.threadView === "doc" && docId !== null) {
      return $.evolve({
        docs: { teamId, docId, title: "", sync: "idle" as const, shareOpen: false }
      })
    }
    return $.evolve({
      settingsOpen: false,
      activeView: "docs" as const,
      docs: { teamId, docId, title: "", sync: "idle" as const, shareOpen: false },
      ...(isNarrowViewport() ? { sidebarOpen: false } : {})
    })
  },

  DocsChangedHeader: ($, { title, sync }) =>
    title === $.model.docs.title && sync === $.model.docs.sync
      ? $.model
      : $.evolve({ docs: { ...$.model.docs, title, sync } }),

  DocsSetShare: ($, { open }) => $.evolve({ docs: { ...$.model.docs, shareOpen: open } }),

  DocsCopiedLink: ($) => {
    const { teamId, docId } = $.model.docs
    return docId === null ? $.model : $.run(CopyAppDocLink.make({ teamId, docId }))
  },

  DocsArchived: ($) => {
    const { teamId, docId } = $.model.docs
    if (docId === null) return $.model
    return $.run(ArchiveAppDoc.make({ teamId, docId }))
  }
})
