import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { describe, it } from "@effect/vitest"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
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

describe("OpenAgents Control Plane MCP Server (scripts/openagents-mcp.mjs)", () => {
  it("exposes MCP tools and drives conversations, Projects v2, and desktop hosts end-to-end over JSON-RPC", async () => {
    // @ts-expect-error ESM script module outside src/
    const mcp = await import("../../scripts/openagents-mcp.mjs")
    const secret = "mcp-test-session-secret-0123456789!"
    const baseStores = Layer.mergeAll(
      Layer.succeed(
        Auth,
        Auth.make({
          mode: "required",
          sessionSecret: secret,
          apiTokens: new Map(),
          defaultDevAccount: "acct_mcp_dev"
        })
      ),
      GoalVerifier.layerFromEnv,
      SessionEventStore.layerMemory,
      MemoryLedgerStore.layerMemory,
      WorkerBackend.layerUnattached(),
      WorkspaceService.layerFromEnv,
      DesktopHostHub.layerMemory,
      ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
    )
    const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
    const withHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
    const fullServices = ProjectCoordinator.layer.pipe(Layer.provideMerge(withHub))

    const testLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(fullServices),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(testLayer)
    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.from(c))
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
      const addr = server.address() as { port: number }
      const init: RequestInit = {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(req.method !== "GET" && req.method !== "HEAD" && body !== undefined
          ? { body: new Uint8Array(body) }
          : {})
      }
      const webReq = new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init)
      const webRes = await handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    try {
      const addr = server.address() as { port: number }
      const token = signSessionToken(
        { accountId: "acct_mcp_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        secret
      )
      const cfg = { origin: `http://127.0.0.1:${addr.port}`, token }

      // 1. MCP 2026-07-28 server/discover + legacy initialize + tools/list
      const discoverRes = await mcp.handleJsonRpcMessage(
        { jsonrpc: "2.0", id: "disc-1", method: "server/discover", params: {} },
        cfg
      )
      assert.strictEqual(discoverRes.result.protocolVersion, "2026-07-28")
      assert.strictEqual(discoverRes.result.serverInfo.name, "openagents-mcp")
      assert.strictEqual(discoverRes.result.ttlMs, 30_000)
      assert.strictEqual(discoverRes.result.cacheScope, "private")

      const initRes = await mcp.handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } },
        cfg
      )
      assert.strictEqual(initRes.result.serverInfo.name, "openagents-mcp")
      assert.strictEqual(initRes.result.protocolVersion, "2025-11-25")

      // Strict JSON-RPC validation rejects batch arrays and id: null
      const batchRes = await mcp.handleJsonRpcMessage([{ jsonrpc: "2.0", id: 1, method: "ping" }], cfg)
      assert.strictEqual(batchRes.error.code, -32600)
      const nullIdRes = await mcp.handleJsonRpcMessage({ jsonrpc: "2.0", id: null, method: "ping" }, cfg)
      assert.strictEqual(nullIdRes.error.code, -32600)

      const listToolsRes = await mcp.handleJsonRpcMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, cfg)
      assert.strictEqual(listToolsRes.result.ttlMs, 30_000)
      assert.strictEqual(listToolsRes.result.cacheScope, "private")
      const toolList = listToolsRes.result.tools as Array<{
        name: string
        outputSchema?: unknown
        annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
      }>
      const toolNames = toolList.map((t) => t.name)
      assert.includeMembers(toolNames, [
        "list_conversations",
        "create_conversation",
        "send_message",
        "get_conversation",
        "steer_or_stop",
        "list_desktop_hosts",
        "desktop_exec",
        "revoke_desktop_host",
        "list_projects",
        "create_project",
        "get_project_workspace",
        "project_coordinator_message",
        "list_memory_facts",
        "upsert_memory_fact",
        "verify_memory_ledger",
        "list_project_connectors",
        "call_project_connector_tool",
        "rsi_onboard",
        "rsi_start",
        "rsi_run_shift",
        "rsi_status",
        "rsi_pause",
        "rsi_resume",
        "rsi_set_cap"
      ])
      assert.strictEqual(toolNames.length, 46)
      assert.isDefined(toolList.find((t) => t.name === "list_conversations")?.outputSchema)
      assert.strictEqual(toolList.find((t) => t.name === "list_conversations")?.annotations?.readOnlyHint, true)
      assert.strictEqual(toolList.find((t) => t.name === "desktop_exec")?.annotations?.destructiveHint, true)

      // 2. create_conversation -> list_conversations -> get_conversation (with resultType & structuredContent)
      const createRes = await mcp.handleJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "create_conversation", arguments: { title: "Tinygrad 4080 Experiment" } }
        },
        cfg
      )
      assert.isFalse(createRes.result.isError)
      assert.strictEqual(createRes.result.resultType, "complete")
      assert.isDefined(createRes.result.structuredContent)
      const created = JSON.parse(createRes.result.content[0].text) as { conversation: { id: string; title: string }; url: string }
      assert.isTrue(created.conversation.id.length > 0)
      assert.strictEqual(created.conversation.title, "Tinygrad 4080 Experiment")
      assert.include(created.url, `/chat/${created.conversation.id}`)

      const convListRes = await mcp.handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_conversations", arguments: { limit: 10 } } },
        cfg
      )
      const listed = JSON.parse(convListRes.result.content[0].text) as { conversations: Array<{ id: string }> }
      assert.isTrue(listed.conversations.some((c) => c.id === created.conversation.id))

      // 2b. Resources & Prompts
      const resList = await mcp.handleJsonRpcMessage({ jsonrpc: "2.0", id: 40, method: "resources/list" }, cfg)
      assert.includeMembers(
        (resList.result.resources as Array<{ uri: string }>).map((r) => r.uri),
        ["openagents://conversations", "openagents://hosts"]
      )
      const resRead = await mcp.handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 41, method: "resources/read", params: { uri: `openagents://conversations/${created.conversation.id}` } },
        cfg
      )
      assert.include(resRead.result.contents[0].text, "Tinygrad 4080 Experiment")

      const promptsList = await mcp.handleJsonRpcMessage({ jsonrpc: "2.0", id: 42, method: "prompts/list" }, cfg)
      assert.includeMembers(
        (promptsList.result.prompts as Array<{ name: string }>).map((p) => p.name),
        ["delegate_task", "debug_desktop_host"]
      )
      const promptGet = await mcp.handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 43, method: "prompts/get", params: { name: "delegate_task", arguments: { goal: "Run tests" } } },
        cfg
      )
      assert.include(promptGet.result.messages[0].content.text, "Run tests")

      // 3. list_desktop_hosts
      const hostsRes = await mcp.handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "list_desktop_hosts", arguments: {} } },
        cfg
      )
      assert.isFalse(hostsRes.result.isError)
      const hostsBody = JSON.parse(hostsRes.result.content[0].text) as { hosts: Array<unknown> }
      assert.isArray(hostsBody.hosts)

      // 3b. Projects v2 end-to-end via stdio bridge (create -> library -> memory ledger -> resources -> prompt -> delete)
      const projCreate = await mcp.handleJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 50,
          method: "tools/call",
          params: { name: "create_project", arguments: { name: "Stdio Projects v2 Test", goal: "Verify parity" } }
        },
        cfg
      )
      assert.isFalse(projCreate.result.isError)
      const createdProj = projCreate.result.structuredContent as { project: { id: string; name: string } }
      const pid = createdProj.project.id
      assert.strictEqual(createdProj.project.name, "Stdio Projects v2 Test")

      const factWrite = await mcp.handleJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 51,
          method: "tools/call",
          params: {
            name: "upsert_memory_fact",
            arguments: { scope: "project", project_id: pid, key: "ci.cmd", text: "Run pnpm verify" }
          }
        },
        cfg
      )
      assert.isFalse(factWrite.result.isError)

      const ledgerCheck = await mcp.handleJsonRpcMessage(
        {
          jsonrpc: "2.0",
          id: 52,
          method: "tools/call",
          params: { name: "verify_memory_ledger", arguments: { scope: "project", project_id: pid } }
        },
        cfg
      )
      assert.isFalse(ledgerCheck.result.isError)
      assert.isTrue((ledgerCheck.result.structuredContent as { ok: boolean }).ok)

      const projMemRes = await mcp.handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 53, method: "resources/read", params: { uri: `openagents://projects/${pid}/memory` } },
        cfg
      )
      assert.include(projMemRes.result.contents[0].text, "Run pnpm verify")

      const triageRes = await mcp.handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 54, method: "prompts/get", params: { name: "project_triage", arguments: { projectId: pid } } },
        cfg
      )
      assert.include(triageRes.result.messages[0].content.text, pid)

      const projDel = await mcp.handleJsonRpcMessage(
        { jsonrpc: "2.0", id: 55, method: "tools/call", params: { name: "delete_project", arguments: { project_id: pid } } },
        cfg
      )
      assert.isFalse(projDel.result.isError)
      assert.isTrue((projDel.result.structuredContent as { ok: boolean }).ok)

      // 4. Verify scripts/openagents-mcp.mjs is a thin shim forwarding to public/openagents-mcp.mjs
      const mcpShim = fs.readFileSync(path.resolve("scripts/openagents-mcp.mjs"), "utf8")
      assert.isTrue(mcpShim.includes("../public/openagents-mcp.mjs"))
      assert.isAtMost(mcpShim.split("\n").length, 50)
    } finally {
      server.close()
      await dispose()
    }
  })
})
