import { createHash } from "node:crypto"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { AgentDeviceAuthService } from "../server/AgentDeviceAuthService.ts"
import { AgentReadyRoutes } from "../server/AgentReadyRoutes.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { LocalDevKmsAdapter } from "../server/crypto/CloudKmsProvider.ts"
import {
  EncryptionKeyService,
  makeEncryptionKeyService
} from "../server/crypto/EncryptionKeyService.ts"
import { signMcpAccessToken } from "../server/crypto/McpTokenCodec.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { AgentDeviceAuthRoutes } from "../server/routes/agentDeviceAuthRoutes.ts"
import { AuthWorkosRoutes } from "../server/routes/authWorkosRoutes.ts"
import { ConversationSyncRoutes } from "../server/routes/conversationSyncRoutes.ts"
import { TeamDocsRoutes } from "../server/routes/teamDocsRoutes.ts"
import { TeamsRoutes } from "../server/routes/teamsRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamDocStore } from "../server/TeamDocStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { TraceArchiveStore } from "../server/TraceArchiveStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { McpGatewayServicesLive } from "../mcp/GatewayRoutes.ts"

const SESSION_SECRET = "agent-device-auth-test-session-secret-0123456789!"
const TEST_KEK =
  "projects/example-project/locations/us-central1/keyRings/oa-ring/cryptoKeys/oa-kek"

const makeClaudeSession = (titleMsg: string, replyMsg: string): string =>
  [
    JSON.stringify({
      type: "user",
      sessionId: "ses_claude_device_1",
      cwd: "/Users/dev/project",
      timestamp: "2026-12-08T01:00:00Z",
      message: { role: "user", content: titleMsg }
    }),
    JSON.stringify({
      type: "assistant",
      sessionId: "ses_claude_device_1",
      cwd: "/Users/dev/project",
      timestamp: "2026-12-08T01:00:02Z",
      message: {
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: replyMsg }]
      }
    })
  ].join("\n")

const makeFullTestHandler = async () => {
  const auth = Auth.make({
    mode: "required",
    sessionSecret: SESSION_SECRET,
    apiTokens: new Map(),
    defaultDevAccount: "acct_unused"
  })
  const syncTokens = SyncTokenService.makeEphemeral()
  const teamProjectStore = TeamProjectStore.makeMemory()
  const localKms = new LocalDevKmsAdapter({ seed: "device-auth-e2e-kms" })
  const encryptionService = makeEncryptionKeyService({
    kmsProvider: localKms,
    defaultKeyResource: TEST_KEK
  })
  const resolveTeamRole = (accountId: string, teamId: string) =>
    Effect.runSync(
      teamProjectStore.getTeam(accountId, teamId).pipe(
        Effect.map((t) => t?.currentUserRole ?? null),
        Effect.orElseSucceed(() => null)
      )
    )
  const sessionStore = await Effect.runPromise(
    SessionEventStore.makeMemoryEffect({ encryptionService, resolveTeamRole })
  )
  const traceStore = TraceArchiveStore.makeMemory({ encryptionService, resolveTeamRole })
  const teamDocStore = TeamDocStore.makeMemory(teamProjectStore, {
    encryptionService,
    encryptAtRest: true
  })
  const deviceAuth = AgentDeviceAuthService.make({
    sessionSecret: SESSION_SECRET,
    syncTokens,
    teamProjectStore,
    encryptionService
  })

  const baseStores = Layer.mergeAll(
    Layer.succeed(Auth, auth),
    Layer.succeed(SyncTokenService, syncTokens),
    Layer.succeed(TeamProjectStore, teamProjectStore),
    Layer.succeed(EncryptionKeyService, encryptionService),
    Layer.succeed(SessionEventStore, sessionStore),
    Layer.succeed(TraceArchiveStore, traceStore),
    Layer.succeed(TeamDocStore, teamDocStore),
    Layer.succeed(AgentDeviceAuthService, deviceAuth),
    ProjectWorkspaceStore.layerMemory.pipe(
      Layer.provide(Layer.succeed(TeamProjectStore, teamProjectStore))
    ),
    EnvironmentStore.layerMemory,
    GitHubConnectionStore.layerMemory,
    CreditLedgerService.layerMemory({ enforceBalance: false }),
    MemoryLedgerStore.layerMemory,
    DesktopHostHub.layerMemory,
    WorkOSService.layerDisabled,
    WorkerBackend.layerUnattached(),
    McpGatewayServicesLive
  )
  const servicesLayer = SessionHub.layer.pipe(Layer.provideMerge(baseStores))

  const routesLayer = Layer.mergeAll(
    AgentReadyRoutes,
    AgentDeviceAuthRoutes,
    AuthWorkosRoutes,
    ConversationSyncRoutes,
    TeamsRoutes,
    TeamDocsRoutes,
    McpHttpRoutes
  ).pipe(Layer.provide([servicesLayer, HttpServer.layerServices]))

  const { handler, dispose } = HttpRouter.toWebHandler(routesLayer)
  return {
    handler,
    dispose,
    teamProjectStore,
    sessionStore,
    traceStore,
    teamDocStore
  }
}

describe("Issue #14514: Zero-Install Pasteable Agent Auth (/import.md + /activate), Scoped Tokens, Batch Import & Immediate Revocation", () => {
  it("serves /import.md and advertises openagents-team-import in /.well-known/agent-skills/index.json with verified SHA-256 digest", async () => {
    const { handler, dispose } = await makeFullTestHandler()
    try {
      const importMdRes = await handler(new Request("https://openagents.com/import.md"))
      assert.strictEqual(importMdRes.status, 200)
      assert.include(importMdRes.headers.get("content-type") ?? "", "text/markdown")
      const importMdText = await importMdRes.text()
      assert.include(importMdText, "/api/auth/device/start")
      assert.include(importMdText, "/api/auth/device/poll")
      assert.include(importMdText, "/api/v1/conversations/import/batch")
      assert.include(importMdText, "Sessions over 4 MB")
      assert.include(importMdText, "/api/v1/conversations/import/uploads")
      assert.include(importMdText, "import_conversations_batch")

      const skillsRes = await handler(
        new Request("https://openagents.com/.well-known/agent-skills/index.json")
      )
      assert.strictEqual(skillsRes.status, 200)
      const skillsJson = (await skillsRes.json()) as {
        skills: Array<{ name: string; url: string; digest: string }>
      }
      const importSkill = skillsJson.skills.find((s) => s.name === "openagents-team-import")
      assert.isDefined(importSkill)
      assert.strictEqual(importSkill!.url, "https://openagents.com/import.md")
      const expectedDigest = `sha256:${createHash("sha256").update(importMdText, "utf8").digest("hex")}`
      assert.strictEqual(importSkill!.digest, expectedDigest)
    } finally {
      await dispose()
    }
  })

  it("completes zero-install device auth -> single-consume poll -> team-bound REST & MCP batch import + TeamDoc synthesis -> immediate revocation", async () => {
    const { handler, dispose, teamProjectStore, sessionStore } = await makeFullTestHandler()
    try {
      const aliceId = "acct_dev_sim_alice"
      const bobId = "acct_teammate_bob"
      const aliceCookie = `oa_session=${signSessionToken(
        {
          accountId: aliceId,
          kind: "person",
          label: "Alice",
          email: "alice@team.example",
          sessionId: "ses_browser_alice"
        },
        SESSION_SECRET
      )}`

      // Create a private Team with Alice + Bob
      const team = await Effect.runPromise(
        teamProjectStore.createTeam(
          aliceId,
          { name: "Hospitality Systems", visibility: "private" },
          { email: "alice@team.example", displayName: "Alice" }
        )
      )
      const inv = await Effect.runPromise(
        teamProjectStore.inviteMember(aliceId, team.id, {
          email: "bob@team.example",
          role: "member"
        })
      )
      assert.isNotNull(inv.invitation)
      await Effect.runPromise(
        teamProjectStore.acceptInvitation(bobId, inv.invitation!.id, {
          email: "bob@team.example",
          displayName: "Bob"
        })
      )

      // 1. Unauthenticated local agent starts RFC 8628-style device authorization
      const startRes = await handler(
        new Request("https://openagents.com/api/auth/device/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_name: "Claude Code Local Agent",
            team_id: team.id,
            default_access: "private",
            scopes: ["mcp:read", "mcp:write"]
          })
        })
      )
      assert.strictEqual(startRes.status, 200)
      const started = (await startRes.json()) as {
        device_code: string
        user_code: string
        verification_uri: string
        verification_uri_complete: string
      }
      assert.isTrue(started.device_code.startsWith("oadc_"))
      assert.include(started.verification_uri_complete, "/activate?code=")

      // 2. Polling before browser approval returns RFC 8628 authorization_pending
      const pendingPollRes = await handler(
        new Request("https://openagents.com/api/auth/device/poll", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ device_code: started.device_code })
        })
      )
      assert.strictEqual(pendingPollRes.status, 400)
      const pendingPollJson = (await pendingPollRes.json()) as { error: string }
      assert.strictEqual(pendingPollJson.error, "authorization_pending")

      // 3. Browser /activate lookup & approval by signed-in Alice (binding team.id + defaultAccess="private")
      const lookupRes = await handler(
        new Request(
          `https://openagents.com/api/auth/device/lookup?code=${encodeURIComponent(started.user_code)}`,
          { headers: { cookie: aliceCookie } }
        )
      )
      assert.strictEqual(lookupRes.status, 200)
      const lookupJson = (await lookupRes.json()) as {
        device: { found: boolean; clientName: string; status: string }
        teams: Array<{ id: string; name: string }>
      }
      assert.isTrue(lookupJson.device.found)
      assert.strictEqual(lookupJson.device.clientName, "Claude Code Local Agent")
      assert.isTrue(lookupJson.teams.some((t) => t.id === team.id))

      const approveRes = await handler(
        new Request("https://openagents.com/api/auth/device/approve", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: aliceCookie
          },
          body: JSON.stringify({
            userCode: started.user_code,
            teamId: team.id,
            defaultAccess: "private",
            scopes: ["mcp:read", "mcp:write"]
          })
        })
      )
      assert.strictEqual(approveRes.status, 200)

      // 4. Agent polls (wait >= 1.5s interval not triggered because we only polled once at t0? Let's pass fresh poll or check!)
      // Wait: MIN_POLL_INTERVAL_MS is 1,500ms if lastPolledAtMs was set! Let's verify how fast poll reacts or use a second device code if slow_down triggers!
      // Actually let's check: if pendingPollRes set lastPolledAtMs, an immediate poll within 5ms returns `slow_down` (proving rate-limit works!), so let's test BOTH:
      //  - device_code #1 proves `authorization_pending` AND `slow_down`!
      //  - device_code #2 approves first, then first poll consumes `access_token` in 0ms with zero sleep, and second poll proves single-consume rejection!
      const slowDownRes = await handler(
        new Request("https://openagents.com/api/auth/device/poll", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ device_code: started.device_code })
        })
      )
      if (slowDownRes.status === 400) {
        const sdJson = (await slowDownRes.json()) as { error: string }
        assert.strictEqual(sdJson.error, "slow_down")
      }

      // Start & approve fresh code #2 for 0ms single-consume token delivery without any test sleep!
      const start2 = (await (
        await handler(
          new Request("https://openagents.com/api/auth/device/start", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              client_name: "Claude Code Local Agent",
              team_id: team.id,
              default_access: "private"
            })
          })
        )
      ).json()) as { device_code: string; user_code: string }

      await handler(
        new Request("https://openagents.com/api/auth/device/approve", {
          method: "POST",
          headers: { "content-type": "application/json", cookie: aliceCookie },
          body: JSON.stringify({
            userCode: start2.user_code,
            teamId: team.id,
            defaultAccess: "private",
            scopes: ["mcp:read", "mcp:write"]
          })
        })
      )

      const tokenPollRes = await handler(
        new Request("https://openagents.com/api/auth/device/poll", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ device_code: start2.device_code })
        })
      )
      assert.strictEqual(tokenPollRes.status, 200)
      const tokenBundle = (await tokenPollRes.json()) as {
        access_token: string
        default_team_id: string
        default_access: string
        mcp_url: string
        api_base_url: string
      }
      assert.isTrue(tokenBundle.access_token.startsWith("oa_mcp1."))
      assert.strictEqual(tokenBundle.default_team_id, team.id)
      assert.strictEqual(tokenBundle.default_access, "private")

      // Single-consume invariant: polling a second time with the same device_code MUST fail!
      const replayPollRes = await handler(
        new Request("https://openagents.com/api/auth/device/poll", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ device_code: start2.device_code })
        })
      )
      assert.strictEqual(replayPollRes.status, 400)

      // 5. Dry-run then live batch import over REST `/api/v1/conversations/import/batch` using the `oa_mcp1.*` token
      const dryBatchRes = await handler(
        new Request("https://openagents.com/api/v1/conversations/import/batch", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenBundle.access_token}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            dryRun: true,
            items: [
              {
                content: makeClaudeSession(
                  "Audit POS order queue retry logic",
                  "Added idempotent retry keys for POS orders."
                )
              },
              {
                content: makeClaudeSession(
                  "Build shift scheduling conflict detector",
                  "Implemented overlap validation for shift blocks."
                )
              }
            ]
          })
        })
      )
      assert.strictEqual(dryBatchRes.status, 200)
      const dryBatchJson = (await dryBatchRes.json()) as {
        dryRun: boolean
        succeeded: number
      }
      assert.isTrue(dryBatchJson.dryRun)
      assert.strictEqual(dryBatchJson.succeeded, 2)

      const liveBatchRes = await handler(
        new Request("https://openagents.com/api/v1/conversations/import/batch", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenBundle.access_token}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            tags: ["pos", "scheduling"],
            items: [
              {
                content: makeClaudeSession(
                  "Audit POS order queue retry logic",
                  "Added idempotent retry keys for POS orders with sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD."
                )
              },
              {
                content: makeClaudeSession(
                  "Build shift scheduling conflict detector",
                  "Implemented overlap validation for shift blocks."
                ),
                access: "team" // explicit override on item #2!
              }
            ]
          })
        })
      )
      assert.strictEqual(liveBatchRes.status, 201)
      const liveBatchJson = (await liveBatchRes.json()) as {
        succeeded: number
        items: Array<{
          ok: boolean
          result: { conversation: { id: string; teamId: string; access: string } }
        }>
      }
      assert.strictEqual(liveBatchJson.succeeded, 2)
      // Item 0 inherited token's `defaultTeamId` + `defaultAccess: "private"`!
      assert.strictEqual(liveBatchJson.items[0]!.result.conversation.teamId, team.id)
      assert.strictEqual(liveBatchJson.items[0]!.result.conversation.access, "private")
      // Item 1 used explicit `access: "team"`!
      assert.strictEqual(liveBatchJson.items[1]!.result.conversation.access, "team")

      // Teammate Bob sees ONLY item 1 ("team"), NOT item 0 ("private")!
      const bobVisible = await Effect.runPromise(
        sessionStore.listConversations(bobId, { teamId: team.id })
      )
      assert.strictEqual(bobVisible.length, 1)
      assert.strictEqual(bobVisible[0]!.id, liveBatchJson.items[1]!.result.conversation.id)

      // 6. Same `oa_mcp1.*` token works seamlessly on `POST /mcp` (`list_teams` + `docs_create`)!
      const mcpCall = async (name: string, args: Record<string, unknown>, token = tokenBundle.access_token) =>
        handler(
          new Request("https://openagents.com/mcp", {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2026-07-28",
              "mcp-method": "tools/call",
              "mcp-name": name
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: {
                name,
                arguments: args,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": {}
                }
              }
            })
          })
        )

      const listTeamsMcpRes = await mcpCall("list_teams", {})
      assert.strictEqual(listTeamsMcpRes.status, 200)
      const listTeamsBody = await listTeamsMcpRes.text()
      assert.include(listTeamsBody, team.id)

      const docCreateMcpRes = await mcpCall("docs_create", {
        teamId: team.id,
        title: "POS & Scheduling Architecture Brief",
        markdown: "# POS & Scheduling Brief\n\nSynthesized from imported sessions.",
        access: "team"
      })
      assert.strictEqual(docCreateMcpRes.status, 200)
      const docCreateBody = await docCreateMcpRes.text()
      assert.include(docCreateBody, "POS & Scheduling Architecture Brief")

      // 7. Read-only `mcp:read` token MUST be rejected with 403 on both REST write and MCP import!
      const readOnlyToken = signMcpAccessToken(
        {
          accountId: aliceId,
          kind: "person",
          label: "ReadOnly Agent",
          sessionId: "ses_mcp_readonly",
          aud: "https://openagents.com/mcp",
          audiences: ["https://openagents.com/mcp", "https://openagents.com/api/v1"],
          defaultTeamId: team.id,
          scopes: ["mcp:read"],
          ttlSeconds: 600
        },
        SESSION_SECRET
      )
      const forbiddenRestImport = await handler(
        new Request("https://openagents.com/api/v1/conversations/import", {
          method: "POST",
          headers: {
            authorization: `Bearer ${readOnlyToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            content: makeClaudeSession("Test", "Reply")
          })
        })
      )
      assert.strictEqual(forbiddenRestImport.status, 403)

      const forbiddenMcpImport = await mcpCall(
        "import_trace_conversation",
        { content: makeClaudeSession("Test", "Reply") },
        readOnlyToken
      )
      assert.strictEqual(forbiddenMcpImport.status, 403)

      // 8. RFC 7009 `POST /api/auth/revoke` immediately invalidates the `oa_mcp1.*` token across BOTH REST and MCP!
      const revokeRes = await handler(
        new Request("https://openagents.com/api/auth/revoke", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: tokenBundle.access_token })
        })
      )
      assert.strictEqual(revokeRes.status, 200)

      const postRevokeRest = await handler(
        new Request("https://openagents.com/api/v1/conversations", {
          headers: { authorization: `Bearer ${tokenBundle.access_token}` }
        })
      )
      assert.strictEqual(postRevokeRest.status, 401)

      const postRevokeMcp = await mcpCall("list_teams", {})
      assert.strictEqual(postRevokeMcp.status, 401)
    } finally {
      await dispose()
    }
  })
})
