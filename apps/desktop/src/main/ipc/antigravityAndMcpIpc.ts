// Firm reason: 6 (Electron main Antigravity delegate, centralized MCP registry/OAuth PKCE, and diff-comment IPC handlers #14345).
import { safeStorage, shell } from "electron"
import {
  ANTIGRAVITY_DELEGATE_API_KEY_SECRET_NAME,
  buildMcpOAuthAuthorizeUrl,
  createMcpOAuthPkceBinding,
  RECOMMENDED_LOCAL_MCP_CATALOG,
  syncExternalAgentDelegatesNamespace,
  verifyMcpOAuthCallbackBinding,
  type ManagedMcpTransportKind,
  type McpPkceStateBinding
} from "@openagentsinc/agent"
import { verifyArtifactFrameProcessIsolation } from "../security/artifactFrameAndTls.ts"
import type { DesktopPrefs } from "../storage.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"

const ANTIGRAVITY_PROVIDER_METHODS = new Set<string>([
  "delegateAntigravityGetStatus",
  "delegateAntigravitySetConfig",
  "delegateAntigravityInstallCli",
  "delegateAntigravityStartLogin",
  "delegateAntigravitySubmitLoginCode",
  "delegateAntigravityCancelLogin",
  "delegateAntigravitySetApiKey",
  "delegateAntigravityClearApiKey",
  "delegateAntigravityTest"
])

const MCP_AND_REVIEW_SESSION_METHODS = new Set<string>([
  "mcpListState",
  "mcpAddFromCatalog",
  "mcpUpsertServer",
  "mcpRemoveServer",
  "mcpSetRepoEnabled",
  "mcpStartOAuth",
  "mcpCompleteOAuth",
  "diffCommentsList",
  "diffCommentsAdd",
  "diffCommentsResolve",
  "artifactVerifyFrameIsolation"
])

const pendingMcpOAuthByState = new Map<string, McpPkceStateBinding>()

export const mcpTokenSecretKey = (serverId: string): string => `mcp.oauth.${serverId.trim()}`

export function isAntigravityProviderMethod(method: string): boolean {
  return ANTIGRAVITY_PROVIDER_METHODS.has(method)
}

export function isMcpOrReviewSessionMethod(method: string): boolean {
  return MCP_AND_REVIEW_SESSION_METHODS.has(method)
}

export function buildMcpStateSnapshot(ctx: IdeInvokeContext, repoRootOverride?: string) {
  const rt = ctx.ensureRuntime()
  const repoRoot =
    typeof repoRootOverride === "string" && repoRootOverride.trim().length > 0
      ? repoRootOverride.trim()
      : rt.activeCwd
  const servers = rt.mcpStore.listServers()
  const excludedServerIds = [...rt.mcpStore.getExcludedServerIdsForRepo(repoRoot)]
  const revision = rt.mcpStore.getRevision()
  return {
    repoRoot,
    servers,
    excludedServerIds,
    catalog: RECOMMENDED_LOCAL_MCP_CATALOG,
    revision,
    gatewayEndpoint:
      rt.sessionMcpHost.getPort() > 0
        ? `http://127.0.0.1:${rt.sessionMcpHost.getPort()}/mcp/gateway?repo=${encodeURIComponent(repoRoot)}`
        : null
  }
}

export async function handleAntigravityProviderInvoke(
  ctx: IdeInvokeContext,
  method: string,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()

  const broadcastAgyStatus = async (opts?: { forceQuotaRefresh?: boolean }) => {
    const status = await rt.antigravityDelegate.probe(opts)
    rt.antigravityDelegateStatus = status
    ctx.pushIdeEventToWeb({
      kind: "antigravity_delegate_status",
      antigravityDelegateStatus: status,
      prefs: rt.prefs
    })
    return status
  }

  switch (method) {
    case "delegateAntigravityGetStatus": {
      const status = await broadcastAgyStatus()
      return { ok: true, antigravityDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateAntigravitySetConfig": {
      const patch: Partial<DesktopPrefs> = {}
      const mut = patch as Record<string, unknown>
      if (typeof params["enabled"] === "boolean") {
        mut["antigravityDelegateEnabled"] = params["enabled"]
      }
      if (typeof params["binaryPath"] === "string") {
        mut["antigravityDelegateBinaryPath"] = params["binaryPath"].trim()
      }
      if (
        params["authMode"] === "oauth_personal" ||
        params["authMode"] === "oauth_business" ||
        params["authMode"] === "vertex_adc" ||
        params["authMode"] === "api_key"
      ) {
        mut["antigravityDelegateAuthMode"] = params["authMode"]
      }
      if (params["profileMode"] === "shared" || params["profileMode"] === "isolated") {
        mut["antigravityDelegateProfileMode"] = params["profileMode"]
      }
      if (typeof params["model"] === "string") {
        mut["antigravityDelegateModel"] = params["model"].trim()
      }
      if (
        params["effort"] === "low" ||
        params["effort"] === "medium" ||
        params["effort"] === "high" ||
        params["effort"] === "xhigh" ||
        params["effort"] === "max" ||
        params["effort"] === ""
      ) {
        mut["antigravityDelegateEffort"] = params["effort"]
      }
      if (
        params["executionMode"] === "default" ||
        params["executionMode"] === "accept-edits" ||
        params["executionMode"] === "auto" ||
        params["executionMode"] === "plan"
      ) {
        mut["antigravityDelegateExecutionMode"] = params["executionMode"]
      }
      if (typeof params["enableSandbox"] === "boolean") {
        mut["antigravityDelegateEnableSandbox"] = params["enableSandbox"]
      }
      if (typeof params["gcpProject"] === "string") {
        mut["antigravityDelegateGcpProject"] = params["gcpProject"].trim()
      }
      if (typeof params["gcpLocation"] === "string") {
        mut["antigravityDelegateGcpLocation"] = params["gcpLocation"].trim()
      }
      if (typeof params["shareMcpServers"] === "boolean") {
        mut["antigravityDelegateShareMcpServers"] = params["shareMcpServers"]
      }
      if (typeof params["worktreeByDefault"] === "boolean") {
        mut["antigravityDelegateWorktreeByDefault"] = params["worktreeByDefault"]
      }
      if (typeof params["autoResumeAfterUsageLimit"] === "boolean") {
        mut["antigravityDelegateAutoResumeAfterUsageLimit"] = params["autoResumeAfterUsageLimit"]
      }
      if (typeof params["disableTelemetry"] === "boolean") {
        mut["antigravityDelegateDisableTelemetry"] = params["disableTelemetry"]
      }

      rt.prefs = rt.store.savePrefs(patch)
      await syncExternalAgentDelegatesNamespace(rt.engine, {
        claude: rt.claudeDelegate,
        antigravity: rt.antigravityDelegate
      }).catch(() => undefined)
      const status = await broadcastAgyStatus()
      ctx.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      return { ok: true, antigravityDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateAntigravityInstallCli": {
      try {
        const status = await rt.antigravityDelegate.installCli()
        rt.antigravityDelegateStatus = status
        ctx.pushIdeEventToWeb({
          kind: "antigravity_delegate_status",
          antigravityDelegateStatus: status,
          prefs: rt.prefs
        })
        return {
          ok: status.installed,
          antigravityDelegateStatus: status,
          prefs: rt.prefs
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const status = rt.antigravityDelegate.getStatus()
        rt.antigravityDelegateStatus = status
        return {
          ok: false,
          error: msg,
          antigravityDelegateStatus: status,
          prefs: rt.prefs
        }
      }
    }

    case "delegateAntigravityStartLogin": {
      try {
        const started = await rt.antigravityDelegate.startLogin()
        rt.antigravityDelegateStatus = started.status
        ctx.pushIdeEventToWeb({
          kind: "antigravity_delegate_status",
          antigravityDelegateStatus: started.status,
          prefs: rt.prefs
        })
        return {
          ok: true,
          ...(started.authUrl ? { authorizeUrl: started.authUrl } : {}),
          antigravityDelegateStatus: started.status,
          prefs: rt.prefs
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const status = rt.antigravityDelegate.getStatus()
        return {
          ok: false,
          error: msg,
          antigravityDelegateStatus: status,
          prefs: rt.prefs
        }
      }
    }

    case "delegateAntigravitySubmitLoginCode": {
      const code = typeof params["code"] === "string" ? params["code"] : ""
      const submitted = rt.antigravityDelegate.submitLoginCode(code)
      const status = await broadcastAgyStatus({ forceQuotaRefresh: true })
      return {
        ok: submitted,
        ...(submitted ? {} : { error: "No active Antigravity OAuth sign-in session." }),
        antigravityDelegateStatus: status,
        prefs: rt.prefs
      }
    }

    case "delegateAntigravityCancelLogin": {
      rt.antigravityDelegate.cancelLogin()
      const status = await broadcastAgyStatus()
      return { ok: true, antigravityDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateAntigravitySetApiKey": {
      const trimmedKey = typeof params["apiKey"] === "string" ? params["apiKey"].trim() : ""
      if (trimmedKey.length > 0) {
        rt.store.setSecret(ANTIGRAVITY_DELEGATE_API_KEY_SECRET_NAME, trimmedKey, safeStorage)
      } else {
        rt.store.deleteSecret(ANTIGRAVITY_DELEGATE_API_KEY_SECRET_NAME)
      }
      const status = await broadcastAgyStatus({ forceQuotaRefresh: true })
      return { ok: true, antigravityDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateAntigravityClearApiKey": {
      rt.store.deleteSecret(ANTIGRAVITY_DELEGATE_API_KEY_SECRET_NAME)
      const status = await broadcastAgyStatus({ forceQuotaRefresh: true })
      return { ok: true, antigravityDelegateStatus: status, prefs: rt.prefs }
    }

    case "delegateAntigravityTest": {
      const status = await broadcastAgyStatus({ forceQuotaRefresh: true })
      return { ok: status.ready, antigravityDelegateStatus: status, prefs: rt.prefs }
    }

    default:
      return { ok: false, error: `Unknown Antigravity method: ${method}` }
  }
}

export async function handleMcpOrReviewSessionInvoke(
  ctx: IdeInvokeContext,
  method: string,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()

  const broadcastMcpState = (repoRootOverride?: string) => {
    const mcpState = buildMcpStateSnapshot(ctx, repoRootOverride)
    ctx.pushIdeEventToWeb({ kind: "mcp_state", mcpState })
    return mcpState
  }

  switch (method) {
    case "mcpListState": {
      const repoRoot = typeof params["repoRoot"] === "string" ? params["repoRoot"] : undefined
      return { ok: true, mcpState: buildMcpStateSnapshot(ctx, repoRoot) }
    }

    case "mcpAddFromCatalog": {
      const catalogId = typeof params["catalogId"] === "string" ? params["catalogId"].trim() : ""
      if (!catalogId) return { ok: false, error: "catalogId is required." }
      try {
        const { server } = rt.mcpStore.addFromCatalog(catalogId)
        const mcpState = broadcastMcpState()
        return { ok: true, server, mcpState }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    case "mcpUpsertServer": {
      const name = typeof params["name"] === "string" ? params["name"].trim() : ""
      if (!name) return { ok: false, error: "MCP server name is required." }
      const rawTransport = params["transport"]
      const transport: ManagedMcpTransportKind =
        rawTransport === "stdio" || rawTransport === "sse" ? rawTransport : "http"
      const args = Array.isArray(params["args"])
        ? params["args"].filter((a): a is string => typeof a === "string")
        : undefined
      try {
        const { server } = rt.mcpStore.upsertServer({
          ...(typeof params["id"] === "string" && params["id"].trim()
            ? { id: params["id"].trim() }
            : {}),
          name,
          ...(typeof params["displayName"] === "string" && params["displayName"].trim()
            ? { displayName: params["displayName"].trim() }
            : {}),
          transport,
          ...(typeof params["command"] === "string" ? { command: params["command"] } : {}),
          ...(args ? { args } : {}),
          ...(typeof params["url"] === "string" ? { url: params["url"] } : {}),
          ...(typeof params["enabled"] === "boolean" ? { enabled: params["enabled"] } : {})
        })
        if (typeof params["accessToken"] === "string" && params["accessToken"].trim().length > 0) {
          rt.store.setSecret(mcpTokenSecretKey(server.id), params["accessToken"].trim(), safeStorage)
          rt.mcpStore.upsertServer({
            id: server.id,
            name: server.name,
            transport: server.transport,
            hasAccessToken: true
          })
        }
        const mcpState = broadcastMcpState()
        return { ok: true, server: rt.mcpStore.getServer(server.id) ?? server, mcpState }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    case "mcpRemoveServer": {
      const serverId = typeof params["serverId"] === "string" ? params["serverId"].trim() : ""
      if (!serverId) return { ok: false, error: "serverId is required." }
      rt.store.deleteSecret(mcpTokenSecretKey(serverId))
      const res = rt.mcpStore.removeServer(serverId)
      const mcpState = broadcastMcpState()
      return { ok: res.ok, mcpState }
    }

    case "mcpSetRepoEnabled": {
      const serverId = typeof params["serverId"] === "string" ? params["serverId"].trim() : ""
      const enabled = params["enabled"] !== false
      const repoRoot =
        typeof params["repoRoot"] === "string" && params["repoRoot"].trim().length > 0
          ? params["repoRoot"].trim()
          : rt.activeCwd
      if (!serverId) return { ok: false, error: "serverId is required." }
      rt.mcpStore.setServerEnabledForRepo({ repoRoot, serverId, enabled })
      const mcpState = broadcastMcpState(repoRoot)
      return { ok: true, mcpState }
    }

    case "mcpStartOAuth": {
      const serverId = typeof params["serverId"] === "string" ? params["serverId"].trim() : ""
      const srv = rt.mcpStore.getServer(serverId)
      if (!srv) return { ok: false, error: "MCP server not found." }
      const authorizationEndpoint =
        typeof params["authorizationEndpoint"] === "string" && params["authorizationEndpoint"].trim()
          ? params["authorizationEndpoint"].trim()
          : srv.oauth?.authorizationEndpoint
      const clientId =
        typeof params["clientId"] === "string" && params["clientId"].trim()
          ? params["clientId"].trim()
          : srv.oauth?.clientId ?? "openagents-desktop"
      const redirectUri =
        typeof params["redirectUri"] === "string" && params["redirectUri"].trim()
          ? params["redirectUri"].trim()
          : "http://127.0.0.1:45891/oauth/callback"
      const organizationId =
        typeof params["organizationId"] === "string" && params["organizationId"].trim()
          ? params["organizationId"].trim()
          : null
      const userId =
        rt.authManager.currentSession?.workosUserId ??
        rt.authManager.currentSession?.accountId ??
        null

      if (!authorizationEndpoint) {
        return {
          ok: false,
          error: "Configure an HTTPS OAuth authorization endpoint or paste a personal token."
        }
      }
      try {
        const binding = createMcpOAuthPkceBinding({
          serverId: srv.id,
          organizationId,
          userId,
          redirectUri
        })
        const authorizeUrl = buildMcpOAuthAuthorizeUrl({
          authorizationEndpoint,
          clientId,
          scopes: srv.oauth?.scopes,
          binding
        })
        pendingMcpOAuthByState.set(binding.state, binding)
        if (params["openBrowser"] !== false && process.env["SSH_CONNECTION"] !== "1") {
          await shell.openExternal(authorizeUrl)
        }
        return {
          ok: true,
          state: binding.state,
          authorizeUrl,
          codeChallenge: binding.codeChallenge
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    case "mcpCompleteOAuth": {
      const returnedState = typeof params["state"] === "string" ? params["state"].trim() : ""
      const accessToken =
        typeof params["accessToken"] === "string" ? params["accessToken"].trim() : ""
      const expectedOrgId =
        typeof params["expectedOrganizationId"] === "string"
          ? params["expectedOrganizationId"].trim() || null
          : undefined
      const binding = pendingMcpOAuthByState.get(returnedState)
      if (!binding) {
        return { ok: false, error: "Unknown or expired MCP OAuth state." }
      }
      try {
        verifyMcpOAuthCallbackBinding({
          binding,
          returnedState,
          ...(expectedOrgId !== undefined ? { expectedOrganizationId: expectedOrgId } : {}),
          expectedUserId:
            rt.authManager.currentSession?.workosUserId ??
            rt.authManager.currentSession?.accountId ??
            null
        })
        pendingMcpOAuthByState.delete(returnedState)
        if (accessToken.length > 0) {
          rt.store.setSecret(mcpTokenSecretKey(binding.serverId), accessToken, safeStorage)
          const existing = rt.mcpStore.getServer(binding.serverId)
          if (existing) {
            rt.mcpStore.upsertServer({
              id: existing.id,
              name: existing.name,
              transport: existing.transport,
              hasAccessToken: true
            })
          }
        }
        const mcpState = broadcastMcpState()
        return { ok: true, serverId: binding.serverId, mcpState }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    case "diffCommentsList": {
      const repoRoot =
        typeof params["repoRoot"] === "string" && params["repoRoot"].trim()
          ? params["repoRoot"].trim()
          : rt.activeCwd
      const includeResolved = params["includeResolved"] === true
      const comments = rt.mcpStore.listDiffComments({ repoRoot, includeResolved })
      return { ok: true, comments }
    }

    case "diffCommentsAdd": {
      const repoRoot =
        typeof params["repoRoot"] === "string" && params["repoRoot"].trim()
          ? params["repoRoot"].trim()
          : rt.activeCwd
      const filePath = typeof params["filePath"] === "string" ? params["filePath"].trim() : ""
      const body = typeof params["body"] === "string" ? params["body"].trim() : ""
      const line = typeof params["line"] === "number" ? params["line"] : 1
      if (!filePath || !body) {
        return { ok: false, error: "filePath and body are required." }
      }
      const comment = rt.mcpStore.addDiffComment({
        repoRoot,
        filePath,
        line,
        side: params["side"] === "LEFT" ? "LEFT" : "RIGHT",
        body,
        author: "user",
        authorName: rt.authManager.currentSession?.email ?? "You"
      })
      const comments = rt.mcpStore.listDiffComments({ repoRoot })
      ctx.pushIdeEventToWeb({ kind: "diff_comments_updated", repoRoot, comments })
      return { ok: true, comment, comments }
    }

    case "diffCommentsResolve": {
      const commentId = typeof params["commentId"] === "string" ? params["commentId"].trim() : ""
      const resolved = params["resolved"] !== false
      const ok = rt.mcpStore.resolveDiffComment(commentId, resolved)
      const comments = rt.mcpStore.listDiffComments({ repoRoot: rt.activeCwd })
      ctx.pushIdeEventToWeb({
        kind: "diff_comments_updated",
        repoRoot: rt.activeCwd,
        comments
      })
      return { ok, comments }
    }

    case "artifactVerifyFrameIsolation": {
      const frameProcessId =
        typeof params["frameProcessId"] === "number" ? params["frameProcessId"] : 0
      const appPageProcessId =
        typeof params["appPageProcessId"] === "number" ? params["appPageProcessId"] : 0
      const artifactSubpath =
        typeof params["artifactSubpath"] === "string"
          ? params["artifactSubpath"]
          : typeof params["artifactHtmlPath"] === "string"
            ? params["artifactHtmlPath"]
            : ""
      const decision = verifyArtifactFrameProcessIsolation({
        frameProcessId,
        appPageProcessId,
        workspaceDir: rt.activeCwd,
        artifactSubpath
      })
      return { ok: decision.ok, decision }
    }

    default:
      return { ok: false, error: `Unknown MCP/review method: ${method}` }
  }
}
