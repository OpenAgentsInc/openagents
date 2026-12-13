import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { runCodeModeProgram } from "../mcp/CodeModeRuntime.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { makeMcpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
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

const __dirname = path.dirname(fileURLToPath(import.meta.url))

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

describe("CodeModeRuntime & Resumable ProgressiveGateway (#14675)", () => {
  it("contains zero node:vm imports in apps/web/src/mcp", () => {
    const gatewayPath = path.resolve(__dirname, "../mcp/ProgressiveGateway.ts")
    const src = fs.readFileSync(gatewayPath, "utf8")
    assert.notInclude(src, "node:vm")
    assert.notInclude(src, "vm.createContext")
  })

  it("evaluates async JS programs with destructuring, loops, Promise.all, console.log, and structured diagnostics", async () => {
    const called: Array<string> = []
    const res = await Effect.runPromise(
      runCodeModeProgram({
        code: `
          const items = [1, 2, 3, 4];
          const doubled = items.filter((n) => n % 2 === 0).map((n) => n * 10);
          const [first, second] = doubled;
          const results = await Promise.all([
            tools.demo.echo({ v: first }),
            tools.demo.echo({ v: second })
          ]);
          const merged = { ...results[0], second: results[1]?.v ?? 0 };
          console.log("merged", merged.v, merged.second);
          return \`sum=\${merged.v + merged.second}\`;
        `,
        dispatchTool: (toolPath, input) => {
          called.push(toolPath)
          return Effect.succeed({ ok: true, value: input })
        }
      })
    )
    assert.isTrue(res.ok)
    if (res.ok) {
      assert.strictEqual(res.value, "sum=60")
      assert.deepStrictEqual(res.logs, ["merged 20 40"])
      assert.deepStrictEqual(called, ["demo.echo", "demo.echo"])
    }

    // Parse error includes line/column
    const parseErr = await Effect.runPromise(
      runCodeModeProgram({
        code: `const x = 1;\nconst y = ;`,
        dispatchTool: () => Effect.succeed({ ok: true, value: null })
      })
    )
    assert.isFalse(parseErr.ok)
    if (!parseErr.ok) {
      assert.strictEqual(parseErr.diagnostic.kind, "ParseError")
      assert.strictEqual(parseErr.diagnostic.location?.line, 2)
    }

    // Unsupported syntax rejected with location
    const unsupErr = await Effect.runPromise(
      runCodeModeProgram({
        code: `class Evil {}`,
        dispatchTool: () => Effect.succeed({ ok: true, value: null })
      })
    )
    assert.isFalse(unsupErr.ok)
    if (!unsupErr.ok) {
      assert.strictEqual(unsupErr.diagnostic.kind, "UnsupportedSyntax")
      assert.strictEqual(unsupErr.diagnostic.location?.line, 1)
    }
  })

  it("blocks sandbox escape payloads, prototype pollution, infinite loops, and catch-swallowing of budget errors", async () => {
    const payloads: ReadonlyArray<{ readonly name: string; readonly code: string; readonly expectedKind: string }> = [
      { name: "process.env", code: `return process.env`, expectedKind: "SandboxDenied" },
      { name: "globalThis", code: `return globalThis`, expectedKind: "SandboxDenied" },
      { name: "Function ctor via arrow", code: `return (() => {}).constructor("return process")()`, expectedKind: "SandboxDenied" },
      { name: "eval call", code: `return eval("1+1")`, expectedKind: "SandboxDenied" },
      { name: "__proto__ read", code: `const o = {}; return o.__proto__`, expectedKind: "SandboxDenied" },
      { name: "__proto__ bracket write", code: `const o = {}; o["__proto__"] = { polluted: true }; return o`, expectedKind: "SandboxDenied" },
      { name: "Object.assign __proto__", code: `return Object.assign({}, { ["__proto__"]: { x: 1 } })`, expectedKind: "SandboxDenied" },
      { name: "infinite while loop", code: `while (true) {}`, expectedKind: "StepLimitExceeded" },
      { name: "try/catch cannot swallow step budget", code: `try { while (true) {} } catch (e) { return "escaped"; }`, expectedKind: "StepLimitExceeded" },
      { name: "try/catch cannot swallow sandbox denial", code: `try { return process.env; } catch (e) { return "escaped"; }`, expectedKind: "SandboxDenied" },
      { name: "runaway recursion", code: `function f() { return f(); } return f();`, expectedKind: "ExecutionFailure" }
    ]

    for (const tc of payloads) {
      const res = await Effect.runPromise(
        runCodeModeProgram({
          code: tc.code,
          maxSteps: 1000,
          maxDepth: 24,
          dispatchTool: () => Effect.succeed({ ok: true, value: null })
        })
      )
      assert.isFalse(res.ok, `Expected payload '${tc.name}' to fail`)
      if (!res.ok) {
        assert.strictEqual(
          res.diagnostic.kind,
          tc.expectedKind,
          `Payload '${tc.name}' got kind '${res.diagnostic.kind}' (${res.diagnostic.message})`
        )
      }
    }
  })

  it("pauses mid-execute on approval-gated writes, enforces account ownership on resume, and completes without replaying earlier calls over live HTTP /mcp/gateway", async () => {
    const secret = "codemode-resume-test-secret-0123456789!"
    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_resume_dev"
    })
    const vaultCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(McpCredentialVault.layerMemory("resume-vault-secret-012345")))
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

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )
    const bobToken = signSessionToken(
      { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
      secret
    )

    try {
      const gatewayUrl = `${mcpSrv.origin}/mcp/gateway`

      await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          const { tools } = yield* client.listToolsWithCacheHint()
          const executeTool = tools.find((t) => t.name === "execute")!
          const resumeTool = tools.find((t) => t.name === "resume")!
          assert.isDefined(executeTool)
          assert.isDefined(resumeTool)

          // 1. Unknown tool produces structured UnknownTool diagnostic with suggestions + location
          const unknownRes = yield* client.callTool({
            tool: executeTool,
            arguments: { code: `const r = await tools.openagents.projects.lst({});\nreturn r;` }
          })
          const unknownData = unknownRes.structuredContent as {
            ok: boolean
            error?: { kind?: string; location?: { line: number }; suggestions?: Array<string> }
          }
          assert.isFalse(unknownData.ok)
          assert.strictEqual(unknownData.error?.kind, "UnknownTool")
          assert.strictEqual(unknownData.error?.location?.line, 1)
          assert.include(unknownData.error?.suggestions ?? [], "openagents.projects.list")

          // 2. Multi-step script: read first, then write with require_approval_for_writes=true -> pauses!
          const pausedRes = yield* client.callTool({
            tool: executeTool,
            arguments: {
              require_approval_for_writes: true,
              code: `
                const before = await tools.openagents.projects.list({});
                const tag = "beforeCount=" + before.projects.length;
                const created = await tools.openagents.projects.create({
                  name: "Approved Project",
                  goal: tag
                });
                return { tag, createdName: created.project.name, createdGoal: created.project.goal };
              `
            }
          })
          assert.isNotTrue(pausedRes.isError)
          const pausedData = pausedRes.structuredContent as {
            ok: boolean
            status: string
            requestId?: string
            invocation?: { path: string; kind: string }
            callLog: Array<{ path: string; ok: boolean }>
          }
          assert.isFalse(pausedData.ok)
          assert.strictEqual(pausedData.status, "approval-required")
          assert.isTrue((pausedData.requestId ?? "").startsWith("apr_"))
          assert.strictEqual(pausedData.invocation?.path, "openagents.projects.create")
          assert.strictEqual(pausedData.invocation?.kind, "write")
          // Step 1 read already ran once before the pause
          assert.strictEqual(pausedData.callLog.length, 1)
          assert.strictEqual(pausedData.callLog[0]!.path, "openagents.projects.list")

          const requestId = pausedData.requestId!

          // 3. Cross-account resume attempt via REST /api/mcp/gateway/resume MUST fail closed with not-found
          const bobRes = yield* Effect.promise(() =>
            fetch(`${mcpSrv.origin}/api/mcp/gateway/resume`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${bobToken}`
              },
              body: JSON.stringify({
                request_id: requestId,
                decision: { action: "approve" }
              })
            }).then((r) => r.json() as Promise<{ ok: boolean; status: string; reason?: string }>)
          )
          assert.isFalse(bobRes.ok)
          assert.strictEqual(bobRes.status, "unavailable")
          assert.strictEqual(bobRes.reason, "not-found")

          // 4. Alice approves via MCP resume() -> script continues with preserved `tag` and does NOT replay projects.list!
          const resumed = yield* client.callTool({
            tool: resumeTool,
            arguments: {
              request_id: requestId,
              decision: { action: "approve" }
            }
          })
          assert.isNotTrue(resumed.isError)
          const resumedData = resumed.structuredContent as {
            ok: boolean
            status: string
            value?: { tag: string; createdName: string; createdGoal: string }
            callLog?: Array<{ path: string; ok: boolean }>
          }
          assert.isTrue(resumedData.ok)
          assert.strictEqual(resumedData.status, "completed")
          assert.strictEqual(resumedData.value?.tag, "beforeCount=0")
          assert.strictEqual(resumedData.value?.createdName, "Approved Project")
          assert.strictEqual(resumedData.value?.createdGoal, "beforeCount=0")
          // Total calls: 1 projects.list + 1 projects.create (NO replay!)
          assert.strictEqual(resumedData.callLog?.length, 2)
          assert.strictEqual(
            resumedData.callLog?.filter((c) => c.path === "openagents.projects.list").length,
            1
          )

          // 5. Replaying an already-answered request_id returns unavailable / answered
          const replay = yield* client.callTool({
            tool: resumeTool,
            arguments: {
              request_id: requestId,
              decision: { action: "approve" }
            }
          })
          const replayData = replay.structuredContent as { ok: boolean; status: string; reason?: string }
          assert.isFalse(replayData.ok)
          assert.strictEqual(replayData.status, "unavailable")
          assert.strictEqual(replayData.reason, "answered")

          // 6. Denial prevents write execution and can be handled cleanly
          const deniedPause = yield* client.callTool({
            tool: executeTool,
            arguments: {
              require_approval_for_writes: true,
              code: `
                try {
                  await tools.openagents.projects.create({ name: "Should Not Exist" });
                  return { created: true };
                } catch (err) {
                  return { created: false, denied: err.message };
                }
              `
            }
          })
          const denyReqId = (deniedPause.structuredContent as { requestId: string }).requestId
          const deniedResumed = yield* client.callTool({
            tool: resumeTool,
            arguments: {
              request_id: denyReqId,
              decision: { action: "deny", reason: "Not right now" }
            }
          })
          const deniedData = deniedResumed.structuredContent as {
            ok: boolean
            status: string
            value?: { created: boolean; denied: string }
          }
          assert.isTrue(deniedData.ok)
          assert.strictEqual(deniedData.value?.created, false)
          assert.include(deniedData.value?.denied ?? "", "Not right now")

          // 7. Expired interaction fails cleanly with reason='expired'
          const shortPause = yield* client.callTool({
            tool: executeTool,
            arguments: {
              require_approval_for_writes: true,
              approval_ttl_ms: 260,
              code: `return await tools.openagents.projects.create({ name: "Will Expire" });`
            }
          })
          const expReqId = (shortPause.structuredContent as { requestId: string }).requestId
          // arch-allow-timer: live HTTP server E2E test verifying wall-clock interaction TTL expiration
          yield* Effect.sleep(320)
          const expiredRes = yield* client.callTool({
            tool: resumeTool,
            arguments: {
              request_id: expReqId,
              decision: { action: "approve" }
            }
          })
          const expiredData = expiredRes.structuredContent as { ok: boolean; status: string; reason?: string }
          assert.isFalse(expiredData.ok)
          assert.strictEqual(expiredData.status, "unavailable")
          assert.strictEqual(expiredData.reason, "expired")

          // 8. Malformed request_id returns reason='malformed'
          const malformedRes = yield* client.callTool({
            tool: resumeTool,
            arguments: {
              request_id: "not-a-valid-id",
              decision: { action: "approve" }
            }
          })
          const malformedData = malformedRes.structuredContent as { ok: boolean; status: string; reason?: string }
          assert.isFalse(malformedData.ok)
          assert.strictEqual(malformedData.status, "unavailable")
          assert.strictEqual(malformedData.reason, "malformed")
        }).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "codemode-resume-client",
              version: "1.0.0",
              protocol: McpProtocol.v2026_07_28,
              url: gatewayUrl,
              headers: { authorization: `Bearer ${aliceToken}` }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )
    } finally {
      await new Promise<void>((resolve) => mcpSrv.server.close(() => resolve()))
      await web.dispose()
    }
  })
})
