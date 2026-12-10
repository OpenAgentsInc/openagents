// Firm reason: 6 (Electron main BYOK, Ergo, Fireworks, SubQ, Claude delegate, and Voice IPC domain handlers #14325).
import { safeStorage } from "electron"
import { syncExternalAgentDelegatesNamespace } from "@openagentsinc/agent"
import type { DesktopProviderIdeMethod } from "@openagentsinc/shared/electron-bridge.ts"
import { CLAUDE_DELEGATE_API_KEY_SECRET_NAME } from "../delegates/claudeDelegateTypes.ts"
import {
  handleAntigravityProviderInvoke,
  isAntigravityProviderMethod
} from "./antigravityAndMcpIpc.ts"
import {
  ERGO_API_KEY_SECRET_NAME,
  FIREWORKS_API_KEY_SECRET_NAME,
  SUBQ_API_KEY_SECRET_NAME,
  buildDesktopModelsList,
  makeDefaultFireworksEndpointStatus,
  probeErgoEndpoint,
  probeFireworksEndpoint,
  probeSubqEndpoint,
  resolveEffectiveErgoEndpointUrl,
  resolveFireworksApiKey
} from "../providers/byokDesktopHelpers.ts"
import {
  VOICE_GEMINI_API_KEY_SECRET_NAME,
  getDesktopVoiceConfig,
  mintDesktopVoiceSessionToken
} from "../voice.ts"
import { executeDesktopEnvTool } from "../environmentControl.ts"
import {
  interruptDesktopSarahTurn,
  probeSarahPsionicStack,
  resetDesktopSarahSession,
  runDesktopSarahTurn,
  setDesktopSarahVoicePreset
} from "../sarahPsionicVoice.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"

const PROVIDER_METHODS = new Set<DesktopProviderIdeMethod>([
  "ergoGetStatus",
  "ergoSetEndpoint",
  "fireworksGetStatus",
  "fireworksSetApiKey",
  "fireworksClearApiKey",
  "subqGetStatus",
  "subqSetConfig",
  "delegateClaudeGetStatus",
  "delegateClaudeSetConfig",
  "delegateClaudeSetApiKey",
  "delegateClaudeClearApiKey",
  "delegateClaudeTest",
  "delegateAntigravityGetStatus",
  "delegateAntigravitySetConfig",
  "delegateAntigravityInstallCli",
  "delegateAntigravityStartLogin",
  "delegateAntigravitySubmitLoginCode",
  "delegateAntigravityCancelLogin",
  "delegateAntigravitySetApiKey",
  "delegateAntigravityClearApiKey",
  "delegateAntigravityTest",
  "voiceGetConfig",
  "voiceMintSessionToken",
  "voiceSetApiKey",
  "voiceClearApiKey",
  "voiceGetStackStatus",
  "voiceSendAudioTurn",
  "voiceSendTextTurn",
  "voiceInterruptTurn",
  "voiceResetSession",
  "voiceSetPreset",
  "voiceRunEnvTool",
  "dictationGetStatus",
  "dictationSetConfig",
  "dictationDownloadModel",
  "dictationStart",
  "dictationChunk",
  "dictationStop",
  "dictationCancel",
  "dictationTranscribeWav"
])

export function isProviderIdeMethod(method: string): method is DesktopProviderIdeMethod {
  return PROVIDER_METHODS.has(method as DesktopProviderIdeMethod)
}

export async function handleProviderIdeInvoke(
  ctx: IdeInvokeContext,
  method: DesktopProviderIdeMethod,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()
  if (isAntigravityProviderMethod(method)) {
    return await handleAntigravityProviderInvoke(ctx, method, params)
  }

  const refreshFireworksStatus = async () => {
    const fwKey = resolveFireworksApiKey(rt.store, safeStorage)
    const status = fwKey.apiKey
      ? await probeFireworksEndpoint({ apiKey: fwKey.apiKey, keySource: fwKey.source })
      : { ...makeDefaultFireworksEndpointStatus(false, "none"), checkedAtMs: Date.now() }
    rt.fireworksStatus = status
    const models = buildDesktopModelsList(
      rt.localModels.buildSnapshot(),
      rt.ergoStatus,
      rt.subqStatus,
      status
    )
    ctx.pushIdeEventToWeb({
      kind: "fireworks_status",
      fireworksStatus: status,
      models
    })
    return { ok: true, fireworksStatus: status, models }
  }

  switch (method) {
    case "ergoGetStatus": {
      const ergoUrl = resolveEffectiveErgoEndpointUrl(rt.prefs)
      const ergoKey =
        rt.store.getSecret(ERGO_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["OA_PSIONIC_ERGO_API_KEY"] ??
        null
      const status = await probeErgoEndpoint(ergoUrl, {
        apiKey: ergoKey,
        hasApiKey: Boolean(ergoKey && ergoKey.trim().length > 0)
      })
      rt.ergoStatus = status
      ctx.pushIdeEventToWeb({
        kind: "ergo_status",
        ergoStatus: status,
        models: buildDesktopModelsList(
          rt.localModels.buildSnapshot(),
          status,
          rt.subqStatus,
          rt.fireworksStatus
        )
      })
      return { ok: true, ergoStatus: status }
    }

    case "ergoSetEndpoint": {
      const nextUrl =
        typeof params["url"] === "string" ? params["url"].trim() : rt.prefs.ergoEndpointUrl
      if (typeof params["apiKey"] === "string") {
        const trimmedKey = params["apiKey"].trim()
        if (trimmedKey.length > 0) {
          rt.store.setSecret(ERGO_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
        } else {
          rt.store.deleteSecret(ERGO_API_KEY_SECRET_NAME)
        }
      }
      rt.prefs = rt.store.savePrefs({ ergoEndpointUrl: nextUrl })
      const effectiveUrl = resolveEffectiveErgoEndpointUrl(rt.prefs)
      const ergoKey =
        rt.store.getSecret(ERGO_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["OA_PSIONIC_ERGO_API_KEY"] ??
        null
      const status = await probeErgoEndpoint(effectiveUrl, {
        apiKey: ergoKey,
        hasApiKey: Boolean(ergoKey && ergoKey.trim().length > 0)
      })
      rt.ergoStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        status,
        rt.subqStatus,
        rt.fireworksStatus
      )
      ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      ctx.pushIdeEventToWeb({ kind: "ergo_status", ergoStatus: status, models })
      return {
        ok: true,
        prefs: rt.prefs,
        ergoStatus: status,
        models
      }
    }

    case "fireworksGetStatus":
      return await refreshFireworksStatus()

    case "fireworksSetApiKey": {
      const trimmedKey = typeof params["apiKey"] === "string" ? params["apiKey"].trim() : ""
      if (trimmedKey.length > 0) {
        rt.store.setSecret(FIREWORKS_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
      } else {
        rt.store.deleteSecret(FIREWORKS_API_KEY_SECRET_NAME)
      }
      return await refreshFireworksStatus()
    }

    case "fireworksClearApiKey": {
      rt.store.deleteSecret(FIREWORKS_API_KEY_SECRET_NAME)
      return await refreshFireworksStatus()
    }

    case "delegateClaudeGetStatus": {
      const status = await rt.claudeDelegate.probeStatus()
      rt.claudeDelegateStatus = status
      ctx.pushIdeEventToWeb({
        kind: "claude_delegate_status",
        claudeDelegateStatus: status,
        prefs: rt.prefs
      })
      return { ok: true, claudeDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateClaudeSetConfig": {
      const patch: Partial<typeof rt.prefs> = {}
      if (typeof params["enabled"] === "boolean") {
        ;(patch as Record<string, unknown>)["claudeDelegateEnabled"] = params["enabled"]
      }
      if (typeof params["binaryPath"] === "string") {
        ;(patch as Record<string, unknown>)["claudeDelegateBinaryPath"] = params["binaryPath"].trim()
      }
      if (params["authMode"] === "local_cli" || params["authMode"] === "api_key") {
        ;(patch as Record<string, unknown>)["claudeDelegateAuthMode"] = params["authMode"]
      }
      if (typeof params["model"] === "string") {
        ;(patch as Record<string, unknown>)["claudeDelegateModel"] = params["model"].trim()
      }
      if (
        params["permissionMode"] === "default" ||
        params["permissionMode"] === "acceptEdits" ||
        params["permissionMode"] === "plan"
      ) {
        ;(patch as Record<string, unknown>)["claudeDelegatePermissionMode"] =
          params["permissionMode"]
      }
      if (typeof params["maxBudgetUsd"] === "number" && Number.isFinite(params["maxBudgetUsd"])) {
        ;(patch as Record<string, unknown>)["claudeDelegateMaxBudgetUsd"] = params["maxBudgetUsd"]
      }
      if (typeof params["worktreeByDefault"] === "boolean") {
        ;(patch as Record<string, unknown>)["claudeDelegateWorktreeByDefault"] =
          params["worktreeByDefault"]
      }
      rt.prefs = rt.store.savePrefs(patch)
      await syncExternalAgentDelegatesNamespace(rt.engine, {
        claude: rt.claudeDelegate,
        antigravity: rt.antigravityDelegate
      }).catch(() => undefined)
      const status = await rt.claudeDelegate.probeStatus()
      rt.claudeDelegateStatus = status
      ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      ctx.pushIdeEventToWeb({
        kind: "claude_delegate_status",
        claudeDelegateStatus: status,
        prefs: rt.prefs
      })
      return { ok: true, claudeDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateClaudeSetApiKey": {
      const trimmedKey = typeof params["apiKey"] === "string" ? params["apiKey"].trim() : ""
      if (trimmedKey.length > 0) {
        rt.store.setSecret(CLAUDE_DELEGATE_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
      } else {
        rt.store.deleteSecret(CLAUDE_DELEGATE_API_KEY_SECRET_NAME)
      }
      const status = await rt.claudeDelegate.probeStatus()
      rt.claudeDelegateStatus = status
      ctx.pushIdeEventToWeb({
        kind: "claude_delegate_status",
        claudeDelegateStatus: status,
        prefs: rt.prefs
      })
      return { ok: true, claudeDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateClaudeClearApiKey": {
      rt.store.deleteSecret(CLAUDE_DELEGATE_API_KEY_SECRET_NAME)
      const status = await rt.claudeDelegate.probeStatus()
      rt.claudeDelegateStatus = status
      ctx.pushIdeEventToWeb({
        kind: "claude_delegate_status",
        claudeDelegateStatus: status,
        prefs: rt.prefs
      })
      return { ok: true, claudeDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateClaudeTest": {
      const status = await rt.claudeDelegate.probeStatus({ runLiveStartupProbe: true })
      rt.claudeDelegateStatus = status
      ctx.pushIdeEventToWeb({
        kind: "claude_delegate_status",
        claudeDelegateStatus: status,
        prefs: rt.prefs
      })
      return { ok: status.ready, claudeDelegateStatus: status, prefs: rt.prefs }
    }

    case "voiceGetConfig": {
      const config = await getDesktopVoiceConfig(rt.store)
      return { ok: true, ...config }
    }

    case "voiceMintSessionToken": {
      const requestMicPermission = params["requestMicPermission"] !== false
      const preserveConversation = params["preserveConversation"] === true
      return await mintDesktopVoiceSessionToken(rt.store, {
        requestMicPermission,
        preserveConversation
      })
    }

    case "voiceGetStackStatus": {
      const stack = await probeSarahPsionicStack()
      return { ok: true, stack }
    }

    case "voiceSendAudioTurn": {
      const audioWavBase64 =
        typeof params["audioWavBase64"] === "string" ? params["audioWavBase64"] : ""
      const voicePreset =
        typeof params["voicePreset"] === "string" ? params["voicePreset"] : undefined
      const result = await runDesktopSarahTurn({
        audioWavBase64,
        voicePreset,
        qwen4Local: rt.qwen4Local,
        transcribeLocal: rt.transcribeLocal,
        envCtx: {
          cwd: rt.activeCwd,
          openDesktopView: (view) => {
            ctx.pushIdeEventToWeb({ kind: "voice_open_view", view })
          }
        },
        onActionUpdate: (action) => {
          ctx.pushIdeEventToWeb({ kind: "voice_action", action })
        }
      })
      return result as unknown as Record<string, unknown>
    }

    case "voiceSendTextTurn": {
      const text = typeof params["text"] === "string" ? params["text"] : ""
      const voicePreset =
        typeof params["voicePreset"] === "string" ? params["voicePreset"] : undefined
      const result = await runDesktopSarahTurn({
        text,
        voicePreset,
        qwen4Local: rt.qwen4Local,
        transcribeLocal: rt.transcribeLocal,
        envCtx: {
          cwd: rt.activeCwd,
          openDesktopView: (view) => {
            ctx.pushIdeEventToWeb({ kind: "voice_open_view", view })
          }
        },
        onActionUpdate: (action) => {
          ctx.pushIdeEventToWeb({ kind: "voice_action", action })
        }
      })
      return result as unknown as Record<string, unknown>
    }

    case "voiceInterruptTurn": {
      interruptDesktopSarahTurn()
      return { ok: true }
    }

    case "voiceResetSession": {
      resetDesktopSarahSession()
      return { ok: true }
    }

    case "voiceSetPreset": {
      const preset = typeof params["voicePreset"] === "string" ? params["voicePreset"] : ""
      const active = setDesktopSarahVoicePreset(preset)
      return { ok: true, voiceName: active }
    }

    case "voiceRunEnvTool": {
      const name = typeof params["name"] === "string" ? params["name"] : ""
      const args =
        params["args"] && typeof params["args"] === "object"
          ? (params["args"] as Record<string, unknown>)
          : {}
      const res = await executeDesktopEnvTool(name, args, {
        cwd: rt.activeCwd,
        openDesktopView: (view) => {
          ctx.pushIdeEventToWeb({ kind: "voice_open_view", view })
        }
      })
      return res as unknown as Record<string, unknown>
    }

    case "voiceSetApiKey": {
      const trimmedKey = typeof params["apiKey"] === "string" ? params["apiKey"].trim() : ""
      if (trimmedKey.length > 0) {
        rt.store.setSecret(VOICE_GEMINI_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
      } else {
        rt.store.deleteSecret(VOICE_GEMINI_API_KEY_SECRET_NAME)
      }
      const config = await getDesktopVoiceConfig(rt.store)
      return { ok: true, ...config }
    }

    case "voiceClearApiKey": {
      rt.store.deleteSecret(VOICE_GEMINI_API_KEY_SECRET_NAME)
      const config = await getDesktopVoiceConfig(rt.store)
      return { ok: true, ...config }
    }

    case "dictationGetStatus": {
      if (!rt.dictation) return { ok: false, error: "Local dictation controller unavailable" }
      return { ok: true, status: rt.dictation.getStatus() }
    }

    case "dictationSetConfig": {
      if (!rt.dictation) return { ok: false, error: "Local dictation controller unavailable" }
      const status = rt.dictation.setConfig({
        ...(params["modelId"] === "cohere-transcribe-2-nano" ||
        params["modelId"] === "cohere-transcribe-2-2b"
          ? { modelId: params["modelId"] }
          : {}),
        ...(params["mode"] === "clean" || params["mode"] === "verbatim"
          ? { mode: params["mode"] }
          : {}),
        ...(typeof params["language"] === "string" ? { language: params["language"] } : {}),
        ...(params["quant"] === "bf16" || params["quant"] === "q8_0"
          ? { quant: params["quant"] }
          : {})
      })
      return { ok: true, status }
    }

    case "dictationDownloadModel": {
      if (!rt.dictation) return { ok: false, error: "Local dictation controller unavailable" }
      const modelId =
        params["modelId"] === "cohere-transcribe-2-2b"
          ? "cohere-transcribe-2-2b"
          : params["modelId"] === "cohere-transcribe-2-nano"
            ? "cohere-transcribe-2-nano"
            : undefined
      try {
        const status = await rt.dictation.downloadModel(modelId)
        return { ok: true, status }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          status: rt.dictation.getStatus()
        }
      }
    }

    case "dictationStart": {
      if (!rt.dictation) return { ok: false, error: "Local dictation controller unavailable" }
      const requestMicPermission = params["requestMicPermission"] !== false
      return await rt.dictation.startSession({ requestMicPermission })
    }

    case "dictationChunk": {
      if (!rt.dictation) return { ok: false, error: "Local dictation controller unavailable" }
      const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : ""
      const pcmBase64 = typeof params["pcmBase64"] === "string" ? params["pcmBase64"] : ""
      const requestPartial = params["requestPartial"] === true
      return await rt.dictation.pushChunk({ sessionId, pcmBase64, requestPartial })
    }

    case "dictationStop": {
      if (!rt.dictation) return { ok: false, error: "Local dictation controller unavailable" }
      const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : undefined
      return await rt.dictation.stopSession(sessionId)
    }

    case "dictationCancel": {
      if (!rt.dictation) return { ok: false, error: "Local dictation controller unavailable" }
      const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : undefined
      return rt.dictation.cancelSession(sessionId)
    }

    case "dictationTranscribeWav": {
      if (!rt.dictation) return { ok: false, error: "Local dictation controller unavailable" }
      const wavBase64 = typeof params["wavBase64"] === "string" ? params["wavBase64"] : ""
      const mode =
        params["mode"] === "clean" || params["mode"] === "verbatim" ? params["mode"] : undefined
      const language = typeof params["language"] === "string" ? params["language"] : undefined
      const timestamps = params["timestamps"] === true
      return await rt.dictation.transcribeWav({ wavBase64, mode, language, timestamps })
    }

    case "subqGetStatus": {
      const subqKey =
        rt.store.getSecret(SUBQ_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["SUBQ_API_KEY"] ??
        null
      const status = await probeSubqEndpoint(subqKey)
      rt.subqStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        status,
        rt.fireworksStatus
      )
      ctx.pushIdeEventToWeb({
        kind: "subq_status",
        subqStatus: status,
        models
      })
      return { ok: true, subqStatus: status, models }
    }

    case "subqSetConfig": {
      if (typeof params["apiKey"] === "string") {
        const trimmedKey = params["apiKey"].trim()
        if (trimmedKey.length > 0) {
          rt.store.setSecret(SUBQ_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
        } else {
          rt.store.deleteSecret(SUBQ_API_KEY_SECRET_NAME)
        }
      }
      const subqKey =
        rt.store.getSecret(SUBQ_API_KEY_SECRET_NAME, safeStorage) ??
        process.env["SUBQ_API_KEY"] ??
        null
      const status = await probeSubqEndpoint(subqKey)
      rt.subqStatus = status
      const models = buildDesktopModelsList(
        rt.localModels.buildSnapshot(),
        rt.ergoStatus,
        status,
        rt.fireworksStatus
      )
      ctx.pushIdeEventToWeb({ kind: "subq_status", subqStatus: status, models })
      return {
        ok: true,
        subqStatus: status,
        models
      }
    }

    default:
      return { ok: false, error: `Unknown provider IDE method: ${String(method)}` }
  }
}
