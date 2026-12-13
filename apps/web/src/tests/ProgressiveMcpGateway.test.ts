import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { describe, it } from "@effect/vitest"
import { Context, Effect, Layer, Schema } from "effect"
import { McpClient, McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { makeMcpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { validateProtectedResourceMetadata } from "../mcp/OAuthPolicy.ts"
import { signMcpAccessToken } from "../mcp/OAuthServer.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { formatPinnedProjectContext } from "@openagentsinc/shared/wire-encode.ts"
import { formatWorkspaceManifest } from "@openagentsinc/shared/workspace-manifest.ts"

const require = createRequire(import.meta.url)

const startNodeServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly server: http.Server; readonly origin: string }> => {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: String(err) }))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as { port: number }
  return { server, origin: `http://127.0.0.1:${addr.port}` }
}

const readHttpBody = async (req: http.IncomingMessage): Promise<string> => {
  const chunks: Array<Buffer> = []
  for await (const c of req) chunks.push(Buffer.from(c))
  return Buffer.concat(chunks).toString("utf8")
}

describe("Progressive MCP Tool Gateway & Zero-Config oa-mcp Code-Mode (#17-#21)", () => {
  it("exposes ONLY 5 meta-tools on POST /mcp/gateway (and ?mode=progressive), drives Projects v2 + Memory Ledger + mounted connectors, enforces scopes, and runs sandboxed Code-Mode", async () => {
    const secret = "progressive-mcp-gateway-secret-0123456789!"
    const bridgeToken = "progressive-bridge-token-9876543210"
    const prevBridge = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

    // 1. Remote mounted MCP 2026-07-28 connector
    const RemotePingTool = Tool.make("ping_service", {
      description: "Check upstream connector service status",
      parameters: Schema.Struct({ target: Schema.String }),
      success: Schema.Struct({ ok: Schema.Boolean, target: Schema.String, region: Schema.String })
    }).annotate(Tool.Readonly, true)
    const RemoteToolkit = Toolkit.make(RemotePingTool)
    const remoteLayer = McpServer.layerHttpRequestScoped({
      name: "remote-ops",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
      registrations: McpServer.toolkit(RemoteToolkit).pipe(
        Layer.provide(
          RemoteToolkit.toLayer({
            ping_service: ({ target }) => Effect.succeed({ ok: true, target, region: "us-central1" })
          })
        )
      )
    }).pipe(Layer.provide(HttpServer.layerServices))
    const remoteWeb = HttpRouter.toWebHandler(remoteLayer)
    const remoteSrv = await startNodeServer(async (req, res) => {
      const body = req.method !== "GET" && req.method !== "HEAD" ? await readHttpBody(req) : undefined
      const webReq = new Request(`${remoteSrv.origin}${req.url || "/"}`, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(body !== undefined ? { body } : {})
      })
      const webRes = await remoteWeb.handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    // 2. Full Control Plane + McpHttpRoutes
    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_prog_dev"
    })
    const vaultCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(McpCredentialVault.layerMemory("prog-vault-secret-012345")))
    )
    const vault = Context.get(vaultCtx, McpCredentialVault)
    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, authInstance),
      Layer.succeed(McpCredentialVault, vault),
      GoalVerifier.layerFromEnv,
      SessionEventStore.layerMemory,
      MemoryLedgerStore.layerMemory,
      GitHubConnectionStore.layerFromEnv,
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv,
      ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory)),
      McpGateway.layer.pipe(
        Layer.provideMerge(McpOAuthClient.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(McpCredentialVault, vault),
            McpCacheStore.layerMemory(),
            FetchHttpClient.layer
          )
        )
      )
    )
    const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
    const withHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
    const fullControlPlane = ProjectCoordinator.layer.pipe(Layer.provideMerge(withHub))

    const routesLayer = Layer.mergeAll(makeMcpHttpRoutes(), HttpServer.layerServices).pipe(
      Layer.provide(fullControlPlane),
      Layer.provide(HttpServer.layerServices)
    )
    const web = HttpRouter.toWebHandler(routesLayer)
    const mcpSrv = await startNodeServer(async (req, res) => {
      const rawBody = req.method !== "GET" && req.method !== "HEAD" ? await readHttpBody(req) : undefined
      const webReq = new Request(`${mcpSrv.origin}${req.url || "/"}`, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(rawBody !== undefined ? { body: rawBody } : {})
      })
      const webRes = await web.handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    // 3. Simulated sandbox loopback proxy forwarding `/local/gateway/*` -> `/api/internal/mcp/gateway/*`
    const sessionSecret = "sandbox_ephemeral_secret_0123456789abcdef"
    let pinnedProjectId = ""
    const loopbackSrv = await startNodeServer(async (req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1")
      if (req.headers["x-oa-session-secret"] !== sessionSecret) {
        res.statusCode = 401
        res.end(JSON.stringify({ error: "Invalid session secret" }))
        return
      }
      if (!u.pathname.startsWith("/local/gateway/")) {
        res.statusCode = 404
        res.end(JSON.stringify({ error: "Not found" }))
        return
      }
      const op = u.pathname.slice("/local/gateway/".length)
      const bodyRaw = await readHttpBody(req)
      const body = bodyRaw ? (JSON.parse(bodyRaw) as Record<string, unknown>) : {}
      const up = await fetch(`${mcpSrv.origin}/api/internal/mcp/gateway/${op}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": bridgeToken
        },
        body: JSON.stringify({
          ...body,
          ...(pinnedProjectId && !body["project_id"] && !body["projectId"]
            ? { project_id: pinnedProjectId }
            : {}),
          accountId: "acct_prog_alice"
        })
      })
      res.statusCode = up.status
      res.setHeader("content-type", "application/json")
      res.end(await up.text())
    })

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mcp-cli-test-"))
    const authFilePath = path.join(tmpDir, "oa-desktop-test.json")
    fs.writeFileSync(
      authFilePath,
      JSON.stringify({
        baseUrl: loopbackSrv.origin,
        gatewayUrl: `${loopbackSrv.origin}/local/gateway`,
        secret: sessionSecret
      }),
      { mode: 0o600 }
    )

    try {
      const gatewayUrl = `${mcpSrv.origin}/mcp/gateway`

      // A. RFC 9728 PRM for /mcp/gateway + GET 405
      const prmRes = await fetch(`${mcpSrv.origin}/.well-known/oauth-protected-resource/mcp/gateway`)
      assert.strictEqual(prmRes.status, 200)
      const prm = await Effect.runPromise(validateProtectedResourceMetadata(await prmRes.json(), gatewayUrl))
      assert.strictEqual(prm.resource, gatewayUrl)

      const getRes = await fetch(gatewayUrl, { method: "GET" })
      assert.strictEqual(getRes.status, 405)

      const bearerToken = signSessionToken(
        { accountId: "acct_prog_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        secret
      )

      // B. McpClient v2026_07_28 on POST /mcp/gateway sees ONLY 5 meta-tools (not 39!)
      const createdProjectId = await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          const { tools } = yield* client.listToolsWithCacheHint()
          const names = tools.map((t) => t.name).sort()
          assert.deepStrictEqual(names, ["call", "describe", "execute", "resume", "search", "skills"])

          const tool = (name: string) => tools.find((t) => t.name === name)!

          // 1. skills
          const skillsList = yield* client.callTool({ tool: tool("skills"), arguments: {} })
          assert.isNotTrue(skillsList.isError)
          const skillsData = skillsList.structuredContent as { skills: Array<{ namespace: string; name: string }> }
          assert.isTrue(skillsData.skills.some((s) => s.namespace === "openagents" && s.name === "control-plane"))

          const skillDoc = yield* client.callTool({
            tool: tool("skills"),
            arguments: { namespace: "openagents", name: "control-plane", file: "references/workflows.md" }
          })
          assert.isNotTrue(skillDoc.isError)
          assert.include((skillDoc.structuredContent as { document: { text: string } }).document.text, "Progressive Gateway")

          // 2. search (pagination + namespace filtering)
          const page1 = yield* client.callTool({
            tool: tool("search"),
            arguments: { namespace: "openagents.projects", limit: 3 }
          })
          assert.isNotTrue(page1.isError)
          const p1 = page1.structuredContent as {
            items: Array<{ path: string }>
            totalMatches: number
            remaining: number
            next: { offset: number; limit: number } | null
          }
          assert.strictEqual(p1.totalMatches, 5)
          assert.strictEqual(p1.items.length, 3)
          assert.strictEqual(p1.remaining, 2)
          assert.isNotNull(p1.next)

          const page2 = yield* client.callTool({
            tool: tool("search"),
            arguments: { namespace: "openagents.projects", limit: 3, offset: p1.next!.offset }
          })
          const p2 = page2.structuredContent as { items: Array<{ path: string }>; remaining: number; next: unknown }
          assert.strictEqual(p2.items.length, 2)
          assert.strictEqual(p2.remaining, 0)
          assert.isNull(p2.next)

          // 3. describe (full signature + fuzzy suggestions for missing path)
          const desc = yield* client.callTool({
            tool: tool("describe"),
            arguments: { paths: ["openagents.projects.create", "openagents.projects.creat"] }
          })
          assert.isNotTrue(desc.isError)
          const descData = desc.structuredContent as {
            items: Array<{ path: string; signature: string }>
            missing: Array<{ path: string; matches: Array<string> }>
          }
          assert.strictEqual(descData.items.length, 1)
          assert.include(descData.items[0]!.signature, "tools.openagents.projects.create")
          assert.strictEqual(descData.missing.length, 1)
          assert.include(descData.missing[0]!.matches, "openagents.projects.create")

          // 4. call (create project, mount remote connector, batch call built-in + remote connector!)
          const createdCall = yield* client.callTool({
            tool: tool("call"),
            arguments: {
              calls: {
                path: "openagents.projects.create",
                input: { name: "Progressive Gateway Project", goal: "Keep prompts tiny" }
              }
            }
          })
          assert.isNotTrue(createdCall.isError)
          const createdRes = (
            createdCall.structuredContent as { results: Array<{ ok: boolean; value: { project: { id: string } } }> }
          ).results[0]!
          assert.isTrue(createdRes.ok)
          const pid = createdRes.value.project.id

          yield* vault.upsertConnector("acct_prog_alice", pid, {
            id: "remote-ops",
            name: "Remote Ops",
            url: `${remoteSrv.origin}/mcp`,
            authMode: "none",
            protocolPreference: "2026-07-28"
          })

          // Search now discovers remote connector tool dynamically when project_id is provided
          const connSearch = yield* client.callTool({
            tool: tool("search"),
            arguments: { project_id: pid, namespace: "remote-ops" }
          })
          const cs = connSearch.structuredContent as { items: Array<{ path: string }> }
          assert.strictEqual(cs.items.length, 1)
          assert.strictEqual(cs.items[0]!.path, "remote-ops.ping_service")

          // Concurrent batch call across built-in + mounted remote MCP connector!
          const batchRes = yield* client.callTool({
            tool: tool("call"),
            arguments: {
              project_id: pid,
              calls: [
                {
                  path: "openagents.memory.upsert_fact",
                  input: { scope: "project", project_id: pid, key: "arch.mode", text: "Progressive 5-tool gateway" }
                },
                {
                  path: "remote-ops.ping_service",
                  input: { target: "sandbox-bridge" }
                }
              ]
            }
          })
          assert.isNotTrue(batchRes.isError)
          const batch = (batchRes.structuredContent as { results: Array<{ ok: boolean; value: any }> }).results
          assert.strictEqual(batch.length, 2)
          assert.isTrue(batch[0]!.ok)
          assert.isTrue(batch[1]!.ok)
          assert.strictEqual(batch[1]!.value.region, "us-central1")

          // 5. execute (Code-Mode: multi-step chaining + filtering in ONE turn!)
          const execRes = yield* client.callTool({
            tool: tool("execute"),
            arguments: {
              project_id: pid,
              code: `
                const list = await tools.openagents.projects.list({});
                const verify = await tools.openagents.memory.verify_ledger({ scope: "project" });
                const ping = await tools["remote-ops"].ping_service({ target: "code-mode" });
                return {
                  projectNames: list.projects.map((p) => p.name),
                  ledgerOk: verify.ok,
                  checkedCount: verify.checkedCount,
                  pingRegion: ping.region
                };
              `
            }
          })
          assert.isNotTrue(execRes.isError)
          const execData = execRes.structuredContent as {
            ok: boolean
            value: { projectNames: Array<string>; ledgerOk: boolean; checkedCount: number; pingRegion: string }
            callLog: Array<{ path: string; ok: boolean }>
          }
          assert.isTrue(execData.ok)
          assert.include(execData.value.projectNames, "Progressive Gateway Project")
          assert.isTrue(execData.value.ledgerOk)
          assert.strictEqual(execData.value.checkedCount, 1)
          assert.strictEqual(execData.value.pingRegion, "us-central1")
          assert.strictEqual(execData.callLog.length, 3)

          // 6. Code-Mode sandbox escape attempts MUST fail cleanly
          const escapeProc = yield* client.callTool({
            tool: tool("execute"),
            arguments: { code: `return process.env` }
          })
          assert.isFalse((escapeProc.structuredContent as { ok: boolean }).ok)

          const escapeFunc = yield* client.callTool({
            tool: tool("execute"),
            arguments: { code: `return (() => {}).constructor("return process")()` }
          })
          assert.isFalse((escapeFunc.structuredContent as { ok: boolean }).ok)

          // 7. Code-Mode max_tool_calls budget enforcement
          const budgetHit = yield* client.callTool({
            tool: tool("execute"),
            arguments: {
              max_tool_calls: 1,
              code: `
                await tools.openagents.projects.list({});
                await tools.openagents.projects.list({});
                return true;
              `
            }
          })
          const budgetData = budgetHit.structuredContent as { ok: boolean; error?: { code: string } }
          assert.isFalse(budgetData.ok)
          assert.strictEqual(budgetData.error?.code, "budget_exceeded")

          return pid
        }).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "progressive-test-client",
              version: "1.0.0",
              protocol: McpProtocol.v2026_07_28,
              url: gatewayUrl,
              headers: { authorization: `Bearer ${bearerToken}` }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )

      pinnedProjectId = createdProjectId

      // C. Alias `POST /mcp?mode=progressive` also returns exactly 6 tools
      await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          const { tools } = yield* client.listToolsWithCacheHint()
          assert.strictEqual(tools.length, 6)
        }).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "alias-progressive-client",
              version: "1.0.0",
              protocol: McpProtocol.v2026_07_28,
              url: `${mcpSrv.origin}/mcp?mode=progressive`,
              headers: { authorization: `Bearer ${bearerToken}` }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )

      // D. Dynamic OAuth scope enforcement on /mcp/gateway: mcp:read allows read calls, blocks mutating calls!
      const readOnlyToken = signMcpAccessToken(
        { accountId: "acct_prog_alice", aud: gatewayUrl, scopes: ["mcp:read"] },
        secret
      )
      await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          const { tools } = yield* client.listToolsWithCacheHint()
          const callTool = tools.find((t) => t.name === "call")!

          const readOk = yield* client.callTool({
            tool: callTool,
            arguments: { calls: { path: "openagents.projects.list", input: {} } }
          })
          assert.isTrue((readOk.structuredContent as { results: Array<{ ok: boolean }> }).results[0]!.ok)

          const writeBlocked = yield* client.callTool({
            tool: callTool,
            arguments: { calls: { path: "openagents.projects.create", input: { name: "Blocked" } } }
          })
          const first = (
            writeBlocked.structuredContent as { results: Array<{ ok: boolean; error?: { code: string } }> }
          ).results[0]!
          assert.isFalse(first.ok)
          assert.strictEqual(first.error?.code, "insufficient_scope")
        }).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "readonly-gateway-client",
              version: "1.0.0",
              protocol: McpProtocol.v2026_07_28,
              url: gatewayUrl,
              headers: { authorization: `Bearer ${readOnlyToken}` }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )

      // E. Zero-config oa-mcp CLI using ONLY OA_DESKTOP_AUTH_FILE (ZERO bearer/bridge tokens in env!)
      const oaMcp = require("../sandbox/oa-mcp.cjs") as {
        runCli: (
          argv: ReadonlyArray<string>,
          opts?: { env?: Record<string, string>; stdout?: (s: string) => void; stderr?: (s: string) => void }
        ) => Promise<number>
      }
      const runOaMcp = async (argv: ReadonlyArray<string>) => {
        let out = ""
        let err = ""
        const code = await oaMcp.runCli(argv, {
          env: { OA_DESKTOP_AUTH_FILE: authFilePath },
          stdout: (s) => {
            out += s
          },
          stderr: (s) => {
            err += s
          }
        })
        return { code, out, err }
      }

      const cliSearch = await runOaMcp(["search", "memory", "--json"])
      assert.strictEqual(cliSearch.code, 0, cliSearch.err)
      const cliSearchJson = JSON.parse(cliSearch.out) as { items: Array<{ path: string }> }
      assert.isTrue(cliSearchJson.items.some((i) => i.path === "openagents.memory.verify_ledger"))

      const cliDescribe = await runOaMcp(["describe", "openagents.projects.list", "--json"])
      assert.strictEqual(cliDescribe.code, 0, cliDescribe.err)
      assert.include(cliDescribe.out, "tools.openagents.projects.list")

      const cliCall = await runOaMcp(["call", "openagents.projects.list", "{}"])
      assert.strictEqual(cliCall.code, 0, cliCall.err)
      assert.include(cliCall.out, "Progressive Gateway Project")

      // Remote AST Code-Mode via oa-mcp execute (ZERO node:vm; routes directly to /local/gateway/execute)
      const cliExec = await runOaMcp([
        "execute",
        `const ps = await tools.openagents.projects.list({}); const ping = await tools["remote-ops"].ping_service({ target: "oa-mcp-cli" }); return { count: ps.projects.length, target: ping.target };`
      ])
      assert.strictEqual(cliExec.code, 0, cliExec.err)
      const cliExecJson = JSON.parse(cliExec.out) as {
        ok: boolean
        value: { count: number; target: string }
        callLog: Array<{ path: string; ok: boolean }>
      }
      assert.isTrue(cliExecJson.ok)
      assert.strictEqual(cliExecJson.value.count, 1)
      assert.strictEqual(cliExecJson.value.target, "oa-mcp-cli")
      assert.strictEqual(cliExecJson.callLog.length, 2)

      // Resumable write-approval flow via oa-mcp execute --require-approval-for-writes + oa-mcp resume (#14684)
      const cliPaused = await runOaMcp([
        "execute",
        "--require-approval-for-writes",
        `const created = await tools.openagents.projects.create({ name: "CLI Resumed Project" }); return { name: created.project.name };`
      ])
      assert.strictEqual(cliPaused.code, 0, cliPaused.err)
      const cliPausedJson = JSON.parse(cliPaused.out) as {
        ok: boolean
        status: string
        requestId: string
      }
      assert.strictEqual(cliPausedJson.ok, false)
      assert.strictEqual(cliPausedJson.status, "approval-required")
      assert.isTrue(cliPausedJson.requestId.startsWith("apr_"))

      const cliResumed = await runOaMcp(["resume", cliPausedJson.requestId, "--approve"])
      assert.strictEqual(cliResumed.code, 0, cliResumed.err)
      const cliResumedJson = JSON.parse(cliResumed.out) as {
        ok: boolean
        status: string
        value: { name: string }
      }
      assert.isTrue(cliResumedJson.ok)
      assert.strictEqual(cliResumedJson.status, "completed")
      assert.strictEqual(cliResumedJson.value.name, "CLI Resumed Project")

      // Deny path via oa-mcp resume --deny --reason
      const cliPausedDeny = await runOaMcp([
        "execute",
        "--require-approval-for-writes",
        `return await tools.openagents.projects.create({ name: "Should Not Exist" });`
      ])
      assert.strictEqual(cliPausedDeny.code, 0, cliPausedDeny.err)
      const cliPausedDenyJson = JSON.parse(cliPausedDeny.out) as { requestId: string }
      const cliDenied = await runOaMcp([
        "resume",
        cliPausedDenyJson.requestId,
        "--deny",
        "--reason",
        "Blocked by operator"
      ])
      assert.strictEqual(cliDenied.code, 1)
      assert.include(cliDenied.out, "Blocked by operator")

      // Bundled standalone oa-mcp.cjs must have ZERO node:vm dependency (#14684)
      const bundledOaMcp = fs.readFileSync(path.resolve("public/oa-mcp.cjs"), "utf8")
      assert.isFalse(bundledOaMcp.includes("node:vm"))

      const cliResource = await runOaMcp(["resource", `openagents://projects/${createdProjectId}/memory`])
      assert.strictEqual(cliResource.code, 0, cliResource.err)
      assert.include(cliResource.out, "Progressive 5-tool gateway")

      const cliSkills = await runOaMcp(["skills", "openagents", "control-plane"])
      assert.strictEqual(cliSkills.code, 0, cliSkills.err)
      assert.include(cliSkills.out, "# OpenAgents Control Plane")

      // `oa-mcp resource` resolves SEP-2640 `skill://` URIs advertised by `oa-mcp skills`
      const cliSkillRes = await runOaMcp(["resource", "skill://openagents/control-plane/SKILL.md"])
      assert.strictEqual(cliSkillRes.code, 0, cliSkillRes.err)
      assert.include(cliSkillRes.out, "# OpenAgents Control Plane")

      const cliSkillBaseRes = await runOaMcp(["resource", "skill://openagents/control-plane"])
      assert.strictEqual(cliSkillBaseRes.code, 0, cliSkillBaseRes.err)
      assert.include(cliSkillBaseRes.out, "# OpenAgents Control Plane")

      const cliSkillRefRes = await runOaMcp([
        "resource",
        "skill://openagents/control-plane/references/workflows.md"
      ])
      assert.strictEqual(cliSkillRefRes.code, 0, cliSkillRefRes.err)
      assert.include(cliSkillRefRes.out, "Progressive Gateway & Code-Mode")

      const cliSkillTraversal = await runOaMcp([
        "resource",
        "skill://openagents/control-plane/../etc/passwd"
      ])
      assert.strictEqual(cliSkillTraversal.code, 1)

      // Schema polish: zero `| null | null`, zero `"Infinity" | "-Infinity" | "NaN"`, and
      // clean deep struct / Record rendering across all 39 built-in tools
      const cliAllSearch = await runOaMcp(["search", "--limit", "50", "--json"])
      assert.strictEqual(cliAllSearch.code, 0, cliAllSearch.err)
      const allSearchJson = JSON.parse(cliAllSearch.out) as {
        items: Array<{ path: string; input: string }>
      }
      assert.isAtLeast(allSearchJson.items.length, 39)
      for (const item of allSearchJson.items) {
        assert.notInclude(item.input, "\"Infinity\"", `Infinity noise in search ${item.path}`)
        assert.notInclude(item.input, "\"-Infinity\"", `-Infinity noise in search ${item.path}`)
        assert.notInclude(item.input, "\"NaN\"", `NaN noise in search ${item.path}`)
        assert.notInclude(item.input, "| null | null", `duplicate null in search ${item.path}`)
      }
      const cliDescribePolish = await runOaMcp([
        "describe",
        "openagents.projects.list",
        "openagents.threads.launch_plan",
        "openagents.conversations.list",
        "openagents.connectors.call_tool",
        "--json"
      ])
      assert.strictEqual(cliDescribePolish.code, 0, cliDescribePolish.err)
      const describePolishJson = JSON.parse(cliDescribePolish.out) as {
        items: Array<{ path: string; signature: string; inputSchema: unknown; outputSchema?: unknown }>
      }
      assert.strictEqual(describePolishJson.items.length, 4)
      for (const item of describePolishJson.items) {
        assert.notInclude(item.signature, "\"Infinity\"", `Infinity noise in signature ${item.path}`)
        assert.notInclude(item.signature, "\"NaN\"", `NaN noise in signature ${item.path}`)
        assert.notInclude(item.signature, "| null | null", `duplicate null in signature ${item.path}`)
        const serializedSchema = JSON.stringify({ in: item.inputSchema, out: item.outputSchema })
        assert.notInclude(serializedSchema, "\"Infinity\"", `Infinity noise in JSON schema ${item.path}`)
      }
      const projectsListDesc = describePolishJson.items.find(
        (i) => i.path === "openagents.projects.list"
      )!
      assert.include(projectsListDesc.signature, "repos: Array<{ slug: string")
      const callToolDesc = describePolishJson.items.find(
        (i) => i.path === "openagents.connectors.call_tool"
      )!
      assert.include(callToolDesc.signature, "arguments?: Record<string, unknown> | null")

      // Verify src/sandbox/oa-mcp.cjs is a thin forwarding shim to canonical public/oa-mcp.cjs
      const oaMcpShim = fs.readFileSync(path.resolve("src/sandbox/oa-mcp.cjs"), "utf8")
      assert.isTrue(oaMcpShim.includes("../../public/oa-mcp.cjs"))
      assert.isAtMost(oaMcpShim.split("\n").length, 50)

      // Verify `oa-mcp list` and `oa-mcp ls` work as aliases for `oa-mcp search`
      const cliList = await runOaMcp(["list", "--namespace", "openagents", "--limit", "5", "--json"])
      assert.strictEqual(cliList.code, 0, cliList.err)
      const cliListJson = JSON.parse(cliList.out) as { items: Array<{ path: string }> }
      assert.isAtLeast(cliListJson.items.length, 1)

      const cliLs = await runOaMcp(["ls", "memory", "--json"])
      assert.strictEqual(cliLs.code, 0, cliLs.err)
      const cliLsJson = JSON.parse(cliLs.out) as { items: Array<{ path: string }> }
      assert.isTrue(cliLsJson.items.some((i) => i.path === "openagents.memory.verify_ledger"))
    } finally {
      if (prevBridge === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridge
      fs.rmSync(tmpDir, { recursive: true, force: true })
      loopbackSrv.server.close()
      remoteSrv.server.close()
      mcpSrv.server.close()
      await remoteWeb.dispose()
      await web.dispose()
    }
  })

  it("keeps chat prompts O(1) constant-size as tool count scales (no 24-tool dump in MWW_PINNED or workspace manifest, #19)", () => {
    const fiftyTools = Array.from({ length: 50 }, (_, i) => ({
      qualifiedName: `sentry__tool_${i}`,
      description: `Tool number ${i} with long description`
    }))
    const pinned = formatPinnedProjectContext({
      projectName: "Scale Test",
      mcpProxyAvailable: true,
      liveConnectors: [
        { id: "sentry", name: "Sentry", category: "Logs & errors", tools: fiftyTools },
        { id: "linear", name: "Linear", category: "Tickets & tasks", tools: fiftyTools }
      ]
    })
    assert.include(pinned, "Sentry (Logs & errors, namespace `sentry`, 50 tools)")
    assert.include(pinned, "Linear (Tickets & tasks, namespace `linear`, 50 tools)")
    assert.include(pinned, "oa-mcp search --namespace")
    assert.notInclude(pinned, "sentry__tool_0")
    assert.notInclude(pinned, "sentry__tool_23")
    assert.isBelow(Buffer.byteLength(pinned, "utf8"), 600)

    const manifest = formatWorkspaceManifest("/workspace/demo", [])
    assert.include(manifest, "## Progressive Control Plane & MCP Tools (`oa-mcp`)")
    assert.include(manifest, "oa-mcp search")
    assert.include(manifest, "oa-mcp describe")
    assert.include(manifest, "oa-mcp call")
    assert.include(manifest, "oa-mcp execute")
    assert.include(manifest, "oa-mcp skills")
    assert.notInclude(manifest, "create_project_routine")
    assert.notInclude(manifest, "verify_memory_ledger")
  })
})
