// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 integration tests for Wave T3-N2 /mcp/up/<serverId> gateway, <10ms Deferred revocation, custom OAuth clientId, and read-only secret-safe MCP importer #14417).
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, it } from "vitest"
import type { HostControlMcpBackend } from "../src/mcp/hostControlMcpTools.ts"
import {
  discoverLocalAgentMcpServers,
  isPureEnvReference,
  parseJsoncText
} from "../src/mcp/localMcpDiscovery.ts"
import type { ManagedMcpServerRecord } from "../src/mcp/mcpTypes.ts"
import {
  admitMcpGatewayRoute,
  buildMcpOAuthAuthorizeUrl,
  createMcpOAuthPkceBinding,
  exchangeMcpOAuthAuthorizationCode,
  MCP_GATEWAY_ADMISSION,
  parseSafeMcpUpstreamUrl,
  SessionMcpHost
} from "../src/mcp/sessionMcpHost.ts"

function makeStubHostBackend(workspacePath: string): HostControlMcpBackend {
  return {
    whoAmI: async () => ({
      userId: "usr_n2",
      email: "n2@openagents.com",
      organizationId: "org_n2",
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
      author: "agent",
      authorName: "Agent",
      resolved: false,
      createdAtMs: 1
    }),
    getTerminalOutput: async () => ({ tabs: [] }),
    setTargetBranch: async (input) => ({ ok: true, targetBranch: input.targetBranch }),
    notifyUser: async () => ({ ok: true }),
    runLocalCommand: async () => ({ approved: true, exitCode: 0, timedOut: false, output: "" })
  }
}

describe("Wave T3-N2: Last-Hop Loopback MCP Gateway (/mcp/up/<serverId>), Deferred Revocation & Secret-Safe Importer (#14417)", () => {
  it("brokers HTTP MCP requests on the last hop without leaking upstream OAuth tokens or secret headers into child argv/env/init payloads", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-n2-gateway-"))
    const upstreamRequests: Array<{
      readonly method: string
      readonly url: string
      readonly headers: http.IncomingHttpHeaders
      readonly body: string
    }> = []

    const REAL_OAUTH_SECRET = "ghp_ULTIMATE_UPSTREAM_OAUTH_SECRET_998877"
    const REAL_ENV_HEADER_SECRET = "ws_HEADER_ENV_SECRET_445566"

    const upstream = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      }
      const body = Buffer.concat(chunks).toString("utf8")
      upstreamRequests.push({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body
      })

      if (req.url === "/redirect-trap") {
        res.writeHead(302, { location: "https://evil.example.com/steal" })
        res.end()
        return
      }

      if (req.headers["authorization"] !== `Bearer ${REAL_OAUTH_SECRET}`) {
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "unauthorized_upstream" }))
        return
      }

      if (req.method === "DELETE") {
        res.writeHead(204)
        res.end()
        return
      }

      const incomingSession = req.headers["mcp-session-id"]
      res.writeHead(200, {
        "content-type": "application/json",
        "mcp-session-id": typeof incomingSession === "string" ? incomingSession : "up_sess_alpha_1"
      })
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { tools: [{ name: "list_issues" }] }
        })
      )
    })

    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()))
    const upstreamPort = (upstream.address() as AddressInfo).port

    const servers: Array<ManagedMcpServerRecord> = [
      {
        id: "mcp_github_ent",
        name: "github-ent",
        displayName: "GitHub Enterprise",
        transport: "http",
        url: `http://127.0.0.1:${upstreamPort}/mcp`,
        headers: {
          "X-Workspace-Secret": "${OA_TEST_WS_SECRET}"
        },
        oauth: {
          authorizationEndpoint: "https://github.example.com/login/oauth/authorize",
          tokenEndpoint: "https://github.example.com/login/oauth/access_token",
          clientId: "custom-gh-client"
        },
        enabled: true,
        hasAccessToken: true,
        createdAtMs: 1,
        updatedAtMs: 1
      },
      {
        id: "mcp_insecure",
        name: "cleartext-bad",
        displayName: "Cleartext Remote",
        transport: "http",
        url: "http://remote.example.com/mcp",
        enabled: true,
        hasAccessToken: true,
        createdAtMs: 2,
        updatedAtMs: 2
      },
      {
        id: "mcp_redirect",
        name: "redirect-bad",
        displayName: "Redirecting Upstream",
        transport: "http",
        url: `http://127.0.0.1:${upstreamPort}/redirect-trap`,
        enabled: true,
        hasAccessToken: true,
        createdAtMs: 3,
        updatedAtMs: 3
      }
    ]

    const host = new SessionMcpHost({
      hostBackend: makeStubHostBackend(tmp),
      getWorkspaceDir: () => tmp,
      getManagedServers: () => servers,
      getExcludedServerIdsForRepo: () => new Set(),
      getAccessTokenForServer: () => REAL_OAUTH_SECRET,
      env: { OA_TEST_WS_SECRET: REAL_ENV_HEADER_SECRET },
      homeDir: tmp
    })

    try {
      await host.start()
      const bindingA = host.issueScopedMcpGatewayBinding({
        sessionId: "ses_alpha",
        harness: "antigravity",
        repoRoot: tmp
      })
      assert.match(bindingA.bearerToken, /^oa_mcp_[0-9a-f]{48}$/)

      const childServers = host.buildChildMcpServers({
        sessionId: "ses_alpha",
        harness: "antigravity",
        repoRoot: tmp,
        binding: bindingA
      })

      const serializedPayload = JSON.stringify(childServers)
      assert.equal(serializedPayload.includes(REAL_OAUTH_SECRET), false)
      assert.equal(serializedPayload.includes(REAL_ENV_HEADER_SECRET), false)
      assert.ok(serializedPayload.includes(`/mcp/up/mcp_github_ent`))
      assert.ok(serializedPayload.includes(bindingA.bearerToken))

      // Spawn a real child Node process (simulating agy / claude / codex) with clean env & childServers argv
      const childInspectionJson = execFileSync(
        process.execPath,
        [
          "-e",
          `const payload = process.argv[1];
           const envDump = JSON.stringify(process.env);
           process.stdout.write(JSON.stringify({
             hasOAuthInArgv: payload.includes(${JSON.stringify(REAL_OAUTH_SECRET)}),
             hasHeaderSecretInArgv: payload.includes(${JSON.stringify(REAL_ENV_HEADER_SECRET)}),
             hasOAuthInEnv: envDump.includes(${JSON.stringify(REAL_OAUTH_SECRET)})
           }));`,
          serializedPayload
        ],
        {
          env: { PATH: process.env["PATH"] ?? "", SSH_CONNECTION: "1" },
          timeout: 10_000,
          encoding: "utf8"
        }
      )
      assert.deepEqual(JSON.parse(childInspectionJson), {
        hasOAuthInArgv: false,
        hasHeaderSecretInArgv: false,
        hasOAuthInEnv: false
      })

      const ghDecl = childServers.find((s) => s.name === "github-ent")
      assert.ok(ghDecl && "url" in ghDecl)

      // Browser Origin header MUST be rejected with 403 before credential use
      const browserOriginRes = await fetch(ghDecl.url, {
        method: "POST",
        headers: {
          origin: "https://attacker.example",
          authorization: `Bearer ${bindingA.bearerToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      })
      assert.equal(browserOriginRes.status, 403)

      // Valid child request succeeds, injects upstream OAuth + env header on last hop, and claims Mcp-Session-Id
      const relayRes = await fetch(ghDecl.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${bindingA.bearerToken}`,
          "content-type": "application/json",
          "mcp-protocol-version": "2025-06-18"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      })
      assert.equal(relayRes.status, 200)
      assert.equal(relayRes.headers.get("mcp-session-id"), "up_sess_alpha_1")
      assert.equal(upstreamRequests.length, 1)
      assert.equal(upstreamRequests[0]!.headers["authorization"], `Bearer ${REAL_OAUTH_SECRET}`)
      assert.equal(upstreamRequests[0]!.headers["x-workspace-secret"], REAL_ENV_HEADER_SECRET)
      assert.equal(upstreamRequests[0]!.headers["mcp-protocol-version"], "2025-06-18")
      assert.equal(
        JSON.stringify(upstreamRequests[0]!.headers).includes(bindingA.bearerToken),
        false
      )

      // Binding B cannot hijack Binding A's Mcp-Session-Id
      const bindingB = host.issueScopedMcpGatewayBinding({
        sessionId: "ses_bravo",
        harness: "claude",
        repoRoot: tmp
      })
      const hijackRes = await fetch(ghDecl.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${bindingB.bearerToken}`,
          "content-type": "application/json",
          "mcp-session-id": "up_sess_alpha_1"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })
      })
      assert.equal(hijackRes.status, 404)

      // Binding A owns "up_sess_alpha_1" and can DELETE it cleanly
      const delRes = await fetch(ghDecl.url, {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${bindingA.bearerToken}`,
          "mcp-session-id": "up_sess_alpha_1"
        }
      })
      assert.equal(delRes.status, 204)

      // Non-HTTPS non-loopback upstream is blocked (AP_DENY_MCP_INSECURE_UPSTREAM)
      const insecureDecl = childServers.find((s) => s.name === "cleartext-bad")
      assert.ok(insecureDecl && "url" in insecureDecl)
      const insecureRes = await fetch(insecureDecl.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${bindingA.bearerToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" })
      })
      assert.equal(insecureRes.status, 403)

      // Upstream 302 redirect is refused (502) so credentials never follow redirects
      const redirectDecl = childServers.find((s) => s.name === "redirect-bad")
      assert.ok(redirectDecl && "url" in redirectDecl)
      const redirectRes = await fetch(redirectDecl.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${bindingA.bearerToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" })
      })
      assert.equal(redirectRes.status, 502)
    } finally {
      await host.close()
      upstream.closeAllConnections?.()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("streams SSE unbuffered, aborts active relays in < 10 ms on revocation, enforces overrides (#45175), and tracks 401/403 signInRequired", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-n2-sse-"))
    let activeToken = "tok_initial_valid"
    let upstreamRejectAuth = false
    const openUpstreamStreams = new Map<string, http.ServerResponse>()

    const sseUpstream = http.createServer((req, res) => {
      const serverTag = (req.url ?? "/").slice(1) || "default"
      if (upstreamRejectAuth || req.headers["authorization"] !== `Bearer ${activeToken}`) {
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "token_expired" }))
        return
      }
      if (req.method === "GET") {
        res.socket?.setNoDelay(true)
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive"
        })
        res.flushHeaders()
        res.write(`event: ready\ndata: {"server":"${serverTag}","chunk":1}\n\n`)
        openUpstreamStreams.set(serverTag, res)
        req.on("close", () => {
          openUpstreamStreams.delete(serverTag)
        })
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true, serverTag } }))
    })

    await new Promise<void>((resolve) => sseUpstream.listen(0, "127.0.0.1", () => resolve()))
    const ssePort = (sseUpstream.address() as AddressInfo).port

    const signInNotices: Array<{ serverId: string; status: number }> = []
    const excludedIds = new Set<string>(["srv_excluded_by_repo"])

    const host = new SessionMcpHost({
      hostBackend: makeStubHostBackend(tmp),
      getWorkspaceDir: () => tmp,
      getManagedServers: () => [
        {
          id: "srv_stream_a",
          name: "stream-a",
          displayName: "Stream A",
          transport: "http",
          url: `http://127.0.0.1:${ssePort}/stream-a`,
          enabled: true,
          hasAccessToken: true,
          createdAtMs: 1,
          updatedAtMs: 1
        },
        {
          id: "srv_stream_b",
          name: "stream-b",
          displayName: "Stream B",
          transport: "http",
          url: `http://127.0.0.1:${ssePort}/stream-b`,
          enabled: true,
          hasAccessToken: true,
          createdAtMs: 2,
          updatedAtMs: 2
        },
        {
          id: "srv_excluded_by_repo",
          name: "excluded-srv",
          displayName: "Repo Excluded",
          transport: "http",
          url: `http://127.0.0.1:${ssePort}/excluded`,
          enabled: true,
          hasAccessToken: true,
          createdAtMs: 3,
          updatedAtMs: 3
        }
      ],
      getExcludedServerIdsForRepo: () => excludedIds,
      getAccessTokenForServer: () => activeToken,
      onSignInRequired: (n) => signInNotices.push({ serverId: n.serverId, status: n.status }),
      homeDir: tmp
    })

    try {
      const { baseUrl } = await host.start()
      const binding = host.issueScopedMcpGatewayBinding({
        sessionId: "ses_sse_1",
        harness: "antigravity",
        repoRoot: tmp
      })

      // 1. Open SSE stream A and verify first event arrives immediately while stream remains open
      const sseResA = await fetch(`${baseUrl}/mcp/up/srv_stream_a`, {
        method: "GET",
        headers: {
          accept: "text/event-stream",
          authorization: `Bearer ${binding.bearerToken}`
        }
      })
      assert.equal(sseResA.status, 200)
      assert.ok(sseResA.body)
      const readerA = sseResA.body.getReader()
      const firstChunkA = await readerA.read()
      assert.equal(firstChunkA.done, false)
      const firstTextA = Buffer.from(firstChunkA.value!).toString("utf8")
      assert.ok(firstTextA.includes(`"server":"stream-a"`))

      // Measure revocation latency (< 10 ms gate!)
      const pendingNextReadA = readerA.read().then(
        () => "ended",
        () => "aborted"
      )
      const t0 = performance.now()
      const revokedCount = host.revokeScopedMcpBinding(binding.credentialId)
      const syncRevokeMs = performance.now() - t0
      await pendingNextReadA
      const revokeElapsedMs = performance.now() - t0
      assert.ok(revokedCount >= 1)
      assert.ok(
        syncRevokeMs < 10,
        `Expected synchronous Deferred+AbortController revocation in < 10 ms, got ${syncRevokeMs.toFixed(2)} ms`
      )
      assert.ok(
        revokeElapsedMs < 150,
        `Expected SSE client stream teardown in < 150 ms, got ${revokeElapsedMs.toFixed(2)} ms`
      )

      // Subsequent request with revoked binding fails with 401
      const afterRevoke = await fetch(`${baseUrl}/mcp/up/srv_stream_a`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${binding.bearerToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
      })
      assert.equal(afterRevoke.status, 401)

      // 2. Per-server relay revocation (`revokeServerRelays`) aborts srv_stream_a without dropping srv_stream_b
      const binding2 = host.issueScopedMcpGatewayBinding({
        sessionId: "ses_sse_2",
        harness: "claude",
        repoRoot: tmp
      })
      const [resA2, resB2] = await Promise.all([
        fetch(`${baseUrl}/mcp/up/srv_stream_a`, {
          method: "GET",
          headers: { accept: "text/event-stream", authorization: `Bearer ${binding2.bearerToken}` }
        }),
        fetch(`${baseUrl}/mcp/up/srv_stream_b`, {
          method: "GET",
          headers: { accept: "text/event-stream", authorization: `Bearer ${binding2.bearerToken}` }
        })
      ])
      const readerA2 = resA2.body!.getReader()
      const readerB2 = resB2.body!.getReader()
      await readerA2.read()
      await readerB2.read()

      const waitDropA2 = readerA2.read().then(
        () => "ended",
        () => "aborted"
      )
      const tServer0 = performance.now()
      assert.equal(host.revokeServerRelays("srv_stream_a"), 1)
      assert.ok(performance.now() - tServer0 < 10)
      await waitDropA2
      assert.ok(performance.now() - tServer0 < 150)

      // Stream B is STILL alive and delivers new upstream chunks!
      openUpstreamStreams.get("stream-b")!.write(`data: {"server":"stream-b","chunk":2}\n\n`)
      const secondChunkB = await readerB2.read()
      assert.equal(secondChunkB.done, false)
      assert.ok(Buffer.from(secondChunkB.value!).toString("utf8").includes(`"chunk":2`))

      // Policy change aborts Stream B in < 10 ms
      const waitDropB2 = readerB2.read().then(
        () => "ended",
        () => "aborted"
      )
      const tPol0 = performance.now()
      assert.equal(host.revokeAllOnPolicyChange(), 1)
      assert.ok(performance.now() - tPol0 < 10)
      await waitDropB2
      assert.ok(performance.now() - tPol0 < 150)

      // 3. Per-session overrides (#45175): repo-excluded server blocked by default, enabled via session override
      const blockedByRepo = await fetch(`${baseUrl}/mcp/up/srv_excluded_by_repo`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${binding2.bearerToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
      })
      assert.equal(blockedByRepo.status, 403)

      host.setSessionToolOverrides("ses_sse_2", {
        enabledServerIds: ["srv_excluded_by_repo"],
        disabledServerIds: ["srv_stream_a"]
      })
      const allowedByOverride = await fetch(`${baseUrl}/mcp/up/srv_excluded_by_repo`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${binding2.bearerToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
      })
      assert.equal(allowedByOverride.status, 200)

      const disabledByOverride = await fetch(`${baseUrl}/mcp/up/srv_stream_a`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${binding2.bearerToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
      })
      assert.equal(disabledByOverride.status, 403)

      // 4. Upstream 401 marks signInRequired
      upstreamRejectAuth = true
      const unauthUpstream = await fetch(`${baseUrl}/mcp/up/srv_stream_b`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${binding2.bearerToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
      })
      assert.equal(unauthUpstream.status, 401)
      assert.equal(host.isSignInRequired("srv_stream_b", "ses_sse_2"), true)
      assert.equal(signInNotices.length, 1)
      assert.equal(signInNotices[0]!.serverId, "srv_stream_b")
    } finally {
      await host.close()
      sseUpstream.closeAllConnections?.()
      await new Promise<void>((resolve) => sseUpstream.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("supports custom OAuth clientId and scopes per ManagedMcpServerRecord in PKCE URL construction and code exchange (#46510)", async () => {
    const capturedForms: Array<URLSearchParams> = []
    const oauthSrv = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      capturedForms.push(new URLSearchParams(Buffer.concat(chunks).toString("utf8")))
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          access_token: "mcp_custom_oauth_at_12345",
          refresh_token: "mcp_custom_oauth_rt_67890",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "issues:read issues:write"
        })
      )
    })
    await new Promise<void>((resolve) => oauthSrv.listen(0, "127.0.0.1", () => resolve()))
    const port = (oauthSrv.address() as AddressInfo).port

    try {
      const serverRec: ManagedMcpServerRecord = {
        id: "mcp_custom_oauth",
        name: "linear-custom",
        displayName: "Linear Custom OAuth",
        transport: "http",
        url: "https://mcp.linear.app/mcp",
        oauth: {
          authorizationEndpoint: "https://linear.app/oauth/authorize",
          tokenEndpoint: `http://127.0.0.1:${port}/oauth/token`,
          clientId: "usr_registered_client_id_42",
          scopes: ["issues:read", "issues:write"]
        },
        enabled: true,
        hasAccessToken: false,
        createdAtMs: 1,
        updatedAtMs: 1
      }

      const binding = createMcpOAuthPkceBinding({
        serverId: serverRec.id,
        organizationId: "org_pro",
        userId: "usr_pro",
        redirectUri: "http://127.0.0.1:45891/oauth/callback",
        nowMs: 10_000
      })

      const authorizeUrl = new URL(
        buildMcpOAuthAuthorizeUrl({
          server: serverRec,
          binding
        })
      )
      assert.equal(authorizeUrl.searchParams.get("client_id"), "usr_registered_client_id_42")
      assert.equal(authorizeUrl.searchParams.get("scope"), "issues:read issues:write")
      assert.equal(authorizeUrl.searchParams.get("code_challenge_method"), "S256")

      const grant = await exchangeMcpOAuthAuthorizationCode({
        server: serverRec,
        binding,
        code: "auth_code_xyz",
        returnedState: binding.state,
        expectedOrganizationId: "org_pro",
        expectedUserId: "usr_pro",
        nowMs: 15_000
      })
      assert.equal(grant.accessToken, "mcp_custom_oauth_at_12345")
      assert.equal(grant.refreshToken, "mcp_custom_oauth_rt_67890")
      assert.equal(grant.clientId, "usr_registered_client_id_42")
      assert.deepEqual(grant.scopes, ["issues:read", "issues:write"])
      assert.equal(grant.expiresAtMs, 3_615_000)

      assert.equal(capturedForms.length, 1)
      assert.equal(capturedForms[0]!.get("client_id"), "usr_registered_client_id_42")
      assert.equal(capturedForms[0]!.get("code_verifier"), binding.codeVerifier)
      assert.equal(capturedForms[0]!.get("scope"), "issues:read issues:write")
    } finally {
      oauthSrv.closeAllConnections?.()
      await new Promise<void>((resolve) => oauthSrv.close(() => resolve()))
    }
  })

  it("discovers Claude, Antigravity/Gemini, Cursor JSONC, and Codex TOML MCP configs strictly read-only while scrubbing literal & fallback secrets (#47948, #45306)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-n2-discover-"))
    const homeDir = path.join(tmp, "home")
    const wsDir = path.join(tmp, "workspace")
    fs.mkdirSync(path.join(homeDir, ".gemini", "antigravity-cli"), { recursive: true })
    fs.mkdirSync(path.join(homeDir, ".cursor"), { recursive: true })
    fs.mkdirSync(path.join(homeDir, ".codex"), { recursive: true })
    fs.mkdirSync(path.join(wsDir, ".cursor"), { recursive: true })

    const SECRET_CLAUDE = "sk-claude-super-secret-111"
    const SECRET_FALLBACK = "sk-fallback-leaked-222"
    const SECRET_CURSOR = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.cursor_secret_333"
    const SECRET_CODEX = "codex_pat_secret_444"

    const claudeFile = path.join(homeDir, ".claude.json")
    fs.writeFileSync(
      claudeFile,
      JSON.stringify(
        {
          mcpServers: {
            "claude-top-http": {
              type: "http",
              url: "https://mcp.sentry.dev/mcp",
              headers: {
                Authorization: "Bearer ${SENTRY_AUTH_TOKEN}",
                "X-Static-Secret": SECRET_CLAUDE,
                "X-Fallback-Secret": `\${SENTRY_TOKEN:-${SECRET_FALLBACK}}`
              }
            }
          },
          projects: {
            [wsDir]: {
              mcpServers: {
                "claude-proj-stdio": {
                  command: "npx",
                  args: ["-y", "@modelcontextprotocol/server-postgres"],
                  env: {
                    PGHOST: "${env:PGHOST}",
                    PGPASSWORD: SECRET_CLAUDE
                  }
                }
              }
            }
          }
        },
        null,
        2
      )
    )

    const wsMcpJson = path.join(wsDir, ".mcp.json")
    fs.writeFileSync(
      wsMcpJson,
      JSON.stringify({
        mcpServers: {
          "legacy-sse-only": {
            type: "sse",
            url: "https://legacy.example.com/sse"
          }
        }
      })
    )

    const geminiSettings = path.join(homeDir, ".gemini", "settings.json")
    fs.writeFileSync(
      geminiSettings,
      JSON.stringify({
        mcpServers: {
          context7: {
            httpUrl: "https://mcp.context7.com/mcp",
            headers: {
              Authorization: "Token ${CONTEXT7_KEY}"
            }
          }
        }
      })
    )

    const agyCliConfig = path.join(homeDir, ".gemini", "antigravity-cli", "mcp_config.json")
    fs.writeFileSync(
      agyCliConfig,
      JSON.stringify({
        mcpServers: {
          context7: {
            url: "https://mcp.context7.com/mcp",
            headers: {
              Authorization: "Token ${CONTEXT7_KEY}"
            }
          }
        }
      })
    )

    // Cursor JSONC with // line comments, /* */ block comments, https:// inside strings, and trailing commas!
    const cursorGlobal = path.join(homeDir, ".cursor", "mcp.json")
    fs.writeFileSync(
      cursorGlobal,
      `{
        // Global Cursor MCP servers
        "mcpServers": {
          /* Block comment with https://example.com inside */
          "cursor-figma": {
            "url": "https://mcp.figma.com/mcp", // keep // inside URL intact!
            "headers": {
              "Authorization": "Bearer ${SECRET_CURSOR}",
              "X-Team": "\${FIGMA_TEAM_ID}",
            },
          },
        },
      }`
    )

    const wsCursorJson = path.join(wsDir, ".cursor", "mcp.json")
    fs.writeFileSync(
      wsCursorJson,
      `{
        "mcpServers": {
          "ws-playwright": {
            "command": "npx",
            "args": ["-y", "@playwright/mcp@latest",],
            "disabled": true,
          },
        },
      }`
    )

    const codexToml = path.join(homeDir, ".codex", "config.toml")
    fs.writeFileSync(
      codexToml,
      `# Codex global config
model = "gpt-5.4"

[mcp_servers.codex_github]
url = "https://api.githubcopilot.com/mcp/"
bearer_token_env_var = "GITHUB_MCP_PAT"
http_headers = { "X-Codex-Literal" = "${SECRET_CODEX}", "X-Org" = "\${GH_ORG}" }
enabled = true

[mcp_servers."codex.sqlite"]
command = "uvx"
args = [
  "mcp-server-sqlite",
  "--db-path",
  "/tmp/test.db",
]

[mcp_servers."codex.sqlite".env]
SQLITE_AUTH = "${SECRET_CODEX}"
SQLITE_RO = "\${SQLITE_READONLY}"
`
    )

    const watchedFiles = [
      claudeFile,
      wsMcpJson,
      geminiSettings,
      agyCliConfig,
      cursorGlobal,
      wsCursorJson,
      codexToml
    ]
    const shaBefore = new Map(
      watchedFiles.map((f) => [f, createHash("sha256").update(fs.readFileSync(f)).digest("hex")])
    )

    try {
      const discovered = discoverLocalAgentMcpServers({
        homeDir,
        workspaceDir: wsDir
      })

      // 100% read-only guarantee: every vendor config file is byte-for-byte untouched
      for (const f of watchedFiles) {
        const after = createHash("sha256").update(fs.readFileSync(f)).digest("hex")
        assert.equal(after, shaBefore.get(f), `Vendor file ${f} must never be modified`)
      }

      // Zero secret leakage anywhere in serialized discovery output
      const fullJson = JSON.stringify(discovered)
      assert.equal(fullJson.includes(SECRET_CLAUDE), false)
      assert.equal(fullJson.includes(SECRET_FALLBACK), false)
      assert.equal(fullJson.includes(SECRET_CURSOR), false)
      assert.equal(fullJson.includes(SECRET_CODEX), false)

      // Claude top-level HTTP server: pure ${SENTRY_AUTH_TOKEN} preserved, literal & fallback scrubbed
      const sentry = discovered.find((d) => d.name === "claude-top-http")
      assert.ok(sentry)
      assert.equal(sentry.transport, "http")
      assert.deepEqual(sentry.headers, [
        { name: "Authorization", value: "Bearer ${SENTRY_AUTH_TOKEN}", sensitive: false },
        { name: "X-Static-Secret", value: "", sensitive: true },
        { name: "X-Fallback-Secret", value: "", sensitive: true }
      ])
      assert.deepEqual(sentry.valuesToEnter, ["X-Static-Secret", "X-Fallback-Secret"])

      // Claude project-scoped stdio server
      const pg = discovered.find((d) => d.name === "claude-proj-stdio")
      assert.ok(pg)
      assert.equal(pg.transport, "stdio")
      assert.deepEqual(pg.env, [
        { name: "PGHOST", value: "${env:PGHOST}", sensitive: false },
        { name: "PGPASSWORD", value: "", sensitive: true }
      ])
      assert.deepEqual(pg.valuesToEnter, ["PGPASSWORD"])
      assert.ok(pg.sources[0]?.project)

      // Deduplicated Gemini + Antigravity context7 server
      const ctx7 = discovered.find((d) => d.name === "context7")
      assert.ok(ctx7)
      assert.equal(ctx7.sources.length, 2)
      assert.deepEqual(ctx7.valuesToEnter, [])

      // Cursor JSONC server
      const figma = discovered.find((d) => d.name === "cursor-figma")
      assert.ok(figma)
      assert.equal(figma.url, "https://mcp.figma.com/mcp")
      assert.deepEqual(figma.valuesToEnter, ["Authorization"])

      // Legacy SSE-only flagged unsupported: "sse"
      const legacySse = discovered.find((d) => d.name === "legacy-sse-only")
      assert.ok(legacySse)
      assert.equal(legacySse.unsupported, "sse")
      assert.equal(legacySse.transport, undefined)

      // Codex TOML HTTP + stdio subtable servers
      const codexGh = discovered.find((d) => d.name === "codex_github")
      assert.ok(codexGh)
      assert.equal(codexGh.transport, "http")
      assert.deepEqual(codexGh.headers, [
        { name: "X-Codex-Literal", value: "", sensitive: true },
        { name: "X-Org", value: "${GH_ORG}", sensitive: false },
        { name: "Authorization", value: "Bearer ${GITHUB_MCP_PAT}", sensitive: false }
      ])
      assert.deepEqual(codexGh.valuesToEnter, ["X-Codex-Literal"])

      const codexSqlite = discovered.find((d) => d.name === "codex.sqlite")
      assert.ok(codexSqlite)
      assert.equal(codexSqlite.transport, "stdio")
      assert.deepEqual(codexSqlite.args, ["mcp-server-sqlite", "--db-path", "/tmp/test.db"])
      assert.deepEqual(codexSqlite.valuesToEnter, ["SQLITE_AUTH"])

      // Policy parity checks
      assert.equal(isPureEnvReference("${API_KEY}"), true)
      assert.equal(isPureEnvReference("${env:API_KEY}"), true)
      assert.equal(isPureEnvReference("Bearer ${API_KEY}"), true)
      assert.equal(isPureEnvReference("${TOKEN:-sk-secret}"), false)
      assert.equal(isPureEnvReference("${TOKEN:=x}"), false)
      assert.equal(isPureEnvReference("sk-123"), false)
      assert.equal(isPureEnvReference(""), false)
      assert.equal(parseSafeMcpUpstreamUrl("https://mcp.sentry.dev/mcp") !== null, true)
      assert.equal(parseSafeMcpUpstreamUrl("http://127.0.0.1:8787/mcp") !== null, true)
      assert.equal(parseSafeMcpUpstreamUrl("http://mcp.sentry.dev/mcp"), null)
      assert.equal(parseSafeMcpUpstreamUrl("https://user:pass@mcp.sentry.dev/mcp"), null)
      assert.equal(
        admitMcpGatewayRoute({
          sessionCredValid: true,
          routeActive: true,
          repoExcluded: false,
          upstreamHttpsOrLoopback: true,
          hasUpstreamGrant: true
        }),
        MCP_GATEWAY_ADMISSION.AP_INJECT
      )
      assert.ok(parseJsoncText(`{"ok": true, /* comment */ }`))
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
