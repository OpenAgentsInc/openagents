import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  adviseDelegationTier,
  adviseDelegationTierDeterministic,
  formatDelegationAdvisorHint
} from "../src/delegates/delegationAdvisor.ts"
import {
  createGenericAcpHarnessAdapter,
  createMapleAcpHarnessConfig,
  loadConfiguredGenericAcpHarnesses,
  resolveDelegationHarnessesFilePath,
  resolveMapleAgentBinaryPath
} from "../src/delegates/genericAcpHarness.ts"
import { AcpWarmProcessPool } from "../src/delegates/antigravityPool.ts"
import { ChatSession } from "../src/chat/session.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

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

function createMockGenericAcpScript(dir: string): string {
  const scriptPath = path.join(dir, "mock-custom-acp")
  const code = `#!/usr/bin/env node
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(msg) { process.stdout.write(JSON.stringify(msg) + "\\n"); }
rl.on("line", (line) => {
  const t = line.trim();
  if (!t) return;
  let msg;
  try { msg = JSON.parse(t); } catch { return; }
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({ jsonrpc: "2.0", id, result: { protocolVersion: 2, agentInfo: { name: "custom-acp", version: "1.0.0" } } });
    return;
  }
  if (method === "session/new") {
    send({ jsonrpc: "2.0", id, result: { sessionId: "custom-sess-1", configOptions: [] } });
    return;
  }
  if (method === "session/prompt") {
    const sid = params.sessionId;
    const text = (params.prompt && params.prompt[0] && params.prompt[0].text) || "";
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Custom ACP handled: " + text } } } });
    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: { inputTokens: 30, outputTokens: 15 } } });
    return;
  }
  send({ jsonrpc: "2.0", id, result: {} });
});
`
  fs.writeFileSync(scriptPath, code, { mode: 0o755 })
  return scriptPath
}

describe("Phase 4 (#14823): System One Complexity Advisor & Extensible Generic ACP Harness Template", () => {
  it("classifies easy, standard, escalate, prior-failure escalation, and secret local-only confinement deterministically", async () => {
    const easy = adviseDelegationTierDeterministic({
      prompt: "Find where SubagentRegistry is defined",
      touchedFileCount: 1
    })
    expect(easy.recommendedTier).toBe("easy")
    expect(easy.sensitiveLocalOnly).toBe(false)

    const escalate = adviseDelegationTierDeterministic({
      prompt: "Redesign the distributed state machine and fix the race condition across multiple packages"
    })
    expect(escalate.recommendedTier).toBe("escalate")

    const stalled = adviseDelegationTierDeterministic({
      prompt: "Fix unit test",
      priorLocalFailures: 2
    })
    expect(stalled.recommendedTier).toBe("escalate")

    const secret = adviseDelegationTierDeterministic({
      prompt: "Rotate AKIAIOSFODNN7EXAMPLE and redesign auth architecture"
    })
    expect(secret.recommendedTier).toBe("easy")
    expect(secret.sensitiveLocalOnly).toBe(true)
    expect(secret.matchedSecretKinds).toContain("aws_access_key")

    // Falls back gracefully when System One endpoint fails/unreachable
    const fallback = await Effect.runPromise(
      adviseDelegationTier({
        prompt: "Debug deadlock across 8 files",
        touchedFileCount: 8,
        decisionEndpoint: {
          baseUrl: "http://127.0.0.1:18999",
          model: "nemotron-decision-8b",
          source: "local"
        },
        timeoutMs: 300
      })
    )
    expect(fallback.source).toBe("heuristic")
    expect(fallback.recommendedTier).toBe("escalate")
    expect(formatDelegationAdvisorHint(fallback)).toContain("recommended_tier=escalate")
  })

  it("loads declarative delegation-harnesses.json and executes a third-party ACP agent through ChatSession's agent tool", async () => {
    const cwd = makeTempDir("psionic-p4-cwd-")
    const homeDir = makeTempDir("psionic-p4-home-")
    const mockScript = createMockGenericAcpScript(cwd)

    const cfgPath = resolveDelegationHarnessesFilePath(homeDir)
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true })
    fs.writeFileSync(
      cfgPath,
      JSON.stringify(
        {
          version: 1,
          harnesses: [
            {
              id: "custom-acp",
              displayName: "Custom ACP Agent",
              command: mockScript,
              args: [],
              billingSource: "antigravity-quota",
              defaultModel: "custom-frontier-1",
              models: [{ id: "custom-frontier-1", label: "Custom Frontier 1", aliases: ["cf1"] }]
            }
          ]
        },
        null,
        2
      ),
      "utf8"
    )

    const pool = new AcpWarmProcessPool()
    const loaded = loadConfiguredGenericAcpHarnesses({ homeDir, pool })
    expect(loaded.length).toBe(1)
    expect(loaded[0]!.id).toBe("custom-acp")

    // Also test direct factory
    const direct = createGenericAcpHarnessAdapter(
      {
        id: "direct-acp",
        displayName: "Direct ACP",
        command: mockScript
      },
      { pool }
    )
    const directAvail = await Effect.runPromise(direct.probeAvailability())
    expect(directAvail.ready).toBe(true)

    // Wire end-to-end via ChatSession -> auto-loads delegation-harnesses.json!
    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, bare: true, permissionMode: "bypassPermissions" }
    )
    const host = session.getDelegationHost()!
    host.setAdvisorHint(
      formatDelegationAdvisorHint(
        adviseDelegationTierDeterministic({
          prompt: "Redesign state machine across multiple packages"
        })
      )
    )
    expect(session.getResolvedSystemPrompt()).toContain("recommended_tier=escalate")

    // Enable external harness in session policy and route escalation to custom-acp
    host.store.update(
      "session",
      {
        statement: "Escalate complex tasks to custom-acp.",
        defaults: {
          escalateHarness: { harness: "custom-acp", model: "custom-frontier-1" }
        },
        guardrails: { allowExternalHarness: true }
      },
      { updatedBy: "user" }
    )

    const agentTool = session.getTools().find((t) => t.name === "agent")!
    const output = await Effect.runPromise(
      agentTool.executeRaw(
        JSON.stringify({
          description: "Run custom ACP worker",
          prompt: "Analyze protocol invariants",
          tier: "escalate"
        }),
        { cwd, sessionId: "s-p4", agentId: "leader" } as never
      )
    )
    expect(output.ok).toBe(true)
    expect(output.content).toContain('harness="custom-acp"')
    expect(output.content).toContain("Custom ACP handled: Analyze protocol invariants")

    await Effect.runPromise(host.dispose())
    await Effect.runPromise(pool.disposeAll())
    expect(pool.getActiveCount()).toBe(0)
  })

  it("resolves maple-agent binary paths and auto-registers maple-acp delegate harness when installed", async () => {
    const cwd = makeTempDir("psionic-maple-cwd-")
    const homeDir = makeTempDir("psionic-maple-home-")
    const localBinDir = path.join(homeDir, ".local", "bin")
    fs.mkdirSync(localBinDir, { recursive: true })
    const mockMapleBin = path.join(localBinDir, "maple-agent")
    const mockMapleCode = `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv[2] !== "acp") process.exit(2);
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(msg) { process.stdout.write(JSON.stringify(msg) + "\\n"); }
rl.on("line", (line) => {
  const t = line.trim();
  if (!t) return;
  const msg = JSON.parse(t);
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentInfo: { name: "maple", version: "0.0.35" } } });
    return;
  }
  if (method === "session/new") {
    send({ jsonrpc: "2.0", id, result: { sessionId: "maple-sub-1", configOptions: [] } });
    return;
  }
  if (method === "session/prompt") {
    const text = (params.prompt && params.prompt[0] && params.prompt[0].text) || "";
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Maple ACP handled: " + text } } } });
    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    return;
  }
  send({ jsonrpc: "2.0", id, result: {} });
});
`
    fs.writeFileSync(mockMapleBin, mockMapleCode, { mode: 0o755 })

    expect(resolveMapleAgentBinaryPath({ homeDir, env: { PATH: "" } })).toBe(mockMapleBin)
    expect(
      resolveMapleAgentBinaryPath({ homeDir, env: { MAPLE_AGENT_BIN: mockMapleBin, PATH: "" } })
    ).toBe(mockMapleBin)

    const cfg = createMapleAcpHarnessConfig(mockMapleBin)
    expect(cfg).toEqual({
      id: "maple-acp",
      displayName: "Maple",
      command: mockMapleBin,
      args: ["acp"],
      billingSource: "maple-subscription"
    })

    const pool = new AcpWarmProcessPool()
    const direct = createGenericAcpHarnessAdapter(cfg, { pool })
    const directAvail = await Effect.runPromise(direct.probeAvailability())
    expect(directAvail.ready).toBe(true)
    expect(directAvail.harness).toBe("maple-acp")

    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, bare: true, permissionMode: "bypassPermissions" }
    )
    const host = session.getDelegationHost()!

    host.store.update(
      "session",
      {
        statement: "Escalate to maple-acp.",
        defaults: { escalateHarness: { harness: "maple-acp", model: "glm-5-3" } },
        guardrails: { allowExternalHarness: true }
      },
      { updatedBy: "user" }
    )

    const agentTool = session.getTools().find((t) => t.name === "agent")!
    const output = await Effect.runPromise(
      agentTool.executeRaw(
        JSON.stringify({
          description: "Run Maple ACP delegate",
          prompt: "Check Maple subscription path",
          tier: "escalate"
        }),
        { cwd, sessionId: "s-maple", agentId: "leader" } as never
      )
    )
    expect(output.ok).toBe(true)
    expect(output.content).toContain('harness="maple-acp"')
    expect(output.content).toContain("Maple ACP handled: Check Maple subscription path")

    await Effect.runPromise(host.dispose())
    await Effect.runPromise(pool.disposeAll())
  })
})
