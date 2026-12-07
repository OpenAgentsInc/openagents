// The Docs place of the desktop and phone shells: the same list and doc
// screens as the web app (pages/TeamDocsPage.ts), and what the shell header
// shows for an open doc.
import { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import type { MenuActionItem } from "@openagentsinc/ui/primitives"
import type { RingGlyphOptions } from "@openagentsinc/ui"
import { TeamDocsPage } from "../../pages/TeamDocsPage.ts"
import { AppTeamDocsLayers } from "../docsServices.ts"
import { AppMsg } from "../msg.ts"
import { type AppModel } from "../schemas.ts"

/** The page with the shell's docs services, so the shell itself needs none of them. */
const AppTeamDocsPage = Component.provide(TeamDocsPage, AppTeamDocsLayers)

export const renderAppDocsPane = (h: Html.H<AppMsg>, model: AppModel) => {
  const { teamId, docId, shareOpen } = model.docs
  return AppTeamDocsPage(h, {
    key: `app-docs-${teamId}-${docId ?? "list"}`,
    props: { teamId, docId, shareOpen },
    onEmit: {
      OpenedDoc: (opened) => AppMsg.DocsOpened({ docId: opened.docId }),
      ChangedHeader: ({ title, sync }) => AppMsg.DocsChangedHeader({ title, sync }),
      ClosedShare: () => AppMsg.DocsSetShare({ open: false })
    }
  })
}

const openDoc = (model: AppModel): boolean => model.activeView === "docs" && model.docs.docId !== null

/** `Docs` for the list, the doc's own title for a doc. */
export const appDocsHeaderTitle = (model: AppModel): string =>
  model.docs.docId === null ? "Docs" : model.docs.title.length > 0 ? model.docs.title : "Untitled"

/** An open doc adds Docs (back to the list), Share, Copy link and Archive to `···`. */
export const appDocsHeaderMenuItems = (model: AppModel): ReadonlyArray<MenuActionItem> =>
  openDoc(model)
    ? [
        { value: "docs-list", label: "Docs", icon: "file-text", testId: "app-docs-list" },
        { value: "docs-share", label: "Share", icon: "users", testId: "app-docs-share" },
        { value: "docs-copy-link", label: "Copy link", icon: "copy", testId: "app-docs-copy-link" },
        { value: "docs-archive", label: "Archive", icon: "archive", testId: "app-docs-archive" }
      ]
    : []

export const appDocsHeaderMenuTarget = (value: string): AppMsg | undefined => {
  switch (value) {
    case "docs-list":
      return AppMsg.DocsOpened({ docId: null })
    case "docs-share":
      return AppMsg.DocsSetShare({ open: true })
    case "docs-copy-link":
      return AppMsg.DocsCopiedLink()
    case "docs-archive":
      return AppMsg.DocsArchived()
    default:
      return undefined
  }
}

/** A working ring while edits are unsent, a coral one when they are not reaching the server. */
export const appDocsHeaderRing = (model: AppModel): { readonly ring?: RingGlyphOptions } => {
  if (!openDoc(model) || model.docs.sync === "idle") return {}
  if (model.docs.sync === "saving") {
    return { ring: { state: "working", label: "Saving", testId: "doc-sync-ring" } }
  }
  return {
    ring: {
      state: "semantic",
      tone: "alert",
      label: model.docs.sync === "offline" ? "Offline" : "Not saved",
      testId: "doc-sync-ring"
    }
  }
}
