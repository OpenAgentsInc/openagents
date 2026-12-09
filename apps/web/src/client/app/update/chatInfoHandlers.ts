import { Command } from "effect/ui"
import { Effect, Schema } from "effect"
import { fetchIdeWorkspaceFile } from "../../services/IdeWorkspace.ts"
import { fetchSchemaJsonEffect, type HttpJsonError } from "../../services/fetchSchemaJson.ts"
import { LoadAppConversation } from "../commands.ts"
import { AppMsg } from "../msg.ts"
import { isAppInteractiveAuth } from "../schemas.ts"
import { defineAppUpdateHandlers } from "./types.ts"

const ForkInvokeEnvelope = Schema.Struct({
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown)
})

const recOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

const ForkSessionFromTurnCommand = Command.make(
  "openagents/ForkSessionFromTurn",
  {
    args: {
      scope: Schema.Literals(["account", "team", "project"]),
      scopeId: Schema.String,
      sessionId: Schema.String,
      replySeq: Schema.Number,
      turnId: Schema.String
    },
    mode: "queue"
  },
  ({ scope, scopeId, sessionId, replySeq, turnId }) =>
    fetchSchemaJsonEffect("/api/v1/invoke", ForkInvokeEnvelope, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "openagents.agent_session.fork",
        scope,
        scope_id: scopeId,
        input: {
          session_id: sessionId,
          reply_seq: replySeq,
          ...(turnId.trim().length > 0 ? { turn_id: turnId.trim() } : {})
        },
        options: { version: 1 }
      }),
      errorFallback: "Forking session failed"
    }).pipe(
      Effect.map((env) => {
        const res = recOf(env.result)
        const session = recOf(res["session"])
        const forkedId = String(session["session_id"] ?? res["session_id"] ?? "")
        const forkedTitle = String(session["title"] ?? `Fork @${replySeq}`)
        const copiedTurns = typeof res["copied_turns"] === "number" ? res["copied_turns"] : 0
        return AppMsg.SettledForkFromTurn({
          ok: forkedId.length > 0,
          forkedSessionId: forkedId,
          forkedTitle,
          copiedTurns,
          error: forkedId.length > 0 ? null : "Fork response missing session_id."
        })
      }),
      Effect.catch((err: HttpJsonError) =>
        Effect.succeed(
          AppMsg.SettledForkFromTurn({
            ok: false,
            forkedSessionId: "",
            forkedTitle: "",
            copiedTurns: 0,
            error: err.message
          })
        )
      )
    )
)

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

  McpConnectorsReceived: ($, { connectors }) =>
    $.evolve({ mcpConnectors: [...connectors] }),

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
  },

  ToggledApprovalsDrawer: ($) =>
    $.evolve({
      rightPaneMode:
        $.model.rightPaneMode === "approvals" ? ("closed" as const) : ("approvals" as const),
      rightPaneExpanded: false
    }),

  RequestedForkFromTurn: ($, { sessionId, replySeq, turnId }) => {
    const cleanId = sessionId.trim()
    if (!cleanId) return $.model
    const projectId = $.model.tp.activeProjectId?.trim() ?? ""
    const scope: "account" | "team" | "project" = projectId.length > 0 ? "project" : "account"
    const scopeId =
      projectId.length > 0 ? projectId : $.model.authAccountId.trim() || "acct_local_dev"
    return $.evolve({ loadingConversationId: cleanId }).run(
      ForkSessionFromTurnCommand.make({
        scope,
        scopeId,
        sessionId: cleanId,
        replySeq,
        turnId
      })
    )
  },

  SettledForkFromTurn: ($, { ok, forkedSessionId, forkedTitle }) => {
    if (!ok || forkedSessionId.trim().length === 0) {
      return $.evolve({ loadingConversationId: "" })
    }
    const nextGen = $.model.conversationLoadGen + 1
    const nowMs = Date.now()
    const newItem = {
      id: forkedSessionId,
      title: forkedTitle || "Forked session",
      workspace: $.model.cwd || "",
      sourceDevice: "cloud",
      updatedMs: nowMs
    }
    const nextConversations = [
      newItem,
      ...$.model.conversations.filter((c) => c.id !== forkedSessionId)
    ]
    return $.evolve({
      conversations: nextConversations,
      conversationId: forkedSessionId,
      loadingConversationId: forkedSessionId,
      conversationLoadGen: nextGen,
      activeView: "chat" as const
    }).run(
      LoadAppConversation.make({
        accountId: $.model.authAccountId,
        conversationId: forkedSessionId,
        gen: nextGen
      })
    )
  }
})
