import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { McpManager } from "../src/mcp/client.ts"
import {
  extractPluginMcpRegistrations,
  listAutoConnectablePluginMcpServerNames
} from "../src/plugins/mcpLoader.ts"
import {
  approvePluginCapability,
  installPluginFromDirectory,
  reconcilePlugins
} from "../src/plugins/reconciler.ts"
import { setHostPluginEnablement } from "../src/plugins/trustStore.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function writeTestMcpPlugin(pluginDir: string): void {
  fs.mkdirSync(path.join(pluginDir, "mcp"), { recursive: true })
  const serverScript = [
    'import readline from "node:readline"',
    'const rl = readline.createInterface({ input: process.stdin })',
    'rl.on("line", (line) => {',
    '  const trimmed = line.trim()',
    '  if (!trimmed) return',
    '  const msg = JSON.parse(trimmed)',
    '  if (msg.method === "initialize") {',
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "ping-bridge", version: "0.1.0" } } }) + "\\n")',
    '  } else if (msg.method === "tools/list") {',
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ue_ping", description: "Ping bridge", inputSchema: { type: "object", properties: { msg: { type: "string" } } } }] } }) + "\\n")',
    '  } else if (msg.method === "tools/call") {',
    '    const arg = (msg.params && msg.params.arguments && msg.params.arguments.msg) || "ok"',
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "pong:" + arg + ":" + (process.env.TEST_PLUGIN_ROOT || "") }] } }) + "\\n")',
    '  }',
    '})'
  ].join("\n")
  fs.writeFileSync(path.join(pluginDir, "mcp", "server.mjs"), serverScript, "utf8")

  const mcpJson = JSON.stringify(
    {
      mcpServers: {
        "ping-bridge": {
          command: process.execPath,
          args: ["${PLUGIN_ROOT}/mcp/server.mjs"],
          env: {
            TEST_PLUGIN_ROOT: "${PLUGIN_ROOT}"
          }
        }
      }
    },
    null,
    2
  )
  fs.writeFileSync(path.join(pluginDir, ".mcp.json"), mcpJson, "utf8")

  const manifest = {
    schema: "openagents.plugin.manifest.v2",
    pluginId: "graphene-grotto/test-mcp-autoload",
    namespace: "graphene-grotto",
    name: "test-mcp-autoload",
    version: "0.1.0",
    description: "Test plugin for admitted MCP auto-loading",
    trustTier: "declarative",
    startupEstimatedTokens: 20,
    capabilities: {
      mcpServers: [
        {
          id: "ping-bridge",
          transport: "stdio",
          sha256: "a".repeat(64)
        }
      ]
    }
  }
  fs.writeFileSync(
    path.join(pluginDir, "openagents-plugin.json"),
    JSON.stringify(manifest, null, 2),
    "utf8"
  )
}

describe("Plugin MCP auto-loader (extractPluginMcpRegistrations + McpManager)", () => {
  it("quarantines unapproved plugin stdio MCP server and connects + runs tool after approval", async () => {
    const homeDir = makeTempDir("psi-mcp-autoload-home-")
    const workspaceDir = makeTempDir("psi-mcp-autoload-ws-")
    const pluginSrc = makeTempDir("psi-mcp-autoload-src-")
    writeTestMcpPlugin(pluginSrc)

    const installed = installPluginFromDirectory(pluginSrc, { homeDir })
    expect(installed.snapshot.pluginId).toBe("graphene-grotto/test-mcp-autoload")
    setHostPluginEnablement(
      { pluginId: "graphene-grotto/test-mcp-autoload", scope: "user", enabled: true },
      { homeDir }
    )

    const beforeCatalog = reconcilePlugins({ cwd: workspaceDir, homeDir })
    const beforeRegs = extractPluginMcpRegistrations(beforeCatalog.entries)
    expect(beforeRegs).toHaveLength(1)
    expect(beforeRegs[0]!.spec.name).toBe("ping-bridge")
    expect(beforeRegs[0]!.spec.args?.[0]).toContain("/mcp/server.mjs")
    expect(beforeRegs[0]!.spec.args?.[0]).not.toContain("${PLUGIN_ROOT}")

    // Still quarantined before approval -> not auto-connectable and refused by McpManager
    expect(
      listAutoConnectablePluginMcpServerNames(beforeCatalog.entries, { homeDir })
    ).toEqual([])

    const manager = new McpManager({ cwd: workspaceDir, homeDir, trustedWorkspace: true })
    try {
      manager.syncPluginMcpServers(beforeRegs)
      const refused = await manager.connectServer("ping-bridge")
      expect(refused.ok).toBe(false)
      expect(refused.message).toContain("Refused quarantined plugin stdio MCP server")

      // Approve the quarantined capability
      approvePluginCapability("graphene-grotto/test-mcp-autoload:mcp:ping-bridge", { homeDir })

      const afterCatalog = reconcilePlugins({ cwd: workspaceDir, homeDir })
      expect(
        listAutoConnectablePluginMcpServerNames(afterCatalog.entries, { homeDir })
      ).toEqual(["ping-bridge"])

      manager.syncPluginMcpServers(extractPluginMcpRegistrations(afterCatalog.entries))
      const connected = await manager.connectServer("ping-bridge")
      expect(connected.ok).toBe(true)

      const tools = manager.getWorkspaceTools()
      const pingTool = tools.find((t) => t.name.includes("ue_ping"))
      expect(pingTool).toBeDefined()

      const res = await Effect.runPromise(
        pingTool!.executeRaw(
          JSON.stringify({ msg: "dusk" }),
          {
            cwd: workspaceDir,
            allowedRoots: [workspaceDir],
            sessionId: "test-session",
            agentId: "test-agent"
          }
        )
      )
      expect(res.ok).toBe(true)
      expect(res.content).toContain("pong:dusk:")
      expect(res.content).not.toContain("${PLUGIN_ROOT}")
    } finally {
      manager.disconnectAll()
    }
  })
})
