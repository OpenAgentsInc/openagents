import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  parseExecSlashCommand,
  parseInferSlashCommand
} from "@openagentsinc/shared/composer.ts"
import {
  createProgrammaticAgentQ,
  type AgentQConnectedHostSummary,
  type AgentQRoutingSnapshot
} from "../src/index.ts"
import {
  HOST_CONTROL_MCP_TOOLS,
  dispatchHostControlMcpTool,
  type HostControlMcpBackend
} from "../src/mcp/hostControlMcpTools.ts"

describe("Agent Q Wave S4: Split Routing Slash Commands, Programmatic REST/Client/OpenAI & MCP Parity (#14393)", () => {
  it("parses /infer and /exec slash commands cleanly", () => {
    expect(parseInferSlashCommand("/infer")).toEqual({ action: "status" })
    expect(parseInferSlashCommand("/infer list")).toEqual({ action: "list" })
    expect(parseInferSlashCommand("/infer coderos-4080")).toEqual({
      action: "set",
      target: "coderos-4080"
    })
    expect(parseInferSlashCommand("/infer qualify coderos-4080")).toEqual({
      action: "qualify",
      target: "coderos-4080"
    })
    expect(parseInferSlashCommand("hello /infer")).toBeNull()

    expect(parseExecSlashCommand("/exec")).toEqual({ action: "status" })
    expect(parseExecSlashCommand("/exec list")).toEqual({ action: "list" })
    expect(parseExecSlashCommand("/exec local")).toEqual({ action: "set", target: "local" })
    expect(parseExecSlashCommand("/exec coderos-4080 /home/dev/openagents")).toEqual({
      action: "set",
      target: "coderos-4080",
      cwd: "/home/dev/openagents"
    })
  })

  it("exposes /v1/agent-q/hosts, /v1/ui/control set_inference/execution_target, OpenAI X-OA-*-Host headers, and MCP ListConnectedHosts", async () => {
    const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oa-s4-prog-")))
    const mockHost: AgentQConnectedHostSummary = {
      hostId: "a".repeat(64),
      hostLabel: "coderos-4080",
      hostname: "coderos-4080",
      os: "linux",
      source: "tailscale",
      baseUrl: "http://100.74.238.61:47110",
      tailnetIpv4: "100.74.238.61",
      directP2p: true,
      rttMs: 2.1,
      online: true,
      state: "ready",
      backend: "cuda",
      gpuName: "NVIDIA GeForce RTX 4080",
      activeModelId: "qwen4-35b-a3b",
      contextTokens: 262144,
      mtpReady: true,
      visionReady: false,
      measuredTokPerSec: 123.2,
      queueDepth: 0
    }
    let routing: AgentQRoutingSnapshot = {
      inferenceTarget: "local",
      executionTarget: "local",
      executionCwd: tmpDir,
      secretEgressPolicy: "scrub_secrets",
      failoverPolicy: "ask",
      shareInferenceOverTailnet: false,
      idleUnloadMin: 15
    }

    const handle = await createProgrammaticAgentQ({
      cwd: tmpDir,
      mode: "scaffold",
      uiBridge: {
        getSelectedModel: () => "agent-q/agent-q",
        setSelectedModel: () => undefined,
        getActiveCwd: () => tmpDir,
        setActiveCwd: () => true,
        selectConversationInUi: () => undefined,
        notifyProgrammaticPromptToUi: () => undefined,
        listConnectedHosts: async () => [mockHost],
        getRoutingSnapshot: () => routing,
        setInferenceTarget: (target) => {
          routing = { ...routing, inferenceTarget: target }
          return routing
        },
        setExecutionTarget: (target, cwd) => {
          routing = { ...routing, executionTarget: target, executionCwd: cwd ?? tmpDir }
          return routing
        },
        qualifyInferenceHost: async (h) => ({
          ok: true,
          hostLabel: h ?? "coderos-4080",
          rttMs: 2.1,
          qualify: { tokPerSec: 123.2 }
        })
      }
    })

    try {
      const hostsRes = await handle.client.hosts()
      expect(hostsRes.ok).toBe(true)
      expect(hostsRes.hosts).toHaveLength(1)
      expect(hostsRes.hosts[0]!.hostLabel).toBe("coderos-4080")

      const setInf = await handle.client.setInferenceTarget("coderos-4080")
      expect(setInf["ok"]).toBe(true)
      expect(routing.inferenceTarget).toBe("coderos-4080")

      const setExec = await handle.client.setExecutionTarget("local", tmpDir)
      expect(setExec["ok"]).toBe(true)
      expect(routing.executionTarget).toBe("local")

      const qual = await handle.client.qualifyHost("coderos-4080")
      expect(qual["ok"]).toBe(true)

      // OpenAI /v1/chat/completions honors X-OA-Inference-Host & X-OA-Execution-Host headers
      const oaiRes = await fetch(`${handle.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${handle.bearerToken}`,
          "content-type": "application/json",
          "x-oa-inference-host": "coderos-4080",
          "x-oa-execution-host": "local"
        },
        body: JSON.stringify({
          model: "agent-q/agent-q",
          messages: [{ role: "user", content: "ping" }]
        })
      })
      expect(oaiRes.status).toBe(200)
      expect(routing.inferenceTarget).toBe("coderos-4080")

      // MCP ListConnectedHosts & CreateSession split routing parity
      expect(HOST_CONTROL_MCP_TOOLS.some((t) => t.name === "ListConnectedHosts")).toBe(true)
      let capturedCreateArgs: Record<string, unknown> | null = null
      const mockMcpBackend = {
        listConnectedHosts: async () => [mockHost as unknown as Record<string, unknown>],
        createSession: async (inp: Record<string, unknown>) => {
          capturedCreateArgs = inp
          return {
            id: "hses_1",
            harness: "agent-q",
            workspacePath: tmpDir,
            title: "split",
            status: "idle",
            updatedAtMs: Date.now()
          }
        }
      } as unknown as HostControlMcpBackend
      const listed = (await dispatchHostControlMcpTool(
        mockMcpBackend,
        "ListConnectedHosts",
        {},
        tmpDir
      )) as {
        ok: boolean
        hosts: Array<{ hostLabel: string }>
      }
      expect(listed.ok).toBe(true)
      expect(listed.hosts[0]?.hostLabel).toBe("coderos-4080")

      await dispatchHostControlMcpTool(
        mockMcpBackend,
        "CreateSession",
        {
          harness: "agent-q",
          inferenceHost: "coderos-4080",
          executionHost: "local",
          prompt: "ping"
        },
        tmpDir
      )
      expect(capturedCreateArgs?.["inferenceHost"]).toBe("coderos-4080")
      expect(capturedCreateArgs?.["executionHost"]).toBe("local")
    } finally {
      await handle.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 20_000)
})
