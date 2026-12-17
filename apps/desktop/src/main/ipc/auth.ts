// Firm reason: 6 (Electron main auth, cloud RPC, tool permission approval, MCP panel isolation, and Computer Use safety IPC handlers #14325).
import type { DesktopAuthIdeMethod } from "@openagentsinc/shared/electron-bridge.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { validateComputerUseEvaluateParams } from "../../shared/ipc.ts"
import type { DesktopAuthSession } from "../auth.ts"
import { evaluateComputerUseSafety } from "../computer-use/computerUseGate.ts"
import { getSharedDesktopMcpAppRegistry } from "../mcp/mcpAppProtocol.ts"
import {
  isErgoLocalModelSelection,
  isLocalModelSelection,
  isQwen4LocalModelSelection,
  QWEN4_LOCAL_MODEL_OPTION_ID
} from "../providers/byokDesktopHelpers.ts"
import { setDesktopBadgeCount } from "../windows/attention.ts"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"
import type { DesktopMessageContext, IdeInvokeContext } from "./ipcTypes.ts"

const AUTH_IDE_METHODS = new Set<DesktopAuthIdeMethod>([
  "ideReplyPermission",
  "ideReplyQuestion",
  "ideSavedPermissions",
  "ideRemovePermission",
  "mcpPanelRegister",
  "mcpPanelValidatePostMessage",
  "computerUseEvaluate"
])

export function isAuthIdeMethod(method: string): method is DesktopAuthIdeMethod {
  return AUTH_IDE_METHODS.has(method as DesktopAuthIdeMethod)
}

export async function handleAuthIdeInvoke(
  ctx: IdeInvokeContext,
  method: DesktopAuthIdeMethod,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()

  switch (method) {
    case "ideReplyPermission": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const sessionId =
        typeof params["sessionId"] === "string" ? params["sessionId"] : undefined
      const message =
        typeof params["message"] === "string" ? params["message"] : undefined
      const decision =
        params["decision"] === "always" || params["decision"] === "reject"
          ? params["decision"]
          : "once"
      const ok = await rt.engine.replyPermission(id, decision, sessionId, message)
      if (ok) {
        rt.pendingApprovalIds.delete(id)
        setDesktopBadgeCount(rt.pendingApprovalIds.size)
      }
      return { ok }
    }

    case "ideReplyQuestion": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const sessionId =
        typeof params["sessionId"] === "string" ? params["sessionId"] : undefined
      const cancel = params["cancel"] === true
      const message =
        typeof params["message"] === "string" ? params["message"] : undefined
      let ok = false
      if (cancel) {
        ok = await rt.engine.cancelQuestion(id, sessionId, message)
      } else {
        const rawAnswer = params["answer"]
        const answer: Record<string, string | number | boolean | ReadonlyArray<string>> = {}
        if (typeof rawAnswer === "object" && rawAnswer !== null && !Array.isArray(rawAnswer)) {
          for (const [k, v] of Object.entries(rawAnswer as Record<string, unknown>)) {
            if (typeof v === "string") {
              answer[k] = v
            } else if (typeof v === "number" && Number.isFinite(v)) {
              answer[k] = v
            } else if (typeof v === "boolean") {
              answer[k] = v
            } else if (Array.isArray(v)) {
              answer[k] = v.filter((x): x is string => typeof x === "string")
            }
          }
        }
        ok = await rt.engine.replyQuestion(id, answer, sessionId)
      }
      if (ok) {
        rt.pendingApprovalIds.delete(id)
        rt.pendingQuestions?.delete(id)
        setDesktopBadgeCount(rt.pendingApprovalIds.size)
        ctx.pushIdeEventToWeb({
          kind: "question_resolved",
          id,
          status: cancel ? "cancelled" : "replied"
        })
      }
      return { ok }
    }

    case "ideSavedPermissions": {
      const permissions = await rt.engine.listSavedPermissions()
      return { ok: true, permissions }
    }

    case "ideRemovePermission": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const ok = await rt.engine.removeSavedPermission(id)
      const permissions = await rt.engine.listSavedPermissions()
      return { ok, permissions }
    }

    case "mcpPanelRegister": {
      const namespace = typeof params["namespace"] === "string" ? params["namespace"] : ""
      const panelId = typeof params["panelId"] === "string" ? params["panelId"] : ""
      const title = typeof params["title"] === "string" ? params["title"] : panelId
      const htmlBody = typeof params["htmlBody"] === "string" ? params["htmlBody"] : ""
      if (!namespace.trim() || !panelId.trim()) {
        return { ok: false, error: "namespace and panelId are required." }
      }
      const frameUrl = getSharedDesktopMcpAppRegistry().registerPanel({
        namespace,
        panelId,
        title,
        htmlBody
      })
      return { ok: true, frameUrl }
    }

    case "mcpPanelValidatePostMessage": {
      const origin = typeof params["origin"] === "string" ? params["origin"] : ""
      const verifiedFrameSource = params["verifiedFrameSource"] === true
      const verdict = getSharedDesktopMcpAppRegistry().receivePostMessage(
        origin,
        params["payload"],
        { verifiedFrameSource }
      )
      return { ok: verdict.ok, verdict }
    }

    case "computerUseEvaluate": {
      const validated = validateComputerUseEvaluateParams(params)
      if (!validated.ok) {
        return { ok: false, error: validated.error }
      }
      const decision = evaluateComputerUseSafety(validated.value)
      return { ok: true, decision }
    }
  }
}

export function formatAsyncRpcError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) return err.message.trim()
  if (typeof err === "string" && err.trim().length > 0) return err.trim()
  return fallback
}

function activateSessionFallback(
  ctx: DesktopMessageContext,
  session: DesktopAuthSession
): void {
  const rt = ctx.ensureRuntime()
  if (rt.authCoordinator) {
    rt.authCoordinator.activateVerifiedSession(session)
    return
  }
  rt.authVerified = true
  rt.localOnlyMode = false
  if (rt.prefs.localOnlyMode) {
    rt.prefs = rt.store.savePrefs({ localOnlyMode: false })
    ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
  }
  rt.engine.setAccessToken(session.accessToken)
  ctx.pushAuthStateToWeb(session)
  void rt.engine.start().catch((err) => {
    recordNonFatalError("desktop/ipc-auth", err, "engine-start-after-login")
  })
}

/**
 * Handles web-to-desktop auth, `local_only`, credits, GitHub OAuth, and authenticated cloud API
 * messages using `AuthModeCoordinator` and sender-scoped `replyRpc` (`#14314`, `#14325`).
 */
export function handleDesktopAuthMessage(
  ctx: DesktopMessageContext,
  method: string,
  id: string,
  body: Record<string, unknown>,
  replyRpc: (replyId: string, result: Record<string, unknown>) => void
): boolean {
  const rt = ctx.ensureRuntime()

  switch (method) {
    case "getAuth":
      if (rt.authVerified && rt.authManager.currentSession) {
        ctx.pushAuthStateToWeb(rt.authManager.currentSession)
        void rt.engine.hydrateJobsForConversation().catch((err) => {
          recordNonFatalError("desktop/ipc-auth", err, "hydrate-jobs-verified")
        })
      } else if (rt.localOnlyMode) {
        ctx.pushAuthLocalOnlyToWeb()
        void rt.engine.hydrateJobsForConversation().catch((err) => {
          recordNonFatalError("desktop/ipc-auth", err, "hydrate-jobs-local-only")
        })
      } else {
        void ctx.verifyAuthStateAsync()
      }
      return true

    case "networkOnline":
      if (rt.authCoordinator) {
        void rt.authCoordinator.verifyAuthStateOnRecovery("online").catch((err) => {
          recordNonFatalError("desktop/ipc-auth", err, "network-online-verify-auth")
        })
      } else {
        void ctx.verifyAuthStateAsync()
      }
      return true

    case "enterLocalOnly": {
      if (rt.authCoordinator) {
        const nextPrefs = rt.authCoordinator.enterLocalOnlyMode()
        if (id) replyRpc(id, { ok: true, selectedModel: nextPrefs.selectedModel })
        return true
      }
      rt.localOnlyMode = true
      const prevPrefs = rt.prefs
      const needsModel =
        !isLocalModelSelection(rt.prefs.selectedModel) &&
        !isQwen4LocalModelSelection(rt.prefs.selectedModel) &&
        !isErgoLocalModelSelection(rt.prefs.selectedModel)
      if (needsModel || !rt.prefs.localOnlyMode) {
        rt.prefs = rt.store.savePrefs({
          localOnlyMode: true,
          ...(needsModel ? { selectedModel: QWEN4_LOCAL_MODEL_OPTION_ID } : {})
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
      if (
        !isSmokeExitEnabled() &&
        (isLocalModelSelection(rt.prefs.selectedModel) ||
          isQwen4LocalModelSelection(rt.prefs.selectedModel) ||
          isErgoLocalModelSelection(rt.prefs.selectedModel))
      ) {
        void rt.localModels.probeAndPrewarmIfConfigured().catch((err) => {
          recordNonFatalError("desktop/ipc-auth", err, "local-model-prewarm")
        })
      }
      ctx.pushAuthLocalOnlyToWeb()
      if (id) replyRpc(id, { ok: true, selectedModel: rt.prefs.selectedModel })
      return true
    }

    case "exitLocalOnly": {
      if (rt.authCoordinator) {
        rt.authCoordinator.exitLocalOnlyMode()
      } else {
        rt.localOnlyMode = false
        if (rt.prefs.localOnlyMode || rt.prefs.openagentsMode !== "cloud") {
          rt.prefs = rt.store.savePrefs({
            localOnlyMode: false,
            openagentsMode: "cloud",
            runtimeTrack: "pro",
            egressPolicy: "pro_cloud"
          })
          ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
        }
        if (rt.authVerified && rt.authManager.currentSession) {
          rt.engine.setAccessToken(rt.authManager.currentSession.accessToken)
          ctx.pushAuthStateToWeb(rt.authManager.currentSession)
        } else if (rt.authManager.currentSession) {
          void ctx.verifyAuthStateAsync()
        } else {
          ctx.pushAuthStateToWeb(null)
        }
      }
      if (id) {
        replyRpc(id, {
          ok: true,
          authenticated: Boolean(rt.authVerified && rt.authManager.currentSession)
        })
      }
      return true
    }

    case "authMagicStart": {
      const email = typeof body["email"] === "string" ? body["email"] : ""
      void rt.authManager
        .startMagicAuth(email)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Could not start email login.")
          replyRpc(id, { ok: false, message, error: message })
        })
      return true
    }

    case "authMagicVerify": {
      const email = typeof body["email"] === "string" ? body["email"] : ""
      const code = typeof body["code"] === "string" ? body["code"] : ""
      void rt.authManager
        .verifyMagicAuth(email, code)
        .then(({ ack, session }) => {
          if (session) {
            activateSessionFallback(ctx, session)
          }
          replyRpc(id, ack)
        })
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Could not verify login code.")
          replyRpc(id, { ok: false, message, error: message })
        })
      return true
    }

    case "authOAuth": {
      const provider = typeof body["provider"] === "string" ? body["provider"] : "GoogleOAuth"
      const emailHint = typeof body["emailHint"] === "string" ? body["emailHint"] : undefined
      void rt.authManager
        .startOAuth(provider, emailHint)
        .then(({ ack, session }) => {
          if (session) {
            activateSessionFallback(ctx, session)
          }
          ctx.primaryWindow()?.focus()
          replyRpc(id, ack)
        })
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Login failed.")
          replyRpc(id, { ok: false, message, error: message })
        })
      return true
    }

    case "authSyncToken": {
      const forceRefresh = body["forceRefresh"] === true
      if (!rt.authVerified) {
        replyRpc(id, { ok: false, message: "Not logged in." })
        return true
      }
      void rt.authManager
        .getSyncToken(forceRefresh)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Could not mint Convex sync token.")
          replyRpc(id, { ok: false, message, error: message })
        })
      return true
    }

    case "authLogout":
      void ctx
        .performLogout()
        .then(() => {
          if (id) replyRpc(id, { ok: true })
        })
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Log out failed.")
          if (id) replyRpc(id, { ok: false, message, error: message })
        })
      return true

    case "setBillingTeam": {
      const nextTeamId =
        typeof body["teamId"] === "string" && body["teamId"].trim().length > 0
          ? body["teamId"].trim()
          : null
      rt.engine.setBillingTeamId?.(nextTeamId)
      if (id) replyRpc(id, { ok: true, teamId: nextTeamId })
      return true
    }

    case "creditsStatus": {
      if (!rt.authVerified) {
        replyRpc(id, { ok: false, error: "Not logged in." })
        return true
      }
      const reqTeamId =
        typeof body["teamId"] === "string" && body["teamId"].trim().length > 0
          ? body["teamId"].trim()
          : undefined
      rt.engine.setBillingTeamId?.(reqTeamId ?? null)
      void rt.authManager
        .getCreditsStatus(reqTeamId)
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Could not load credits status.")
          replyRpc(id, { ok: false, error: message, message })
        })
      return true
    }

    case "connectGitHub":
      if (!rt.authVerified) {
        replyRpc(id, { ok: false, message: "Not logged in." })
        return true
      }
      void rt.authManager
        .startGitHubConnect()
        .then((res) => replyRpc(id, res))
        .catch((err: unknown) => {
          const message = formatAsyncRpcError(err, "Could not start GitHub connection.")
          replyRpc(id, { ok: false, message, error: message })
        })
      return true

    case "cloudApi": {
      if (!rt.authVerified) {
        replyRpc(id, { ok: false, status: 401, error: "Not logged in." })
        return true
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
      return true
    }

    default:
      return false
  }
}
