// Firm reason: 6 (Electron main web-to-desktop postMessage/IPC dispatcher for submit, RPC, auth, workspace, and local model commands #14325).
import { inspectPdfBuffer } from "@openagentsinc/agent"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  createDefaultDesktop3dSceneFromSnapshot,
  planUiJarvisUtterance,
  resolveUiJarvisConfig,
  type UiSceneSnapshot
} from "@openagentsinc/shared/ui-jarvis.ts"
import {
  buildTaskWithComposerContext
} from "@openagentsinc/shared/composer.ts"
import type { FileAttachmentRef } from "@openagentsinc/shared/wire.ts"
import { OA_IPC } from "../../shared/ipc.ts"
import {
  QWEN4_LOCAL_MODEL_OPTION_ID,
  isQwen4LocalModelSelection,
  isTextOnlyModelSelection,
  sanitizeImageAttachments,
  shouldBypassCloudAuthForSubmit
} from "../providers/byokDesktopHelpers.ts"
import {
  applyDownloadedUpdateNow,
  checkForUpdatesNow,
  getUpdateSnapshot
} from "../updater.ts"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"
import type { IpcMessageSenderLike } from "../windows/scheme.ts"
import { handleDesktopAuthMessage } from "./auth.ts"
import { getDefaultDesktopCoalesceSlotStore } from "./coalesceBinaryIpc.ts"
import { handleSkillsIdeInvoke, isSkillsIdeMethod } from "./skillsIpc.ts"
import { handleEnrolledDesktopConsultRead } from "../mcp/proConsultReadHandler.ts"
import { ProInteractionResumeBridge } from "../mcp/proInteractionResumeBridge.ts"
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
        if (
          !isSmokeExitEnabled() &&
          ((rt.authVerified && !rt.localOnlyMode) ||
            isQwen4LocalModelSelection(rt.prefs.selectedModel))
        ) {
          void rt.engine.prewarmInferenceConnection().catch((err) => {
            recordNonFatalError("desktop/ipc-router", err, "prewarm-on-conv-switch")
          })
        }
        if (conversationId.trim().length > 0 || (knownChildIds && knownChildIds.length > 0)) {
          void rt.engine
            .hydrateSubagentsForConversation(conversationId, knownChildIds)
            .catch((err) => {
              recordNonFatalError("desktop/ipc-router", err, "hydrate-subagents")
            })
        }
        void rt.engine.hydrateJobsForConversation(conversationId || undefined).catch((err) => {
          recordNonFatalError("desktop/ipc-router", err, "hydrate-jobs")
        })
      }
      return

    case "prewarmInference":
      if (
        !isSmokeExitEnabled() &&
        ((rt.authVerified && !rt.localOnlyMode) ||
          isQwen4LocalModelSelection(rt.prefs.selectedModel))
      ) {
        void rt.engine.prewarmInferenceConnection().catch((err) => {
          recordNonFatalError("desktop/ipc-router", err, "prewarm-on-composer-focus")
        })
      }
      return

    case "setModel": {
      const requested = typeof body["model"] === "string" ? body["model"].trim() : ""
      const nextModel = requested.length > 0 ? requested : QWEN4_LOCAL_MODEL_OPTION_ID
      const prevPrefs = rt.prefs
      rt.prefs = rt.store.savePrefs({ selectedModel: nextModel })
      rt.engine.setModel(rt.prefs.selectedModel)
      rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
      rt.qwen4TelemetryHub?.notifySelectedModelChanged(rt.prefs.selectedModel)
      ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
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
        replyRpc(id, { ok: false, error: "Not logged in." })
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
        replyRpc(id, { ok: false, error: "Not logged in." })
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
        replyRpc(id, { ok: false, error: "Not logged in." })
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

    case "steer": {
      const bypassCloudAuth = shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)
      if (!bypassCloudAuth && (!rt.authVerified || !rt.authManager.isAuthenticated)) {
        if (rt.localOnlyMode) {
          ctx.pushEventToWeb({
            kind: "error",
            message:
              "Log in for cloud models, or pick a local model."
          })
        } else {
          ctx.pushAuthStateToWeb(null)
        }
        replyAck(id, false)
        return
      }
      const conversationId =
        typeof body["conversationId"] === "string" ? body["conversationId"].trim() : ""
      const candidateText = typeof body["text"] === "string" ? body["text"].trim() : ""
      if (candidateText.length === 0) {
        replyAck(id, false)
        return
      }
      rt.replyPreviewByConv.delete(conversationId || "__default__")
      replyAck(id, true)
      const boundSteerContainer = rt.engine.getConversationContainer?.(conversationId) ?? null
      void rt.engine.steer(candidateText, {
        ...(conversationId.length > 0 ? { conversationId } : {}),
        ...(boundSteerContainer ? { cwd: boundSteerContainer.hostMirrorDir } : {}),
        model: rt.prefs.selectedModel
      })
      return
    }

    case "submit": {
      const requestedSubmitModel =
        typeof body["model"] === "string" ? body["model"].trim() : ""
      if (requestedSubmitModel.length > 0 && requestedSubmitModel !== rt.prefs.selectedModel) {
        const prevPrefs = rt.prefs
        rt.prefs = rt.store.savePrefs({ selectedModel: requestedSubmitModel })
        rt.engine.setModel(rt.prefs.selectedModel)
        rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
        rt.qwen4TelemetryHub?.notifySelectedModelChanged(rt.prefs.selectedModel)
      }
      const bypassCloudAuth = shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)
      if (!bypassCloudAuth && (!rt.authVerified || !rt.authManager.isAuthenticated)) {
        if (rt.localOnlyMode) {
          ctx.pushEventToWeb({
            kind: "error",
            message:
              "Log in for cloud models, or pick a local model."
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
      const isTextOnly = isTextOnlyModelSelection(rt.prefs.selectedModel, {
        qwen4VisionReady: rt.qwen4Local?.isVisionReady() ?? false
      })
      const attachments = isTextOnly ? [] : sanitizeImageAttachments(body["attachments"])
      const rawFileAttachments = Array.isArray(body["fileAttachments"])
        ? (body["fileAttachments"] as ReadonlyArray<unknown>)
            .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
            .filter((item) => typeof item["name"] === "string" && item["status"] !== "error")
        : []
      const trimmed = rawText.trim()
      const candidateText =
        trimmed.length === 0 && attachments.length > 0
          ? attachments.length === 1
            ? "Analyze the attached image."
            : "Analyze the attached images."
          : trimmed.length === 0 && rawFileAttachments.length > 0
            ? "Analyze the attached files."
            : trimmed
      if (candidateText.length === 0) {
        replyAck(id, false)
        return
      }
      rt.replyPreviewByConv.delete(conversationId || "__default__")
      replyAck(id, true)
      const boundSubmitContainer = rt.engine.getConversationContainer?.(conversationId) ?? null
      const submitTitle = candidateText.replace(/\s+/g, " ").trim().slice(0, 64) || "Desktop Session"
      const daemonConn = rt.psionicServerAttachment?.getConnection()

      // When submitting to a shared `ses_*` daemon thread on an attached `service.json` host,
      // route directly through `SessionHost` and stream log deltas back to the Desktop renderer!
      if (
        daemonConn?.mode === "attached" &&
        conversationId.startsWith("ses_") &&
        rawFileAttachments.length === 0 &&
        rt.psionicServerAttachment
      ) {
        const attachment = rt.psionicServerAttachment
        void (async () => {
          const ensured = await attachment
            .ensureSession({
              sessionID: conversationId,
              cwd: boundSubmitContainer ? boundSubmitContainer.hostMirrorDir : rt.activeCwd,
              title: submitTitle,
              model: rt.prefs.selectedModel
            })
            .catch(() => null)
          const baselineSeq = Math.max(
            attachment.getLastSeenSeq(conversationId),
            ensured?.latestSeq ?? 0
          )
          let turnSettled = false
          let unfollow: (() => Promise<void>) | undefined
          const rearmPassiveFollower = (): void => {
            const passiveStartSeq = Math.max(attachment.getLastSeenSeq(conversationId), baselineSeq)
            attachment.followSession(conversationId, {
              afterSeq: passiveStartSeq,
              follow: true,
              onEntry: (passiveEntry) => {
                if (passiveEntry.seq <= passiveStartSeq) return
                ctx.pushIdeEventToWeb({ kind: "psionic_daemon_session_log", entry: passiveEntry })
              }
            })
          }
          const finalizeTurnStream = (): void => {
            if (turnSettled) return
            turnSettled = true
            if (unfollow) {
              void unfollow()
            }
            rearmPassiveFollower()
          }
          unfollow = attachment.followSession(conversationId, {
            afterSeq: baselineSeq,
            follow: true,
            onEntry: (entry) => {
              if (entry.seq <= baselineSeq) return
              ctx.pushIdeEventToWeb({ kind: "psionic_daemon_session_log", entry })
              if (entry.type === "turn_event" && entry.event) {
                const evRec = entry.event as Record<string, unknown>
                const deltaText =
                  typeof evRec["text"] === "string" && evRec["_tag"] === "Delta"
                    ? evRec["text"]
                    : typeof evRec["delta"] === "string"
                      ? evRec["delta"]
                      : ""
                if (deltaText.length > 0) {
                  ctx.pushEventToWeb({
                    kind: "reply",
                    conversationId,
                    text: deltaText
                  })
                }
              } else if (
                entry.type === "turn_complete" ||
                entry.type === "turn_aborted" ||
                entry.type === "turn_error"
              ) {
                if (entry.type === "turn_error" && entry.error) {
                  ctx.pushEventToWeb({
                    kind: "error",
                    conversationId,
                    message: entry.error
                  })
                }
                ctx.pushEventToWeb({ kind: "idle", conversationId })
                finalizeTurnStream()
              }
            }
          })
          try {
            await attachment.steerSession(conversationId, candidateText, {
              delivery: "turn",
              wait: false
            })
          } catch (err) {
            ctx.pushEventToWeb({
              kind: "error",
              conversationId,
              message: err instanceof Error ? err.message : String(err)
            })
            ctx.pushEventToWeb({ kind: "idle", conversationId })
            finalizeTurnStream()
          }
        })()
        return
      }

      if (rt.psionicServerAttachment && conversationId.length > 0) {
        void rt.psionicServerAttachment
          .ensureSession({
            sessionID: conversationId,
            cwd: boundSubmitContainer ? boundSubmitContainer.hostMirrorDir : rt.activeCwd,
            title: submitTitle,
            model: rt.prefs.selectedModel
          })
          .catch(() => null)
      }

      if (rawFileAttachments.length === 0) {
        void rt.engine.sendPrompt(candidateText, {
          ...(conversationId.length > 0 ? { conversationId } : {}),
          ...(boundSubmitContainer ? { cwd: boundSubmitContainer.hostMirrorDir } : {}),
          attachments,
          model: rt.prefs.selectedModel
        })
        return
      }
      void (async () => {
        const enrichedFiles: Array<FileAttachmentRef> = []
        const inlinePdfs: Array<{ readonly name: string; readonly mimeType: string; readonly data: string }> = []
        const MAX_INLINE_PDF_BYTES = 6 * 1024 * 1024
        for (const rec of rawFileAttachments) {
          const name = String(rec["name"] ?? "attachment").trim() || "attachment"
          const mimeType = String(rec["mimeType"] ?? "application/octet-stream").trim()
          const sizeBytes =
            typeof rec["sizeBytes"] === "number" && Number.isFinite(rec["sizeBytes"])
              ? rec["sizeBytes"]
              : 0
          const category = typeof rec["category"] === "string" ? rec["category"] : "document"
          const existingText =
            typeof rec["extractedText"] === "string" ? rec["extractedText"] : undefined
          const rawB64 =
            typeof rec["dataBase64"] === "string"
              ? rec["dataBase64"].replace(/^data:[^;]+;base64,/i, "").trim()
              : ""
          const isPdf =
            category === "pdf" ||
            mimeType.toLowerCase() === "application/pdf" ||
            name.toLowerCase().endsWith(".pdf")

          if (isPdf && rawB64.length > 0) {
            const pdfBytes = Buffer.from(rawB64, "base64")
            if (!isTextOnly && inlinePdfs.length < 2 && pdfBytes.byteLength <= MAX_INLINE_PDF_BYTES) {
              inlinePdfs.push({ name, mimeType: "application/pdf", data: rawB64 })
            }
            if (!existingText) {
              try {
                const inspected = await inspectPdfBuffer(new Uint8Array(pdfBytes), {
                  maxPages: 50,
                  maxChars: 60_000
                })
                enrichedFiles.push({
                  id: String(rec["id"] ?? name),
                  name,
                  mimeType: "application/pdf",
                  sizeBytes: sizeBytes || pdfBytes.byteLength,
                  category: "pdf",
                  extractedText: inspected.text,
                  extractedChars: inspected.text.length,
                  truncated: inspected.truncated,
                  pageCount: inspected.pageCount,
                  likelyVisualOrScanned: inspected.likelyVisualOrScanned,
                  status: "ready"
                })
                continue
              } catch (err) { recordNonFatalError("desktop/ipc-router", err, "inspect-pdf-attachment") }
            }
          }
          if (existingText) {
            enrichedFiles.push({
              id: String(rec["id"] ?? name),
              name,
              mimeType,
              sizeBytes,
              category: isPdf ? "pdf" : "text",
              extractedText: existingText,
              extractedChars: existingText.length,
              status: "ready"
            })
          }
        }

        const effectivePrompt =
          enrichedFiles.length > 0
            ? buildTaskWithComposerContext({
                prompt: candidateText,
                fileAttachments: enrichedFiles
              })
            : candidateText

        await rt.engine.sendPrompt(effectivePrompt, {
          ...(conversationId.length > 0 ? { conversationId } : {}),
          attachments: [...attachments, ...inlinePdfs],
          model: rt.prefs.selectedModel
        })
      })()
      return
    }

    default: {
      if (isSkillsIdeMethod(method)) {
        const invokeParams =
          typeof body["params"] === "object" &&
          body["params"] !== null &&
          !Array.isArray(body["params"])
            ? (body["params"] as Record<string, unknown>)
            : body
        void handleSkillsIdeInvoke(
          {
            ensureRuntime: ctx.ensureRuntime,
            pushIdeEventToWeb: ctx.pushIdeEventToWeb,
            refreshGitStatusAndPush: () => rt.windowBus.refreshGitStatusAndPush(),
            applyWorkingDirectory: () => false,
            pickWorkingDirectory: ctx.pickWorkingDirectory,
            handleExportDiagnostics: async () => ({}),
            attachWindowListeners: () => {}
          },
          method,
          invokeParams
        )
          .then((res) => {
            if (id) replyRpc(id, res)
          })
          .catch((err: unknown) => {
            if (id) {
              replyRpc(id, {
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              })
            }
          })
        return
      }
      if (
        method === "proHydrateSession" ||
        method === "proSyncResumeQueue" ||
        method === "proConfirmInteractionResume"
      ) {
        const invokeParams =
          typeof body["params"] === "object" &&
          body["params"] !== null &&
          !Array.isArray(body["params"])
            ? (body["params"] as Record<string, unknown>)
            : body
        const bridge = new ProInteractionResumeBridge({
          getAuthSession: () => rt.authManager.currentSession,
          getActiveCwd: () => rt.activeCwd,
          getActiveConversationId: () => rt.engine.getActiveConversationId(),
          injectPromptIntoSession: async ({ conversationId, cwd, prompt }) => {
            await rt.engine.sendPrompt(prompt, {
              ...(conversationId ? { conversationId } : {}),
              cwd,
              model: rt.prefs.selectedModel
            })
            return true
          },
          emitIdeEvent: (ev) => ctx.pushIdeEventToWeb(ev)
        })
        const op =
          method === "proHydrateSession"
            ? bridge.hydrateSessionContext({
                ...(typeof invokeParams["cwd"] === "string" ? { cwd: invokeParams["cwd"] } : {}),
                ...(typeof invokeParams["projectId"] === "string"
                  ? { projectId: invokeParams["projectId"] }
                  : {}),
                ...(typeof invokeParams["localSessionId"] === "string"
                  ? { localSessionId: invokeParams["localSessionId"] }
                  : {})
              })
            : method === "proSyncResumeQueue"
              ? bridge.syncResumeQueueOnce({
                  ...(typeof invokeParams["cwd"] === "string" ? { cwd: invokeParams["cwd"] } : {}),
                  ...(typeof invokeParams["localSessionId"] === "string"
                    ? { localSessionId: invokeParams["localSessionId"] }
                    : {})
                })
              : bridge.confirmAndFeedSession({
                  interactionId: String(invokeParams["interactionId"] ?? ""),
                  ...(typeof invokeParams["conversationId"] === "string"
                    ? { conversationId: invokeParams["conversationId"] }
                    : {}),
                  ...(typeof invokeParams["cwd"] === "string" ? { cwd: invokeParams["cwd"] } : {}),
                  ...(typeof invokeParams["choiceId"] === "string"
                    ? { choiceId: invokeParams["choiceId"] }
                    : {}),
                  ...(typeof invokeParams["freeformText"] === "string"
                    ? { freeformText: invokeParams["freeformText"] }
                    : {})
                })
        void op
          .then((res) => {
            if (id) replyRpc(id, res as unknown as Record<string, unknown>)
          })
          .catch((err: unknown) => {
            if (id) {
              replyRpc(id, {
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              })
            }
          })
        return
      }
      if (method === "proConsultReadLocal") {
        const invokeParams =
          typeof body["params"] === "object" &&
          body["params"] !== null &&
          !Array.isArray(body["params"])
            ? (body["params"] as Record<string, unknown>)
            : body
        const rawAction = String(invokeParams["action"] ?? "search")
        const action =
          rawAction === "list" || rawAction === "read" ? rawAction : ("search" as const)
        const redactedFields = Array.isArray(invokeParams["redactedFields"])
          ? invokeParams["redactedFields"].filter((x): x is string => typeof x === "string")
          : []
        const out = handleEnrolledDesktopConsultRead(
          {
            action,
            ...(typeof invokeParams["query"] === "string"
              ? { query: invokeParams["query"] }
              : {}),
            ...(typeof invokeParams["chatId"] === "string"
              ? { chatId: invokeParams["chatId"] }
              : {}),
            ...(typeof invokeParams["limit"] === "number"
              ? { limit: invokeParams["limit"] }
              : {})
          },
          {
            allowConsultRead: Boolean(
              invokeParams["allowConsultRead"] ??
                (process.env["OA_ALLOW_CONSULT_READ"] === "1" ||
                  process.env["OA_ALLOW_CHAT_HISTORY"] === "1")
            ),
            redactedFields,
            ...(typeof invokeParams["maxRows"] === "number"
              ? { maxRows: invokeParams["maxRows"] }
              : {})
          }
        )
        if (id) replyRpc(id, out as unknown as Record<string, unknown>)
        return
      }
      if (method === "coalesce.shm.status") {
        const slotId = typeof body["slotId"] === "string" ? body["slotId"] : ""
        const snap = getDefaultDesktopCoalesceSlotStore().readSlot(slotId, 0n)
        if (id) {
          replyRpc(id, {
            ok: snap.ok,
            status: snap.status,
            slotId,
            ...(snap.generation !== undefined ? { generation: snap.generation } : {}),
            ...(snap.dtype !== undefined ? { dtype: snap.dtype } : {})
          })
        }
        return
      }
      if (method === "jarvis.planUiCmd") {
        const invokeParams =
          typeof body["params"] === "object" &&
          body["params"] !== null &&
          !Array.isArray(body["params"])
            ? (body["params"] as Record<string, unknown>)
            : body
        const utterance =
          typeof invokeParams["utterance"] === "string" ? invokeParams["utterance"].trim() : ""
        const cfg = resolveUiJarvisConfig({
          ...(typeof invokeParams["enabled"] === "boolean"
            ? { enabled: invokeParams["enabled"] }
            : {})
        })
        if (!cfg.enabled) {
          if (id) replyRpc(id, { ok: false, disabled: true, error: "OA_UI_JARVIS_ENABLED is off" })
          return
        }
        const scene = createDefaultDesktop3dSceneFromSnapshot(
          invokeParams["scene"] as Partial<UiSceneSnapshot> | undefined
        )
        void planUiJarvisUtterance({ utterance, scene, config: cfg })
          .then((planned) => {
            if (id) {
              replyRpc(id, {
                ok: true,
                route: planned.route,
                program: planned.program,
                plannerSource: planned.plannerSource
              })
            }
          })
          .catch((err: unknown) => {
            if (id) {
              replyRpc(id, {
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              })
            }
          })
        return
      }
      if (method.startsWith("localModel")) {
        const invokeParams =
          typeof body["params"] === "object" &&
          body["params"] !== null &&
          !Array.isArray(body["params"])
            ? (body["params"] as Record<string, unknown>)
            : body
        void rt.localModels
          .handleInvoke(method, invokeParams)
          .then((res) => {
            if (id && res) replyRpc(id, res)
          })
          .catch((err: unknown) => {
            if (id) {
              replyRpc(id, {
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              })
            }
          })
      }
      return
    }
  }
}
