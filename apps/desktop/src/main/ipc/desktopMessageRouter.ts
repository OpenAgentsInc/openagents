// Firm reason: 6 (Electron main web-to-desktop postMessage/IPC dispatcher for submit, RPC, auth, workspace, and local model commands).
import { BrowserWindow, shell } from "electron"
import { OPENAGENTS_NEON_MODELS } from "@openagentsinc/agent"
import { OA_IPC } from "../../shared/ipc.ts"
import type { BareAuthSession } from "../auth.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import type { IpcMessageSenderLike } from "../windows/scheme.ts"
import {
  ERGO_LOCAL_MODEL_OPTION_ID,
  LOCAL_MODEL_OPTION_ID,
  buildDesktopModelsList,
  isErgoModelSelection,
  isFireworksModelSelection,
  isLocalModelSelection,
  isSubqModelSelection,
  isTextOnlyModelSelection,
  sanitizeImageAttachments,
  shouldBypassCloudAuthForSubmit
} from "../providers/byokDesktopHelpers.ts"
import {
  applyDownloadedUpdateNow,
  checkForUpdatesNow,
  getDisplayAppVersion,
  getUpdateSnapshot
} from "../updater.ts"

export interface DesktopMessageContext {
  readonly ensureRuntime: () => DesktopRuntime
  readonly primaryWindow: () => BrowserWindow | null
  readonly pushEventToWeb: (event: Record<string, unknown>) => void
  readonly pushIdeEventToWeb: (event: Record<string, unknown>) => void
  readonly pushRpcReplyToWeb: (id: string, result: Record<string, unknown>) => void
  readonly pushSubmitAckToWeb: (id: string, accepted: boolean) => void
  readonly pushAuthLocalOnlyToWeb: () => void
  readonly pushAuthStateToWeb: (session: BareAuthSession | null) => void
  readonly pushCwdStateToWeb: () => void
  readonly verifyAuthStateAsync: () => Promise<void>
  readonly pickWorkingDirectory: () => Promise<void>
  readonly performLogout: () => Promise<void>
}

function formatAsyncRpcError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) return err.message.trim()
  if (typeof err === "string" && err.trim().length > 0) return err.trim()
  return fallback
}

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

  switch (method) {
    case "drag":
      return

    case "getAuth":
      if (rt.authVerified && rt.authManager.currentSession) {
        ctx.pushAuthStateToWeb(rt.authManager.currentSession)
        void rt.engine.hydrateJobsForConversation().catch(() => undefined)
      } else if (rt.localOnlyMode) {
        ctx.pushAuthLocalOnlyToWeb()
        void rt.engine.hydrateJobsForConversation().catch(() => undefined)
      } else {
        void ctx.verifyAuthStateAsync()
      }
      return

    case "enterLocalOnly": {
      rt.localOnlyMode = true
      const prevPrefs = rt.prefs
      const needsModel = !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)
      if (needsModel || !rt.prefs.localOnlyMode) {
        const defaultLocalModel =
          !rt.localModels.hasAnyInstalledVariant() && rt.ergoLocal.resolvePaths().installed
            ? ERGO_LOCAL_MODEL_OPTION_ID
            : LOCAL_MODEL_OPTION_ID
        rt.prefs = rt.store.savePrefs({
          localOnlyMode: true,
          ...(needsModel ? { selectedModel: defaultLocalModel } : {})
        })
        if (needsModel) {
          rt.engine.setModel(rt.prefs.selectedModel)
          rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
        }
        ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      }
      void rt.engine.start().catch((err: unknown) => {
        rt.logger.warn(
          "engine",
          `Local-only warm start failed: ${err instanceof Error ? err.message : String(err)}`
        )
      })
      if (process.env["OA_SMOKE_EXIT"] !== "1" && isLocalModelSelection(rt.prefs.selectedModel)) {
        void rt.localModels.probeAndPrewarmIfConfigured().catch(() => undefined)
      }
      ctx.pushAuthLocalOnlyToWeb()
      if (id) replyRpc(id, { ok: true, selectedModel: rt.prefs.selectedModel })
      return
    }

    case "exitLocalOnly": {
      rt.localOnlyMode = false
      if (rt.prefs.localOnlyMode) {
        rt.prefs = rt.store.savePrefs({ localOnlyMode: false })
        ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      }
      if (!rt.authVerified) {
        ctx.pushAuthStateToWeb(null)
      }
      if (id) replyRpc(id, { ok: true })
      return
    }

    case "authMagicStart": {
      const email = typeof body["email"] === "string" ? body["email"] : ""
      void rt.authManager
        .startMagicAuth(email)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Could not start email sign-in.")
          replyRpc(id, { ok: false, message, error: message })
        })
      return
    }

    case "authMagicVerify": {
      const email = typeof body["email"] === "string" ? body["email"] : ""
      const code = typeof body["code"] === "string" ? body["code"] : ""
      void rt.authManager
        .verifyMagicAuth(email, code)
        .then(({ ack, session }) => {
          if (session) {
            rt.authVerified = true
            rt.localOnlyMode = false
            if (rt.prefs.localOnlyMode) {
              rt.prefs = rt.store.savePrefs({ localOnlyMode: false })
              ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
            }
            rt.engine.setAccessToken(session.accessToken)
            ctx.pushAuthStateToWeb(session)
            void rt.engine.start().catch(() => undefined)
          }
          replyRpc(id, ack)
        })
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Could not verify sign-in code.")
          replyRpc(id, { ok: false, message, error: message })
        })
      return
    }

    case "authOAuth": {
      const provider = typeof body["provider"] === "string" ? body["provider"] : "GoogleOAuth"
      const emailHint = typeof body["emailHint"] === "string" ? body["emailHint"] : undefined
      void rt.authManager
        .startOAuth(provider, emailHint)
        .then(({ ack, session }) => {
          if (session) {
            rt.authVerified = true
            rt.localOnlyMode = false
            if (rt.prefs.localOnlyMode) {
              rt.prefs = rt.store.savePrefs({ localOnlyMode: false })
              ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
            }
            rt.engine.setAccessToken(session.accessToken)
            ctx.pushAuthStateToWeb(session)
            void rt.engine.start().catch(() => undefined)
          }
          ctx.primaryWindow()?.focus()
          replyRpc(id, ack)
        })
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "OAuth sign-in failed.")
          replyRpc(id, { ok: false, message, error: message })
        })
      return
    }

    case "authSyncToken": {
      const forceRefresh = body["forceRefresh"] === true
      if (!rt.authVerified) {
        replyRpc(id, { ok: false, message: "Not signed in." })
        return
      }
      void rt.authManager
        .getSyncToken(forceRefresh)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Could not mint Convex sync token.")
          replyRpc(id, { ok: false, message, error: message })
        })
      return
    }

    case "authLogout":
      void ctx
        .performLogout()
        .then(() => {
          if (id) replyRpc(id, { ok: true })
        })
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Sign-out failed.")
          if (id) replyRpc(id, { ok: false, message, error: message })
        })
      return

    case "creditsStatus":
      if (!rt.authVerified) {
        replyRpc(id, { ok: false, error: "Not signed in." })
        return
      }
      void rt.authManager
        .getCreditsStatus()
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Could not load credits status.")
          replyRpc(id, { ok: false, error: message, message })
        })
      return

    case "creditsClaim":
      if (!rt.authVerified) {
        replyRpc(id, { ok: false, error: "Not signed in." })
        return
      }
      void rt.authManager
        .claimStarterCredits()
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Could not claim starter credits.")
          replyRpc(id, { ok: false, error: message, message })
        })
      return

    case "connectGitHub":
      if (!rt.authVerified) {
        replyRpc(id, { ok: false, message: "Not signed in." })
        return
      }
      void rt.authManager
        .startGitHubConnect()
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Could not start GitHub connection.")
          replyRpc(id, { ok: false, message, error: message })
        })
      return

    case "cloudApi": {
      if (!rt.authVerified) {
        replyRpc(id, { ok: false, status: 401, error: "Not signed in." })
        return
      }
      const reqMethod = typeof body["httpMethod"] === "string" ? body["httpMethod"] : "GET"
      const reqPath = typeof body["path"] === "string" ? body["path"] : ""
      const rawPayload = body["payload"]
      const reqBody =
        typeof rawPayload === "object" && rawPayload !== null && !Array.isArray(rawPayload)
          ? (rawPayload as Record<string, unknown>)
          : undefined
      void rt.authManager
        .cloudApiRequest(reqMethod, reqPath, reqBody)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Cloud API request failed.")
          replyRpc(id, { ok: false, status: 500, error: message, message })
        })
      return
    }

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
      if (rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        void ctx.pickWorkingDirectory()
      }
      return

    case "setCwd":
      if (
        (rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) &&
        typeof body["path"] === "string"
      ) {
        void rt.cwdSwitcher.requestSwitch(body["path"])
      }
      return

    case "setConversation":
      if (rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        const conversationId = typeof body["conversationId"] === "string" ? body["conversationId"] : ""
        const knownChildIds = Array.isArray(body["knownChildIds"])
          ? body["knownChildIds"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          : undefined
        rt.engine.setConversation(conversationId)
        if (rt.authVerified && !rt.localOnlyMode && process.env["OA_SMOKE_EXIT"] !== "1") {
          void rt.engine.prewarmInferenceConnection().catch(() => undefined)
        }
        if (conversationId.trim().length > 0 || (knownChildIds && knownChildIds.length > 0)) {
          void rt.engine.hydrateSubagentsForConversation(conversationId, knownChildIds).catch(() => undefined)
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
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        replyRpc(id, { ok: false, subagents: [] })
        return
      }
      const conversationId = typeof body["conversationId"] === "string" ? body["conversationId"] : undefined
      const knownChildIds = Array.isArray(body["knownChildIds"])
        ? body["knownChildIds"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        : undefined
      void rt.engine
        .hydrateSubagentsForConversation(conversationId, knownChildIds)
        .then((subagents) => replyRpc(id, { ok: true, subagents }))
        .catch(() => replyRpc(id, { ok: false, subagents: [] }))
      return
    }

    case "getSubagentDetail": {
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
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
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        replyRpc(id, { ok: false, error: "Not signed in." })
        return
      }
      const subagentId = typeof body["subagentId"] === "string" ? body["subagentId"] : ""
      void rt.engine
        .stopSubagent(subagentId)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) =>
          replyRpc(id, { ok: false, error: err instanceof Error ? err.message : String(err) })
        )
      return
    }

    case "sendSubagentMessage": {
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        replyRpc(id, { ok: false, error: "Not signed in." })
        return
      }
      const subagentId = typeof body["subagentId"] === "string" ? body["subagentId"] : ""
      const text = typeof body["text"] === "string" ? body["text"] : ""
      void rt.engine
        .sendSubagentMessage(subagentId, text)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) =>
          replyRpc(id, { ok: false, error: err instanceof Error ? err.message : String(err) })
        )
      return
    }

    case "getJobs": {
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        replyRpc(id, { ok: false, jobs: [] })
        return
      }
      const conversationId = typeof body["conversationId"] === "string" ? body["conversationId"] : undefined
      void rt.engine
        .hydrateJobsForConversation(conversationId)
        .then((jobs) => replyRpc(id, { ok: true, jobs }))
        .catch(() => replyRpc(id, { ok: false, jobs: [] }))
      return
    }

    case "getJobDetail": {
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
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
      if (!rt.authVerified && !rt.localOnlyMode && !shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
        replyRpc(id, { ok: false, error: "Not signed in." })
        return
      }
      const jobId = typeof body["jobId"] === "string" ? body["jobId"] : ""
      void rt.engine
        .stopJob(jobId)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) =>
          replyRpc(id, { ok: false, error: err instanceof Error ? err.message : String(err) })
        )
      return
    }

    case "interrupt":
      if (rt.authVerified || rt.localOnlyMode || shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)) {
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
              outcome.reply.trim() ||
              `Claude Code delegate finished (${outcome.subagentId}).`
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

