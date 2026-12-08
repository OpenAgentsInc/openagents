// Firm reason: 6 (Vitest suite verifying Wave T3-N2 DesktopMcpStore encrypted secret vault, read-only local MCP discovery/import IPC, custom OAuth clientId code exchange, and SessionMcpHost /mcp/up/<serverId> revocation #14417).
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it, vi } from "vitest"

const TEST_SAFE_STORAGE_KEY = randomBytes(32)

function testSafeStorageEncrypt(plainText: string): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", TEST_SAFE_STORAGE_KEY, iv)
  const enc = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, enc])
}

function testSafeStorageDecrypt(blob: Buffer): string {
  const iv = blob.subarray(0, 12)
  const tag = blob.subarray(12, 28)
  const enc = blob.subarray(28)
  const decipher = createDecipheriv("aes-256-gcm", TEST_SAFE_STORAGE_KEY, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8")
}

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getVersion: () => "1.0.0-test",
    getPath: (name: string) => path.join(os.tmpdir(), `oa-test-${name}`),
    isReady: () => false,
    whenReady: () => new Promise(() => {})
  },
  BrowserWindow: class {},
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  Notification: { isSupported: () => false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => testSafeStorageEncrypt(s),
    decryptString: (b: Buffer) => testSafeStorageDecrypt(b)
  },
  shell: { openExternal: vi.fn(), openPath: vi.fn(), showItemInFolder: vi.fn() }
}))

import { SessionMcpHost, type HostControlMcpBackend } from "@openagentsinc/agent"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import {
  handleMcpOrReviewSessionInvoke,
  isMcpOrReviewSessionMethod,
  mcpTokenSecretKey
} from "./ipc/antigravityAndMcpIpc.ts"
import type { IdeInvokeContext } from "./ipc/ipcTypes.ts"
import { DesktopMcpStore, type McpSecretCipher } from "./mcp/desktopMcpStore.ts"

const testCipher: McpSecretCipher = {
  isEncryptionAvailable: () => true,
  encryptString: testSafeStorageEncrypt,
  decryptString: testSafeStorageDecrypt
}

function makeStubHostBackend(workspacePath: string): HostControlMcpBackend {
  return {
    whoAmI: async () => ({
      userId: "usr_desk",
      email: "desk@openagents.com",
      organizationId: "org_desk",
      hostName: "mac",
      platform: "darwin",
      activeWorkspacePath: workspacePath
    }),
    listRepositories: async () => [],
    listModels: async () => [],
    listWorkspaces: async () => [],
    getWorkspaces: async () => [],
    createWorkspace: async (input) => ({
      workspace: {
        id: workspacePath,
        name: input.name,
        path: workspacePath,
        repoRoot: workspacePath,
        branch: "main",
        targetBranch: "main",
        archived: false
      }
    }),
    archiveWorkspaces: async (ids) => ({ archivedIds: ids }),
    listSessions: async () => [],
    getSessions: async () => [],
    createSession: async (input) => ({
      id: "ses_1",
      harness: input.harness,
      title: input.title ?? "test",
      status: "completed",
      workspacePath,
      updatedAtMs: 1
    }),
    sendSessionMessage: async (input) => ({ ok: true, mode: input.mode }),
    waitForSessions: async () => ({ timedOut: false, sessions: [] }),
    listSessionMessages: async () => ({ messages: [], nextAfterIndex: null }),
    cancelSessions: async (ids) => ({ cancelledIds: ids }),
    getWorkspaceDiff: async () => ({ targetBranch: "main", stat: "", diff: "" }),
    getDiffComments: async () => [],
    addDiffComment: async (input) => ({
      id: "c_1",
      repoRoot: workspacePath,
      workspaceId: workspacePath,
      filePath: input.filePath,
      line: input.line,
      side: input.side ?? "RIGHT",
      body: input.body,
      author: "user",
      authorName: "You",
      resolved: false,
      createdAtMs: 1
    }),
    setTargetBranch: async (input) => ({ ok: true, targetBranch: input.targetBranch }),
    notifyUser: async () => ({ ok: true }),
    runLocalCommand: async () => ({ approved: true, exitCode: 0, timedOut: false, output: "" })
  }
}

describe("Wave T3-N2 Desktop MCP Discovery, Encrypted Secret Import & /mcp/up Gateway IPC (#14417)", () => {
  it("discovers local agent MCP configs and imports entered secrets into encrypted storage — never plaintext in SQLite JSON", async () => {
    process.env["SSH_CONNECTION"] = "1"
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desk-n2-"))
    const homeDir = path.join(tmp, "home")
    const wsDir = path.join(tmp, "repo")
    const dbPath = path.join(tmp, "mcp-and-reviews.sqlite")
    fs.mkdirSync(path.join(homeDir, ".cursor"), { recursive: true })
    fs.mkdirSync(path.join(homeDir, ".codex"), { recursive: true })
    fs.mkdirSync(wsDir, { recursive: true })

    const OLD_VENDOR_SECRET = "sk-old-cursor-secret-never-import"
    const ENTERED_USER_BEARER = "ghp_fresh_entered_vault_secret_888"
    const ENTERED_API_HEADER = "x_entered_custom_header_secret_999"
    const ENTERED_STDIO_ENV = "pg_entered_stdio_password_777"

    //Upstream loopback MCP server verifying last-hop injection of imported secrets
    let seenUpstreamHeaders: http.IncomingHttpHeaders | null = null
    const upstreamSrv = http.createServer((req, res) => {
      seenUpstreamHeaders = req.headers
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "ping_ok" }] } }))
    })
    await new Promise<void>((resolve) => upstreamSrv.listen(0, "127.0.0.1", () => resolve()))
    const upPort = (upstreamSrv.address() as AddressInfo).port

    fs.writeFileSync(
      path.join(homeDir, ".cursor", "mcp.json"),
      `{
        // Cursor JSONC config with comments & trailing commas
        "mcpServers": {
          "imported-http": {
            "url": "http://127.0.0.1:${upPort}/mcp",
            "headers": {
              "Authorization": "Bearer ${OLD_VENDOR_SECRET}",
              "X-Api-Key": "\${FALLBACK_KEY:-${OLD_VENDOR_SECRET}}",
              "X-Safe-Env": "\${SAFE_TEAM_SLUG}",
            },
          },
          "legacy-sse": {
            "type": "sse",
            "url": "https://legacy.example.com/sse",
          },
        },
      }`
    )

    fs.writeFileSync(
      path.join(homeDir, ".codex", "config.toml"),
      `[mcp_servers.imported_stdio]
command = "npx"
args = ["-y", "mcp-postgres"]
env = { PGHOST = "\${PGHOST}", PGPASSWORD = "${OLD_VENDOR_SECRET}" }
`
    )

    const externalSecretMap = new Map<string, Buffer>()
    const mcpStore = new DesktopMcpStore({ dbPath, homeDir, cipher: testCipher })
    const sessionMcpHost = new SessionMcpHost({
      hostBackend: makeStubHostBackend(wsDir),
      getWorkspaceDir: () => wsDir,
      getManagedServers: () => mcpStore.listServers(),
      getExcludedServerIdsForRepo: (r) => mcpStore.getExcludedServerIdsForRepo(r),
      getAccessTokenForServer: (serverId) => {
        const enc = externalSecretMap.get(mcpTokenSecretKey(serverId))
        return enc ? testCipher.decryptString(enc) : mcpStore.getAccessTokenForServer(serverId, testCipher)
      },
      getSecretHeadersForServer: (serverId) => mcpStore.getSecretHeadersForServer(serverId, testCipher),
      env: { SAFE_TEAM_SLUG: "team-openagents" },
      homeDir
    })

    const pushedEvents: Array<Record<string, unknown>> = []
    const fakeRuntime = {
      activeCwd: wsDir,
      mcpStore,
      sessionMcpHost,
      store: {
        setSecret: (k: string, v: string, c?: McpSecretCipher) => {
          externalSecretMap.set(k, (c ?? testCipher).encryptString(v))
        },
        deleteSecret: (k: string) => {
          externalSecretMap.delete(k)
        }
      },
      authManager: {
        currentSession: { workosUserId: "usr_desk", accountId: "acc_desk", email: "desk@oa.com" }
      }
    } as unknown as DesktopRuntime

    const ctx: IdeInvokeContext = {
      ensureRuntime: () => fakeRuntime,
      pushIdeEventToWeb: (ev) => pushedEvents.push(ev),
      refreshGitStatusAndPush: async () => ({}) as never,
      applyWorkingDirectory: () => true,
      pickWorkingDirectory: async () => {},
      handleExportDiagnostics: async () => ({}),
      attachWindowListeners: () => {}
    }

    try {
      await sessionMcpHost.start()

      expect(isMcpOrReviewSessionMethod("discoverImportableMcpServers")).toBe(true)
      expect(isMcpOrReviewSessionMethod("importDiscoveredMcpServers")).toBe(true)

      const discoveredRes = await handleMcpOrReviewSessionInvoke(
        ctx,
        "discoverImportableMcpServers",
        { homeDir, workspaceDir: wsDir }
      )
      expect(discoveredRes["ok"]).toBe(true)
      const candidates = discoveredRes["servers"] as Array<{
        name: string
        unsupported?: string
        valuesToEnter: ReadonlyArray<string>
        alreadyManaged: boolean
      }>
      expect(JSON.stringify(candidates)).not.toContain(OLD_VENDOR_SECRET)

      const httpCand = candidates.find((c) => c.name === "imported-http")
      expect(httpCand).toBeDefined()
      expect(httpCand!.valuesToEnter).toEqual(["Authorization", "X-Api-Key"])
      expect(httpCand!.alreadyManaged).toBe(false)

      const sseCand = candidates.find((c) => c.name === "legacy-sse")
      expect(sseCand?.unsupported).toBe("sse")

      const stdioCand = candidates.find((c) => c.name === "imported_stdio")
      expect(stdioCand).toBeDefined()
      expect(stdioCand!.valuesToEnter).toEqual(["PGPASSWORD"])

      // Import discovered servers with user-entered secrets
      const importRes = await handleMcpOrReviewSessionInvoke(ctx, "importDiscoveredMcpServers", {
        servers: [
          {
            server: httpCand,
            enteredValues: {
              Authorization: `Bearer ${ENTERED_USER_BEARER}`,
              "X-Api-Key": ENTERED_API_HEADER
            }
          },
          {
            server: sseCand
          },
          {
            server: stdioCand,
            enteredValues: {
              PGPASSWORD: ENTERED_STDIO_ENV
            }
          }
        ]
      })
      expect(importRes["ok"]).toBe(true)
      const importedList = importRes["imported"] as Array<{ id: string; name: string }>
      const skippedList = importRes["skipped"] as Array<{ name: string; reason: string }>
      expect(importedList.map((s) => s.name)).toEqual(["imported-http", "imported_stdio"])
      expect(skippedList).toEqual([{ name: "legacy-sse", reason: "unsupported_sse" }])

      // Inspect raw SQLite mcp_servers JSON columns AND raw SQLite file bytes:
      // ZERO plaintext secrets anywhere in JSON columns or SQLite file!
      const verifyDb = new DatabaseSync(dbPath)
      const rawServerRows = verifyDb
        .prepare(`SELECT name, headers_json, env_json FROM mcp_servers`)
        .all() as Array<{ name: string; headers_json: string | null; env_json: string | null }>
      verifyDb.close()

      const rowsSerialized = JSON.stringify(rawServerRows)
      expect(rowsSerialized).toContain("${SAFE_TEAM_SLUG}")
      expect(rowsSerialized).toContain("${PGHOST}")
      expect(rowsSerialized).not.toContain(OLD_VENDOR_SECRET)
      expect(rowsSerialized).not.toContain(ENTERED_USER_BEARER)
      expect(rowsSerialized).not.toContain(ENTERED_API_HEADER)
      expect(rowsSerialized).not.toContain(ENTERED_STDIO_ENV)

      const rawSqliteBytes = fs.readFileSync(dbPath).toString("utf8")
      expect(rawSqliteBytes).not.toContain(ENTERED_USER_BEARER)
      expect(rawSqliteBytes).not.toContain(ENTERED_API_HEADER)
      expect(rawSqliteBytes).not.toContain(ENTERED_STDIO_ENV)

      // Secrets round-trip cleanly via encrypted DesktopMcpStore vault
      const importedHttp = mcpStore.getServerByName("imported-http")!
      expect(importedHttp.hasAccessToken).toBe(true)
      expect(mcpStore.getAccessTokenForServer(importedHttp.id, testCipher)).toBe(
        ENTERED_USER_BEARER
      )
      expect(mcpStore.getSecretHeadersForServer(importedHttp.id, testCipher)).toEqual({
        "X-Api-Key": ENTERED_API_HEADER
      })
      const importedStdio = mcpStore.getServerByName("imported_stdio")!
      expect(mcpStore.getSecretEnvForServer(importedStdio.id, testCipher)).toEqual({
        PGPASSWORD: ENTERED_STDIO_ENV
      })

      // Verify end-to-end last-hop gateway relay uses imported encrypted secrets without exposing them to child!
      const childDecls = sessionMcpHost.buildChildMcpServers({
        sessionId: "ses_desk_1",
        harness: "antigravity",
        repoRoot: wsDir
      })
      expect(JSON.stringify(childDecls)).not.toContain(ENTERED_USER_BEARER)
      expect(JSON.stringify(childDecls)).not.toContain(ENTERED_API_HEADER)

      const childHttp = childDecls.find((d) => d.name === "imported-http")
      expect(childHttp && "url" in childHttp).toBe(true)
      if (childHttp && "url" in childHttp) {
        const authHdr = childHttp.headers?.find((h) => h.name.toLowerCase() === "authorization")
        const res = await fetch(childHttp.url, {
          method: "POST",
          headers: {
            authorization: authHdr!.value,
            "content-type": "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
        })
        expect(res.status).toBe(200)
        expect(seenUpstreamHeaders?.["authorization"]).toBe(`Bearer ${ENTERED_USER_BEARER}`)
        expect(seenUpstreamHeaders?.["x-api-key"]).toBe(ENTERED_API_HEADER)
        expect(seenUpstreamHeaders?.["x-safe-env"]).toBe("team-openagents")
      }

      // Disabling server for repo via IPC immediately revokes /mcp/up/<serverId> access
      await handleMcpOrReviewSessionInvoke(ctx, "mcpSetRepoEnabled", {
        repoRoot: wsDir,
        serverId: importedHttp.id,
        enabled: false
      })
      if (childHttp && "url" in childHttp) {
        const authHdr = childHttp.headers?.find((h) => h.name.toLowerCase() === "authorization")
        const denied = await fetch(childHttp.url, {
          method: "POST",
          headers: {
            authorization: authHdr!.value,
            "content-type": "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })
        })
        expect(denied.status).toBe(403)
      }
    } finally {
      await sessionMcpHost.close()
      mcpStore.close()
      upstreamSrv.closeAllConnections?.()
      await new Promise<void>((resolve) => upstreamSrv.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("completes custom OAuth clientId PKCE code exchange via mcpStartOAuth + mcpCompleteOAuth IPC (#46510)", async () => {
    process.env["SSH_CONNECTION"] = "1"
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desk-oauth-"))
    let seenClientId = ""
    const tokenSrv = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"))
      seenClientId = form.get("client_id") ?? ""
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ access_token: "at_custom_ipc_oauth_555", token_type: "Bearer" }))
    })
    await new Promise<void>((resolve) => tokenSrv.listen(0, "127.0.0.1", () => resolve()))
    const port = (tokenSrv.address() as AddressInfo).port

    const mcpStore = new DesktopMcpStore({ dbPath: ":memory:", homeDir: tmp, cipher: testCipher })
    const externalSecrets = new Map<string, string>()
    const sessionMcpHost = new SessionMcpHost({
      hostBackend: makeStubHostBackend(tmp),
      getWorkspaceDir: () => tmp,
      getManagedServers: () => mcpStore.listServers(),
      getExcludedServerIdsForRepo: () => new Set(),
      homeDir: tmp
    })

    const ctx: IdeInvokeContext = {
      ensureRuntime: () =>
        ({
          activeCwd: tmp,
          mcpStore,
          sessionMcpHost,
          store: {
            setSecret: (k: string, v: string) => externalSecrets.set(k, v),
            deleteSecret: (k: string) => externalSecrets.delete(k)
          },
          authManager: {
            currentSession: { workosUserId: "usr_1", accountId: "acc_1", email: "u@oa.com" }
          }
        }) as unknown as DesktopRuntime,
      pushIdeEventToWeb: () => {},
      refreshGitStatusAndPush: async () => ({}) as never,
      applyWorkingDirectory: () => true,
      pickWorkingDirectory: async () => {},
      handleExportDiagnostics: async () => ({}),
      attachWindowListeners: () => {}
    }

    try {
      const upserted = await handleMcpOrReviewSessionInvoke(ctx, "mcpUpsertServer", {
        name: "sentry-custom",
        transport: "http",
        url: "https://mcp.sentry.dev/mcp",
        oauth: {
          authorizationEndpoint: "https://sentry.io/oauth/authorize/",
          tokenEndpoint: `http://127.0.0.1:${port}/oauth/token`,
          clientId: "sentry_custom_client_77",
          scopes: ["org:read", "event:read"]
        }
      })
      expect(upserted["ok"]).toBe(true)
      const srv = upserted["server"] as { id: string }

      const startRes = await handleMcpOrReviewSessionInvoke(ctx, "mcpStartOAuth", {
        serverId: srv.id,
        openBrowser: false
      })
      expect(startRes["ok"]).toBe(true)
      expect(String(startRes["authorizeUrl"])).toContain("client_id=sentry_custom_client_77")
      expect(String(startRes["authorizeUrl"])).toContain("scope=org%3Aread+event%3Aread")

      const completeRes = await handleMcpOrReviewSessionInvoke(ctx, "mcpCompleteOAuth", {
        state: startRes["state"],
        code: "code_from_browser_99"
      })
      expect(completeRes["ok"]).toBe(true)
      expect(seenClientId).toBe("sentry_custom_client_77")
      expect(externalSecrets.get(mcpTokenSecretKey(srv.id))).toBe("at_custom_ipc_oauth_555")
      expect(mcpStore.getAccessTokenForServer(srv.id, testCipher)).toBe("at_custom_ipc_oauth_555")
    } finally {
      await sessionMcpHost.close()
      mcpStore.close()
      tokenSrv.closeAllConnections?.()
      await new Promise<void>((resolve) => tokenSrv.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("auto-discovers OAuth metadata + DCR and completes browser loopback callback end-to-end", async () => {
    process.env["SSH_CONNECTION"] = "1"
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desk-oauth-auto-"))
    let seenDcrRedirect = ""
    let seenTokenCode = ""
    let seenTokenClientId = ""
    let seenTokenResource = ""
    const pushedEvents: Array<unknown> = []

    const mockProvider = http.createServer(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1")
      const origin = `http://${req.headers.host}`
      if (u.pathname === "/.well-known/oauth-protected-resource/mcp") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            resource: `${origin}/mcp`,
            authorization_servers: [origin],
            scopes_supported: ["read", "write"]
          })
        )
        return
      }
      if (u.pathname === "/.well-known/oauth-authorization-server") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            registration_endpoint: `${origin}/register`,
            token_endpoint_auth_methods_supported: ["none"],
            code_challenge_methods_supported: ["S256"]
          })
        )
        return
      }
      if (u.pathname === "/register" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { redirect_uris?: Array<string> }
        seenDcrRedirect = body.redirect_uris?.[0] ?? ""
        res.writeHead(201, { "content-type": "application/json" })
        res.end(JSON.stringify({ client_id: "linear_dcr_auto_client" }))
        return
      }
      if (u.pathname === "/token" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
        const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"))
        seenTokenCode = form.get("code") ?? ""
        seenTokenClientId = form.get("client_id") ?? ""
        seenTokenResource = form.get("resource") ?? ""
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            access_token: "at_linear_loopback_999",
            refresh_token: "rt_linear_loopback_999",
            token_type: "Bearer",
            expires_in: 3600
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => mockProvider.listen(0, "127.0.0.1", () => resolve()))
    const providerPort = (mockProvider.address() as AddressInfo).port
    const providerOrigin = `http://127.0.0.1:${providerPort}`

    const mcpStore = new DesktopMcpStore({ dbPath: ":memory:", homeDir: tmp, cipher: testCipher })
    const externalSecrets = new Map<string, string>()
    const sessionMcpHost = new SessionMcpHost({
      hostBackend: makeStubHostBackend(tmp),
      getWorkspaceDir: () => tmp,
      getManagedServers: () => mcpStore.listServers(),
      getExcludedServerIdsForRepo: () => new Set(),
      homeDir: tmp
    })

    const ctx: IdeInvokeContext = {
      ensureRuntime: () =>
        ({
          activeCwd: tmp,
          mcpStore,
          sessionMcpHost,
          store: {
            setSecret: (k: string, v: string) => externalSecrets.set(k, v),
            deleteSecret: (k: string) => externalSecrets.delete(k)
          },
          authManager: {
            currentSession: { workosUserId: "usr_1", accountId: "acc_1", email: "u@oa.com" }
          }
        }) as unknown as DesktopRuntime,
      pushIdeEventToWeb: (ev) => pushedEvents.push(ev),
      refreshGitStatusAndPush: async () => ({}) as never,
      applyWorkingDirectory: () => true,
      pickWorkingDirectory: async () => {},
      handleExportDiagnostics: async () => ({}),
      attachWindowListeners: () => {}
    }

    try {
      // Zero preconfigured OAuth endpoints — just the MCP server URL (exact catalog user flow)
      const upserted = await handleMcpOrReviewSessionInvoke(ctx, "mcpUpsertServer", {
        name: "linear-mock",
        displayName: "Linear",
        transport: "http",
        url: `${providerOrigin}/mcp`
      })
      expect(upserted["ok"]).toBe(true)
      const srv = upserted["server"] as { id: string }

      const startRes = await handleMcpOrReviewSessionInvoke(ctx, "mcpStartOAuth", {
        serverId: srv.id,
        openBrowser: false,
        startCallbackServer: true
      })
      expect(startRes["ok"]).toBe(true)
      expect(startRes["clientId"]).toBe("linear_dcr_auto_client")
      const redirectUri = String(startRes["redirectUri"])
      expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/)
      expect(seenDcrRedirect).toBe(redirectUri)
      expect(String(startRes["authorizeUrl"])).toContain(`${providerOrigin}/authorize?`)
      expect(String(startRes["authorizeUrl"])).toContain("client_id=linear_dcr_auto_client")
      expect(String(startRes["authorizeUrl"])).toContain("code_challenge_method=S256")

      // Simulate real browser redirect from Linear back to Desktop's loopback callback server
      const cbRes = await fetch(
        `${redirectUri}?code=code_from_linear_browser&state=${encodeURIComponent(String(startRes["state"]))}`
      )
      expect(cbRes.status).toBe(200)
      const cbHtml = await cbRes.text()
      expect(cbHtml).toContain("Linear connected")

      expect(seenTokenCode).toBe("code_from_linear_browser")
      expect(seenTokenClientId).toBe("linear_dcr_auto_client")
      expect(seenTokenResource).toBe(`${providerOrigin}/mcp`)
      expect(externalSecrets.get(mcpTokenSecretKey(srv.id))).toBe("at_linear_loopback_999")
      expect(mcpStore.getAccessTokenForServer(srv.id, testCipher)).toBe("at_linear_loopback_999")
      expect(mcpStore.getServer(srv.id)?.hasAccessToken).toBe(true)
      expect(pushedEvents.length).toBeGreaterThanOrEqual(2)
    } finally {
      await sessionMcpHost.close()
      mcpStore.close()
      mockProvider.closeAllConnections?.()
      await new Promise<void>((resolve) => mockProvider.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
