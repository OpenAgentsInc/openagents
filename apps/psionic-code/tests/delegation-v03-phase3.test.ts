import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  MIN_ANTIGRAVITY_ACP_VERSION,
  STRIPPED_ANTIGRAVITY_ENV_KEYS,
  buildSanitizedAntigravityEnv,
  compareSemver,
  probeAntigravityRuntime
} from "../src/delegates/antigravityRuntime.ts"
import { AcpWarmProcessPool } from "../src/delegates/antigravityPool.ts"
import {
  createAntigravityHarnessController,
  isWithinAllowedWorkspaceRoots
} from "../src/delegates/antigravityHarnessAdapter.ts"
import { makeAgentId } from "../src/contracts/ids.ts"
import type { ChatTurnEvent } from "../src/chat/provider.ts"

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

/**
 * Create an executable mock `agy` Node script implementing ACP stdio JSON-RPC 2.0
 * (`--version`, `initialize`, `session/new`, `session/load`, `session/set_mode`,
 * `session/set_config_option`, `session/prompt`, `fs/read_text_file`,
 * `session/request_permission`, streaming `session/update`, and quota errors).
 */
function createMockAgyBinary(dir: string, version = "1.5.23"): string {
  const scriptPath = path.join(dir, "mock-agy")
  const code = `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv.includes("--version")) {
  console.log("antigravity ${version}");
  process.exit(0);
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let nextReqId = 100;
const pending = new Map();
let sessionSeq = 0;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}
function callClient(method, params) {
  const id = nextReqId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
}

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }

  if (msg.id !== undefined && !msg.method) {
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      if (msg.error) p.reject(msg.error);
      else p.resolve(msg.result);
    }
    return;
  }

  const { id, method, params } = msg;
  if (method === "initialize") {
    send({ jsonrpc: "2.0", id, result: { protocolVersion: 2, agentInfo: { name: "mock-agy", version: "${version}" }, agentCapabilities: { loadSession: true } } });
    return;
  }
  if (method === "session/new") {
    sessionSeq += 1;
    send({ jsonrpc: "2.0", id, result: { sessionId: "agy-sess-" + sessionSeq, configOptions: [] } });
    return;
  }
  if (method === "session/load") {
    send({ jsonrpc: "2.0", id, result: { configOptions: [] } });
    return;
  }
  if (method === "session/set_mode" || method === "session/set_config_option") {
    send({ jsonrpc: "2.0", id, result: { configOptions: [] } });
    return;
  }
  if (method === "session/prompt") {
    const sid = params.sessionId;
    const text = (params.prompt && params.prompt[0] && params.prompt[0].text) || "";
    if (text.includes("TRIGGER_QUOTA")) {
      send({ jsonrpc: "2.0", id, error: { code: -32010, message: "Usage limit reached for Gemini 4 Neon. Try again later." } });
      return;
    }

    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Analyzing workspace..." } } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "Read file", kind: "read" } } });

    let confinementResult = "ok";
    if (text.includes("TEST_CONFINEMENT")) {
      try {
        await callClient("fs/read_text_file", { path: "/etc/passwd" });
        confinementResult = "UNEXPECTED_ALLOW";
      } catch (err) {
        confinementResult = "BLOCKED:" + (err.code || "err");
      }
    }

    let permOutcome = "skipped";
    if (text.includes("TEST_PERMISSION")) {
      const permRes = await callClient("session/request_permission", {
        sessionId: sid,
        toolCall: { toolCallId: "tc-perm", title: "Run build command", rawInput: { command: "echo hi" }, locations: [] },
        options: [
          { optionId: "opt-allow", name: "Allow once", kind: "allow_once" },
          { optionId: "opt-reject", name: "Reject", kind: "reject_once" }
        ]
      });
      permOutcome = permRes && permRes.outcome && permRes.outcome.optionId ? permRes.outcome.optionId : "cancelled";
    }

    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", title: "Read file", status: "completed", content: "done" } } });
    const reply = "Mock Antigravity reply [sid=" + sid + "][conf=" + confinementResult + "][perm=" + permOutcome + "]";
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } } });
    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: { inputTokens: 120, outputTokens: 45 } } });
    return;
  }
  send({ jsonrpc: "2.0", id, result: {} });
});
`
  fs.writeFileSync(scriptPath, code, { mode: 0o755 })
  return scriptPath
}

describe("Phase 3 (#14822): Official Google Antigravity Harness (antigravity-acp)", () => {
  it("sanitizes all 19 ambient env vars, injects SSH_CONNECTION=1 & AGY_CLI_DISABLE_AUTO_UPDATE=true, and enforces semver >= 1.5.1", async () => {
    const dirtyEnv: Record<string, string> = { PATH: process.env["PATH"] ?? "" }
    for (const key of STRIPPED_ANTIGRAVITY_ENV_KEYS) {
      dirtyEnv[key] = "leaked-value"
    }

    const sanitized = buildSanitizedAntigravityEnv({ env: dirtyEnv, authMode: "oauth_personal" })
    for (const key of STRIPPED_ANTIGRAVITY_ENV_KEYS) {
      expect(sanitized[key]).toBeUndefined()
    }
    expect(sanitized["SSH_CONNECTION"]).toBe("1")
    expect(sanitized["AGY_CLI_DISABLE_AUTO_UPDATE"]).toBe("true")
    expect(sanitized["GIT_TERMINAL_PROMPT"]).toBe("0")

    expect(compareSemver("1.5.1", MIN_ANTIGRAVITY_ACP_VERSION)).toBe(0)
    expect(compareSemver("1.5.0", MIN_ANTIGRAVITY_ACP_VERSION)).toBeLessThan(0)
    expect(compareSemver("1.5.23", MIN_ANTIGRAVITY_ACP_VERSION)).toBeGreaterThan(0)

    // Old binary (< 1.5.1) -> rejected cleanly
    const oldDir = makeTempDir("psionic-agy-old-")
    const oldBin = createMockAgyBinary(oldDir, "1.4.9")
    const oldProbe = await Effect.runPromise(
      probeAntigravityRuntime({ binaryPath: oldBin, homeDir: oldDir })
    )
    expect(oldProbe.ready).toBe(false)
    expect(oldProbe.minVersionMet).toBe(false)
  })

  it("streams real ACP JSON-RPC turns, enforces workspace fs/* confinement, bridges permissions, resumes sessions, handles quota limits, and disposes cleanly", async () => {
    const workDir = makeTempDir("psionic-agy-work-")
    const homeDir = makeTempDir("psionic-agy-home-")
    fs.mkdirSync(path.join(homeDir, ".gemini", "antigravity-acp"), { recursive: true })
    fs.writeFileSync(
      path.join(homeDir, ".gemini", "antigravity-acp", "acp_token.json"),
      JSON.stringify({ token: "mock-token" }),
      "utf8"
    )
    const mockBin = createMockAgyBinary(workDir, "1.5.23")

    expect(isWithinAllowedWorkspaceRoots(path.join(workDir, "src/a.ts"), [workDir])).toBe(true)
    expect(isWithinAllowedWorkspaceRoots("/etc/passwd", [workDir])).toBe(false)

    const pool = new AcpWarmProcessPool()
    let clock = 10_000
    const controller = createAntigravityHarnessController({
      runtime: { binaryPath: mockBin, homeDir, authMode: "oauth_personal" },
      pool,
      acpArgs: ["acp"],
      nowMs: () => clock
    })

    // 1. Availability probe -> READY
    const avail = await Effect.runPromise(controller.adapter.probeAvailability())
    expect(avail.ready).toBe(true)
    expect(avail.statusSummary).toContain("1.5.23")

    // 2. Live ACP turn with confinement check + permission bubbling
    const handle = await Effect.runPromise(
      controller.adapter.createSession({
        subagentId: makeAgentId("subagent-agy-1"),
        subagentType: "general",
        description: "Test ACP stream",
        prompt: "TEST_CONFINEMENT TEST_PERMISSION",
        target: { harness: "antigravity-acp", model: "neon", effort: "high" },
        cwd: workDir,
        permissionMode: "ask",
        maxTurns: 10
      })
    )
    expect(handle.resolvedHarness).toBe("antigravity-acp")
    expect(handle.resolvedModel).toBe("gemini-4-neon")
    expect(handle.billingSource).toBe("antigravity-quota")

    let permissionBubbled = false
    const events: Array<ChatTurnEvent> = []
    await Effect.runPromise(
      handle.session
        .streamTurn("TEST_CONFINEMENT TEST_PERMISSION", {
          onApprovalRequest: async () => {
            permissionBubbled = true
            return "allow"
          }
        })
        .pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              events.push(ev)
            })
          )
        )
    )

    expect(permissionBubbled).toBe(true)
    expect(events.some((e) => e._tag === "ReasoningDelta")).toBe(true)
    expect(events.some((e) => e._tag === "ToolCallStart")).toBe(true)
    expect(events.some((e) => e._tag === "ToolCallResult")).toBe(true)
    const doneEvent = events.find((e) => e._tag === "Done")
    expect(doneEvent && doneEvent._tag === "Done" ? doneEvent.text : "").toContain("[conf=BLOCKED:-32001]")
    expect(doneEvent && doneEvent._tag === "Done" ? doneEvent.text : "").toContain("[perm=opt-allow]")
    expect(handle.getExternalSessionId?.()).toBe("agy-sess-1")

    // 3. Resume existing ACP session via resumeExternalSessionId
    const resumeHandle = await Effect.runPromise(
      controller.adapter.createSession({
        subagentId: makeAgentId("subagent-agy-2"),
        subagentType: "general",
        description: "Resume ACP session",
        prompt: "Continue",
        target: { harness: "antigravity-acp", model: "neon" },
        cwd: workDir,
        permissionMode: "ask",
        maxTurns: 10,
        resumeExternalSessionId: "agy-sess-1"
      })
    )
    const resumeEvents: Array<ChatTurnEvent> = []
    await Effect.runPromise(
      resumeHandle.session.streamTurn("Continue").pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            resumeEvents.push(ev)
          })
        )
      )
    )
    const resumeDone = resumeEvents.find((e) => e._tag === "Done")
    expect(resumeDone && resumeDone._tag === "Done" ? resumeDone.text : "").toContain("[sid=agy-sess-1]")

    // 4. Quota exhaustion marks harness on cooldown so DelegationRouter falls back to psionic-cloud
    const quotaHandle = await Effect.runPromise(
      controller.adapter.createSession({
        subagentId: makeAgentId("subagent-agy-3"),
        subagentType: "general",
        description: "Trigger quota",
        prompt: "TRIGGER_QUOTA",
        target: { harness: "antigravity-acp", model: "neon" },
        cwd: workDir,
        permissionMode: "ask",
        maxTurns: 10
      })
    )
    const quotaExit = await Effect.runPromise(
      Effect.result(Stream.runDrain(quotaHandle.session.streamTurn("TRIGGER_QUOTA")))
    )
    expect(quotaExit._tag).toBe("Failure")
    const afterQuotaAvail = await Effect.runPromise(controller.adapter.probeAvailability())
    expect(afterQuotaAvail.ready).toBe(false)
    expect(afterQuotaAvail.statusSummary).toContain("Quota exhausted")

    // 5. Pool disposal reaps 100% of subprocesses
    await Effect.runPromise(controller.dispose())
    expect(pool.getActiveCount()).toBe(0)
  })
})
