import { Command } from "effect/ui"
import { Effect, Schema } from "effect"
import { fetchIdeWorkspaceFile } from "../../services/IdeWorkspace.ts"
import { fetchSchemaJsonEffect, type HttpJsonError } from "../../services/fetchSchemaJson.ts"
import { LoadAppConversation } from "../commands.ts"
import { getAppIdeBridge } from "../bridge.ts"
import { parseAppMcpConnectors } from "../chatInfoSchemas.ts"
import { AppMsg } from "../msg.ts"
import { isAppInteractiveAuth } from "../schemas.ts"
import { defineAppUpdateHandlers } from "./types.ts"

const ForkResponseEnvelope = Schema.Struct({
  conversation: Schema.optional(Schema.Unknown),
  copiedEvents: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.Unknown)
})

const recOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

const ForkSessionFromTurnCommand = Command.make(
  "openagents/ForkSessionFromTurn",
  {
    args: {
      sessionId: Schema.String,
      replySeq: Schema.Number,
      turnId: Schema.String
    },
    mode: "queue"
  },
  ({ sessionId, replySeq, turnId }) =>
    fetchSchemaJsonEffect(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, ForkResponseEnvelope, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...(turnId.trim().length > 0 ? { turnId: turnId.trim() } : {})
      }),
      errorFallback: "Forking session failed"
    }).pipe(
      Effect.map((env) => {
        const conv = recOf(env.conversation)
        const forkedId = String(conv["id"] ?? "")
        const forkedTitle = String(conv["title"] ?? `Fork @${replySeq}`)
        const copiedTurns = typeof env.copiedEvents === "number" ? env.copiedEvents : 0
        return AppMsg.SettledForkFromTurn({
          ok: forkedId.length > 0,
          forkedSessionId: forkedId,
          forkedTitle,
          copiedTurns,
          error: forkedId.length > 0 ? null : "Fork response missing conversation id."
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

const ConnectAppMcpConnectorCmd = Command.make(
  "openagents/AppMcpConnectConnector",
  {
    args: {
      serverId: Schema.NullOr(Schema.String),
      catalogId: Schema.NullOr(Schema.String)
    },
    mode: "queue"
  },
  ({ serverId, catalogId }) =>
    Effect.promise(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.McpActionSettled({ ok: false, error: "Unavailable" })
      }
      try {
        let resolvedServerId = serverId?.trim() ?? ""
        if (!resolvedServerId && catalogId?.trim()) {
          const addRes = await bridge.invokeIde<Record<string, unknown>>("mcpAddFromCatalog", {
            catalogId: catalogId.trim()
          })
          if (addRes?.["ok"] === false) {
            return AppMsg.McpActionSettled({
              ok: false,
              error: typeof addRes["error"] === "string" ? addRes["error"] : "Failed"
            })
          }
          const srv = recOf(addRes?.["server"])
          resolvedServerId = typeof srv["id"] === "string" ? srv["id"].trim() : ""
        }
        if (!resolvedServerId) {
          return AppMsg.McpActionSettled({ ok: false, error: "Missing" })
        }
        const oauthRes = await bridge.invokeIde<Record<string, unknown>>("mcpStartOAuth", {
          serverId: resolvedServerId,
          openBrowser: true
        })
        const connectors =
          oauthRes?.["mcpState"] !== undefined
            ? [...parseAppMcpConnectors(oauthRes["mcpState"])]
            : undefined
        if (oauthRes?.["ok"] === false) {
          return AppMsg.McpActionSettled({
            ok: false,
            ...(connectors !== undefined ? { connectors } : {}),
            error: typeof oauthRes["error"] === "string" ? oauthRes["error"] : "Failed"
          })
        }
        return AppMsg.McpActionSettled({
          ok: true,
          ...(connectors !== undefined ? { connectors } : {}),
          error: null
        })
      } catch (err) {
        return AppMsg.McpActionSettled({
          ok: false,
          error: err instanceof Error ? err.message : "Failed"
        })
      }
    })
)

const RemoveAppMcpConnectorCmd = Command.make(
  "openagents/AppMcpRemoveConnector",
  {
    args: { serverId: Schema.String },
    mode: "queue"
  },
  ({ serverId }) =>
    Effect.promise(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.McpActionSettled({ ok: false, error: "Unavailable" })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("mcpRemoveServer", {
          serverId: serverId.trim()
        })
        const connectors =
          res?.["mcpState"] !== undefined
            ? [...parseAppMcpConnectors(res["mcpState"])]
            : undefined
        return AppMsg.McpActionSettled({
          ok: res?.["ok"] !== false,
          ...(connectors !== undefined ? { connectors } : {}),
          error:
            res?.["ok"] === false && typeof res["error"] === "string"
              ? res["error"]
              : null
        })
      } catch (err) {
        return AppMsg.McpActionSettled({
          ok: false,
          error: err instanceof Error ? err.message : "Failed"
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
    $.evolve({ mcpConnectors: [...connectors], mcpActionBusy: false, mcpActionError: null }),

  McpConnectRequested: ($, { serverId, catalogId }) =>
    $.evolve({ mcpActionBusy: true, mcpActionError: null }).run(
      ConnectAppMcpConnectorCmd.make({ serverId, catalogId })
    ),

  McpRemoveRequested: ($, { serverId }) =>
    $.evolve({ mcpActionBusy: true, mcpActionError: null }).run(
      RemoveAppMcpConnectorCmd.make({ serverId })
    ),

  McpActionSettled: ($, { connectors, error }) =>
    $.evolve({
      mcpActionBusy: false,
      mcpActionError: error,
      ...(connectors !== undefined ? { mcpConnectors: [...connectors] } : {})
    }),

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

  RequestedForkFromTurn: ($, { sessionId, replySeq, turnId }) => {
    const cleanId = sessionId.trim()
    if (!cleanId) return $.model
    return $.evolve({ loadingConversationId: cleanId }).run(
      ForkSessionFromTurnCommand.make({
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
