import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { McpManager } from "../src/mcp/client.ts"
import {
  listConfiguredMcpServers,
  loadEphemeralMcpConfigs,
  mcpConfigPathForScope,
  readProjectMcpChoices,
  resolveMcpManagerConfigOptions,
  runMcpCli,
  writeProjectMcpChoices
} from "../src/modes/mcpCli.ts"
import {
  LIST_MCP_RESOURCES_TOOL_NAME,
  READ_MCP_RESOURCE_TOOL_NAME,
  createMcpResourceTools
} from "../src/tools/mcpResourceTools.ts"

const tempDirs: Array<string> = []
const httpServers: Array<http.Server> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function startHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(handler)
    httpServers.push(srv)
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      resolve(`http://127.0.0.1:${port}`)
    })
  })
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

afterEach(async () => {
  while (httpServers.length > 0) {
    const srv = httpServers.pop()
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave 1I — MCP CLI subcommands & --mcp-config / --strict-mcp-config", () => {
  it("supports mcp add, add-json, list, get (with secret redaction), remove, and reset-project-choices across local/project/user scopes", async () => {
    const cwd = makeTempDir("psionic-mcp-cli-cwd-")
    const homeDir = makeTempDir("psionic-mcp-cli-home-")

    const execCli = async (argv: ReadonlyArray<string>) => {
      let stdout = ""
      let stderr = ""
      const code = await runMcpCli(argv, {
        cwd,
        homeDir,
        writeStdout: (s) => {
          stdout += s
        },
        writeStderr: (s) => {
          stderr += s
        }
      })
      return { code, stdout, stderr }
    }

    // 1. Add stdio server in default local scope with --env and args after `--`
    const addLocal = await execCli([
      "add",
      "fs-local",
      "--env",
      "API_TOKEN=super-secret-value-99",
      "--env",
      "PUBLIC_MODE=readonly",
      "--",
      "npx",
      "-y",
      "@modelcontextprotocol/server-filesystem",
      cwd
    ])
    expect(addLocal.code).toBe(0)
    expect(addLocal.stdout).toContain("Added stdio MCP server 'fs-local' to local config")
    expect(fs.existsSync(mcpConfigPathForScope("local", { cwd, homeDir }))).toBe(true)

    // 2. Add HTTP server in project scope (.mcp.json) with headers
    const addProject = await execCli([
      "add",
      "--scope",
      "project",
      "--transport",
      "http",
      "-H",
      "Authorization: Bearer tok_live_1234567890",
      "-H",
      "X-Workspace: repo-a",
      "docs-http",
      "https://mcp.example.test/v1"
    ])
    expect(addProject.code).toBe(0)
    expect(fs.existsSync(mcpConfigPathForScope("project", { cwd, homeDir }))).toBe(true)

    // 3. Add SSE server in user scope via add-json
    const addUserJson = await execCli([
      "add-json",
      "-s",
      "user",
      "events-sse",
      JSON.stringify({
        type: "sse",
        url: "https://events.example.test/sse",
        headers: { Authorization: "Bearer ${EVENTS_TOKEN}" }
      })
    ])
    expect(addUserJson.code).toBe(0)
    expect(fs.existsSync(mcpConfigPathForScope("user", { cwd, homeDir }))).toBe(true)

    // 4. list across all scopes + filtered by scope + --json
    const listAll = await execCli(["list"])
    expect(listAll.code).toBe(0)
    expect(listAll.stdout).toContain("fs-local:")
    expect(listAll.stdout).toContain("[stdio · local]")
    expect(listAll.stdout).toContain("docs-http:")
    expect(listAll.stdout).toContain("[http · project]")
    expect(listAll.stdout).toContain("events-sse:")
    expect(listAll.stdout).toContain("[sse · user]")

    const listProjectJson = await execCli(["list", "--scope", "project", "--json"])
    expect(listProjectJson.code).toBe(0)
    const parsedList = JSON.parse(listProjectJson.stdout) as ReadonlyArray<{
      readonly name: string
      readonly scope: string
    }>
    expect(parsedList).toHaveLength(1)
    expect(parsedList[0]?.name).toBe("docs-http")

    // 5. get redacts sensitive literal env/headers while preserving pure ${ENV} refs
    const getStdio = await execCli(["get", "fs-local"])
    expect(getStdio.code).toBe(0)
    expect(getStdio.stdout).toContain("API_TOKEN=su****99")
    expect(getStdio.stdout).not.toContain("super-secret-value-99")
    expect(getStdio.stdout).toContain("PUBLIC_MODE=readonly")

    const getSse = await execCli(["get", "events-sse"])
    expect(getSse.code).toBe(0)
    expect(getSse.stdout).toContain("Authorization: Bearer ${EVENTS_TOKEN}")

    // 6. remove searches local -> project -> user or respects explicit --scope
    const remProject = await execCli(["remove", "docs-http", "--scope", "project"])
    expect(remProject.code).toBe(0)
    expect(listConfiguredMcpServers({ cwd, homeDir }).some((e) => e.name === "docs-http")).toBe(
      false
    )

    const remMissing = await execCli(["remove", "nonexistent"])
    expect(remMissing.code).toBe(1)

    // 7. reset-project-choices clears stored project MCP approval decisions
    writeProjectMcpChoices(cwd, { approved: ["docs-http"], rejected: ["untrusted-srv"] }, homeDir)
    expect(readProjectMcpChoices(cwd, homeDir)?.approved).toEqual(["docs-http"])
    const resetRes = await execCli(["reset-project-choices"])
    expect(resetRes.code).toBe(0)
    expect(resetRes.stdout).toContain("Reset project MCP approval choices")
    expect(readProjectMcpChoices(cwd, homeDir)).toBeUndefined()
  })

  it("loads --mcp-config (file + inline JSON) and isolates servers under --strict-mcp-config", () => {
    const cwd = makeTempDir("psionic-mcp-strict-cwd-")
    const homeDir = makeTempDir("psionic-mcp-strict-home-")

    // Ambient configs on disk that MUST be ignored when --strict-mcp-config is enabled
    fs.writeFileSync(
      path.join(cwd, ".mcp.json"),
      JSON.stringify({ mcpServers: { ambientProject: { command: "echo", args: ["proj"] } } }),
      "utf8"
    )
    const userDir = path.join(homeDir, ".openagents", "psionic-code")
    fs.mkdirSync(userDir, { recursive: true })
    fs.writeFileSync(
      path.join(userDir, "mcp.json"),
      JSON.stringify({ mcpServers: { ambientUser: { url: "https://ambient.example.test/mcp" } } }),
      "utf8"
    )

    // Ephemeral file config (JSONC with comments) + inline JSON config
    const cfgFile = path.join(cwd, "ci-mcp.json")
    fs.writeFileSync(
      cfgFile,
      `{
        // CI stdio server
        "mcpServers": {
          "ci-stdio": { "command": "node", "args": ["server.mjs"], "env": { "MODE": "ci" } }
        }
      }`,
      "utf8"
    )
    const inlineJson = JSON.stringify({
      mcpServers: {
        "ci-sse": { type: "sse", url: "https://stream.example.test/sse" }
      }
    })

    const loaded = loadEphemeralMcpConfigs([cfgFile, inlineJson], { cwd, strict: true })
    expect(loaded.errors).toEqual([])
    expect(loaded.strict).toBe(true)
    expect(loaded.servers.map((s) => s.name).sort()).toEqual(["ci-sse", "ci-stdio"])

    const managerOpts = resolveMcpManagerConfigOptions({
      cwd,
      mcpConfigs: [cfgFile, inlineJson],
      strictMcpConfig: true
    })
    const strictManager = new McpManager({
      cwd,
      homeDir,
      ephemeralServers: managerOpts.ephemeralServers,
      strictMcpConfig: managerOpts.strictMcpConfig
    })
    expect(strictManager.listServers().map((s) => s.spec.name)).toEqual(["ci-sse", "ci-stdio"])

    // Non-strict merges ephemeral alongside discovered configs
    const nonStrictManager = new McpManager({
      cwd,
      homeDir,
      ephemeralServers: managerOpts.ephemeralServers,
      strictMcpConfig: false
    })
    const nonStrictNames = nonStrictManager.listServers().map((s) => s.spec.name)
    expect(nonStrictNames).toContain("ci-stdio")
    expect(nonStrictNames).toContain("ci-sse")
    expect(nonStrictNames).toContain("ambientProject")
    expect(nonStrictNames).toContain("ambientUser")
  })
})

describe("Wave 1I — MCP resources, prompts, blob spill, elicitation & resource WorkspaceTools", () => {
  it("supports stdio resources/list (paginated), resources/read (inline + large text/binary spill), prompts/list+get, elicitation round-trip, and WorkspaceTools", async () => {
    const cwd = makeTempDir("psionic-mcp-proto-cwd-")
    const homeDir = makeTempDir("psionic-mcp-proto-home-")
    const spillDir = makeTempDir("psionic-mcp-spill-")
    const mockServerScript = path.join(cwd, "mock-full-mcp.mjs")

    const binaryPayload = Buffer.from([0x89, 0x50, 0x4e, 0x47, ...Array.from({ length: 6000 }, (_, i) => i % 251)])
    const expectedBinarySha = crypto.createHash("sha256").update(binaryPayload).digest("hex")
    const largeTextPayload = "LINE_DATA_0123456789\n".repeat(300) // ~6,300 bytes

    fs.writeFileSync(
      mockServerScript,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const pendingElicitations = new Map();
let nextServerReqId = 900;
let clientAdvertisedElicitation = false;

const binaryB64 = ${JSON.stringify(binaryPayload.toString("base64"))};
const largeText = ${JSON.stringify(largeTextPayload)};

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);

  // Handle response to server-initiated elicitation/create request
  if (msg.method === undefined && msg.id !== undefined && pendingElicitations.has(msg.id)) {
    const waiter = pendingElicitations.get(msg.id);
    pendingElicitations.delete(msg.id);
    waiter(msg);
    return;
  }

  if (msg.id === undefined) return;

  if (msg.method === "initialize") {
    clientAdvertisedElicitation = Boolean(msg.params?.capabilities?.elicitation);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {}, resources: {}, prompts: {} },
        instructions: "Use docs:// URIs for reference manuals."
      }
    });
    return;
  }
  if (msg.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          {
            name: "ask_approval",
            description: "Triggers server-to-client elicitation",
            annotations: { readOnlyHint: true },
            inputSchema: { type: "object", properties: {} }
          }
        ]
      }
    });
    return;
  }
  if (msg.method === "tools/call" && msg.params?.name === "ask_approval") {
    const elicitId = nextServerReqId++;
    pendingElicitations.set(elicitId, (reply) => {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                advertised: clientAdvertisedElicitation,
                elicitResult: reply.result ?? null
              })
            }
          ]
        }
      });
    });
    send({
      jsonrpc: "2.0",
      id: elicitId,
      method: "elicitation/create",
      params: {
        mode: "form",
        message: "Provide release tag for deployment",
        requestedSchema: {
          type: "object",
          properties: { tag: { type: "string" } },
          required: ["tag"]
        }
      }
    });
    return;
  }
  if (msg.method === "resources/list") {
    const cursor = msg.params?.cursor;
    if (!cursor) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          resources: [
            { uri: "docs://guide", name: "User Guide", mimeType: "text/markdown", description: "Main guide" }
          ],
          nextCursor: "page2"
        }
      });
    } else {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          resources: [
            { uri: "docs://large-log", name: "Large Log", mimeType: "text/plain" },
            { uri: "assets://diagram.png", name: "Diagram", mimeType: "image/png" }
          ]
        }
      });
    }
    return;
  }
  if (msg.method === "resources/templates/list") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        resourceTemplates: [
          { uriTemplate: "docs://{slug}", name: "Doc Page", mimeType: "text/markdown" }
        ]
      }
    });
    return;
  }
  if (msg.method === "resources/read") {
    const uri = msg.params?.uri;
    if (uri === "docs://guide") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          contents: [{ uri, mimeType: "text/markdown", text: "# Welcome to Psionic" }]
        }
      });
    } else if (uri === "docs://large-log") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          contents: [{ uri, mimeType: "text/plain", text: largeText }]
        }
      });
    } else if (uri === "assets://diagram.png") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          contents: [{ uri, mimeType: "image/png", blob: binaryB64 }]
        }
      });
    } else {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: "Resource not found" } });
    }
    return;
  }
  if (msg.method === "prompts/list") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        prompts: [
          {
            name: "review_pr",
            description: "Review pull request diff",
            arguments: [{ name: "pr", description: "PR number", required: true }]
          }
        ]
      }
    });
    return;
  }
  if (msg.method === "prompts/get") {
    const pr = msg.params?.arguments?.pr ?? "0";
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        description: "PR review prompt",
        messages: [
          { role: "user", content: { type: "text", text: "Review PR #" + pr + " carefully." } }
        ]
      }
    });
    return;
  }
});
`,
      "utf8"
    )

    fs.writeFileSync(
      path.join(cwd, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          fullsrv: { command: process.execPath, args: [mockServerScript] }
        }
      }),
      "utf8"
    )

    const seenElicitations: Array<{ readonly serverName: string; readonly message: string }> = []
    const manager = new McpManager({
      cwd,
      homeDir,
      blobSpillDir: spillDir,
      elicitationHandler: async (req) => {
        seenElicitations.push({ serverName: req.serverName, message: req.message })
        return { action: "accept", content: { tag: "v0.2.0" } }
      }
    })

    try {
      const conn = await manager.connectServer("fullsrv")
      expect(conn.ok).toBe(true)

      const srvState = manager.listServers().find((s) => s.spec.name === "fullsrv")!
      expect(srvState.instructions).toBe("Use docs:// URIs for reference manuals.")
      expect(srvState.capabilities?.resources).toBe(true)
      expect(srvState.capabilities?.prompts).toBe(true)

      // 1. Paginated resources/list
      const resources = await manager.listResources("fullsrv")
      expect(resources.map((r) => r.uri)).toEqual([
        "docs://guide",
        "docs://large-log",
        "assets://diagram.png"
      ])

      // 2. resources/templates/list
      const templates = await manager.listResourceTemplates("fullsrv")
      expect(templates).toHaveLength(1)
      expect(templates[0]?.uriTemplate).toBe("docs://{slug}")

      // 3. Inline text read
      const smallRead = await manager.readResource("fullsrv", "docs://guide")
      expect(smallRead.contents[0]?.text).toBe("# Welcome to Psionic")
      expect(smallRead.contents[0]?.spilledFilePath).toBeUndefined()

      // 4. Large text spill to disk when exceeding maxInlineTextBytes
      const largeRead = await manager.readResource("fullsrv", "docs://large-log", {
        maxInlineTextBytes: 1024
      })
      const largeItem = largeRead.contents[0]!
      expect(largeItem.truncated).toBe(true)
      expect(largeItem.spilledFilePath).toBeDefined()
      expect(fs.readFileSync(largeItem.spilledFilePath!, "utf8")).toBe(largeTextPayload)

      // 5. Binary blob spill to disk with exact SHA-256 and .png extension
      const binRead = await manager.readResource("fullsrv", "assets://diagram.png")
      const binItem = binRead.contents[0]!
      expect(binItem.kind).toBe("blob")
      expect(binItem.truncated).toBe(true)
      expect(binItem.spilledFilePath).toMatch(/\.png$/)
      expect(binItem.sha256).toBe(expectedBinarySha)
      expect(fs.readFileSync(binItem.spilledFilePath!)).toEqual(binaryPayload)

      // 6. Prompts list & get
      const prompts = await manager.listPrompts("fullsrv")
      expect(prompts.map((p) => p.name)).toEqual(["review_pr"])
      const promptRes = await manager.getPrompt("fullsrv", "review_pr", { pr: "42" })
      expect(promptRes.messages[0]?.content).toBe("Review PR #42 carefully.")

      // 7. Server-to-client elicitation/create round-trip during tools/call
      const tools = manager.getWorkspaceTools()
      const askTool = tools.find((t) => t.name === "mcp__fullsrv__ask_approval")!
      const elicitOut = await Effect.runPromise(
        askTool.executeRaw("{}", { cwd, sessionId: "s1", agentId: "main" })
      )
      expect(elicitOut.ok).toBe(true)
      const parsedElicit = JSON.parse(elicitOut.content) as {
        readonly advertised: boolean
        readonly elicitResult: { readonly action: string; readonly content?: { readonly tag?: string } }
      }
      expect(parsedElicit.advertised).toBe(true)
      expect(parsedElicit.elicitResult).toEqual({ action: "accept", content: { tag: "v0.2.0" } })
      expect(seenElicitations).toEqual([
        { serverName: "fullsrv", message: "Provide release tag for deployment" }
      ])

      // 8. list_mcp_resources & read_mcp_resource WorkspaceTools
      const [listTool, readTool] = createMcpResourceTools(manager, { blobSpillDir: spillDir })
      expect(listTool!.name).toBe(LIST_MCP_RESOURCES_TOOL_NAME)
      expect(readTool!.name).toBe(READ_MCP_RESOURCE_TOOL_NAME)
      expect(listTool!.readOnly).toBe(true)
      expect(readTool!.readOnly).toBe(true)

      const listToolOut = await Effect.runPromise(
        listTool!.executeRaw("{}", { cwd, sessionId: "s1", agentId: "main" })
      )
      expect(listToolOut.ok).toBe(true)
      const listJson = JSON.parse(listToolOut.content) as {
        readonly totalCount: number
        readonly servers: ReadonlyArray<string>
      }
      expect(listJson.totalCount).toBe(3)
      expect(listJson.servers).toEqual(["fullsrv"])

      const readToolOut = await Effect.runPromise(
        readTool!.executeRaw(
          JSON.stringify({ server: "fullsrv", uri: "assets://diagram.png" }),
          { cwd, sessionId: "s1", agentId: "main" }
        )
      )
      expect(readToolOut.ok).toBe(true)
      expect(readToolOut.preview).toContain("spilled")
      const readJson = JSON.parse(readToolOut.content) as {
        readonly contents: ReadonlyArray<{ readonly spilledFilePath?: string; readonly sha256?: string }>
      }
      expect(readJson.contents[0]?.sha256).toBe(expectedBinarySha)
    } finally {
      manager.disconnectAll()
    }
  })

  it("supports HTTP/SSE MCP resources, prompts, and inline SSE elicitation requests", async () => {
    const cwd = makeTempDir("psionic-mcp-http-cwd-")
    const homeDir = makeTempDir("psionic-mcp-http-home-")
    let receivedElicitationReply: unknown

    const baseUrl = await startHttpServer(async (req, res) => {
      const raw = await readBody(req)
      const body = JSON.parse(raw || "{}") as {
        readonly id?: number
        readonly method?: string
        readonly result?: unknown
        readonly params?: { readonly uri?: string; readonly name?: string }
      }
      // Capture client reply to inline SSE elicitation request
      if (body.method === undefined && body.id === 501) {
        receivedElicitationReply = body.result
        res.writeHead(202)
        res.end()
        return
      }
      if (body.method === "notifications/initialized") {
        res.writeHead(202)
        res.end()
        return
      }
      if (body.method === "initialize") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {}, resources: {}, prompts: {} }
            }
          })
        )
        return
      }
      if (body.method === "tools/list") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [] } }))
        return
      }
      if (body.method === "resources/list") {
        // Return an SSE stream that includes both an elicitation/create request and the resources/list result
        res.writeHead(200, { "content-type": "text/event-stream" })
        const elicitFrame = JSON.stringify({
          jsonrpc: "2.0",
          id: 501,
          method: "elicitation/create",
          params: { mode: "url", message: "Confirm SSO link", url: "https://auth.example.test/go" }
        })
        const resultFrame = JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            resources: [{ uri: "http://remote/spec", name: "Remote Spec", mimeType: "text/plain" }]
          }
        })
        res.end(`data: ${elicitFrame}\n\ndata: ${resultFrame}\n\n`)
        return
      }
      if (body.method === "prompts/list") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { prompts: [{ name: "summarize", description: "Summarize" }] }
          })
        )
        return
      }
      if (body.method === "resources/read") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { contents: [{ uri: body.params?.uri, text: "Remote SSE content" }] }
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })

    const loaded = loadEphemeralMcpConfigs([
      JSON.stringify({ mcpServers: { remoteSse: { type: "sse", url: `${baseUrl}/sse` } } })
    ])
    const manager = new McpManager({
      cwd,
      homeDir,
      ephemeralServers: loaded.servers,
      strictMcpConfig: true,
      elicitationHandler: async () => ({ action: "accept", content: { confirmed: true } })
    })

    try {
      const conn = await manager.connectServer("remoteSse")
      expect(conn.ok).toBe(true)
      const resources = await manager.listResources("remoteSse")
      expect(resources[0]?.uri).toBe("http://remote/spec")
      expect(receivedElicitationReply).toEqual({ action: "accept", content: { confirmed: true } })

      const readRes = await manager.readResource("remoteSse", "http://remote/spec")
      expect(readRes.contents[0]?.text).toBe("Remote SSE content")
    } finally {
      manager.disconnectAll()
    }
  })
})
