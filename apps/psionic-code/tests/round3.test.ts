import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import {
  ChatSession,
  McpManager,
  createSkillTool,
  discoverAllSkills,
  discoverCustomSlashCommands,
  expandCustomCommandPrompt,
  expandSkillPrompt,
  type ChatEndpoint
} from "../src/index.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "mock",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "local/pq4a"
}

describe("Round 3 parity — real MCP stdio & HTTP client + unified skills & custom commands", () => {
  it("discovers, connects, lists tools, and calls a real stdio MCP JSON-RPC server", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r3-mcp-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r3-home-"))
    const serverScript = path.join(tmpDir, "echo-mcp.mjs")
    fs.writeFileSync(
      serverScript,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2024-11-05", serverInfo: { name: "echo-test" }, capabilities: { tools: {} } } }) + "\\n");
  } else if (req.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { tools: [{ name: "echo_msg", description: "Echo a message", inputSchema: { type: "object", properties: { msg: { type: "string", description: "Message" } }, required: ["msg"] } }] } }) + "\\n");
  } else if (req.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { content: [{ type: "text", text: "ECHO:" + req.params.arguments.msg }] } }) + "\\n");
  }
});
`,
      "utf8"
    )
    fs.writeFileSync(
      path.join(tmpDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "echo-srv": {
            command: process.execPath,
            args: [serverScript]
          }
        }
      }),
      "utf8"
    )

    const manager = new McpManager({ cwd: tmpDir, homeDir: tmpHome })
    try {
      expect(manager.listServers().map((s) => s.spec.name)).toContain("echo-srv")
      const connected = await manager.connectServer("echo-srv")
      expect(connected.ok).toBe(true)
      expect(connected.message).toContain("1 tool")

      const tools = manager.getWorkspaceTools()
      expect(tools.map((t) => t.name)).toEqual(["mcp__echo-srv__echo_msg"])

      const callResult = await Effect.runPromise(
        tools[0]!.executeRaw(JSON.stringify({ msg: "hello-psionic" }), {
          cwd: tmpDir,
          sessionId: "s1",
          agentId: "a1"
        })
      )
      expect(callResult.ok).toBe(true)
      expect(callResult.content).toBe("ECHO:hello-psionic")

      // Dynamic MCP tools attach in a separate partition after built-ins
      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "auto",
        undefined,
        undefined,
        tmpDir
      )
      const builtinCount = session.getTools().length
      session.setDynamicTools(tools)
      expect(session.getTools()).toHaveLength(builtinCount + 1)
      expect(session.getTools()[builtinCount]?.name).toBe("mcp__echo-srv__echo_msg")
    } finally {
      manager.disconnectAll()
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("connects and calls tools over Streamable HTTP MCP JSON-RPC (JSON + SSE)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r3-http-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r3-http-home-"))
    fs.writeFileSync(
      path.join(tmpDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "remote-docs": {
            url: "http://127.0.0.1:9876/mcp"
          }
        }
      }),
      "utf8"
    )

    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id?: number
        method: string
        params?: { name?: string; arguments?: { query?: string } }
      }
      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 })
      }
      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2024-11-05" }
          }),
          {
            status: 200,
            headers: { "content-type": "application/json", "mcp-session-id": "sess-42" }
          }
        )
      }
      if (body.method === "tools/list") {
        return new Response(
          `data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "search_docs", description: "Search docs", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }] } })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } }
        )
      }
      if (body.method === "tools/call") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [{ type: "text", text: `DOC_HIT:${body.params?.arguments?.query}` }]
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const manager = new McpManager({ cwd: tmpDir, homeDir: tmpHome, fetchImpl })
    try {
      const res = await manager.connectServer("remote-docs")
      expect(res.ok).toBe(true)
      const tools = manager.getWorkspaceTools()
      expect(tools).toHaveLength(1)
      const out = await Effect.runPromise(
        tools[0]!.executeRaw(JSON.stringify({ query: "effect-v4" }), {
          cwd: tmpDir,
          sessionId: "s1",
          agentId: "a1"
        })
      )
      expect(out.ok).toBe(true)
      expect(out.content).toBe("DOC_HIT:effect-v4")
    } finally {
      manager.disconnectAll()
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("discovers workspace skills + custom commands and invokes them via /<name> and skill tool", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r3-skills-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r3-shome-"))
    fs.mkdirSync(path.join(tmpDir, ".agents", "skills", "perf-audit"), { recursive: true })
    fs.writeFileSync(
      path.join(tmpDir, ".agents", "skills", "perf-audit", "SKILL.md"),
      "---\nname: perf-audit\ndescription: Profile hot paths cleanly\n---\nAlways measure before optimizing.\n",
      "utf8"
    )
    fs.mkdirSync(path.join(tmpDir, ".agents", "commands"), { recursive: true })
    fs.writeFileSync(
      path.join(tmpDir, ".agents", "commands", "review.md"),
      "# Code Review\nAudit the diff focusing on: $ARGUMENTS\n",
      "utf8"
    )

    try {
      const skills = discoverAllSkills(tmpDir, { homeDir: tmpHome })
      const cmds = discoverCustomSlashCommands(tmpDir, { homeDir: tmpHome })
      expect(skills.map((s) => s.name)).toContain("perf-audit")
      expect(cmds.map((c) => c.name)).toContain("review")

      expect(expandCustomCommandPrompt(cmds[0]!, "memory leaks")).toContain("memory leaks")
      expect(expandSkillPrompt(skills[0]!, "check chatApp.ts")).toContain(
        "Always measure before optimizing."
      )

      const skillTool = createSkillTool(skills)
      const loaded = await Effect.runPromise(
        skillTool.executeRaw(JSON.stringify({ name: "perf-audit" }), {
          cwd: tmpDir,
          sessionId: "s1",
          agentId: "a1"
        })
      )
      expect(loaded.ok).toBe(true)
      expect(loaded.content).toContain("Always measure before optimizing.")

      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "auto",
        undefined,
        undefined,
        tmpDir
      )
      const inv = session.handleInput("/review race conditions")
      expect(inv.kind).toBe("prompt")
      if (inv.kind === "prompt") {
        expect(inv.prompt).toContain("race conditions")
      }
      const mcpCmd = session.handleInput("/mcp connect echo")
      expect(mcpCmd).toEqual({ kind: "mcp", action: "connect", target: "echo" })
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
