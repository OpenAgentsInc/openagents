// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 unit tests for SessionMcpHost, PKCE OAuth, harness collision dedup, skills, and HostControlMcpTools #14345).
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, it } from "vitest"
import {
  buildMcpOAuthAuthorizeUrl,
  createMcpOAuthPkceBinding,
  discoverAndRegisterMcpOAuth,
  discoverUnifiedWorkspaceSkills,
  filterEffectiveMcpServersForHarness,
  HOST_CONTROL_MCP_TOOLS,
  normalizeLegacyMcpServerUrl,
  readNativeHarnessMcpNames,
  RECOMMENDED_LOCAL_MCP_CATALOG,
  RUN_LOCAL_COMMAND_SPILL_CHAR_LIMIT,
  SessionMcpHost,
  spillLargeLocalCommandOutput,
  verifyMcpOAuthCallbackBinding,
  type DiffCommentRecord,
  type HostControlMcpBackend,
  type ManagedMcpServerRecord
} from "../src/index.ts"

describe("Centralized MCP, Org-Scoped PKCE, Harness Collision Dedup & Host Control Tools (#14345)", () => {
  it("binds PKCE state to (organizationId, userId) and rejects cross-account browser callbacks", () => {
    assert.ok(RECOMMENDED_LOCAL_MCP_CATALOG.length >= 7)

    const binding = createMcpOAuthPkceBinding({
      serverId: "mcp_github",
      organizationId: "org_alpha",
      userId: "usr_123",
      redirectUri: "http://127.0.0.1:45891/oauth/callback",
      nowMs: 1_000_000,
      ttlMs: 600_000
    })
    const authUrl = buildMcpOAuthAuthorizeUrl({
      authorizationEndpoint: "https://github.com/login/oauth/authorize",
      clientId: "oa-client",
      scopes: ["repo", "read:org"],
      binding
    })
    assert.ok(authUrl.includes("code_challenge_method=S256"))
    assert.ok(authUrl.includes("organization_id=org_alpha"))

    const verified = verifyMcpOAuthCallbackBinding({
      binding,
      returnedState: binding.state,
      expectedOrganizationId: "org_alpha",
      expectedUserId: "usr_123",
      nowMs: 1_050_000
    })
    assert.equal(verified.serverId, "mcp_github")

    assert.throws(
      () =>
        verifyMcpOAuthCallbackBinding({
          binding,
          returnedState: binding.state,
          expectedOrganizationId: "org_beta",
          expectedUserId: "usr_123",
          nowMs: 1_050_000
        }),
      /organization mismatch/i
    )

    assert.throws(
      () =>
        verifyMcpOAuthCallbackBinding({
          binding,
          returnedState: binding.state,
          expectedOrganizationId: "org_alpha",
          expectedUserId: "usr_other",
          nowMs: 1_050_000
        }),
      /identity mismatch/i
    )
  })

  it("deduplicates native ~/.gemini and ~/.claude MCP servers, applies per-repo exclusions, and scans unified skills", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mcp-dedup-"))
    try {
      const geminiDir = path.join(tmp, ".gemini", "config")
      fs.mkdirSync(geminiDir, { recursive: true })
      fs.writeFileSync(
        path.join(geminiDir, "mcp_config.json"),
        JSON.stringify({ mcpServers: { github: { url: "https://api.githubcopilot.com/mcp/" } } })
      )
      fs.writeFileSync(
        path.join(tmp, ".claude.json"),
        JSON.stringify({ mcpServers: { sentry: { url: "https://mcp.sentry.dev/mcp" } } })
      )

      const agyNative = readNativeHarnessMcpNames("antigravity", {
        homeDir: tmp,
        geminiHome: path.join(tmp, ".gemini")
      })
      assert.ok(agyNative.has("github"))

      const claudeNative = readNativeHarnessMcpNames("claude", {
        homeDir: tmp
      })
      assert.ok(claudeNative.has("sentry"))

      const managed: Array<ManagedMcpServerRecord> = [
        {
          id: "s1",
          name: "github",
          displayName: "GitHub",
          transport: "http",
          url: "https://api.githubcopilot.com/mcp/",
          enabled: true,
          hasAccessToken: true,
          createdAtMs: 1,
          updatedAtMs: 1
        },
        {
          id: "s2",
          name: "linear",
          displayName: "Linear",
          transport: "http",
          url: "https://mcp.linear.app/mcp",
          enabled: true,
          hasAccessToken: true,
          createdAtMs: 2,
          updatedAtMs: 2
        },
        {
          id: "s3",
          name: "figma",
          displayName: "Figma",
          transport: "http",
          url: "https://mcp.figma.com/mcp",
          enabled: true,
          hasAccessToken: true,
          createdAtMs: 3,
          updatedAtMs: 3
        }
      ]

      const effectiveForAgy = filterEffectiveMcpServersForHarness({
        servers: managed,
        excludedServerIdsForRepo: new Set(["s3"]),
        nativeHarnessMcpNames: agyNative
      })
      assert.deepEqual(
        effectiveForAgy.map((s) => s.name),
        ["linear"]
      )

      // Unified skill discovery across .agents/skills, .claude/skills, .opencode/skills
      const wsDir = path.join(tmp, "repo")
      for (const [sub, skillName] of [
        [".agents/skills/alpha", "alpha"],
        [".claude/skills/beta", "beta"],
        [".opencode/skills/gamma", "gamma"]
      ] as const) {
        const dir = path.join(wsDir, sub)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(
          path.join(dir, "SKILL.md"),
          `---\nname: ${skillName}\ndescription: Skill ${skillName}\n---\n# ${skillName}\n`
        )
      }
      const skills = discoverUnifiedWorkspaceSkills(wsDir, { homeDir: tmp })
      assert.deepEqual(
        skills.map((s) => s.name).sort(),
        ["alpha", "beta", "gamma"]
      )
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it("serves all 41 mcp__openagents__* tools over loopback SessionMcpHost and enforces symlink-safe >32KB RunLocalCommand spill", async () => {
    assert.equal(HOST_CONTROL_MCP_TOOLS.length, 41)
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "ListConnectedHosts"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "GetAgentQLedger"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "ListFastPathRules"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "TestFastPathPrompt"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "RegisterFastPathRule"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "GetFastPathTelemetry"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "SynthesizeSessionInteraction"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "ResolveSessionInteraction"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "GetExternalDelegatesStatus"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "DelegateToExternalAgent"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "SwarmStatus"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "SwarmInspectTorrent"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "SwarmSearchPirateFace"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "SwarmGetRepoInfo"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "SwarmDownload"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "SwarmControl"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "SwarmSetConfig"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "SwarmPublish"))
    assert.ok(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "SwarmGetGlobalPyramid"))

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mcp-host-"))
    const comments: Array<DiffCommentRecord> = []
    const hugeOut = "X".repeat(RUN_LOCAL_COMMAND_SPILL_CHAR_LIMIT + 2_500)

    const backend: HostControlMcpBackend = {
      whoAmI: async () => ({
        userId: "usr_1",
        email: "dev@openagents.com",
        organizationId: "org_1",
        hostName: "macbook",
        platform: "darwin",
        activeWorkspacePath: tmp
      }),
      listRepositories: async () => [{ path: tmp, displayName: "repo", defaultBranch: "main" }],
      listModels: async () => [{ id: "gemini-4-neon", label: "Gemini 4 Neon", harness: "antigravity" }],
      listWorkspaces: async () => [
        {
          id: tmp,
          name: "repo",
          path: tmp,
          repoRoot: tmp,
          branch: "main",
          targetBranch: "main",
          archived: false
        }
      ],
      getWorkspaces: async () => [],
      createWorkspace: async (input) => ({
        workspace: {
          id: tmp,
          name: input.name,
          path: tmp,
          repoRoot: tmp,
          branch: "ws/test",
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
        workspacePath: tmp,
        updatedAtMs: 1
      }),
      sendSessionMessage: async (input) => ({ ok: true, mode: input.mode }),
      waitForSessions: async () => ({ timedOut: false, sessions: [] }),
      listSessionMessages: async () => ({ messages: [], nextAfterIndex: null }),
      cancelSessions: async (ids) => ({ cancelledIds: ids }),
      getWorkspaceDiff: async () => ({ targetBranch: "main", stat: "M a.ts", diff: "+ok" }),
      getDiffComments: async () => comments,
      addDiffComment: async (input) => {
        const rec: DiffCommentRecord = {
          id: `c_${comments.length + 1}`,
          repoRoot: tmp,
          workspaceId: tmp,
          filePath: input.filePath,
          line: input.line,
          side: input.side ?? "RIGHT",
          body: input.body,
          author: "agent",
          authorName: "Antigravity",
          resolved: false,
          createdAtMs: Date.now()
        }
        comments.push(rec)
        return rec
      },
      setTargetBranch: async (input) => ({ ok: true, targetBranch: input.targetBranch }),
      notifyUser: async () => ({ ok: true }),
      runLocalCommand: async () => ({
        approved: true,
        exitCode: 0,
        timedOut: false,
        output: hugeOut
      })
    }

    const host = new SessionMcpHost({
      hostBackend: backend,
      getWorkspaceDir: () => tmp,
      getManagedServers: () => [
        {
          id: "m_lin",
          name: "linear",
          displayName: "Linear",
          transport: "http",
          url: "https://mcp.linear.app/mcp",
          enabled: true,
          hasAccessToken: true,
          createdAtMs: 1,
          updatedAtMs: 1
        }
      ],
      getExcludedServerIdsForRepo: () => new Set(),
      homeDir: tmp
    })

    try {
      const { baseUrl } = await host.start()
      const decls = host.getAcpMcpDeclarationsForWorkspace({
        repoRoot: tmp,
        harness: "antigravity",
        geminiHome: path.join(tmp, ".gemini")
      })
      assert.ok(decls.some((d) => d.name === "openagents"))
      assert.ok(decls.some((d) => d.name === "linear"))

      const authHeaders = {
        "content-type": "application/json",
        authorization: `Bearer ${host.getBearerSecret()}`
      }

      // Unauthorized request rejected
      const unauth = await fetch(`${baseUrl}/mcp/openagents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      })
      assert.equal(unauth.status, 401)

      // DiffComment + GetDiffComments round-trip
      const addRes = await fetch(`${baseUrl}/mcp/openagents`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "DiffComment",
            arguments: { filePath: "src/app.ts", line: 42, body: "Guard null pointer here." }
          }
        })
      }).then((r) => r.json() as Promise<Record<string, unknown>>)
      assert.ok(addRes["result"])

      const listRes = await fetch(`${baseUrl}/mcp/openagents`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "GetDiffComments", arguments: {} }
        })
      }).then((r) => r.json() as Promise<{ result: { content: Array<{ text: string }> } }>)
      assert.ok(listRes.result.content[0]!.text.includes("Guard null pointer here."))

      // RunLocalCommand > 32,000 chars spills into .context/openagents/run-local-command-output-<id>.txt
      const cmdRes = await fetch(`${baseUrl}/mcp/openagents`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "RunLocalCommand", arguments: { command: "xcodebuild test" } }
        })
      }).then((r) => r.json() as Promise<{ result: { content: Array<{ text: string }> } }>)
      const parsedCmd = JSON.parse(cmdRes.result.content[0]!.text) as {
        truncated: boolean
        spilledPath: string
      }
      assert.equal(parsedCmd.truncated, true)
      assert.ok(parsedCmd.spilledPath.includes(".context/openagents/run-local-command-output-"))
      assert.equal(fs.readFileSync(parsedCmd.spilledPath, "utf8").length, hugeOut.length)

      // GetOpenAgentsOsStatus round-trip over loopback SessionMcpHost
      const osRes = await fetch(`${baseUrl}/mcp/openagents`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: { name: "GetOpenAgentsOsStatus", arguments: {} }
        })
      }).then((r) => r.json() as Promise<{ result: { content: Array<{ text: string }> } }>)
      const parsedOs = JSON.parse(osRes.result.content[0]!.text) as { detected: boolean }
      assert.equal(typeof parsedOs.detected, "boolean")

      // Symlink escape on .context/openagents is rejected by lstat verification
      const escapeDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-escape-"))
      const symlinkWs = fs.mkdtempSync(path.join(os.tmpdir(), "oa-symlink-ws-"))
      try {
        fs.mkdirSync(path.join(symlinkWs, ".context"), { recursive: true })
        fs.symlinkSync(escapeDir, path.join(symlinkWs, ".context", "openagents"))
        await assert.rejects(
          () => spillLargeLocalCommandOutput({ workspaceDir: symlinkWs, rawOutput: hugeOut }),
          /symlink/i
        )
      } finally {
        fs.rmSync(escapeDir, { recursive: true, force: true })
        fs.rmSync(symlinkWs, { recursive: true, force: true })
      }
    } finally {
      await host.close()
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it("uses Linear Streamable HTTP /mcp catalog endpoint and upgrades legacy /sse URL", () => {
    const linear = RECOMMENDED_LOCAL_MCP_CATALOG.find((c) => c.catalogId === "linear")
    assert.ok(linear)
    assert.equal(linear.transport, "http")
    assert.equal(linear.url, "https://mcp.linear.app/mcp")

    const upgraded = normalizeLegacyMcpServerUrl("https://mcp.linear.app/sse", "sse")
    assert.equal(upgraded.upgraded, true)
    assert.equal(upgraded.transport, "http")
    assert.equal(upgraded.url, "https://mcp.linear.app/mcp")
  })

  it("discovers RFC 9728 + RFC 8414 metadata and registers a dynamic OAuth client (public & client_secret_post)", async () => {
    let requireClientSecretPost = false
    const seenDcrMethods: Array<string> = []
    const srv = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      const origin = `http://${req.headers.host}`
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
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
      if (url.pathname === "/.well-known/oauth-authorization-server") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            registration_endpoint: `${origin}/register`,
            token_endpoint_auth_methods_supported: requireClientSecretPost
              ? ["client_secret_post"]
              : ["none", "client_secret_post"],
            code_challenge_methods_supported: ["S256"]
          })
        )
        return
      }
      if (url.pathname === "/register" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
        const method = String(body["token_endpoint_auth_method"] ?? "")
        seenDcrMethods.push(method)
        res.writeHead(201, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            client_id: method === "client_secret_post" ? "dcr_conf_123" : "dcr_pub_123",
            ...(method === "client_secret_post" ? { client_secret: "dcr_sec_456" } : {})
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
    const port = (srv.address() as AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    try {
      const pub = await discoverAndRegisterMcpOAuth({
        resourceUrl: `${origin}/mcp`,
        redirectUri: "http://127.0.0.1:45891/oauth/callback"
      })
      assert.equal(pub.authorizationEndpoint, `${origin}/authorize`)
      assert.equal(pub.tokenEndpoint, `${origin}/token`)
      assert.equal(pub.clientId, "dcr_pub_123")
      assert.equal(pub.clientSecret, undefined)
      assert.equal(pub.resourceUri, `${origin}/mcp`)
      assert.deepEqual(pub.scopes, ["read", "write"])

      requireClientSecretPost = true
      const conf = await discoverAndRegisterMcpOAuth({
        resourceUrl: `${origin}/mcp`,
        redirectUri: "http://127.0.0.1:45891/oauth/callback"
      })
      assert.equal(conf.clientId, "dcr_conf_123")
      assert.equal(conf.clientSecret, "dcr_sec_456")
      assert.deepEqual(seenDcrMethods, ["none", "client_secret_post"])
    } finally {
      srv.closeAllConnections?.()
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  })
})
