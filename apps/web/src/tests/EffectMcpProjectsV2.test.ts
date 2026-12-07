import http from "node:http"
import { describe, it } from "@effect/vitest"
import { Context, Effect, Layer, Redacted, Schema } from "effect"
import { McpClient, McpProtocol, McpServer, McpTest, Tool, Toolkit } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { makeControlPlaneRegistrations, OPENAGENTS_CONTROL_PLANE_SKILL_URI } from "../mcp/ControlPlaneServer.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { makeMcpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { parseWwwAuthenticateBearer } from "../mcp/OAuthPolicy.ts"
import { ALL_MCP_SCOPES, signMcpAccessToken } from "../mcp/OAuthServer.ts"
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

describe("Projects v2 MCP 2026-07-28 Surface (Issue #16)", () => {
  it.effect("drives Projects CRUD, Coordinator/Threads, Library, Routines, Memory + Hash-Chained Ledger, Resources, Completions, and Prompt via McpTest", () =>
    Effect.scoped(
      Effect.gen(function*() {
        const baseStores = Layer.mergeAll(
          Auth.layerDev("acct_proj_alice"),
          GoalVerifier.layerFromEnv,
          SessionEventStore.layerMemory,
          DesktopHostHub.layerMemory,
          MemoryLedgerStore.layerMemory,
          GitHubConnectionStore.layerFromEnv,
          WorkerBackend.layerUnattached(),
          ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory)),
          McpGateway.layer.pipe(
            Layer.provideMerge(McpOAuthClient.layer),
            Layer.provideMerge(
              Layer.mergeAll(
                McpCredentialVault.layerMemory("proj-v2-vault-secret-0123456789!"),
                McpCacheStore.layerMemory(),
                FetchHttpClient.layer
              )
            )
          )
        )
        const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
        const withHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
        const fullLayer = ProjectCoordinator.layer.pipe(Layer.provideMerge(withHub))

        const registrations = makeControlPlaneRegistrations({
          fallbackAccount: {
            accountId: "acct_proj_alice",
            kind: "person",
            label: "Alice",
            email: "alice@openagents.com",
            sessionId: "sess_proj_alice",
            scopes: ALL_MCP_SCOPES,
            origin: "https://openagents.com"
          },
          fallbackOrigin: "https://openagents.com"
        }).pipe(Layer.provide(fullLayer))

        const client = yield* McpTest.makeClient(registrations, {
          protocols: [McpProtocol.v2026_07_28],
          name: "openagents-mcp",
          version: "2.0.0"
        })

        // 1. Discover all 110 tools + verify read/write annotations
        const toolsRes = yield* client.listTools()
        const byName = new Map(toolsRes.tools.map((t) => [t.name, t]))
        assert.strictEqual(byName.size, 110)
        assert.strictEqual(byName.get("list_projects")?.annotations?.readOnlyHint, true)
        assert.strictEqual(byName.get("delete_project")?.annotations?.destructiveHint, true)
        assert.strictEqual(byName.get("verify_memory_ledger")?.annotations?.readOnlyHint, true)
        assert.strictEqual(byName.get("merge_project_pr")?.annotations?.destructiveHint, true)

        // 2. Projects CRUD + Workspace
        const createdRes = yield* client.callTool({
          name: "create_project",
          arguments: {
            name: "Neon MCP Control Plane",
            github_repo: "OpenAgentsInc/openagents.com",
            goal: "Expose full Projects v2 via MCP",
            instructions: "Use strict TypeScript and Effect v4.",
            plan_before_start: true
          }
        })
        assert.isNotTrue(createdRes.isError)
        const created = createdRes.structuredContent as {
          project: { id: string; name: string; goal?: string }
          url: string
        }
        const projectId = created.project.id
        assert.strictEqual(created.project.name, "Neon MCP Control Plane")
        assert.include(created.url, `/projects/${projectId}`)

        const listedRes = yield* client.callTool({ name: "list_projects", arguments: {} })
        assert.isNotTrue(listedRes.isError)
        const listed = listedRes.structuredContent as { projects: Array<{ id: string }> }
        assert.isTrue(listed.projects.some((p) => p.id === projectId))

        const updatedRes = yield* client.callTool({
          name: "update_project",
          arguments: { project_id: projectId, pinned: true, description: "Updated via MCP" }
        })
        assert.isNotTrue(updatedRes.isError)
        const updated = updatedRes.structuredContent as { project: { pinned: boolean; description: string } }
        assert.isTrue(updated.project.pinned)
        assert.strictEqual(updated.project.description, "Updated via MCP")

        const wsRes = yield* client.callTool({
          name: "get_project_workspace",
          arguments: { project_id: projectId }
        })
        assert.isNotTrue(wsRes.isError)
        const wsData = wsRes.structuredContent as {
          workspace: { project: { id: string }; coordinatorConversationId: string }
        }
        assert.strictEqual(wsData.workspace.project.id, projectId)
        assert.isTrue(wsData.workspace.coordinatorConversationId.length > 0)

        // 3. Coordinator message (proposes plan because plan_before_start=true) -> Launch plan -> Threads list/update/answer
        const coordRes = yield* client.callTool({
          name: "project_coordinator_message",
          arguments: {
            project_id: projectId,
            text: "- Implement MCP tools for Projects v2\n- Add Vitest coverage for memory ledger"
          }
        })
        assert.isNotTrue(coordRes.isError)
        const coordData = coordRes.structuredContent as {
          action: string
          proposedPlan?: { tasks: Array<{ id: string; title: string; prompt: string; branchName: string; executionTarget: "cloud" | "desktop" }> } | null
        }
        assert.isDefined(coordData.proposedPlan)
        assert.isAtLeast(coordData.proposedPlan!.tasks.length, 1)

        const launchRes = yield* client.callTool({
          name: "project_launch_plan",
          arguments: {
            project_id: projectId,
            tasks: coordData.proposedPlan!.tasks
          }
        })
        assert.isNotTrue(launchRes.isError)
        const launched = launchRes.structuredContent as { spawnedThreadIds: Array<string> }
        assert.isAtLeast(launched.spawnedThreadIds.length, 1)
        const threadId = launched.spawnedThreadIds[0]!

        const threadsRes = yield* client.callTool({
          name: "list_project_threads",
          arguments: { project_id: projectId }
        })
        assert.isNotTrue(threadsRes.isError)
        const threadsData = threadsRes.structuredContent as { threads: Array<{ conversationId: string }> }
        assert.isTrue(threadsData.threads.some((t) => t.conversationId === threadId))

        const patchThreadRes = yield* client.callTool({
          name: "update_project_thread",
          arguments: {
            project_id: projectId,
            thread_id: threadId,
            triage_state: "waiting_on_user",
            blocked_question: "Should we enable strict schema validation?",
            progress_done: 1,
            progress_total: 3
          }
        })
        assert.isNotTrue(patchThreadRes.isError)
        const patchedThread = patchThreadRes.structuredContent as {
          thread: { triageState: string; blockedQuestion: string | null }
        }
        assert.strictEqual(patchedThread.thread.triageState, "waiting_on_user")
        assert.strictEqual(patchedThread.thread.blockedQuestion, "Should we enable strict schema validation?")

        const answerRes = yield* client.callTool({
          name: "answer_project_thread",
          arguments: {
            project_id: projectId,
            thread_id: threadId,
            answer: "Yes, enable strict validation."
          }
        })
        assert.isNotTrue(answerRes.isError)
        const answered = answerRes.structuredContent as { thread: { blockedQuestion: string | null } }
        assert.isNull(answered.thread.blockedQuestion)

        // 4. Library items + comments + delete
        const libAddRes = yield* client.callTool({
          name: "add_project_library_item",
          arguments: {
            project_id: projectId,
            kind: "artifact",
            folder: "Specs",
            title: "MCP Projects v2 Design",
            content: "# Projects v2\nFull MCP 2026-07-28 exposure.",
            pinned: true
          }
        })
        assert.isNotTrue(libAddRes.isError)
        const libItem = (libAddRes.structuredContent as { item: { id: string; title: string } }).item
        assert.strictEqual(libItem.title, "MCP Projects v2 Design")

        const commentRes = yield* client.callTool({
          name: "comment_project_library_item",
          arguments: {
            project_id: projectId,
            item_id: libItem.id,
            text: "Looks great — ready to ship."
          }
        })
        assert.isNotTrue(commentRes.isError)
        const commented = (commentRes.structuredContent as { item: { comments: Array<{ text: string }> } }).item
        assert.strictEqual(commented.comments.length, 1)
        assert.strictEqual(commented.comments[0]!.text, "Looks great — ready to ship.")

        const libListRes = yield* client.callTool({
          name: "list_project_library",
          arguments: { project_id: projectId, folder: "Specs" }
        })
        assert.isNotTrue(libListRes.isError)
        assert.strictEqual((libListRes.structuredContent as { items: Array<unknown> }).items.length, 1)

        // 5. Routines CRUD + Run
        const routineCreateRes = yield* client.callTool({
          name: "create_project_routine",
          arguments: {
            project_id: projectId,
            name: "Nightly CI Sweep",
            prompt: "Verify tests and summarize failures",
            cron_expression: "0 3 * * *",
            timezone: "UTC",
            overlap_policy: "skip_if_running"
          }
        })
        assert.isNotTrue(routineCreateRes.isError)
        const routine = (routineCreateRes.structuredContent as { routine: { id: string; enabled: boolean } }).routine
        assert.isTrue(routine.enabled)

        const routineToggleRes = yield* client.callTool({
          name: "update_project_routine",
          arguments: { project_id: projectId, routine_id: routine.id, enabled: false }
        })
        assert.isNotTrue(routineToggleRes.isError)
        assert.isFalse((routineToggleRes.structuredContent as { routine: { enabled: boolean } }).routine.enabled)

        const routineRunRes = yield* client.callTool({
          name: "run_project_routine",
          arguments: { project_id: projectId, routine_id: routine.id }
        })
        assert.isNotTrue(routineRunRes.isError)
        assert.isDefined((routineRunRes.structuredContent as { thread: { conversationId: string } }).thread.conversationId)

        const routinesListRes = yield* client.callTool({
          name: "list_project_routines",
          arguments: { project_id: projectId }
        })
        assert.isNotTrue(routinesListRes.isError)
        assert.strictEqual((routinesListRes.structuredContent as { routines: Array<unknown> }).routines.length, 1)

        // 6. Project Memory Doc + Hash-Chained Memory Ledger (#14172) + Fail-Closed Secret Scanner
        const memReplaceRes = yield* client.callTool({
          name: "update_project_memory",
          arguments: {
            project_id: projectId,
            mode: "replace",
            text: "# Memory\n- Always run pnpm verify before pushing."
          }
        })
        assert.isNotTrue(memReplaceRes.isError)
        const memGetRes = yield* client.callTool({
          name: "get_project_memory",
          arguments: { project_id: projectId }
        })
        assert.isNotTrue(memGetRes.isError)
        assert.include((memGetRes.structuredContent as { memoryDoc: string }).memoryDoc, "pnpm verify")

        const rememberRes = yield* client.callTool({
          name: "upsert_memory_fact",
          arguments: {
            scope: "project",
            project_id: projectId,
            key: "deploy.target",
            text: "Production deploys automatically from origin/main on Vercel."
          }
        })
        assert.isNotTrue(rememberRes.isError)
        const remembered = rememberRes.structuredContent as { ok: true; op: string; digestPrefix: string }
        assert.strictEqual(remembered.op, "remember")
        assert.isTrue(remembered.digestPrefix.length >= 8)

        const reviseRes = yield* client.callTool({
          name: "upsert_memory_fact",
          arguments: {
            scope: "project",
            project_id: projectId,
            key: "deploy.target",
            reason: "update",
            text: "Production deploys automatically from origin/main on Vercel Fluid Compute."
          }
        })
        assert.isNotTrue(reviseRes.isError)
        assert.strictEqual((reviseRes.structuredContent as { op: string }).op, "revise")

        // Fail-closed secret scanner rejects API keys cleanly
        const secretRes = yield* client.callTool({
          name: "upsert_memory_fact",
          arguments: {
            scope: "project",
            project_id: projectId,
            key: "bad.secret",
            text: "ghp_1234567890abcdefghijklmnopqrstuvwxyz1234"
          }
        })
        assert.isTrue(secretRes.isError)

        const factsRes = yield* client.callTool({
          name: "list_memory_facts",
          arguments: { project_id: projectId, query: "Vercel" }
        })
        assert.isNotTrue(factsRes.isError)
        const facts = factsRes.structuredContent as { facts: Array<{ fact: { key: string; text: string } }> }
        assert.strictEqual(facts.facts.length, 1)
        assert.strictEqual(facts.facts[0]!.fact.key, "deploy.target")
        assert.include(facts.facts[0]!.fact.text, "Fluid Compute")

        const verifyRes = yield* client.callTool({
          name: "verify_memory_ledger",
          arguments: { scope: "project", project_id: projectId }
        })
        assert.isNotTrue(verifyRes.isError)
        const verified = verifyRes.structuredContent as { ok: boolean; status: string; checkedCount: number }
        assert.isTrue(verified.ok)
        assert.strictEqual(verified.status, "ok")
        assert.strictEqual(verified.checkedCount, 2)

        const forgetRes = yield* client.callTool({
          name: "delete_memory_fact",
          arguments: { scope: "project", project_id: projectId, key: "deploy.target" }
        })
        assert.isNotTrue(forgetRes.isError)
        assert.isTrue((forgetRes.structuredContent as { chainVerified: boolean }).chainVerified)

        // 7. Resources + Parameterized Templates + Completions + Prompt
        const resources = yield* client.listResources()
        assert.include(resources.resources.map((r) => r.uri), "openagents://projects")

        const templates = yield* client.listResourceTemplates()
        const templateUris = templates.resourceTemplates.map((t) => t.uriTemplate)
        assert.includeMembers(templateUris, [
          "openagents://projects/{projectId}/workspace",
          "openagents://projects/{projectId}/memory",
          "openagents://projects/{projectId}/prs",
          "openagents://projects/{projectId}/library",
          "openagents://projects/{projectId}/routines"
        ])

        const projectsResRead = yield* client.readResource({ uri: "openagents://projects" })
        assert.include((projectsResRead.contents[0] as { text?: string }).text ?? "", "Neon MCP Control Plane")

        const wsResRead = yield* client.readResource({ uri: `openagents://projects/${projectId}/workspace` })
        assert.include((wsResRead.contents[0] as { text?: string }).text ?? "", projectId)

        const memResRead = yield* client.readResource({ uri: `openagents://projects/${projectId}/memory` })
        assert.include((memResRead.contents[0] as { text?: string }).text ?? "", "pnpm verify")

        const prsResRead = yield* client.readResource({ uri: `openagents://projects/${projectId}/prs` })
        assert.include((prsResRead.contents[0] as { text?: string }).text ?? "", "pullRequests")

        const libResRead = yield* client.readResource({ uri: `openagents://projects/${projectId}/library` })
        assert.include((libResRead.contents[0] as { text?: string }).text ?? "", "MCP Projects v2 Design")

        const routResRead = yield* client.readResource({ uri: `openagents://projects/${projectId}/routines` })
        assert.include((routResRead.contents[0] as { text?: string }).text ?? "", "Nightly CI Sweep")

        const completedProjects = yield* client.complete({
          ref: { type: "ref/resource", uri: "openagents://projects/{projectId}/workspace" },
          argument: { name: "projectId", value: projectId.slice(0, 4) }
        })
        assert.include(completedProjects.completion.values, projectId)

        const prompts = yield* client.listPrompts()
        assert.include(prompts.prompts.map((p) => p.name), "project_triage")
        const triagePrompt = yield* client.getPrompt({
          name: "project_triage",
          arguments: { projectId, focus: "CI checks" }
        })
        assert.strictEqual(triagePrompt.messages.length, 1)
        assert.include((triagePrompt.messages[0]!.content as { text: string }).text, projectId)
        assert.include((triagePrompt.messages[0]!.content as { text: string }).text, "CI checks")

        // 8. Delete library item, routine, and project
        const delLib = yield* client.callTool({
          name: "delete_project_library_item",
          arguments: { project_id: projectId, item_id: libItem.id }
        })
        assert.isTrue((delLib.structuredContent as { ok: boolean }).ok)

        const delRoutine = yield* client.callTool({
          name: "delete_project_routine",
          arguments: { project_id: projectId, routine_id: routine.id }
        })
        assert.isTrue((delRoutine.structuredContent as { ok: boolean }).ok)

        const delProject = yield* client.callTool({
          name: "delete_project",
          arguments: { project_id: projectId }
        })
        assert.isTrue((delProject.structuredContent as { ok: boolean }).ok)
      })
    )
  )

  it("enforces mcp:read vs mcp:write scopes, syncs/merges GitHub PRs, and invokes mounted project MCP connectors over live POST /mcp", async () => {
    const secret = "projects-v2-live-http-secret-0123456789!"

    // 1. Spin up a real remote MCP 2026-07-28 connector server (Echo tool)
    const RemoteEchoTool = Tool.make("echo_status", {
      description: "Echo a status message from the mounted connector",
      parameters: Schema.Struct({ message: Schema.String }),
      success: Schema.Struct({ echoed: Schema.String, source: Schema.String })
    }).annotate(Tool.Readonly, true)
    const RemoteToolkit = Toolkit.make(RemoteEchoTool)
    const RemoteHandlers = RemoteToolkit.toLayer({
      echo_status: ({ message }) => Effect.succeed({ echoed: message, source: "mounted-connector" })
    })
    const remoteLayer = McpServer.layerHttpRequestScoped({
      name: "remote-project-connector",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
      registrations: McpServer.toolkit(RemoteToolkit).pipe(Layer.provide(RemoteHandlers))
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

    // 2. Mock GitHub REST API for PR sync + merge
    let mergeCalls = 0
    const mockGhFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const pathname = new URL(url).pathname
      const method = (init?.method ?? "GET").toUpperCase()
      if (pathname.endsWith("/pulls/42") && method === "GET") {
        return new Response(
          JSON.stringify({
            number: 42,
            title: "Expose Projects v2 over MCP",
            html_url: "https://github.com/OpenAgentsInc/openagents.com/pull/42",
            state: "open",
            draft: false,
            merged: false,
            mergeable: true,
            mergeable_state: "clean",
            additions: 410,
            deletions: 12,
            head: { ref: "feat/projects-v2-mcp", sha: "deadbeef1234" },
            base: { ref: "main" }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (pathname.includes("/check-runs")) {
        return new Response(
          JSON.stringify({
            check_runs: [
              { id: 1, name: "pnpm verify", status: "completed", conclusion: "success" }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (pathname.endsWith("/pulls/42/reviews")) {
        return new Response(
          JSON.stringify([{ id: 1, state: "APPROVED", user: { login: "atlantis" } }]),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (pathname.endsWith("/pulls/42/merge") && method === "PUT") {
        mergeCalls += 1
        return new Response(
          JSON.stringify({ merged: true, sha: "mergedsha999", message: "Pull Request successfully merged" }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(`Not Found: ${method} ${pathname}`, { status: 404 })
    }

    // 3. Build full Control Plane + McpHttpRoutes with shared stores
    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const teamStoreCtx = await Effect.runPromise(Effect.scoped(Layer.build(TeamProjectStore.layerMemory)))
    const teamStore = Context.get(teamStoreCtx, TeamProjectStore)
    const wsStore = ProjectWorkspaceStore.makeMemory(teamStore)
    const vaultCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(McpCredentialVault.layerMemory("vault-live-secret-0123456789")))
    )
    const vault = Context.get(vaultCtx, McpCredentialVault)
    const ghPrService = GitHubPrService.make({
      fetchImpl: mockGhFetch,
      githubConnectionStore: {
        mode: "memory",
        oauthConfigured: false,
        clientId: "",
        buildAuthorizeUrl: () => Effect.succeed(""),
        exchangeCode: () => Effect.succeed({ accessToken: "gho_mock_token_for_mcp_test", scopes: ["repo"] }),
        fetchProfile: () => Effect.succeed({ login: "bob", name: "Bob", email: "bob@openagents.com" }),
        save: () => Effect.void,
        get: () =>
          Effect.succeed({
            token: Redacted.make("gho_mock_token_for_mcp_test"),
            login: "bob",
            name: "Bob",
            email: "bob@openagents.com",
            scopes: ["repo"]
          }),
        remove: () => Effect.void
      }
    })

    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, authInstance),
      Layer.succeed(TeamProjectStore, teamStore),
      Layer.succeed(ProjectWorkspaceStore, wsStore),
      Layer.succeed(GitHubPrService, ghPrService),
      Layer.succeed(McpCredentialVault, vault),
      GoalVerifier.layerFromEnv,
      SessionEventStore.layerMemory,
      MemoryLedgerStore.layerMemory,
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv,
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
    const withHub = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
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

    try {
      const mcpUrl = `${mcpSrv.origin}/mcp`

      // 4. Scope enforcement: mcp:read token can call list_projects via McpClient, but create_project -> 403 insufficient_scope (mcp:write)
      const readToken = signMcpAccessToken(
        { accountId: "acct_bob", aud: mcpUrl, scopes: ["mcp:read"] },
        secret
      )
      await Effect.runPromise(
        Effect.gen(function*() {
          const readClient = yield* McpClient.McpClient
          const { tools: readTools } = yield* readClient.listToolsWithCacheHint()
          const listProjectsTool = readTools.find((t) => t.name === "list_projects")!
          const listRes = yield* readClient.callTool({ tool: listProjectsTool, arguments: {} })
          assert.isNotTrue(listRes.isError)
        }).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "scope-read-client",
              version: "1.0.0",
              protocol: McpProtocol.v2026_07_28,
              url: mcpUrl,
              headers: { authorization: `Bearer ${readToken}` }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )

      const writeDenied = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          authorization: `Bearer ${readToken}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "create_project"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "create_project", arguments: { name: "Blocked Project" } }
        })
      })
      assert.strictEqual(writeDenied.status, 403)
      const challenge = parseWwwAuthenticateBearer(writeDenied.headers.get("www-authenticate"))
      assert.strictEqual(challenge?.error, "insufficient_scope")
      assert.include(challenge?.scopes ?? [], "mcp:write")

      // 5. Full bearer client: create project, register PR & remote connector, sync/merge PR, discover & invoke connector tool!
      const bearerToken = signSessionToken(
        { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
        secret
      )

      await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          const { tools } = yield* client.listToolsWithCacheHint()
          const tool = (name: string) => {
            const found = tools.find((t) => t.name === name)
            assert.isDefined(found, `Missing MCP tool ${name}`)
            return found!
          }

          const created = yield* client.callTool({
            tool: tool("create_project"),
            arguments: { name: "PR + Connector Project", github_repo: "OpenAgentsInc/openagents.com" }
          })
          assert.isNotTrue(created.isError)
          const projectId = (created.structuredContent as { project: { id: string } }).project.id

          // Seed a tracked PR and a live mounted MCP connector in the project
          const seededPr = yield* wsStore.upsertPullRequest("acct_bob", projectId, {
            conversationId: "conv_pr_42",
            repoSlug: "OpenAgentsInc/openagents.com",
            prNumber: 42,
            title: "Expose Projects v2 over MCP",
            branchName: "feat/projects-v2-mcp",
            status: "open"
          })
          const seededConnector = yield* vault.upsertConnector("acct_bob", projectId, {
            name: "Remote Echo",
            url: `${remoteSrv.origin}/mcp`,
            authMode: "none",
            protocolPreference: "2026-07-28"
          })

          // list_project_prs -> sync_project_prs -> merge_project_pr
          const prsList = yield* client.callTool({
            tool: tool("list_project_prs"),
            arguments: { project_id: projectId }
          })
          assert.strictEqual((prsList.structuredContent as { pullRequests: Array<unknown> }).pullRequests.length, 1)

          const synced = yield* client.callTool({
            tool: tool("sync_project_prs"),
            arguments: { project_id: projectId }
          })
          assert.isNotTrue(synced.isError)
          const syncedData = synced.structuredContent as {
            syncedCount: number
            prs: Array<{ ciPassed: number; status: string }>
          }
          assert.strictEqual(syncedData.syncedCount, 1)
          assert.strictEqual(syncedData.prs[0]!.ciPassed, 1)
          assert.strictEqual(syncedData.prs[0]!.status, "approved")

          const merged = yield* client.callTool({
            tool: tool("merge_project_pr"),
            arguments: {
              project_id: projectId,
              pr_id: seededPr.id,
              merge_method: "squash"
            }
          })
          assert.isNotTrue(merged.isError)
          const mergedData = merged.structuredContent as { sha: string | null; pr: { status: string } | null }
          assert.strictEqual(mergedData.sha, "mergedsha999")
          assert.strictEqual(mergedData.pr?.status, "merged")
          assert.strictEqual(mergeCalls, 1)

          // list_project_connectors -> list_project_connector_tools -> call_project_connector_tool
          const conns = yield* client.callTool({
            tool: tool("list_project_connectors"),
            arguments: { project_id: projectId }
          })
          assert.isNotTrue(conns.isError)
          assert.strictEqual((conns.structuredContent as { connectors: Array<{ id: string }> }).connectors.length, 1)

          const connTools = yield* client.callTool({
            tool: tool("list_project_connector_tools"),
            arguments: { project_id: projectId, query: "echo" }
          })
          assert.isNotTrue(connTools.isError)
          const connToolsData = connTools.structuredContent as {
            tools: Array<{ connectorId: string; name: string; qualifiedName: string }>
          }
          assert.strictEqual(connToolsData.tools.length, 1)
          assert.strictEqual(connToolsData.tools[0]!.name, "echo_status")

          const connCall = yield* client.callTool({
            tool: tool("call_project_connector_tool"),
            arguments: {
              project_id: projectId,
              qualified_name: `${seededConnector.id}__echo_status`,
              arguments: { message: "hello projects v2" }
            }
          })
          assert.isNotTrue(connCall.isError)
          const connCallData = connCall.structuredContent as {
            status: string
            result?: { structuredContent?: { echoed: string; source: string } }
          }
          assert.strictEqual(connCallData.status, "complete")
          assert.strictEqual(connCallData.result?.structuredContent?.echoed, "hello projects v2")
          assert.strictEqual(connCallData.result?.structuredContent?.source, "mounted-connector")

          // Verify SEP-2640 skill mentions Projects v2
          const skill = yield* client.getSkill({ uri: OPENAGENTS_CONTROL_PLANE_SKILL_URI })
          const refDoc = yield* client.readSkillResource({
            skill,
            uri: "skill://openagents/control-plane/references/workflows.md"
          })
          assert.include((refDoc.contents[0] as { text?: string }).text ?? "", "Projects v2")
        }).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "projects-v2-http-client",
              version: "1.0.0",
              protocol: McpProtocol.v2026_07_28,
              url: mcpUrl,
              headers: { authorization: `Bearer ${bearerToken}` },
              extensions: { skills: true }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )
    } finally {
      remoteSrv.server.close()
      mcpSrv.server.close()
      await remoteWeb.dispose()
      await web.dispose()
    }
  })
})
