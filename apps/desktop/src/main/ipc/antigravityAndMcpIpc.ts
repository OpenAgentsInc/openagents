// Firm reason: 6 (Electron main Antigravity delegate, centralized MCP registry/OAuth PKCE, and diff-comment IPC handlers #14345).
import http from "node:http"
import type { AddressInfo } from "node:net"
import { safeStorage, shell } from "electron"
import {
  ANTIGRAVITY_DELEGATE_API_KEY_SECRET_NAME,
  buildMcpOAuthAuthorizeUrl,
  createMcpOAuthPkceBinding,
  discoverAndRegisterMcpOAuth,
  mcpServerNeedsAuth,
  normalizeLegacyMcpServerUrl,
  RECOMMENDED_LOCAL_MCP_CATALOG,
  syncExternalAgentDelegatesNamespace,
  verifyMcpOAuthCallbackBinding,
  type ManagedMcpOAuthMetadata,
  type ManagedMcpTransportKind,
  type McpPkceStateBinding
} from "@openagentsinc/agent"
import {
  DEFAULT_MCP_OAUTH_CLIENT_ID,
  exchangeMcpOAuthAuthorizationCode
} from "@openagentsinc/agent/mcp/sessionMcpHost.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { ImportDiscoveredMcpServerItem, McpSecretCipher } from "../mcp/desktopMcpStore.ts"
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
  "discoverImportableMcpServers",
  "mcpDiscoverImportableServers",
  "importDiscoveredMcpServers",
  "mcpImportDiscoveredServers",
  "diffCommentsList",
  "diffCommentsAdd",
  "diffCommentsResolve",
  "artifactVerifyFrameIsolation"
])

const getAvailableSafeCipher = (): McpSecretCipher | undefined =>
  safeStorage && typeof safeStorage.isEncryptionAvailable === "function"
    ? safeStorage
    : undefined

const asStringRecord = (val: unknown): Record<string, string> | undefined => {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v
  }
  return Object.keys(out).length > 0 ? out : undefined
}

const parseOAuthMetadataParam = (val: unknown): ManagedMcpOAuthMetadata | undefined => {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return undefined
  const raw = val as Record<string, unknown>
  const scopes = Array.isArray(raw["scopes"])
    ? raw["scopes"].filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    : undefined
  return {
    ...(typeof raw["issuer"] === "string" && raw["issuer"].trim()
      ? { issuer: raw["issuer"].trim() }
      : {}),
    ...(typeof raw["authorizationEndpoint"] === "string" && raw["authorizationEndpoint"].trim()
      ? { authorizationEndpoint: raw["authorizationEndpoint"].trim() }
      : {}),
    ...(typeof raw["tokenEndpoint"] === "string" && raw["tokenEndpoint"].trim()
      ? { tokenEndpoint: raw["tokenEndpoint"].trim() }
      : {}),
    ...(typeof raw["clientId"] === "string" && raw["clientId"].trim()
      ? { clientId: raw["clientId"].trim() }
      : {}),
    ...(scopes ? { scopes } : {})
  }
}

export function discoverImportableMcpServers(
  ctx: IdeInvokeContext,
  params: Record<string, unknown> = {}
) {
  const rt = ctx.ensureRuntime()
  const workspaceDir =
    typeof params["workspaceDir"] === "string" && params["workspaceDir"].trim().length > 0
      ? params["workspaceDir"].trim()
      : typeof params["repoRoot"] === "string" && params["repoRoot"].trim().length > 0
        ? params["repoRoot"].trim()
        : rt.activeCwd
  const homeDir =
    typeof params["homeDir"] === "string" && params["homeDir"].trim().length > 0
      ? params["homeDir"].trim()
      : undefined
  const geminiHome =
    typeof params["geminiHome"] === "string" && params["geminiHome"].trim().length > 0
      ? params["geminiHome"].trim()
      : undefined
  const includeAlreadyManaged = params["includeAlreadyManaged"] !== false

  const servers = rt.mcpStore.discoverImportableMcpServers({
    workspaceDir,
    ...(homeDir ? { homeDir } : {}),
    ...(geminiHome ? { geminiHome } : {}),
    includeAlreadyManaged
  })
  return {
    ok: true,
    servers,
    mcpState: buildMcpStateSnapshot(ctx, workspaceDir)
  }
}

export function importDiscoveredMcpServers(
  ctx: IdeInvokeContext,
  params: Record<string, unknown>
) {
  const rt = ctx.ensureRuntime()
  const cipher = getAvailableSafeCipher()
  const rawItems = Array.isArray(params["servers"]) ? params["servers"] : []
  const items: Array<ImportDiscoveredMcpServerItem> = rawItems.filter(
    (entry): entry is ImportDiscoveredMcpServerItem =>
      typeof entry === "object" && entry !== null && !Array.isArray(entry)
  )

  const res = rt.mcpStore.importDiscoveredMcpServers({
    servers: items,
    cipher,
    onStoreExternalSecret: (secretKey, value) => {
      rt.store.setSecret(secretKey, value, cipher)
    }
  })

  rt.sessionMcpHost?.revokeAllOnPolicyChange?.()
  const mcpState = buildMcpStateSnapshot(ctx)
  ctx.pushIdeEventToWeb({ kind: "mcp_state", mcpState })
  return {
    ok: true,
    imported: res.imported,
    skipped: res.skipped,
    revision: res.revision,
    mcpState
  }
}

const pendingMcpOAuthByState = new Map<string, McpPkceStateBinding>()
const DEFAULT_MCP_OAUTH_CALLBACK_PORT = 45891
const DEFAULT_MCP_OAUTH_CALLBACK_PATH = "/oauth/callback"

interface ActiveMcpOAuthCallbackServer {
  readonly server: http.Server
  readonly port: number
  readonly redirectUri: string
  readonly timer: ReturnType<typeof setTimeout>
  readonly close: () => void
}

let activeMcpOAuthCallbackServer: ActiveMcpOAuthCallbackServer | null = null

const closeActiveMcpOAuthCallbackServer = () => {
  if (!activeMcpOAuthCallbackServer) return
  const current = activeMcpOAuthCallbackServer
  activeMcpOAuthCallbackServer = null
  clearTimeout(current.timer)
  try {
    current.server.closeAllConnections?.()
    current.server.close()
  } catch {
    // Ignore close errors on already-closed servers.
  }
}

const escapeHtml = (raw: string): string =>
  raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")

const renderMcpOAuthResultHtml = (title: string, detail: string, ok: boolean): string =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0a0a;color:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,sans-serif}main{max-width:420px;padding:28px 32px;border:1px solid #262626;border-radius:16px;background:#141414}h1{margin:0 0 8px;font-size:16px;font-weight:600;color:${ok ? "#f5f5f5" : "#f87171"}}p{margin:0;font-size:13px;line-height:1.5;color:#a3a3a3}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></main></body></html>`

const completeMcpOAuthBinding = async (
  ctx: IdeInvokeContext,
  opts: {
    readonly state: string
    readonly code?: string | undefined
    readonly accessToken?: string | undefined
    readonly tokenEndpoint?: string | undefined
    readonly clientId?: string | undefined
    readonly expectedOrganizationId?: string | null | undefined
  }
): Promise<Record<string, unknown>> => {
  const rt = ctx.ensureRuntime()
  const returnedState = opts.state.trim()
  let accessToken = (opts.accessToken ?? "").trim()
  const code = (opts.code ?? "").trim()
  const binding = pendingMcpOAuthByState.get(returnedState)
  if (!binding) {
    return { ok: false, error: "Unknown or expired MCP OAuth state." }
  }
  try {
    const expectedUserId =
      rt.authManager.currentSession?.workosUserId ??
      rt.authManager.currentSession?.accountId ??
      null
    const existing = rt.mcpStore.getServer(binding.serverId)
    const cipher = getAvailableSafeCipher()
    let refreshToken: string | undefined
    let expiresAtMs: number | undefined
    let grantedScopes: ReadonlyArray<string> | undefined

    if (!accessToken && code) {
      const storedClientSecret =
        rt.mcpStore.getServerSecret({
          serverId: binding.serverId,
          kind: "oauth_client_secret",
          key: "client_secret",
          cipher
        }) ?? undefined
      const exchanged = await exchangeMcpOAuthAuthorizationCode({
        server: existing ?? undefined,
        binding,
        code,
        returnedState,
        ...(opts.tokenEndpoint ? { tokenEndpoint: opts.tokenEndpoint } : {}),
        ...(opts.clientId ? { clientId: opts.clientId } : {}),
        ...(storedClientSecret ? { clientSecret: storedClientSecret } : {}),
        ...(opts.expectedOrganizationId !== undefined
          ? { expectedOrganizationId: opts.expectedOrganizationId }
          : {}),
        expectedUserId
      })
      accessToken = exchanged.accessToken
      refreshToken = exchanged.refreshToken
      expiresAtMs = exchanged.expiresAtMs
      grantedScopes = exchanged.scopes
    } else {
      verifyMcpOAuthCallbackBinding({
        binding,
        returnedState,
        ...(opts.expectedOrganizationId !== undefined
          ? { expectedOrganizationId: opts.expectedOrganizationId }
          : {}),
        expectedUserId
      })
    }

    pendingMcpOAuthByState.delete(returnedState)
    if (accessToken.length > 0) {
      rt.store.setSecret(mcpTokenSecretKey(binding.serverId), accessToken, cipher)
      rt.mcpStore.setServerSecret({
        serverId: binding.serverId,
        kind: "token",
        key: "access_token",
        value: accessToken,
        cipher
      })
      if (refreshToken) {
        rt.mcpStore.setServerSecret({
          serverId: binding.serverId,
          kind: "token",
          key: "refresh_token",
          value: refreshToken,
          cipher
        })
      }
      if (existing) {
        rt.mcpStore.upsertServer({
          id: existing.id,
          name: existing.name,
          transport: existing.transport,
          hasAccessToken: true,
          oauth: {
            ...existing.oauth,
            ...(grantedScopes && grantedScopes.length > 0 ? { scopes: grantedScopes } : {}),
            connectedAtMs: Date.now(),
            ...(expiresAtMs !== undefined ? { expiresAtMs } : {})
          },
          cipher
        })
      }
      rt.sessionMcpHost?.clearSignInRequired?.(binding.serverId)
      rt.sessionMcpHost?.revokeServerRelays?.(binding.serverId)
    }
    syncDesktopMcpServersToEngine(rt)
    const mcpState = buildMcpStateSnapshot(ctx)
    ctx.pushIdeEventToWeb({ kind: "mcp_state", mcpState })
    return { ok: true, serverId: binding.serverId, mcpState }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

const listenLoopbackServer = (server: http.Server, port: number): Promise<number> =>
  new Promise<number>((resolve, reject) => {
    const onError = (err: Error) => {
      server.removeListener("listening", onListening)
      reject(err)
    }
    const onListening = () => {
      server.removeListener("error", onError)
      const addr = server.address() as AddressInfo | null
      resolve(addr?.port ?? port)
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, "127.0.0.1")
  })

const startMcpOAuthCallbackServer = async (
  ctx: IdeInvokeContext,
  displayName: string
): Promise<ActiveMcpOAuthCallbackServer> => {
  closeActiveMcpOAuthCallbackServer()

  let boundPort = 0
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${boundPort || DEFAULT_MCP_OAUTH_CALLBACK_PORT}`)
    if (reqUrl.pathname === "/favicon.ico") {
      res.writeHead(204, { "cache-control": "no-store" })
      res.end()
      return
    }
    const isGet = !req.method || req.method.toUpperCase() === "GET"
    if (!isGet || reqUrl.pathname !== DEFAULT_MCP_OAUTH_CALLBACK_PATH) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" })
      res.end("Not found.")
      return
    }

    const oauthError = reqUrl.searchParams.get("error")?.trim()
    const oauthErrorDesc = reqUrl.searchParams.get("error_description")?.trim()
    const state = reqUrl.searchParams.get("state")?.trim() ?? ""
    const code = reqUrl.searchParams.get("code")?.trim() ?? ""

    if (oauthError) {
      if (state) pendingMcpOAuthByState.delete(state)
      res.writeHead(400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
      res.end(
        renderMcpOAuthResultHtml(
          `Could not connect ${displayName}`,
          oauthErrorDesc || `Authorization failed (${oauthError}). You can close this tab and try again in OpenAgents.`,
          false
        )
      )
      closeActiveMcpOAuthCallbackServer()
      return
    }

    if (!state || !code) {
      res.writeHead(400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
      res.end(
        renderMcpOAuthResultHtml(
          "Missing OAuth callback parameters",
          "The authorization callback did not include a code and state parameter.",
          false
        )
      )
      return
    }

    void completeMcpOAuthBinding(ctx, { state, code }).then((result) => {
      if (result["ok"] === true) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
        res.end(
          renderMcpOAuthResultHtml(
            `${displayName} connected`,
            "You can close this tab and return to OpenAgents.",
            true
          )
        )
      } else {
        const msg =
          typeof result["error"] === "string" && result["error"].trim()
            ? result["error"].trim()
            : "OAuth token exchange failed."
        res.writeHead(400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
        res.end(renderMcpOAuthResultHtml(`Could not connect ${displayName}`, msg, false))
      }
      closeActiveMcpOAuthCallbackServer()
    })
  })

  try {
    boundPort = await listenLoopbackServer(server, DEFAULT_MCP_OAUTH_CALLBACK_PORT)
  } catch {
    boundPort = await listenLoopbackServer(server, 0)
  }

  const redirectUri = `http://127.0.0.1:${boundPort}${DEFAULT_MCP_OAUTH_CALLBACK_PATH}`
  const timer = setTimeout(() => {
    closeActiveMcpOAuthCallbackServer()
  }, 10 * 60_000)
  timer.unref?.()

  const handle: ActiveMcpOAuthCallbackServer = {
    server,
    port: boundPort,
    redirectUri,
    timer,
    close: closeActiveMcpOAuthCallbackServer
  }
  activeMcpOAuthCallbackServer = handle
  return handle
}

export const mcpTokenSecretKey = (serverId: string): string => `mcp.oauth.${serverId.trim()}`

export function isAntigravityProviderMethod(method: string): boolean {
  return ANTIGRAVITY_PROVIDER_METHODS.has(method)
}

export function isMcpOrReviewSessionMethod(method: string): boolean {
  return MCP_AND_REVIEW_SESSION_METHODS.has(method)
}

export function syncDesktopMcpServersToEngine(
  rt: {
    readonly activeCwd: string
    readonly sessionMcpHost?: {
      readonly getPort?: () => number
      readonly getOpenCodeMcpDeclarationsForWorkspace?: (opts?: {
        readonly repoRoot?: string | undefined
      }) => ReadonlyArray<never> | ReadonlyArray<unknown>
    } | null
    readonly engine?: {
      readonly syncManagedMcpServers?: (servers: never) => Promise<unknown>
    } | null
  },
  repoRootOverride?: string
): void {
  const host = rt.sessionMcpHost
  const engine = rt.engine
  if (!host?.getOpenCodeMcpDeclarationsForWorkspace || !engine?.syncManagedMcpServers) return
  if (typeof host.getPort === "function" && host.getPort() <= 0) return
  const repoRoot =
    typeof repoRootOverride === "string" && repoRootOverride.trim().length > 0
      ? repoRootOverride.trim()
      : rt.activeCwd
  const declarations = host.getOpenCodeMcpDeclarationsForWorkspace({ repoRoot })
  void engine.syncManagedMcpServers(declarations as never).catch((err) => {
    recordNonFatalError("desktop/mcp-ipc", err, "sync-managed-mcp-servers")
  })
}

export function buildMcpStateSnapshot(ctx: IdeInvokeContext, repoRootOverride?: string) {
  const rt = ctx.ensureRuntime()
  const repoRoot =
    typeof repoRootOverride === "string" && repoRootOverride.trim().length > 0
      ? repoRootOverride.trim()
      : rt.activeCwd
  const servers = rt.mcpStore.listServers().map((s) => ({
    ...s,
    needsAuth: mcpServerNeedsAuth(s)
  }))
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
        ...(submitted ? {} : { error: "No active Antigravity login session." }),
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
    syncDesktopMcpServersToEngine(rt, repoRootOverride)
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
      const headers = asStringRecord(params["headers"])
      const env = asStringRecord(params["env"])
      const oauth = parseOAuthMetadataParam(params["oauth"])
      const cipher = getAvailableSafeCipher()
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
          ...(headers ? { headers } : {}),
          ...(env ? { env } : {}),
          ...(oauth ? { oauth } : {}),
          ...(typeof params["enabled"] === "boolean" ? { enabled: params["enabled"] } : {}),
          cipher
        })
        if (typeof params["accessToken"] === "string" && params["accessToken"].trim().length > 0) {
          const cleanToken = params["accessToken"].trim()
          rt.store.setSecret(mcpTokenSecretKey(server.id), cleanToken, cipher)
          rt.mcpStore.setServerSecret({
            serverId: server.id,
            kind: "token",
            key: "access_token",
            value: cleanToken,
            cipher
          })
          rt.mcpStore.upsertServer({
            id: server.id,
            name: server.name,
            transport: server.transport,
            hasAccessToken: true,
            cipher
          })
        }
        rt.sessionMcpHost?.revokeServerRelays?.(server.id)
        const mcpState = broadcastMcpState()
        return { ok: true, server: rt.mcpStore.getServer(server.id) ?? server, mcpState }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    case "mcpRemoveServer": {
      const serverId = typeof params["serverId"] === "string" ? params["serverId"].trim() : ""
      if (!serverId) return { ok: false, error: "serverId is required." }
      rt.sessionMcpHost?.revokeServerRelays?.(serverId)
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
      rt.sessionMcpHost?.revokeAllOnPolicyChange?.()
      const mcpState = broadcastMcpState(repoRoot)
      return { ok: true, mcpState }
    }

    case "discoverImportableMcpServers":
    case "mcpDiscoverImportableServers": {
      return discoverImportableMcpServers(ctx, params)
    }

    case "importDiscoveredMcpServers":
    case "mcpImportDiscoveredServers": {
      return importDiscoveredMcpServers(ctx, params)
    }

    case "mcpStartOAuth": {
      const serverId = typeof params["serverId"] === "string" ? params["serverId"].trim() : ""
      let srv = rt.mcpStore.getServer(serverId)
      if (!srv) return { ok: false, error: "MCP server not found." }

      const normalized = normalizeLegacyMcpServerUrl(srv.url, srv.transport)
      if (normalized.upgraded && normalized.url) {
        rt.mcpStore.upsertServer({
          id: srv.id,
          name: srv.name,
          displayName: srv.displayName,
          transport: normalized.transport,
          url: normalized.url,
          enabled: srv.enabled,
          catalogId: srv.catalogId
        })
        srv = rt.mcpStore.getServer(srv.id) ?? srv
      }

      const explicitAuthEndpoint =
        typeof params["authorizationEndpoint"] === "string" && params["authorizationEndpoint"].trim()
          ? params["authorizationEndpoint"].trim()
          : undefined
      const explicitTokenEndpoint =
        typeof params["tokenEndpoint"] === "string" && params["tokenEndpoint"].trim()
          ? params["tokenEndpoint"].trim()
          : undefined
      const explicitClientId =
        typeof params["clientId"] === "string" && params["clientId"].trim()
          ? params["clientId"].trim()
          : undefined
      let authorizationEndpoint = explicitAuthEndpoint ?? srv.oauth?.authorizationEndpoint
      let tokenEndpoint = explicitTokenEndpoint ?? srv.oauth?.tokenEndpoint
      let issuer = srv.oauth?.issuer
      let registrationEndpoint = srv.oauth?.registrationEndpoint
      let resourceUri = srv.oauth?.resourceUri
      let clientId = explicitClientId ?? srv.oauth?.clientId ?? DEFAULT_MCP_OAUTH_CLIENT_ID
      let scopes = Array.isArray(params["scopes"])
        ? params["scopes"].filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : srv.oauth?.scopes
      const explicitRedirectUri =
        typeof params["redirectUri"] === "string" && params["redirectUri"].trim()
          ? params["redirectUri"].trim()
          : undefined
      const organizationId =
        typeof params["organizationId"] === "string" && params["organizationId"].trim()
          ? params["organizationId"].trim()
          : null
      const userId =
        rt.authManager.currentSession?.workosUserId ??
        rt.authManager.currentSession?.accountId ??
        null

      const shouldStartCallbackServer =
        params["startCallbackServer"] === true ||
        (explicitRedirectUri === undefined && params["openBrowser"] !== false)

      let callbackServer: ActiveMcpOAuthCallbackServer | null = null
      let redirectUri =
        explicitRedirectUri ?? `http://127.0.0.1:${DEFAULT_MCP_OAUTH_CALLBACK_PORT}${DEFAULT_MCP_OAUTH_CALLBACK_PATH}`

      try {
        if (shouldStartCallbackServer) {
          callbackServer = await startMcpOAuthCallbackServer(ctx, srv.displayName || srv.name)
          redirectUri = callbackServer.redirectUri
        }

        const needsDiscovery =
          Boolean(srv.url) &&
          (!authorizationEndpoint ||
            !tokenEndpoint ||
            (clientId === DEFAULT_MCP_OAUTH_CLIENT_ID && !explicitClientId) ||
            (srv.oauth?.redirectUri !== undefined &&
              srv.oauth.redirectUri !== redirectUri &&
              !explicitClientId))

        let discoveredClientSecret: string | undefined
        if (needsDiscovery && srv.url) {
          const discovered = await discoverAndRegisterMcpOAuth({
            resourceUrl: srv.url,
            redirectUri,
            existingOAuth: srv.oauth,
            clientId: explicitClientId,
            scopes
          })
          issuer = discovered.issuer
          authorizationEndpoint = discovered.authorizationEndpoint
          tokenEndpoint = discovered.tokenEndpoint
          registrationEndpoint = discovered.registrationEndpoint
          resourceUri = discovered.resourceUri
          clientId = discovered.clientId
          discoveredClientSecret = discovered.clientSecret
          scopes = discovered.scopes
        }

        if (!authorizationEndpoint) {
          callbackServer?.close()
          return {
            ok: false,
            error: "Configure an HTTPS OAuth authorization endpoint or paste a personal token."
          }
        }

        const cipher = getAvailableSafeCipher()
        if (discoveredClientSecret) {
          rt.mcpStore.setServerSecret({
            serverId: srv.id,
            kind: "oauth_client_secret",
            key: "client_secret",
            value: discoveredClientSecret,
            cipher
          })
        }

        if (
          needsDiscovery ||
          typeof params["clientId"] === "string" ||
          typeof params["authorizationEndpoint"] === "string" ||
          typeof params["tokenEndpoint"] === "string" ||
          Array.isArray(params["scopes"])
        ) {
          rt.mcpStore.upsertServer({
            id: srv.id,
            name: srv.name,
            transport: srv.transport,
            oauth: {
              ...srv.oauth,
              ...(issuer ? { issuer } : {}),
              authorizationEndpoint,
              ...(tokenEndpoint ? { tokenEndpoint } : {}),
              ...(registrationEndpoint ? { registrationEndpoint } : {}),
              redirectUri,
              ...(resourceUri ? { resourceUri } : {}),
              clientId,
              ...(discoveredClientSecret ? { hasClientSecret: true } : {}),
              ...(scopes ? { scopes } : {})
            },
            cipher
          })
        }
        const binding = createMcpOAuthPkceBinding({
          serverId: srv.id,
          organizationId,
          userId,
          redirectUri,
          resource: resourceUri
        })
        const authorizeUrl = buildMcpOAuthAuthorizeUrl({
          server: rt.mcpStore.getServer(srv.id) ?? srv,
          authorizationEndpoint,
          clientId,
          scopes,
          resource: resourceUri,
          binding
        })
        pendingMcpOAuthByState.set(binding.state, binding)
        if (params["openBrowser"] !== false && process.env["SSH_CONNECTION"] !== "1") {
          await shell.openExternal(authorizeUrl)
        }
        const mcpState = broadcastMcpState()
        return {
          ok: true,
          state: binding.state,
          clientId,
          authorizeUrl,
          redirectUri,
          codeChallenge: binding.codeChallenge,
          mcpState
        }
      } catch (err) {
        callbackServer?.close()
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    case "mcpCompleteOAuth": {
      const returnedState = typeof params["state"] === "string" ? params["state"].trim() : ""
      const accessToken =
        typeof params["accessToken"] === "string" ? params["accessToken"].trim() : undefined
      const code = typeof params["code"] === "string" ? params["code"].trim() : undefined
      const expectedOrgId =
        typeof params["expectedOrganizationId"] === "string"
          ? params["expectedOrganizationId"].trim() || null
          : undefined
      return completeMcpOAuthBinding(ctx, {
        state: returnedState,
        code,
        accessToken,
        ...(typeof params["tokenEndpoint"] === "string"
          ? { tokenEndpoint: params["tokenEndpoint"] }
          : {}),
        ...(typeof params["clientId"] === "string" ? { clientId: params["clientId"] } : {}),
        ...(expectedOrgId !== undefined ? { expectedOrganizationId: expectedOrgId } : {})
      })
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
