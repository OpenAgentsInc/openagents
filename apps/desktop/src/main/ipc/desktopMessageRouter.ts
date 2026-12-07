// Firm reason: 6 (Electron main web-to-desktop postMessage/IPC dispatcher for submit, RPC, auth, workspace, and local model commands #14325).
import { compileSovereignDelegationBrief, inspectPdfBuffer } from "@openagentsinc/agent"
import {
  buildTaskWithComposerContext,
  parseExecSlashCommand,
  parseInferSlashCommand,
  parseTBenchSlashCommand,
  redactCloudTunnelInvitesInText
} from "@openagentsinc/shared/composer.ts"
import { executeSplitSlashCommandInDesktop } from "./splitRoutingIpc.ts"
import type { FileAttachmentRef } from "@openagentsinc/shared/wire.ts"
import { OA_IPC } from "../../shared/ipc.ts"
import {
  isAgentQModelSelection,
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
            isAgentQModelSelection(rt.prefs.selectedModel) ||
            isQwen4LocalModelSelection(rt.prefs.selectedModel))
        ) {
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
      if (
        !isSmokeExitEnabled() &&
        ((rt.authVerified && !rt.localOnlyMode) ||
          isAgentQModelSelection(rt.prefs.selectedModel) ||
          isQwen4LocalModelSelection(rt.prefs.selectedModel))
      ) {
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
        rt.qwen4TelemetryHub?.notifySelectedModelChanged(rt.prefs.selectedModel)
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
      rt.agentQControl?.recordUiSubmission({
        conversationId,
        text: candidateText,
        model: rt.prefs.selectedModel,
        mode: "steer"
      })
      replyAck(id, true)
      const boundSteerContainer = rt.engine.getConversationContainer?.(conversationId) ?? null
      void rt.engine.steer(candidateText, {
        ...(conversationId.length > 0 ? { conversationId } : {}),
        ...(boundSteerContainer ? { cwd: boundSteerContainer.hostMirrorDir } : {}),
        model: rt.prefs.selectedModel
      })
      return
    }

    case "tbenchCommand": {
      const conversationId =
        typeof body["conversationId"] === "string" ? body["conversationId"].trim() : ""
      const commandText =
        typeof body["commandText"] === "string" ? body["commandText"].trim() : ""
      if (commandText.length === 0) {
        replyAck(id, false)
        return
      }
      if (!rt.authVerified && !rt.localOnlyMode) {
        rt.localOnlyMode = true
      }
      if (!isAgentQModelSelection(rt.prefs.selectedModel)) {
        const prevPrefs = rt.prefs
        rt.prefs = rt.store.savePrefs({ selectedModel: "agent-q/agent-q" })
        rt.engine.setModel(rt.prefs.selectedModel)
        rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
        rt.qwen4TelemetryHub?.notifySelectedModelChanged(rt.prefs.selectedModel)
        ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
        ctx.pushEventToWeb({
          kind: "programmatic_ui_sync",
          selectedModel: rt.prefs.selectedModel
        })
      }
      rt.replyPreviewByConv.delete(conversationId || "__default__")
      rt.agentQControl?.recordUiSubmission({
        conversationId,
        text: commandText,
        model: "agent-q/agent-q",
        mode: "submit"
      })
      replyAck(id, true)
      void rt.agentQControl.tbench.executeSlashCommand({
        commandText,
        ...(conversationId.length > 0 ? { conversationId } : {})
      })
      return
    }

    case "submit": {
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
      const parsedInfer =
        rawFileAttachments.length === 0 ? parseInferSlashCommand(candidateText) : null
      const parsedExec =
        rawFileAttachments.length === 0 && parsedInfer === null
          ? parseExecSlashCommand(candidateText)
          : null
      if (parsedInfer !== null || parsedExec !== null) {
        if (parsedInfer?.action === "connect" && !isAgentQModelSelection(rt.prefs.selectedModel)) {
          const prevPrefs = rt.prefs
          rt.prefs = rt.store.savePrefs({ selectedModel: "agent-q/agent-q" })
          rt.engine.setModel(rt.prefs.selectedModel)
          rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
          rt.qwen4TelemetryHub?.notifySelectedModelChanged(rt.prefs.selectedModel)
          ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
        }
        // Strip raw oat1_ bearer invite BEFORE recording UI submission!
        rt.agentQControl?.recordUiSubmission({
          conversationId,
          text: redactCloudTunnelInvitesInText(candidateText),
          model: rt.prefs.selectedModel,
          mode: "submit"
        })
        replyAck(id, true)
        void executeSplitSlashCommandInDesktop(rt, {
          commandText: candidateText,
          ...(conversationId.length > 0 ? { conversationId } : {})
        })
        return
      }
      if (rawFileAttachments.length === 0 && parseTBenchSlashCommand(candidateText) !== null) {
        if (!isAgentQModelSelection(rt.prefs.selectedModel)) {
          const prevPrefs = rt.prefs
          rt.prefs = rt.store.savePrefs({ selectedModel: "agent-q/agent-q" })
          rt.engine.setModel(rt.prefs.selectedModel)
          rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
          rt.qwen4TelemetryHub?.notifySelectedModelChanged(rt.prefs.selectedModel)
          ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
        }
        rt.replyPreviewByConv.delete(conversationId || "__default__")
        rt.agentQControl?.recordUiSubmission({
          conversationId,
          text: candidateText,
          model: "agent-q/agent-q",
          mode: "submit"
        })
        replyAck(id, true)
        void rt.agentQControl.tbench.executeSlashCommand({
          commandText: candidateText,
          ...(conversationId.length > 0 ? { conversationId } : {})
        })
        return
      }
      rt.replyPreviewByConv.delete(conversationId || "__default__")
      rt.agentQControl?.recordUiSubmission({
        conversationId,
        text: candidateText,
        model: rt.prefs.selectedModel,
        mode: "submit"
      })
      replyAck(id, true)
      const boundSubmitContainer = rt.engine.getConversationContainer?.(conversationId) ?? null
      const bypassFastPath = body["bypassFastPath"] === true
      const escalateRuleId =
        typeof body["escalateFastPathRuleId"] === "string"
          ? body["escalateFastPathRuleId"].trim()
          : ""
      if (escalateRuleId.length > 0) {
        rt.engine.getFastPathRouter().recordExplicitEscalation(escalateRuleId)
      }
      if (rawFileAttachments.length === 0) {
        void rt.engine.sendPrompt(candidateText, {
          ...(conversationId.length > 0 ? { conversationId } : {}),
          ...(boundSubmitContainer ? { cwd: boundSubmitContainer.hostMirrorDir } : {}),
          attachments,
          model: rt.prefs.selectedModel,
          ...(bypassFastPath ? { bypassFastPath: true } : {})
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
              } catch {
                // Fall through if encrypted/damaged PDF; native PDF attachment still passed when multimodal.
              }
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

    case "delegateDirect": {
      const delegateId =
        body["delegateId"] === "antigravity" ? "antigravity" : "claude"
      const conversationId =
        typeof body["conversationId"] === "string" ? body["conversationId"].trim() : ""
      const convField = conversationId.length > 0 ? { conversationId } : {}
      const task = typeof body["task"] === "string" ? body["task"].trim() : ""
      const defaultDesc =
        delegateId === "antigravity" ? "Google Antigravity delegate" : "Claude Code delegate"
      const description =
        typeof body["description"] === "string" && body["description"].trim().length > 0
          ? body["description"].trim()
          : task.slice(0, 64) || defaultDesc
      if (task.length === 0) {
        replyAck(id, false)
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
      const ledgerForBrief =
        typeof rt.engine.getAgentQSymbolicLedger === "function"
          ? rt.engine.getAgentQSymbolicLedger(conversationId || undefined)?.ledger ?? null
          : null
      const compiledBriefXml = ledgerForBrief
        ? compileSovereignDelegationBrief({
            taskPrompt: task,
            description,
            mode: worktree ? "worktree_patch" : "in_place",
            ledger: ledgerForBrief,
            parentCwd: rt.activeCwd ?? process.cwd()
          }).briefXml
        : undefined

      if (delegateId === "antigravity") {
        if (!rt.prefs.antigravityDelegateEnabled) {
          replyAck(id, true)
          ctx.pushEventToWeb({
            kind: "ended",
            ending: "error",
            text: "Google Antigravity delegate is disabled. Enable it in Settings → Models → Antigravity.",
            ...convField
          })
          return
        }
        const executionMode =
          body["executionMode"] === "default" ||
          body["executionMode"] === "accept-edits" ||
          body["executionMode"] === "auto" ||
          body["executionMode"] === "plan"
            ? body["executionMode"]
            : body["permissionMode"] === "plan"
              ? "plan"
              : body["permissionMode"] === "acceptEdits"
                ? "accept-edits"
                : undefined
        const effort =
          body["effort"] === "low" ||
          body["effort"] === "medium" ||
          body["effort"] === "high" ||
          body["effort"] === "xhigh" ||
          body["effort"] === "max"
            ? body["effort"]
            : undefined
        rt.replyPreviewByConv.delete(conversationId || "__default__")
        replyAck(id, true)
        void rt.antigravityDelegate
          .runTask({
            ...(conversationId.length > 0 ? { conversationId } : {}),
            description,
            prompt: task,
            ...(worktree !== undefined ? { worktree } : {}),
            ...(model ? { model } : {}),
            ...(executionMode ? { executionMode } : {}),
            ...(effort ? { effort } : {}),
            ...(compiledBriefXml ? { systemPromptAppend: compiledBriefXml } : {}),
            direct: true
          })
          .then((outcome) => {
            if (outcome.ok) {
              const summaryText =
                outcome.reply.trim() ||
                `Google Antigravity delegate finished (${outcome.subagentId}).`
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
                text: outcome.errorText || "Google Antigravity delegate run failed.",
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

      if (!rt.prefs.claudeDelegateEnabled) {
        replyAck(id, true)
        ctx.pushEventToWeb({
          kind: "ended",
          ending: "error",
          text: "Claude Code delegate is disabled. Enable it in Settings → Models → Claude Code.",
          ...convField
        })
        return
      }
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
          ...(compiledBriefXml ? { systemPromptAppend: compiledBriefXml } : {}),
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

    default: {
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
            const out = await rt.agentQControl.runTurn({
              conversationId,
              prompt,
              cwd,
              syncUi: true
            })
            return out.ok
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
