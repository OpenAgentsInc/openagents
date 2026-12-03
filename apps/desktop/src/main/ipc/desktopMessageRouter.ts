// Firm reason: 6 (Electron main web-to-desktop postMessage/IPC dispatcher for submit, RPC, auth, workspace, and local model commands #14325).
import { OA_IPC } from "../../shared/ipc.ts"
import {
  isTextOnlyModelSelection,
  sanitizeImageAttachments,
  shouldBypassCloudAuthForSubmit
} from "../providers/byokDesktopHelpers.ts"
import {
  applyDownloadedUpdateNow,
  checkForUpdatesNow,
  getUpdateSnapshot
} from "../updater.ts"
import type { IpcMessageSenderLike } from "../windows/scheme.ts"
import { handleDesktopAuthMessage } from "./auth.ts"
import type { DesktopMessageContext } from "./ipcTypes.ts"

export type { DesktopMessageContext } from "./ipcTypes.ts"

export function handleDesktopMessageWithContext(
  ctx: DesktopMessageContext,
  raw: unknown,
  sender?: IpcMessageSenderLike | null
): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return
  const rt = ctx.ensureRuntime()
  const body = raw as Record<string, unknown>
  const method = typeof body["method"] === "string" ? body["method"] : ""
  const id = typeof body["id"] === "string" ? body["id"] : ""

  const replyRpc = (replyId: string, result: Record<string, unknown>): void => {
    if (!replyId) return
    if (sender && typeof sender.send === "function") {
      if (typeof sender.isDestroyed === "function" && sender.isDestroyed()) return
      sender.send(OA_IPC.RPC, { id: replyId, result })
      return
    }
    ctx.pushRpcReplyToWeb(replyId, result)
  }

  const replyAck = (ackId: string, accepted: boolean): void => {
    if (!ackId) return
    if (sender && typeof sender.send === "function") {
      if (typeof sender.isDestroyed === "function" && sender.isDestroyed()) return
      sender.send(OA_IPC.ACK, { id: ackId, accepted })
      return
    }
    ctx.pushSubmitAckToWeb(ackId, accepted)
  }

  if (method === "drag") {
    return
  }

  if (handleDesktopAuthMessage(ctx, method, id, body, replyRpc)) {
    return
  }

  const isAuthorizedOrLocal =
    rt.authVerified ||
    rt.localOnlyMode ||
    shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)

  switch (method) {
    case "getUpdateState":
      ctx.pushEventToWeb(getUpdateSnapshot() as unknown as Record<string, unknown>)
      return

    case "checkForUpdate":
      checkForUpdatesNow()
      return

    case "applyUpdate":
      if (!rt.engine.isTurnActive()) {
        applyDownloadedUpdateNow()
      }
      return

    case "getCwd":
      ctx.pushCwdStateToWeb()
      return

    case "pickCwd":
      if (isAuthorizedOrLocal) {
        void ctx.pickWorkingDirectory()
      }
      return

    case "setCwd":
      if (isAuthorizedOrLocal && typeof body["path"] === "string") {
        void rt.cwdSwitcher.requestSwitch(body["path"])
      }
      return

    case "setConversation":
      if (isAuthorizedOrLocal) {
        const conversationId =
          typeof body["conversationId"] === "string" ? body["conversationId"] : ""
        const knownChildIds = Array.isArray(body["knownChildIds"])
          ? body["knownChildIds"].filter(
              (v): v is string => typeof v === "string" && v.trim().length > 0
            )
          : undefined
        rt.engine.setConversation(conversationId)
        if (rt.authVerified && !rt.localOnlyMode && process.env["OA_SMOKE_EXIT"] !== "1") {
          void rt.engine.prewarmInferenceConnection().catch(() => undefined)
        }
        if (conversationId.trim().length > 0 || (knownChildIds && knownChildIds.length > 0)) {
          void rt.engine
            .hydrateSubagentsForConversation(conversationId, knownChildIds)
            .catch(() => undefined)
        }
        void rt.engine.hydrateJobsForConversation(conversationId || undefined).catch(() => undefined)
      }
      return

    case "prewarmInference":
      if (rt.authVerified && !rt.localOnlyMode && process.env["OA_SMOKE_EXIT"] !== "1") {
        void rt.engine.prewarmInferenceConnection().catch(() => undefined)
      }
      return

    case "setModel": {
      const nextModel = typeof body["model"] === "string" ? body["model"].trim() : ""
      if (nextModel.length > 0) {
        const prevPrefs = rt.prefs
        rt.prefs = rt.store.savePrefs({ selectedModel: nextModel })
        rt.engine.setModel(rt.prefs.selectedModel)
        rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
        ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      }
      if (id) replyRpc(id, { ok: true, selectedModel: rt.prefs.selectedModel })
      return
    }

    case "getSubagents": {
      if (!isAuthorizedOrLocal) {
        replyRpc(id, { ok: false, subagents: [] })
        return
      }
      const conversationId =
        typeof body["conversationId"] === "string" ? body["conversationId"] : undefined
      const knownChildIds = Array.isArray(body["knownChildIds"])
        ? body["knownChildIds"].filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0
          )
        : undefined
      void rt.engine
        .hydrateSubagentsForConversation(conversationId, knownChildIds)
        .then((subagents) => replyRpc(id, { ok: true, subagents }))
        .catch(() => replyRpc(id, { ok: false, subagents: [] }))
      return
    }

    case "getSubagentDetail": {
      if (!isAuthorizedOrLocal) {
        replyRpc(id, { ok: false, subagent: null })
        return
      }
      const subagentId = typeof body["subagentId"] === "string" ? body["subagentId"] : ""
      void rt.engine
        .getSubagentDetail(subagentId)
        .then((subagent) => replyRpc(id, { ok: subagent !== null, subagent }))
        .catch(() => replyRpc(id, { ok: false, subagent: null }))
      return
    }

    case "stopSubagent": {
      if (!isAuthorizedOrLocal) {
        replyRpc(id, { ok: false, error: "Not signed in." })
        return
      }
      const subagentId = typeof body["subagentId"] === "string" ? body["subagentId"] : ""
      void rt.engine
        .stopSubagent(subagentId)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) =>
          replyRpc(id, {
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          })
        )
      return
    }

    case "sendSubagentMessage": {
      if (!isAuthorizedOrLocal) {
        replyRpc(id, { ok: false, error: "Not signed in." })
        return
      }
      const subagentId = typeof body["subagentId"] === "string" ? body["subagentId"] : ""
      const text = typeof body["text"] === "string" ? body["text"] : ""
      void rt.engine
        .sendSubagentMessage(subagentId, text)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) =>
          replyRpc(id, {
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          })
        )
      return
    }

    case "getJobs": {
      if (!isAuthorizedOrLocal) {
        replyRpc(id, { ok: false, jobs: [] })
        return
      }
      const conversationId =
        typeof body["conversationId"] === "string" ? body["conversationId"] : undefined
      void rt.engine
        .hydrateJobsForConversation(conversationId)
        .then((jobs) => replyRpc(id, { ok: true, jobs }))
        .catch(() => replyRpc(id, { ok: false, jobs: [] }))
      return
    }

    case "getJobDetail": {
      if (!isAuthorizedOrLocal) {
        replyRpc(id, { ok: false, job: null })
        return
      }
      const jobId = typeof body["jobId"] === "string" ? body["jobId"] : ""
      void rt.engine
        .getJobDetail(jobId)
        .then((job) => replyRpc(id, { ok: job !== null, job }))
        .catch(() => replyRpc(id, { ok: false, job: null }))
      return
    }

    case "stopJob": {
      if (!isAuthorizedOrLocal) {
        replyRpc(id, { ok: false, error: "Not signed in." })
        return
      }
      const jobId = typeof body["jobId"] === "string" ? body["jobId"] : ""
      void rt.engine
        .stopJob(jobId)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) =>
          replyRpc(id, {
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          })
        )
      return
    }

    case "interrupt":
      if (isAuthorizedOrLocal) {
        const conversationId =
          typeof body["conversationId"] === "string" ? body["conversationId"].trim() : ""
        void rt.engine.interrupt(conversationId || undefined)
      }
      return

    case "submit": {
      const bypassCloudAuth = shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)
      if (!bypassCloudAuth && (!rt.authVerified || !rt.authManager.isAuthenticated)) {
        if (rt.localOnlyMode) {
          ctx.pushEventToWeb({
            kind: "error",
            message:
              "Sign in to run OpenAgents Cloud models, or switch to Inkling 2 Mini (Local · $0), Fireworks AI, or SubQ Savant."
          })
        } else {
          ctx.pushAuthStateToWeb(null)
        }
        replyAck(id, false)
        return
      }
      const conversationId =
        typeof body["conversationId"] === "string" ? body["conversationId"].trim() : ""
      const rawText = typeof body["text"] === "string" ? body["text"] : ""
      const attachments = isTextOnlyModelSelection(rt.prefs.selectedModel)
        ? []
        : sanitizeImageAttachments(body["attachments"])
      const trimmed = rawText.trim()
      const candidateText =
        trimmed.length === 0 && attachments.length > 0
          ? attachments.length === 1
            ? "Analyze the attached image."
            : "Analyze the attached images."
          : trimmed
      if (candidateText.length === 0) {
        replyAck(id, false)
        return
      }
      rt.replyPreviewByConv.delete(conversationId || "__default__")
      replyAck(id, true)
      void rt.engine.sendPrompt(candidateText, {
        ...(conversationId.length > 0 ? { conversationId } : {}),
        attachments,
        model: rt.prefs.selectedModel
      })
      return
    }

    case "delegateDirect": {
      const conversationId =
        typeof body["conversationId"] === "string" ? body["conversationId"].trim() : ""
      const convField = conversationId.length > 0 ? { conversationId } : {}
      const task = typeof body["task"] === "string" ? body["task"].trim() : ""
      const description =
        typeof body["description"] === "string" && body["description"].trim().length > 0
          ? body["description"].trim()
          : task.slice(0, 64) || "Claude Code delegate"
      if (task.length === 0) {
        replyAck(id, false)
        return
      }
      if (!rt.prefs.claudeDelegateEnabled) {
        replyAck(id, true)
        ctx.pushEventToWeb({
          kind: "ended",
          ending: "error",
          text: "Claude Code delegate is disabled. Enable it in Settings → External Delegates.",
          ...convField
        })
        return
      }
      const worktreeRaw = body["worktree"]
      const worktree =
        typeof worktreeRaw === "boolean" || typeof worktreeRaw === "string"
          ? worktreeRaw
          : undefined
      const model =
        typeof body["model"] === "string" && body["model"].trim().length > 0
          ? body["model"].trim()
          : undefined
      const permissionMode =
        body["permissionMode"] === "default" ||
        body["permissionMode"] === "acceptEdits" ||
        body["permissionMode"] === "plan"
          ? body["permissionMode"]
          : undefined
      rt.replyPreviewByConv.delete(conversationId || "__default__")
      replyAck(id, true)
      void rt.claudeDelegate
        .runTask({
          ...(conversationId.length > 0 ? { conversationId } : {}),
          description,
          prompt: task,
          ...(worktree !== undefined ? { worktree } : {}),
          ...(model ? { model } : {}),
          ...(permissionMode ? { permissionMode } : {}),
          direct: true
        })
        .then((outcome) => {
          if (outcome.ok) {
            const summaryText =
              outcome.reply.trim() || `Claude Code delegate finished (${outcome.subagentId}).`
            ctx.pushEventToWeb({
              kind: "reply",
              text: summaryText,
              ...convField
            })
            ctx.pushEventToWeb({
              kind: "ended",
              ending: "finished",
              text: "",
              ...convField
            })
          } else {
            ctx.pushEventToWeb({
              kind: "ended",
              ending: outcome.status === "stopped" ? "interrupted" : "error",
              text: outcome.errorText || "Claude Code delegate run failed.",
              ...convField
            })
          }
        })
        .catch((err: unknown) => {
          ctx.pushEventToWeb({
            kind: "ended",
            ending: "error",
            text: err instanceof Error ? err.message : String(err),
            ...convField
          })
        })
      return
    }

    default:
      return
  }
}
