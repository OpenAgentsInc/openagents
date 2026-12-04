// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 test suite for AcpAgentRunner & AntigravityDelegateManager #14344).
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { parseComposerDelegateCommand } from "@openagentsinc/shared/composer-delegates.ts"
import {
  AcpAgentRunner,
  type AcpRunnerStreamEvent
} from "../src/delegates/antigravityAcpRunner.ts"
import { AntigravityDelegateManager } from "../src/delegates/antigravityDelegateManager.ts"
import { formatAntigravityDelegateHandoffNote } from "../src/delegates/antigravityDelegatePlugin.ts"
import {
  DEFAULT_ANTIGRAVITY_DELEGATE_CONFIG,
  type AntigravityDelegateConfig
} from "../src/delegates/antigravityDelegateTypes.ts"
import { resolveAntigravityBinaryPath } from "../src/delegates/antigravityInstaller.ts"
import type { ClaudeDelegateManager } from "../src/delegates/claudeDelegateManager.ts"
import { DEFAULT_CLAUDE_DELEGATE_CONFIG } from "../src/delegates/claudeDelegateTypes.ts"
import {
  buildExternalAgentDelegatesRegistration,
  syncExternalAgentDelegatesNamespace
} from "../src/delegates/externalDelegatesNamespace.ts"
import type { DynamicNamespaceRegistration } from "../src/dynamicTools.ts"
import type { ExternalSubagentEvent } from "../src/engine/engineTypes.ts"

const tempDirs: Array<string> = []

const makeTempDir = (prefix: string): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore temp cleanup errors
    }
  }
})

/**
 * Writes an executable Node mock `agy` binary speaking ACP v2 over stdio to exercise
 * every protocol behavior deterministically without network flakes.
 */
function createMockAgyBinary(dir: string): { readonly binPath: string; readonly logPath: string } {
  const binPath = path.join(dir, "mock-agy")
  const logPath = path.join(dir, "mock-agy-rpc.jsonl")
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const readline = require("node:readline");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("antigravity 1.5.23\\n");
  process.exit(0);
}
if (args[0] === "usage" && args.includes("--json")) {
  process.stdout.write(JSON.stringify({
    status: "SUCCESS",
    command: {
      data: {
        groups: [
          {
            name: "gemini",
            buckets: [
              { name: "5h", window: "5h", remaining_fraction: 0.72, reset_time: "2026-12-04T12:00:00Z", disabled: false }
            ]
          }
        ]
      }
    }
  }) + "\\n");
  process.exit(0);
}

const logPath = ${JSON.stringify(logPath)};
const appendLog = (entry) => fs.appendFileSync(logPath, JSON.stringify({ argv: args, ...entry }) + "\\n");

// Emit non-JSON diagnostic banners on stdout to verify ignoreNonJsonLines
process.stdout.write("[agy] starting session server...\\n");
process.stdout.write("telemetry disabled by flag\\n");

let nextServerId = 500;
const pendingClientRequests = new Map();

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const callClient = (method, params) => new Promise((resolve) => {
  const id = nextServerId++;
  pendingClientRequests.set(id, resolve);
  send({ jsonrpc: "2.0", id, method, params });
});

const baseConfigOptions = (model = "gemini-4-neon", effort = "medium", mode = "auto") => [
  {
    id: "model",
    name: "Model",
    type: "select",
    category: "model",
    currentValue: model,
    options: [
      {
        value: "gemini-4-neon",
        name: "Gemini 4 Neon",
        _meta: { antigravity: { supportedThoughtLevels: ["low", "medium", "high"], defaultThoughtLevel: "high" } }
      },
      {
        value: "orchestrator",
        name: "Orchestrator",
        _meta: { antigravity: { supportedThoughtLevels: [] } }
      }
    ]
  },
  {
    id: "thought_level",
    name: "Effort",
    type: "select",
    category: "thought_level",
    currentValue: effort,
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" }
    ]
  }
];

let currentModel = "gemini-4-neon";
let currentEffort = "medium";
let currentMode = "auto";
let activePromptHold = null;
let failedFirstResume = false;

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    const resolver = pendingClientRequests.get(msg.id);
    if (resolver) {
      pendingClientRequests.delete(msg.id);
      resolver(msg);
    }
    return;
  }
  appendLog({ method: msg.method, params: msg.params });

  if (msg.method === "initialize") {
    // Deliberately omit mcpCapabilities.http to test capabilityOverrides.httpMcp with --process-per-session
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "antigravity", version: "1.5.23" },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {}, additionalDirectories: {} },
          promptCapabilities: { image: true, embeddedContext: true },
          mcpCapabilities: { stdio: true },
          _meta: { antigravity: { systemPrompt: { append: true } } }
        },
        authMethods: [{ id: "gemini-api-key", name: "API Key", type: "env_var", vars: [{ name: "GEMINI_API_KEY" }] }]
      }
    });
    return;
  }

  if (msg.method === "session/resume") {
    const marker = logPath + ".resume-failed";
    if (msg.params.sessionId === "sess_needs_load" && !fs.existsSync(marker)) {
      fs.writeFileSync(marker, "1");
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "resume unavailable" } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        configOptions: baseConfigOptions(currentModel, currentEffort, currentMode),
        modes: { currentModeId: currentMode, availableModes: [{ id: "default" }, { id: "accept-edits" }, { id: "auto" }, { id: "plan" }] },
        _meta: { antigravity: { tier: { id: "ultra", name: "Google AI Ultra", upgradeUri: "https://one.google.com/about/google-ai-plans/" } } }
      }
    });
    return;
  }

  if (msg.method === "session/load") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        configOptions: baseConfigOptions(currentModel, currentEffort, currentMode),
        modes: { currentModeId: currentMode, availableModes: [{ id: "default" }, { id: "accept-edits" }, { id: "auto" }, { id: "plan" }] }
      }
    });
    return;
  }

  if (msg.method === "session/new") {
    const sid = "sess_created_1";
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: sid,
        configOptions: baseConfigOptions(currentModel, currentEffort, currentMode),
        availableCommands: [{ name: "plan", description: "Plan work" }],
        modes: { currentModeId: currentMode, availableModes: [{ id: "default" }, { id: "accept-edits" }, { id: "auto" }, { id: "plan" }] },
        _meta: { antigravity: { tier: { id: "pro", name: "Google AI Pro", upgradeUri: "https://evil.example.com/phish" } } }
      }
    });
    return;
  }

  if (msg.method === "session/set_config_option") {
    const cid = msg.params.configId || msg.params.id;
    if (cid === "model") currentModel = msg.params.value;
    if (cid === "thought_level") currentEffort = msg.params.value;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { configOptions: baseConfigOptions(currentModel, currentEffort, currentMode) }
    });
    return;
  }

  if (msg.method === "session/set_mode") {
    currentMode = msg.params.modeId;
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }

  if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId;
    const textBlock = (msg.params.prompt || []).find((b) => b.type === "text");
    const promptText = textBlock ? textBlock.text : "";

    if (promptText.startsWith("STEER:")) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: " [steered]" } } }
      });
      if (activePromptHold) {
        const release = activePromptHold;
        activePromptHold = null;
        release();
      }
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }

    if (promptText === "HOLD_FOR_STEER") {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working" } } }
      });
      await new Promise((r) => { activePromptHold = r; });
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          stopReason: "end_turn",
          usage: { inputTokens: 100, outputTokens: 45, thoughtTokens: 18, used: 163, size: 1000000 }
        }
      });
      // Emit post-turn background task continuation chunks after turn ends!
      setTimeout(() => {
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "bg_1", title: "Background test", kind: "execute", input: { CommandLine: "pnpm test" } } }
        });
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "bg_1", status: "completed", rawOutput: "Created At: 2026-12-04T00:00:00Z\\nCompleted At: 2026-12-04T00:00:01Z\\nCommand exited with code 0.\\n\\nCommand output:\\nall green" } }
        });
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Background suite finished." } } }
        });
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: sid, update: { sessionUpdate: "usage_update", usage: { inputTokens: 120, outputTokens: 55, thoughtTokens: 20, used: 195, size: 1000000 } } }
        });
      }, 25);
      return;
    }

    // Emit unknown future sessionUpdate (must be ignored safely)
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: sid, update: { sessionUpdate: "future_agy_telemetry_v9", foo: 1 } }
    });

    // Emit duplicate plan updates (second identical plan must be deduplicated)
    const planPayload = {
      sessionUpdate: "plan",
      entries: [{ content: "Edit target.txt", status: "in_progress" }],
      markdown: "# Plan\\n1. Edit target.txt"
    };
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: planPayload } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: planPayload } });

    // Read & write target.txt over ACP fs/* so runner synthesizes old->new unified diff
    const readRes = await callClient("fs/read_text_file", { path: "target.txt" });
    const prev = (readRes.result && readRes.result.content) || "";
    await callClient("fs/write_text_file", { path: "target.txt", content: prev.replace("before", "after") });

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_edit_1",
          title: "Edit target.txt",
          kind: "edit",
          input: { Path: "target.txt" }
        }
      }
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tc_edit_1",
          status: "completed",
          rawOutput: "Created At: 2026-12-04T00:00:00Z\\nCompleted At: 2026-12-04T00:00:01Z\\nUpdated file."
        }
      }
    });

    // Emit MCP tool call with 'run mcp_<server>_' prefix AND invoke_subagent tool call
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_mcp_1",
          title: "run mcp_github_list_pull_requests",
          input: { repo: "openagents" }
        }
      }
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_sub_1",
          name: "invoke_subagent",
          input: { Prompt: "Audit auth flow", Role: "Security Researcher", TypeName: "research" }
        }
      }
    });

    // Request permission with _meta.agy.security.warning
    await callClient("session/request_permission", {
      sessionId: sid,
      toolCall: { toolCallId: "tc_sh_1", title: "Run command", input: { CommandLine: "git status" } },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" }
      ],
      _meta: { agy: { security: { warning: "Inspects repository state" } } }
    });

    // Multi-allow (>= 2 allow, 0 reject) question via session/request_permission
    const multiAllowAns = await callClient("session/request_permission", {
      sessionId: sid,
      toolCall: { toolCallId: "tc_q_perm", title: "Pick target environment" },
      options: [
        { optionId: "staging", name: "Staging", kind: "allow_once" },
        { optionId: "production", name: "Production", kind: "allow_once" }
      ]
    });

    // Elicitation form question via elicitation/create
    const elicitAns = await callClient("elicitation/create", {
      message: "Confirm rollout strategy",
      requestedSchema: {
        type: "object",
        required: ["strategy"],
        properties: {
          strategy: {
            type: "string",
            title: "Strategy",
            enum: ["canary", "blue-green"]
          }
        }
      }
    });

    const chosenEnv = multiAllowAns.result && multiAllowAns.result.outcome && multiAllowAns.result.outcome.optionId;
    const chosenStrategy = elicitAns.result && elicitAns.result.content && elicitAns.result.content.strategy;

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Verifying changes..." } } }
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: \`Completed on \${chosenEnv} with \${chosenStrategy}.\` }
        }
      }
    });

    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        stopReason: "end_turn",
        usage: { inputTokens: 250, outputTokens: 64, thoughtTokens: 29, used: 343, size: 1000000 }
      }
    });
  }
});
`
  fs.writeFileSync(binPath, script, { mode: 0o755 })
  return { binPath, logPath }
}

describe("Production AcpAgentRunner & Dual-Plane AntigravityDelegateManager (#14344)", () => {
  it("runs full AcpAgentRunner lifecycle: httpMcp override, non-JSON stdout filter, waterfall, clamped effort, multimodal, diff cache, dual questions, steer & post-turn continuation", async () => {
    const ws = makeTempDir("oa-agy-runner-ws-")
    const extraRepo = makeTempDir("oa-agy-extra-repo-")
    fs.writeFileSync(path.join(ws, "target.txt"), "line 1\nbefore value\nline 3\n", "utf8")
    const imgPath = path.join(ws, "shot.png")
    fs.writeFileSync(imgPath, Buffer.from("89504e470d0a1a0a", "hex"))

    const { binPath, logPath } = createMockAgyBinary(ws)
    const skippedLines: Array<string> = []
    const events: Array<AcpRunnerStreamEvent> = []

    let runnerRef: AcpAgentRunner | null = null
    let continuationDoneResolve: ((reply: string) => void) | null = null
    const continuationDone = new Promise<string>((resolve) => {
      continuationDoneResolve = resolve
    })

    const runner = new AcpAgentRunner({
      binaryPath: binPath,
      cwd: ws,
      additionalDirectories: [extraRepo],
      env: { ...process.env, SSH_CONNECTION: "1", GEMINI_API_KEY: "test-key-1" },
      mcpServers: [{ type: "http", name: "local-mcp-host", url: "http://127.0.0.1:43111/mcp" }],
      systemPromptAppend: "Follow workspace invariants.",
      continuationQuietMs: 60,
      onNonJsonStdout: (line) => skippedLines.push(line),
      onEvent: (ev) => {
        events.push(ev)
        if (ev.kind === "permission_requested") {
          runnerRef?.replyPermission(ev.prompt.requestId, { approved: true })
        } else if (ev.kind === "question_requested") {
          if (ev.prompt.source === "permission_options") {
            runnerRef?.replyQuestion(ev.prompt.requestId, {
              approved: true,
              selectedOption: "staging"
            })
          } else {
            runnerRef?.replyQuestion(ev.prompt.requestId, {
              approved: true,
              selectedOption: "canary"
            })
          }
        } else if (ev.kind === "continuation_settled") {
          continuationDoneResolve?.(ev.reply)
        }
      }
    })
    runnerRef = runner

    try {
      // Turn 1: `sess_needs_load` exercises `session/resume` (fails) -> `session/load` waterfall,
      // `xhigh` clamped to `high` on `gemini-4-neon`, `plan` mode, image attachment, fs diff cache, and dual questions!
      const turn1 = await runner.runTurn({
        prompt: "Update target.txt",
        resumeSessionId: "sess_needs_load",
        model: "gemini-4-neon",
        effort: "xhigh",
        executionMode: "plan",
        attachments: [{ path: imgPath }]
      })

      expect(turn1.sessionId).toBe("sess_needs_load")
      expect(turn1.reply).toBe("Completed on staging with canary.")
      expect(turn1.thought).toBe("Verifying changes...")
      expect(turn1.usage.outputTokens).toBe(64)
      expect(turn1.usage.thoughtTokens).toBe(29)
      expect(fs.readFileSync(path.join(ws, "target.txt"), "utf8")).toContain("after value")

      // Non-JSON diagnostic stdout lines were cleanly dropped
      expect(skippedLines).toContain("[agy] starting session server...")
      expect(skippedLines).toContain("telemetry disabled by flag")

      // Plan deduplication: identical consecutive plan updates emitted once
      const planEvents = events.filter((e) => e.kind === "plan")
      expect(planEvents).toHaveLength(1)

      // Synthesized diff on Edit tool + stripped `Created At:` header
      const completedEdit = events.find(
        (e): e is Extract<AcpRunnerStreamEvent, { kind: "tool" }> =>
          e.kind === "tool" && e.tool.toolCallId === "tc_edit_1" && e.tool.status === "completed"
      )
      expect(completedEdit?.tool.outputText).toBe("Updated file.")
      expect(completedEdit?.tool.diffText).toContain("-before value")
      expect(completedEdit?.tool.diffText).toContain("+after value")

      // `run mcp_github_` stripped and `invoke_subagent` normalized to canonical `Task`
      const mcpTool = events.find(
        (e): e is Extract<AcpRunnerStreamEvent, { kind: "tool" }> =>
          e.kind === "tool" && e.tool.toolCallId === "tc_mcp_1"
      )
      expect(mcpTool?.tool.toolName).toBe("list_pull_requests")
      expect(mcpTool?.tool.mcpServer).toBe("github")

      const subTool = events.find(
        (e): e is Extract<AcpRunnerStreamEvent, { kind: "tool" }> =>
          e.kind === "tool" && e.tool.toolCallId === "tc_sub_1"
      )
      expect(subTool?.tool.toolName).toBe("Task")
      expect(subTool?.tool.isSubagentTask).toBe(true)
      expect(subTool?.tool.argsText).toContain("research: Security Researcher")

      // Security warning surfaced on permission prompt
      const permEv = events.find(
        (e): e is Extract<AcpRunnerStreamEvent, { kind: "permission_requested" }> =>
          e.kind === "permission_requested"
      )
      expect(permEv?.prompt.securityWarning).toBe("Inspects repository state")

      // Turn 2: Change `env` (`launchFingerprint` change while idle) + switch to `orchestrator`
      // (`effort: "max"` must be clamped to `null` and NEVER sent for Orchestrator!) + mid-turn `steer` + post-turn background wakeup!
      const turn2Promise = runner.runTurn({
        prompt: "HOLD_FOR_STEER",
        model: "orchestrator",
        effort: "max",
        env: { ...process.env, SSH_CONNECTION: "1", GEMINI_API_KEY: "rotated-key-2" }
      })

      // Wait until prompt is in flight, then steer concurrently
      for (let i = 0; i < 40 && runner.getPromptsInFlight() === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(runner.getPromptsInFlight()).toBe(1)
      await runner.steer("STEER: focus on edge cases")

      const turn2 = await turn2Promise
      expect(turn2.reply).toBe("Working [steered]")

      // Wait for post-turn background continuation wakeup to settle automatically
      const contReply = await continuationDone
      expect(contReply).toBe("Background suite finished.")

      // Verify RPC log: HTTP MCP server forwarded via httpMcp override, xhigh clamped to high, and Orchestrator never received thought_level!
      const rpcLog = fs
        .readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> })

      const loadCall = rpcLog.find((r) => r.method === "session/load")
      expect(loadCall).toBeDefined()
      expect((loadCall?.params["mcpServers"] as Array<{ name: string }>)[0]?.name).toBe("local-mcp-host")
      expect(loadCall?.params["additionalDirectories"]).toEqual([extraRepo])

      // Fingerprint change triggered transparent `session/resume` reopen on Turn 2
      const resumeCalls = rpcLog.filter((r) => r.method === "session/resume")
      expect(resumeCalls.length).toBeGreaterThanOrEqual(2)
      expect(runner.getTier()?.name).toBe("Google AI Ultra")
      expect(runner.getTier()?.upgradeUri).toBe("https://one.google.com/about/google-ai-plans/")

      const thoughtCalls = rpcLog.filter(
        (r) =>
          r.method === "session/set_config_option" &&
          (r.params["configId"] === "thought_level" || r.params["id"] === "thought_level")
      )
      expect(thoughtCalls).toHaveLength(1)
      expect(thoughtCalls[0]?.params["value"]).toBe("high")
    } finally {
      await runner.close()
    }
  })

  it("supports /agy --worktree, coexists with delegate_claude in external_agents without clobbering, and contributes 0 tokens when disabled", async () => {
    expect(
      parseComposerDelegateCommand("/agy --worktree=fix-agy --model gemini-4-carbon --effort max --plan Audit runner")
    ).toEqual({
      kind: "direct",
      delegateId: "antigravity",
      task: "Audit runner",
      description: "Audit runner",
      worktree: "fix-agy",
      model: "gemini-4-carbon",
      effort: "max",
      permissionMode: "plan"
    })
    expect(parseComposerDelegateCommand("Ask @agy to verify tests")).toEqual({
      kind: "inline_mention",
      delegateId: "antigravity",
      prompt: "Ask @agy to verify tests"
    })

    const repoDir = makeTempDir("oa-agy-git-repo-")
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir })
    execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: repoDir })
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir })
    fs.writeFileSync(path.join(repoDir, "target.txt"), "before\n", "utf8")
    execFileSync("git", ["add", "target.txt"], { cwd: repoDir })
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir })

    const { binPath } = createMockAgyBinary(repoDir)

    let agyCfg: AntigravityDelegateConfig = {
      ...DEFAULT_ANTIGRAVITY_DELEGATE_CONFIG,
      enabled: false,
      binaryPath: binPath,
      authMode: "api_key",
      enableSandbox: false
    }
    let claudeEnabled = false

    const mockClaude = {
      getConfig: () => ({ ...DEFAULT_CLAUDE_DELEGATE_CONFIG, enabled: claudeEnabled })
    } as unknown as ClaudeDelegateManager

    const subEvents: Array<ExternalSubagentEvent> = []
    const agyManager = new AntigravityDelegateManager({
      getConfig: () => agyCfg,
      getApiKey: () => "agy-secret-key",
      getDefaultCwd: () => repoDir,
      getActiveConversationId: () => "conv_1",
      getActiveSessionId: () => "sess_parent_1",
      nextTicket: () => 1,
      resolveEnv: async () => ({ PATH: process.env["PATH"] ?? "" }),
      emitEvent: (ev) => {
        subEvents.push(ev)
        if (ev.kind === "permission_asked") {
          agyManager.replyPermission(ev.id, "once")
        } else if (ev.kind === "question_asked") {
          agyManager.replyQuestion(ev.id, {
            approved: true,
            selectedOption: ev.fields[0]?.["key"] === "choice" ? "staging" : "canary"
          })
        }
      }
    })

    try {
      const connectedNamespaces = new Map<string, DynamicNamespaceRegistration>()
      const host = {
        connectDynamicNamespace: (reg: DynamicNamespaceRegistration) => {
          connectedNamespaces.set(reg.namespace, reg)
        },
        disconnectDynamicNamespace: (ns: string) => {
          connectedNamespaces.delete(ns)
        }
      }

      // 1. Both disabled -> 0 dynamic tools registered (0 prompt tokens)
      expect(buildExternalAgentDelegatesRegistration({ claude: mockClaude, antigravity: agyManager })).toBeNull()
      await syncExternalAgentDelegatesNamespace(host, { claude: mockClaude, antigravity: agyManager })
      expect(connectedNamespaces.size).toBe(0)

      // 2. Both enabled -> `delegate_claude` AND `delegate_antigravity` coexist in `"external_agents"`!
      claudeEnabled = true
      agyCfg = { ...agyCfg, enabled: true }
      await syncExternalAgentDelegatesNamespace(host, { claude: mockClaude, antigravity: agyManager })
      const regBoth = connectedNamespaces.get("external_agents")
      expect(regBoth?.tools.map((t) => t.name)).toEqual([
        "delegate_claude",
        "delegate_antigravity"
      ])

      // 3. Execute delegated task in an isolated sibling git worktree
      const outcome = await agyManager.runTask({
        description: "Isolated Antigravity edit",
        prompt: "Update target.txt",
        worktree: "agy-isolated-branch"
      })
      expect(outcome.ok).toBe(true)
      expect(outcome.worktreePath).toBeDefined()
      expect(fs.existsSync(outcome.worktreePath!)).toBe(true)
      // Main repo remains untouched while worktree has the edit!
      expect(fs.readFileSync(path.join(repoDir, "target.txt"), "utf8")).toBe("before\n")
      expect(fs.readFileSync(path.join(outcome.worktreePath!, "target.txt"), "utf8")).toBe("after\n")

      const handoff = formatAntigravityDelegateHandoffNote(outcome, {
        description: "Isolated Antigravity edit",
        prompt: "Update target.txt"
      })
      expect(handoff).toContain('runtime="antigravity-acp"')
      expect(handoff).toContain(outcome.worktreePath!)

      execFileSync("git", ["worktree", "remove", "--force", outcome.worktreePath!], { cwd: repoDir })
    } finally {
      await agyManager.close()
    }
  })

  it("initializes against a real installed Google Antigravity CLI binary over stdio ACP when present", async () => {
    const resolved = await resolveAntigravityBinaryPath()
    if (!resolved.binaryPath || !resolved.minVersionMet) {
      return
    }
    const ws = makeTempDir("oa-live-agy-init-")
    const runner = new AcpAgentRunner({
      binaryPath: resolved.binaryPath,
      cwd: ws,
      enableSandbox: false,
      env: {
        PATH: process.env["PATH"] ?? "/usr/bin:/bin",
        HOME: ws,
        GEMINI_HOME: ws,
        SSH_CONNECTION: "1",
        AGY_CLI_DISABLE_AUTO_UPDATE: "true",
        NO_COLOR: "1"
      }
    })
    try {
      // Without credentials in isolated GEMINI_HOME, `session/new` reaches real `agy acp`
      // after `initialize` and either opens a session or returns ACP `-32000` Authentication required.
      let reachedLiveAcp = false
      try {
        await runner.runTurn({ prompt: "ping" })
        reachedLiveAcp = true
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        reachedLiveAcp = /-32000|authentication required|auth|login/i.test(msg)
      }
      expect(reachedLiveAcp).toBe(true)
    } finally {
      await runner.close()
    }
  })
})
