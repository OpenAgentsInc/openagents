// Firm reason: 6 (Desktop main Vitest suite verifying Agent Q programmatic coordinator + SessionMcpHost /mcp/openagents + /v1/* + UI bridge sync).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  AGENT_Q_MODEL_OPTION_ID,
  AgentQClient,
  AgentQControlCoordinator,
  AntigravityDelegateManager,
  ClaudeDelegateManager,
  DEFAULT_ANTIGRAVITY_DELEGATE_CONFIG,
  DEFAULT_CLAUDE_DELEGATE_CONFIG,
  OpenAgentsEngine,
  SessionMcpHost
} from "@openagentsinc/agent"
import type { DesktopAuthManager } from "./auth.ts"
import type { DesktopTerminalManager } from "./ide/terminal.ts"
import { createDesktopHostControlBackend } from "./mcp/desktopHostControlBackend.ts"
import { DesktopMcpAndReviewStore } from "./mcp/desktopMcpStore.ts"
import type { DesktopWindowBus } from "./windows/windowBus.ts"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Desktop Agent Q Programmatic + MCP + UI Bridge Control", () => {
  it("synchronizes UI <-> Programmatic turns and serves /mcp/openagents + /v1/* over SessionMcpHost", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-agentq-ctrl-"))
    cleanupDirs.push(tmpDir)

    let selectedModel = "google/gemini-4-neon"
    let activeCwd = tmpDir
    const pushedEvents: Array<Record<string, unknown>> = []

    const engine = new OpenAgentsEngine({
      cwd: tmpDir,
      configDir: path.join(tmpDir, "cfg"),
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: null,
      agentQ: { mode: "scaffold" }
    })
    await engine.start()

    const agentQControl = new AgentQControlCoordinator({
      engine,
      uiBridge: {
        getSelectedModel: () => selectedModel,
        setSelectedModel: (m) => {
          selectedModel = m
          engine.setModel(m)
          pushedEvents.push({ kind: "programmatic_ui_sync", selectedModel: m })
        },
        getActiveCwd: () => activeCwd,
        setActiveCwd: (next) => {
          activeCwd = next
          return engine.setCwd(next)
        },
        selectConversationInUi: (conversationId) => {
          engine.setConversation(conversationId)
          pushedEvents.push({ kind: "programmatic_ui_sync", conversationId })
        },
        notifyProgrammaticPromptToUi: (payload) => {
          pushedEvents.push({ kind: "programmatic_prompt", ...payload })
        }
      }
    })

    const authManager = { currentSession: null } as unknown as DesktopAuthManager
    const mcpStore = new DesktopMcpAndReviewStore({ dbPath: ":memory:" })
    const terminalManager = {
      listTabs: () => [],
      getScrollback: () => ""
    } as unknown as DesktopTerminalManager
    const windowBus = {
      primaryWindow: () => null,
      pushIdeEventToWeb: (ev: Record<string, unknown>) => {
        pushedEvents.push(ev)
      }
    } as unknown as DesktopWindowBus
    const antigravityDelegate = new AntigravityDelegateManager({
      appVersion: "1.0.0",
      getConfig: () => DEFAULT_ANTIGRAVITY_DELEGATE_CONFIG,
      getApiKey: () => null,
      getDefaultCwd: () => activeCwd,
      getActiveConversationId: () => engine.getActiveConversationId(),
      getActiveSessionId: () => engine.getActiveSessionId(),
      getMcpServers: () => [],
      nextTicket: () => 1,
      emitEvent: () => {}
    })
    const claudeDelegate = new ClaudeDelegateManager({
      appVersion: "1.0.0",
      getConfig: () => DEFAULT_CLAUDE_DELEGATE_CONFIG,
      getApiKey: () => null,
      getDefaultCwd: () => activeCwd,
      getActiveConversationId: () => engine.getActiveConversationId(),
      getActiveSessionId: () => engine.getActiveSessionId(),
      nextTicket: () => 1,
      emitEvent: () => {}
    })

    const mcpHost = new SessionMcpHost({
      hostBackend: createDesktopHostControlBackend({
        getActiveCwd: () => activeCwd,
        getRecentCwds: () => [activeCwd],
        authManager,
        mcpStore,
        terminalManager,
        windowBus,
        getNotificationsEnabled: () => false,
        getEngine: () => engine,
        getAgentQControl: () => agentQControl,
        antigravityDelegate,
        claudeDelegate
      }),
      getWorkspaceDir: () => activeCwd,
      getManagedServers: () => [],
      getExcludedServerIdsForRepo: () => new Set(),
      httpControlHandler: (req, res) => agentQControl.handleHttpRequest(req, res)
    })

    const { baseUrl } = await mcpHost.start()
    const client = new AgentQClient({
      baseUrl,
      bearerToken: mcpHost.getBearerSecret()
    })

    try {
      // 1. Programmatic turn with syncUi=true switches Desktop selectedModel & emits programmatic_prompt
      const progTurn = await client.runTurn({
        conversationId: "qconv_ui_sync_test",
        prompt: "ping",
        syncUi: true,
        bypassFastPath: true
      })
      expect(progTurn.ok).toBe(true)
      expect(progTurn.reply).toBe("pong")
      expect(selectedModel).toBe(AGENT_Q_MODEL_OPTION_ID)
      expect(
        pushedEvents.some(
          (e) =>
            e["kind"] === "programmatic_prompt" &&
            e["conversationId"] === "qconv_ui_sync_test" &&
            e["focusConversation"] === true
        )
      ).toBe(true)

      // 2. Simulated UI submission is observable programmatically
      agentQControl.recordUiSubmission({
        conversationId: "qconv_from_ui",
        text: "ping",
        model: AGENT_Q_MODEL_OPTION_ID,
        mode: "submit"
      })
      await engine.sendPrompt("ping", {
        conversationId: "qconv_from_ui",
        model: AGENT_Q_MODEL_OPTION_ID,
        bypassFastPath: true
      })
      await engine.waitForIdle("qconv_from_ui")
      const uiDetail = await client.getSession("qconv_from_ui")
      expect(uiDetail.origin).toBe("ui")
      expect(uiDetail.messages.length).toBe(2)
      expect(uiDetail.messages[1]?.text).toBe("pong")

      // 3. MCP /mcp/openagents CreateSession(harness: "agent-q") + WaitForSessions + ListSessionMessages + GetAgentQLedger
      const callMcp = async (name: string, args: Record<string, unknown>) => {
        const resp = await fetch(`${baseUrl}/mcp/openagents`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${mcpHost.getBearerSecret()}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args }
          })
        })
        const json = (await resp.json()) as {
          result: { structuredContent: Record<string, unknown> }
        }
        return json.result.structuredContent
      }

      const modelsOut = await callMcp("ListModels", {})
      expect(modelsOut["models"]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: AGENT_Q_MODEL_OPTION_ID, harness: "agent-q" })
        ])
      )

      const created = await callMcp("CreateSession", {
        harness: "agent-q",
        workspacePath: tmpDir,
        prompt: "/full ping"
      })
      const mcpSid = String(created["id"])
      const waited = await callMcp("WaitForSessions", {
        sessionIds: [mcpSid],
        until: "allSettled",
        timeoutMs: 10_000
      })
      expect(waited["timedOut"]).toBe(false)

      const msgs = await callMcp("ListSessionMessages", {
        sessionId: mcpSid,
        afterIndex: -1,
        limit: 10
      })
      expect(msgs["messages"]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: "user", text: "/full ping" }),
          expect.objectContaining({ role: "assistant", text: "pong" })
        ])
      )

      // Follow-up queued message via SendSessionMessage
      const followUp = await callMcp("SendSessionMessage", {
        sessionId: mcpSid,
        message: "pong",
        mode: "queue"
      })
      expect(followUp["ok"]).toBe(true)
      await callMcp("WaitForSessions", {
        sessionIds: [mcpSid],
        until: "allSettled",
        timeoutMs: 10_000
      })
      const msgs2 = await callMcp("ListSessionMessages", {
        sessionId: mcpSid,
        afterIndex: 1,
        limit: 10
      })
      expect(msgs2["messages"]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: "assistant", text: "ping" })
        ])
      )

      const ledgerOut = await callMcp("GetAgentQLedger", { sessionId: mcpSid })
      expect(ledgerOut["ok"]).toBe(true)
    } finally {
      agentQControl.dispose()
      await mcpHost.close()
      await antigravityDelegate.close()
      await claudeDelegate.close()
      mcpStore.close()
      await engine.close()
    }
  })
})
