import { Command } from "effect/ui"
import { Effect, Schema } from "effect"
import { fetchIdeWorkspaceFile } from "../../services/IdeWorkspace.ts"
import { AppMsg } from "../msg.ts"
import { isAppInteractiveAuth } from "../schemas.ts"
import { defineAppUpdateHandlers } from "./types.ts"

const LoadAppChatInfoFileCmd = Command.make(
  "openagents/LoadAppChatInfoFile",
  { args: { path: Schema.String }, mode: "switch" },
  ({ path }) =>
    Effect.promise(async () => {
      try {
        const res = await fetchIdeWorkspaceFile(path)
        return AppMsg.ChatInfoFilePreviewLoaded({
          path,
          ok: true,
          content: res.content,
          truncated: res.truncated,
          error: null
        })
      } catch (err) {
        return AppMsg.ChatInfoFilePreviewLoaded({
          path,
          ok: false,
          content: null,
          truncated: false,
          error: err instanceof Error ? err.message : "Couldn't load file preview."
        })
      }
    })
)

export const chatInfoHandlers = defineAppUpdateHandlers({
  ToggledChatInfoSidebar: ($) => {
    if (!isAppInteractiveAuth($.model.authState)) return $.model
    return $.evolve({ chatInfoOpen: !$.model.chatInfoOpen })
  },

  ClosedChatInfoSidebar: ($) =>
    $.model.chatInfoOpen ? $.evolve({ chatInfoOpen: false }) : $.model,

  ChatInfoToggledConnectors: ($) =>
    $.evolve({ chatInfoConnectorsOpen: !$.model.chatInfoConnectorsOpen }),

  ChatInfoToggledFilesExpanded: ($) =>
    $.evolve({ chatInfoFilesExpanded: !$.model.chatInfoFilesExpanded }),

  ChatInfoDiffLoaded: ($, { branch, files }) =>
    $.evolve({
      chatInfoGitBranch: branch,
      chatInfoDiffFiles: [...files]
    }),

  ChatInfoSelectedFile: ($, { path, name, source }) => {
    if ($.model.chatInfoPreview !== null && $.model.chatInfoPreview.path === path) {
      return $.evolve({ chatInfoPreview: null })
    }
    const diffEntry = $.model.chatInfoDiffFiles.find((f) => f.path === path)
    if (source === "diff" && diffEntry !== undefined && diffEntry.patch && diffEntry.patch.length > 0) {
      return $.evolve({
        chatInfoPreview: {
          path,
          name,
          mode: "diff" as const,
          loading: false,
          error: null,
          additions: diffEntry.additions,
          deletions: diffEntry.deletions,
          patch: diffEntry.patch,
          content: null,
          truncated: false
        }
      })
    }
    return $.evolve({
      chatInfoPreview: {
        path,
        name,
        mode: "file" as const,
        loading: true,
        error: null,
        ...(diffEntry !== undefined
          ? { additions: diffEntry.additions, deletions: diffEntry.deletions }
          : {}),
        patch: diffEntry?.patch ?? null,
        content: null,
        truncated: false
      }
    }).run(LoadAppChatInfoFileCmd.make({ path }))
  },

  ChatInfoSwitchedPreviewMode: ($, { mode }) => {
    const current = $.model.chatInfoPreview
    if (current === null) return $.model
    if (mode === "diff") {
      return $.evolve({
        chatInfoPreview: { ...current, mode: "diff" as const, loading: false, error: null }
      })
    }
    if (current.content !== null) {
      return $.evolve({
        chatInfoPreview: { ...current, mode: "file" as const, loading: false, error: null }
      })
    }
    return $.evolve({
      chatInfoPreview: { ...current, mode: "file" as const, loading: true, error: null }
    }).run(LoadAppChatInfoFileCmd.make({ path: current.path }))
  },

  ChatInfoClosedPreview: ($) => $.evolve({ chatInfoPreview: null }),

  ChatInfoFilePreviewLoaded: ($, { path, ok, content, truncated, error }) => {
    if ($.model.chatInfoPreview === null || $.model.chatInfoPreview.path !== path) return $.model
    return $.evolve({
      chatInfoPreview: {
        ...$.model.chatInfoPreview,
        loading: false,
        content: ok ? content : null,
        truncated,
        error: ok ? null : error
      }
    })
  }
})
