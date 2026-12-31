import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgyStreamEvent } from "@openagentsinc/app-contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  type AcpAgentSpec,
  AcpRpcError,
  AcpStdioConnection,
  buildAcpPromptBlocks,
  DEFAULT_PROMPT_IDLE_TIMEOUT_MS,
  DesktopAcpManager,
  extractAcpModelsFromSessionResult,
  extractAcpPlanSteps,
  extractAcpToolCall,
  extractAntigravityFocus,
  getAcpAgentSpecs,
  isAntigravityChildToolCall,
  parseAcpElicitationRequest,
  resolveRelativeToolTarget,
  selectAllowAllPermissionOption,
} from "./acpBridge.ts";

describe("extractAcpModelsFromSessionResult", () => {
  it("filters Argon, Hydrogen, and <4 models and defaults Antigravity to Neon Medium", () => {
    const res = extractAcpModelsFromSessionResult(
      {
        models: {
          currentModelId: "gemini-4-carbon-medium",
          availableModels: [
            { modelId: "gemini-4-carbon-medium", name: "Gemini Carbon (Medium)" },
            { modelId: "gemini-4-argon-high", name: "Gemini Argon (High)" },
            { modelId: "gemini-4-hydrogen-medium", name: "Gemini Hydrogen (Medium)" },
            { modelId: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" },
            { modelId: "gemini-4-neon-medium", name: "Gemini Neon (Medium)" },
            { modelId: "gemini-4-neon-high", name: "Gemini Neon (High)" },
          ],
        },
        configOptions: [
          { id: "model", currentValue: "gemini-4-carbon-medium", options: [] },
          { id: "thought_level", currentValue: "medium", options: [] },
          { id: "mode", currentValue: "default", options: [] },
        ],
      },
      "antigravity",
    );

    expect(res.defaultModel).toBe("gemini-4-neon-medium");
    expect(res.supportsEffort).toBe(true);
    expect(res.models.map((m) => m.id)).toEqual([
      "gemini-4-carbon-medium",
      "gemini-4-neon-medium",
      "gemini-4-neon-high",
    ]);
  });

  it("extracts structured tool calls with relative targets and command previews", () => {
    const tool = extractAcpToolCall(
      {
        toolCallId: "call_1",
        name: "read_file",
        kind: "read",
        status: "completed",
        title: "File package.json",
        locations: [{ path: "/Users/test/work/app/package.json" }],
        rawInput: { Path: "/Users/test/work/app/package.json", StartLine: 1 },
        rawOutput: "{\"name\":\"@openagentsinc/app\"}",
      },
      "/Users/test/work/app",
    );
    expect(tool).toMatchObject({
      id: "call_1",
      kind: "read",
      status: "completed",
      target: "package.json",
      outputPreview: "{\"name\":\"@openagentsinc/app\"}",
    });
  });

  it("strips sibling git worktree and branch roots from tool targets", () => {
    const siblingTool = extractAcpToolCall(
      {
        toolCallId: "call_wt_1",
        name: "read_file",
        kind: "read",
        status: "completed",
        rawInput: {
          Path: "/Users/christopherdavid/work/oa-create-branch/packages/ui-kit/src/dom/ComposerContextStrip.tsx",
        },
      },
      "/Users/christopherdavid/work/openagents",
    );
    expect(siblingTool?.target).toBe("packages/ui-kit/src/dom/ComposerContextStrip.tsx");

    expect(
      resolveRelativeToolTarget(
        "/Users/alice/.openagents/worktrees/openagents/20261231-ab12/apps/desktop/src/renderer/App.tsx",
        "/Users/alice/work/openagents",
      ),
    ).toBe("apps/desktop/src/renderer/App.tsx");

    expect(
      resolveRelativeToolTarget(
        "/Users/alice/work/openagents/.worktrees/fix-paths/packages/ui-kit/src/models/timelineLogic.ts",
        "/Users/alice/work/openagents",
      ),
    ).toBe("packages/ui-kit/src/models/timelineLogic.ts");

    // Real git worktree on disk (outside cwd parent)
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wt-rel-"));
    try {
      const wtDir = path.join(tmpRoot, "custom-branch-wt");
      const filePath = path.join(wtDir, "apps", "desktop", "src", "index.ts");
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(path.join(wtDir, ".git"), "gitdir: /tmp/main/.git/worktrees/custom\n");
      fs.writeFileSync(filePath, "export {};\n");
      expect(resolveRelativeToolTarget(filePath, "/Users/other/repo")).toBe(
        "apps/desktop/src/index.ts",
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("filters stale cursor/* proxy entries on OpenCode and picks a healthy default", () => {
    const res = extractAcpModelsFromSessionResult(
      {
        configOptions: [
          {
            id: "model",
            currentValue: "cursor/composer-2.5",
            options: [
              { value: "cursor/composer-2.5", name: "Cursor Composer" },
              { value: "opencode/big-pickle", name: "Big Pickle" },
              { value: "opencode/claude-sonnet-5-6", name: "Claude Sonnet 5.6" },
            ],
          },
        ],
      },
      "opencode",
    );

    expect(res.models.map((m) => m.id)).toEqual([
      "opencode/big-pickle",
      "opencode/claude-sonnet-5-6",
    ]);
    expect(res.defaultModel).toBe("opencode/claude-sonnet-5-6");
  });

  it("extracts Antigravity update_steps and standard ACP plan entries cleanly", () => {
    const agySteps = extractAcpPlanSteps([
      { title: "Audit docs", status: "done" },
      { title: "Write report", status: "in_progress" },
      { title: "Push branch", status: "pending" },
      { title: "Optional cleanup", status: "skipped" },
    ]);
    expect(agySteps).toEqual([
      { title: "Audit docs", status: "completed" },
      { title: "Write report", status: "in_progress" },
      { title: "Push branch", status: "pending" },
      { title: "Optional cleanup", status: "skipped" },
    ]);

    const acpPlan = extractAcpPlanSteps([
      { content: "Run tests", status: "completed", priority: "high" },
    ]);
    expect(acpPlan).toEqual([
      { title: "Run tests", status: "completed", priority: "high" },
    ]);

    expect(extractAntigravityFocus({ focus: "Reviewing OpenAgents ACP docs" })).toBe(
      "Reviewing OpenAgents ACP docs",
    );
    expect(
      isAntigravityChildToolCall(
        "11111111-2222-3333-4444-555555555555:call_9",
        "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      ),
    ).toBe(true);
    expect(
      isAntigravityChildToolCall("call_9", "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"),
    ).toBe(false);
  });
});

describe("selectAllowAllPermissionOption", () => {
  it("prefers allow_always, then allow_once", () => {
    expect(
      selectAllowAllPermissionOption([
        { optionId: "deny", kind: "reject_once" },
        { optionId: "once", kind: "allow_once" },
        { optionId: "always", kind: "allow_always" },
      ]),
    ).toBe("always");

    expect(
      selectAllowAllPermissionOption([
        { optionId: "deny", kind: "reject_once" },
        { optionId: "once", kind: "allow_once" },
      ]),
    ).toBe("once");
  });
});

describe("parseAcpElicitationRequest & buildAcpPromptBlocks", () => {
  it("maps elicitation schema options and _other fields into AgyQuestionRequest", () => {
    const q = parseAcpElicitationRequest(
      {
        message: "Choose target",
        requestedSchema: {
          type: "object",
          properties: {
            q0: {
              title: "Which package?",
              type: "string",
              oneOf: [
                { const: "0", title: "Desktop" },
                { const: "1", title: "Mobile" },
              ],
            },
            q0_other: { type: "string" },
          },
        },
      },
      { requestId: "req-1", runId: "run-1", threadId: "t-1" },
    );
    expect(q?.questions).toHaveLength(1);
    expect(q?.questions[0]).toMatchObject({
      id: "q0",
      prompt: "Which package?",
      allowOther: true,
      options: [
        { id: "0", label: "Desktop" },
        { id: "1", label: "Mobile" },
      ],
    });
  });

  it("encodes image data URLs and file paths into ACP prompt blocks", () => {
    const blocks = buildAcpPromptBlocks("Inspect these", [
      {
        id: "img-1",
        kind: "image",
        name: "shot.png",
        mimeType: "image/png",
        dataUrl: "data:image/png;base64,AAAA",
      },
      {
        id: "f-1",
        kind: "file",
        name: "App.tsx",
        path: "/Users/dev/app/App.tsx",
      },
    ]);
    expect(blocks[0]).toMatchObject({ type: "text" });
    expect(blocks[1]).toEqual({ type: "image", mimeType: "image/png", data: "AAAA" });
    expect(blocks[2]).toEqual({
      type: "resource_link",
      uri: "file:///Users/dev/app/App.tsx",
      name: "App.tsx",
    });
  });
});

/**
 * Tiny fake ACP JSON-RPC stdio agent script used to test real subprocess
 * lifecycle, crash cleanup, streaming keepalive, silent timeouts, and
 * bounded crash-loop recovery without external binaries.
 */
const FAKE_ACP_AGENT_SCRIPT = `
const readline = require("node:readline");
const fs = require("node:fs");

const counterFile = process.env.FAKE_ACP_COUNTER_FILE || "";
const modeFile = process.env.FAKE_ACP_MODE_FILE || "";
let mode = process.env.FAKE_ACP_MODE || "ok";
if (modeFile) {
  try {
    mode = fs.readFileSync(modeFile, "utf8").trim() || mode;
  } catch {}
}

if (counterFile) {
  let count = 0;
  try {
    count = Number(fs.readFileSync(counterFile, "utf8")) || 0;
  } catch {}
  fs.writeFileSync(counterFile, String(count + 1));
}

let sessionSeq = 0;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  // Handle responses to server-initiated requests (e.g. elicitation/create).
  if (msg.id && !msg.method) {
    if (pendingPromptId !== null) {
      const id = pendingPromptId;
      pendingPromptId = null;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Answered: " + JSON.stringify(msg.result && msg.result.content) },
          },
        },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    }
    return;
  }

  if (msg.method === "initialize") {
    if (mode === "crash-on-init") {
      process.stderr.write("fatal: broken binary on init\\n");
      process.exit(7);
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { agentInfo: { name: "fake-acp", version: "1.0.0" } } });
    return;
  }

  if (msg.method === "session/resume" || msg.method === "session/load") {
    if (mode === "hang-on-resume") {
      // Intentionally never respond to session/resume.
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: (msg.params && msg.params.sessionId) || "resumed-" + process.pid,
        configOptions: [],
      },
    });
    return;
  }

  if (msg.method === "session/new") {
    sessionSeq += 1;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "sess-" + process.pid + "-" + sessionSeq,
        configOptions: [],
      },
    });
    return;
  }

  if (msg.method === "session/prompt") {
    const text = (msg.params && msg.params.prompt && msg.params.prompt[0] && msg.params.prompt[0].text) || "";

    if (text === "crash") {
      process.stderr.write("boom: simulated crash\\n");
      setTimeout(() => process.exit(42), 20);
      return;
    }

    if (text === "stderr-flood") {
      process.stderr.write("x".repeat(140_000) + "\\nFINAL_STDERR_LINE\\n", () => {
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "survived-stderr-flood" },
            },
          },
        });
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      });
      return;
    }

    if (text === "stream-keepalive") {
      let step = 0;
      const timer = setInterval(() => {
        step += 1;
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "chunk-" + step + " " },
            },
          },
        });
        if (step >= 5) {
          clearInterval(timer);
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        }
      }, 90);
      return;
    }

    if (text === "hang") {
      // Intentionally never respond or emit notifications.
      return;
    }

    if (text === "ask-then-answer") {
      pendingPromptId = msg.id;
      send({
        jsonrpc: "2.0",
        id: "srv-q-1",
        method: "elicitation/create",
        params: {
          message: "Need approval",
          requestedSchema: {
            type: "object",
            properties: {
              choice: {
                title: "Proceed?",
                type: "string",
                enum: ["yes", "no"],
              },
            },
          },
        },
      });
      return;
    }

    if (text === "ask-then-crash") {
      send({
        jsonrpc: "2.0",
        id: "srv-q-2",
        method: "elicitation/create",
        params: {
          message: "Will crash",
          requestedSchema: {
            type: "object",
            properties: {
              choice: { title: "Pick", type: "string", enum: ["a"] },
            },
          },
        },
      });
      setTimeout(() => {
        process.stderr.write("crashed while awaiting answer\\n");
        process.exit(9);
      }, 40);
      return;
    }

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "ok:" + process.pid + ":" + text },
        },
      },
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});

let pendingPromptId = null;
`;

function runTurnAndWait(
  manager: DesktopAcpManager,
  req: {
    readonly runId: string;
    readonly threadId: string;
    readonly prompt: string;
    readonly agentId?: string;
    readonly model?: string;
    readonly effort?: "none" | "low" | "medium" | "high" | "xhigh";
    readonly conversationId?: string;
    readonly cwd?: string;
  },
  onEachEvent?: (event: AgyStreamEvent) => void,
): Promise<AgyStreamEvent[]> {
  return new Promise((resolve, reject) => {
    const events: AgyStreamEvent[] = [];
    const res = manager.startTurn(
      {
        runId: req.runId,
        threadId: req.threadId,
        prompt: req.prompt,
        agentId: req.agentId ?? "fake",
        model: req.model,
        effort: req.effort,
        conversationId: req.conversationId,
        cwd: req.cwd,
      },
      (event) => {
        events.push(event);
        onEachEvent?.(event);
        if (event.type === "done") {
          resolve(events);
        }
      },
    );
    if (!res.ok) {
      reject(new Error(res.error ?? "startTurn failed"));
    }
  });
}

describe("AcpStdioConnection & DesktopAcpManager lifecycle resilience", () => {
  let tmpDir = "";
  let fakeScriptPath = "";
  const activeManagers: DesktopAcpManager[] = [];
  const activeConnections: AcpStdioConnection[] = [];

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-bridge-test-"));
    fakeScriptPath = path.join(tmpDir, "fake-acp-agent.cjs");
    fs.writeFileSync(fakeScriptPath, FAKE_ACP_AGENT_SCRIPT, "utf8");
  });

  afterEach(() => {
    while (activeManagers.length > 0) {
      activeManagers.pop()?.disposeAll();
    }
    while (activeConnections.length > 0) {
      activeConnections.pop()?.dispose();
    }
    delete process.env.FAKE_ACP_MODE;
    delete process.env.FAKE_ACP_MODE_FILE;
    delete process.env.FAKE_ACP_COUNTER_FILE;
  });

  afterAll(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  function makeFakeSpec(): AcpAgentSpec {
    return {
      id: "fake",
      name: "Fake ACP",
      command: process.execPath,
      args: [fakeScriptPath],
      candidatePaths: [process.execPath],
      supportsEffort: false,
    };
  }

  it("rejects pending RPCs with structured AcpRpcError on unexpected subprocess crash and drains heavy stderr", async () => {
    const conn = new AcpStdioConnection(process.execPath, [fakeScriptPath], tmpDir, process.env, {
      killGraceMs: 200,
    });
    activeConnections.push(conn);

    const closeEvents: Array<{ expected: boolean; exitCode: number | null }> = [];
    conn.setCloseHandler((info) => {
      closeEvents.push({ expected: info.expected, exitCode: info.exitCode });
    });

    await conn.request("initialize", { protocolVersion: 1 }, 3000);
    const session = await conn.request("session/new", { cwd: tmpDir, mcpServers: [] }, 3000);

    // >140KB of stderr must not deadlock the child process.
    const floodRes = await conn.request(
      "session/prompt",
      { sessionId: session.sessionId, prompt: [{ type: "text", text: "stderr-flood" }] },
      3000,
    );
    expect(floodRes.stopReason).toBe("end_turn");
    expect(conn.getStderrTail()).toContain("FINAL_STDERR_LINE");
    expect(conn.getStderrTail().length).toBeLessThanOrEqual(2048);

    // Crash mid-request: pending promise rejects cleanly with structured AcpRpcError.
    let caught: unknown = null;
    try {
      await conn.request(
        "session/prompt",
        { sessionId: session.sessionId, prompt: [{ type: "text", text: "crash" }] },
        3000,
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AcpRpcError);
    const rpcErr = caught as AcpRpcError;
    expect(rpcErr.code).toBe("PROCESS_EXITED");
    expect(rpcErr.method).toBe("session/prompt");
    expect(rpcErr.exitCode).toBe(42);
    expect(rpcErr.stderrTail).toContain("boom: simulated crash");
    expect(conn.getPendingCount()).toBe(0);
    expect(conn.isAlive()).toBe(false);
    expect(closeEvents).toEqual([{ expected: false, exitCode: 42 }]);
  });

  it("keeps active streaming session/prompt alive past idle timeout, while timing out silent hung turns and respawning cleanly", async () => {
    const manager = new DesktopAcpManager({
      specs: [makeFakeSpec()],
      resolveExecutable: () => process.execPath,
      promptIdleTimeoutMs: 220,
      killGraceMs: 200,
    });
    activeManagers.push(manager);

    // 5 chunks * 90ms = 450ms total > 220ms idle timeout, but each chunk resets the timer.
    const streamEvents = await runTurnAndWait(manager, {
      runId: "run-stream",
      threadId: "thread-1",
      prompt: "stream-keepalive",
      cwd: tmpDir,
    });
    const resultEvt = streamEvents.find((e) => e.type === "result");
    const doneEvt = streamEvents.find((e) => e.type === "done");
    expect(resultEvt).toMatchObject({
      type: "result",
      status: "end_turn",
      response: "chunk-1 chunk-2 chunk-3 chunk-4 chunk-5 ",
    });
    expect(doneEvt).toMatchObject({ type: "done", exitCode: 0, cancelled: false });

    // Silent wedged turn MUST time out cleanly and evict the wedged subprocess.
    const hangEvents = await runTurnAndWait(manager, {
      runId: "run-hang",
      threadId: "thread-1",
      prompt: "hang",
      cwd: tmpDir,
    });
    const errEvt = hangEvents.find((e) => e.type === "error");
    const hangDone = hangEvents.find((e) => e.type === "done");
    expect(errEvt).toMatchObject({ type: "error" });
    expect((errEvt as Extract<AgyStreamEvent, { type: "error" }>).message).toContain(
      "ACP inactivity timed out",
    );
    expect(hangDone).toMatchObject({ type: "done", exitCode: 1, cancelled: false });

    // Next turn on the same threadId respawns a fresh healthy subprocess and succeeds.
    const recoveryEvents = await runTurnAndWait(manager, {
      runId: "run-recover",
      threadId: "thread-1",
      prompt: "hello-after-timeout",
      cwd: tmpDir,
    });
    const recoveryResult = recoveryEvents.find((e) => e.type === "result") as
      | Extract<AgyStreamEvent, { type: "result" }>
      | undefined;
    expect(recoveryResult?.response).toContain("hello-after-timeout");
    expect(recoveryEvents.find((e) => e.type === "done")).toMatchObject({
      type: "done",
      exitCode: 0,
    });
  });

  it("pauses idle timeout during pending user elicitation and cleans up pending questions on crash", async () => {
    const manager = new DesktopAcpManager({
      specs: [makeFakeSpec()],
      resolveExecutable: () => process.execPath,
      promptIdleTimeoutMs: 180,
      killGraceMs: 200,
    });
    activeManagers.push(manager);

    // Wait 300ms (> 180ms idle timeout) before answering elicitation: must NOT time out.
    const answeredEvents = await runTurnAndWait(
      manager,
      {
        runId: "run-ask",
        threadId: "thread-ask",
        prompt: "ask-then-answer",
        cwd: tmpDir,
      },
      (event) => {
        if (event.type === "question") {
          setTimeout(() => {
            const res = manager.respondToQuestion({
              requestId: event.question.requestId,
              answers: { choice: ["yes"] },
            });
            expect(res.ok).toBe(true);
          }, 260);
        }
      },
    );
    const askResult = answeredEvents.find((e) => e.type === "result") as
      | Extract<AgyStreamEvent, { type: "result" }>
      | undefined;
    expect(askResult?.response).toContain('"choice":"yes"');

    // If subprocess crashes while awaiting an answer, pendingQuestion is evicted.
    let leakedQuestionId = "";
    const crashEvents = await runTurnAndWait(
      manager,
      {
        runId: "run-ask-crash",
        threadId: "thread-ask",
        prompt: "ask-then-crash",
        cwd: tmpDir,
      },
      (event) => {
        if (event.type === "question") {
          leakedQuestionId = event.question.requestId;
        }
      },
    );
    expect(leakedQuestionId).toBeTruthy();
    expect(crashEvents.find((e) => e.type === "done")).toMatchObject({ exitCode: 1 });
    expect(
      manager.respondToQuestion({
        requestId: leakedQuestionId,
        answers: { choice: ["a"] },
      }),
    ).toMatchObject({ ok: false });
  });

  it("enforces bounded crash-loop guard and allows respawn recovery after cooldown window", async () => {
    const counterFile = path.join(tmpDir, "spawn-count.txt");
    const modeFile = path.join(tmpDir, "agent-mode.txt");
    fs.writeFileSync(counterFile, "0", "utf8");
    fs.writeFileSync(modeFile, "crash-on-init", "utf8");
    process.env.FAKE_ACP_COUNTER_FILE = counterFile;
    process.env.FAKE_ACP_MODE_FILE = modeFile;

    let fakeNow = 1_000_000;
    const manager = new DesktopAcpManager({
      specs: [makeFakeSpec()],
      resolveExecutable: () => process.execPath,
      crashWindowMs: 10_000,
      maxCrashesInWindow: 3,
      killGraceMs: 200,
      now: () => fakeNow,
    });
    activeManagers.push(manager);

    // 3 consecutive crashes trip the crash-loop guard.
    for (let i = 1; i <= 3; i += 1) {
      fakeNow += 100;
      const evts = await runTurnAndWait(manager, {
        runId: `crash-${i}`,
        threadId: "thread-loop",
        prompt: "hi",
        cwd: tmpDir,
      });
      expect(evts.find((e) => e.type === "done")).toMatchObject({ exitCode: 1 });
    }
    expect(Number(fs.readFileSync(counterFile, "utf8"))).toBe(3);
    expect(manager.getCrashLoopRetryAfterMs("fake")).toBeGreaterThan(0);

    // 4th attempt must fail fast WITHOUT spawning a 4th broken subprocess.
    const blockedEvents = await runTurnAndWait(manager, {
      runId: "crash-4-blocked",
      threadId: "thread-loop",
      prompt: "hi",
      cwd: tmpDir,
    });
    const blockedErr = blockedEvents.find((e) => e.type === "error") as
      | Extract<AgyStreamEvent, { type: "error" }>
      | undefined;
    expect(blockedErr?.message).toContain("pausing respawn");
    expect(Number(fs.readFileSync(counterFile, "utf8"))).toBe(3);

    // After the rolling window elapses and the binary recovers, respawn succeeds cleanly.
    fakeNow += 11_000;
    fs.writeFileSync(modeFile, "ok", "utf8");
    expect(manager.getCrashLoopRetryAfterMs("fake")).toBe(0);

    const recoveredEvents = await runTurnAndWait(manager, {
      runId: "recover-after-cooldown",
      threadId: "thread-loop",
      prompt: "back-online",
      cwd: tmpDir,
    });
    expect(recoveredEvents.find((e) => e.type === "done")).toMatchObject({ exitCode: 0 });
    expect(Number(fs.readFileSync(counterFile, "utf8"))).toBe(4);
  });

  it("force-disposes a wedged subprocess when cancelTurn grace period expires", async () => {
    const manager = new DesktopAcpManager({
      specs: [makeFakeSpec()],
      resolveExecutable: () => process.execPath,
      promptIdleTimeoutMs: 10_000,
      cancelGraceMs: 120,
      killGraceMs: 200,
    });
    activeManagers.push(manager);

    const events = await runTurnAndWait(
      manager,
      {
        runId: "run-cancel-wedged",
        threadId: "thread-cancel",
        prompt: "hang",
        cwd: tmpDir,
      },
      (event) => {
        if (event.type === "init") {
          setTimeout(() => {
            expect(manager.cancelTurn("run-cancel-wedged")).toBe(true);
          }, 30);
        }
      },
    );

    expect(events.find((e) => e.type === "error")).toBeUndefined();
    expect(events.find((e) => e.type === "done")).toMatchObject({
      type: "done",
      exitCode: 0,
      cancelled: true,
    });
  });

  it("evicts an already-busy connection when a second startTurn targets the same threadId instead of deadlocking", async () => {
    const manager = new DesktopAcpManager({
      specs: [makeFakeSpec()],
      resolveExecutable: () => process.execPath,
      promptIdleTimeoutMs: null,
      killGraceMs: 200,
    });
    activeManagers.push(manager);

    const firstEvents: AgyStreamEvent[] = [];
    let firstDoneResolve: (() => void) | null = null;
    const firstDone = new Promise<void>((resolve) => {
      firstDoneResolve = resolve;
    });
    let firstInitResolve: (() => void) | null = null;
    const firstInit = new Promise<void>((resolve) => {
      firstInitResolve = resolve;
    });

    const res1 = manager.startTurn(
      {
        runId: "run-busy-1",
        threadId: "thread-busy",
        agentId: "fake",
        prompt: "hang",
        cwd: tmpDir,
      },
      (ev) => {
        firstEvents.push(ev);
        if (ev.type === "init") firstInitResolve?.();
        if (ev.type === "done") firstDoneResolve?.();
      },
    );
    expect(res1.ok).toBe(true);
    await firstInit;
    expect(manager.hasActiveRunForThread("thread-busy")).toBe(true);

    // Starting a second turn on the same threadId must cancel/evict the wedged connection and succeed cleanly.
    const secondEvents = await runTurnAndWait(manager, {
      runId: "run-busy-2",
      threadId: "thread-busy",
      prompt: "fresh-after-evict",
      cwd: tmpDir,
    });
    await firstDone;

    expect(firstEvents.find((e) => e.type === "done")).toMatchObject({
      type: "done",
      cancelled: true,
    });
    const secondResult = secondEvents.find((e) => e.type === "result") as
      | Extract<AgyStreamEvent, { type: "result" }>
      | undefined;
    expect(secondResult?.response).toContain("fresh-after-evict");
    expect(secondEvents.find((e) => e.type === "done")).toMatchObject({
      type: "done",
      exitCode: 0,
      cancelled: false,
    });
  });

  it("getActiveRuns reports in-flight runs with buffered events and clears them on done", async () => {
    const manager = new DesktopAcpManager({
      specs: [makeFakeSpec()],
      resolveExecutable: () => process.execPath,
      promptIdleTimeoutMs: null,
      killGraceMs: 200,
    });
    activeManagers.push(manager);

    let snapshotMidRun: ReturnType<DesktopAcpManager["getActiveRuns"]> = [];
    const events = await runTurnAndWait(
      manager,
      {
        runId: "run-active-snap",
        threadId: "thread-snap",
        prompt: "stream-keepalive",
        cwd: tmpDir,
      },
      (ev) => {
        if (ev.type === "delta" && snapshotMidRun.length === 0) {
          snapshotMidRun = manager.getActiveRuns();
        }
      },
    );

    expect(events.find((e) => e.type === "done")).toMatchObject({ exitCode: 0 });
    expect(snapshotMidRun).toHaveLength(1);
    expect(snapshotMidRun[0]).toMatchObject({
      runId: "run-active-snap",
      threadId: "thread-snap",
      agentId: "fake",
    });
    expect(snapshotMidRun[0]!.conversationId).toBeTruthy();
    expect(snapshotMidRun[0]!.bufferedEvents.some((e) => e.type === "init")).toBe(true);
    expect(snapshotMidRun[0]!.bufferedEvents.some((e) => e.type === "delta")).toBe(true);

    // Cleared immediately once `done` finishes.
    expect(manager.getActiveRuns()).toEqual([]);
    expect(manager.hasActiveRunForThread("thread-snap")).toBe(false);
  });

  it("AcpStdioConnection.request timeout reliably rejects even when the child never responds", async () => {
    process.env.FAKE_ACP_MODE = "hang-on-resume";
    const conn = new AcpStdioConnection(process.execPath, [fakeScriptPath], tmpDir, process.env, {
      killGraceMs: 200,
    });
    activeConnections.push(conn);

    await conn.request("initialize", { protocolVersion: 1 }, 3_000);

    let caught: unknown = null;
    try {
      await conn.request("session/resume", { sessionId: "conv-hung", cwd: tmpDir }, 150);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AcpRpcError);
    expect((caught as AcpRpcError).code).toBe("TIMEOUT");
    expect((caught as AcpRpcError).method).toBe("session/resume");
    expect(conn.getPendingCount()).toBe(0);
  });

  it("defaults session/prompt idle timeout to null so long scheduled Autopilot loops are never killed", () => {
    expect(DEFAULT_PROMPT_IDLE_TIMEOUT_MS).toBeNull();
  });

  it("registers Maple (maple-agent acp) and executes a full probe, config confirmation, streaming turn, and session/load resume E2E", async () => {
    const mapleSpec = getAcpAgentSpecs().find((s) => s.id === "maple");
    expect(mapleSpec).toBeDefined();
    expect(mapleSpec?.name).toBe("Maple");
    expect(mapleSpec?.command).toBe("maple-agent");
    expect(mapleSpec?.args).toEqual(["acp"]);
    expect(mapleSpec?.supportsEffort).toBe(true);
    expect(mapleSpec?.candidatePaths).toContain(
      "/Applications/Maple Work.app/Contents/MacOS/maple-agent",
    );
    expect(mapleSpec?.candidatePaths).toContain(
      path.join(os.homedir(), ".local", "maple-agent.app", "AppRun"),
    );

    const mockMapleBin = path.join(tmpDir, "maple-agent");
    const mockMapleScript = `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv[2] !== "acp") {
  process.stderr.write("expected acp subcommand\\n");
  process.exit(2);
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let currentModel = "deepseek-v4-1-flash-1214";
let currentThought = "medium";
let loadedSessionId = null;
const availableModels = [
  "deepseek-v4-1-flash-1214",
  "glm-5-3",
  "kimi-k3-1-pro",
  "inkling-2-small-uncensored"
];
function configOptions() {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      currentValue: currentModel,
      options: availableModels.map((m) => ({ value: m, name: m }))
    },
    {
      id: "thought_level",
      name: "Thinking",
      category: "thought_level",
      currentValue: currentThought,
      options: ["low", "medium", "high"].map((lvl) => ({ value: lvl, name: lvl }))
    }
  ];
}
function send(msg) { process.stdout.write(JSON.stringify(msg) + "\\n"); }
rl.on("line", (line) => {
  const t = line.trim();
  if (!t) return;
  const msg = JSON.parse(t);
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: 1,
        _meta: { steering: { supported: true } },
        agentInfo: { name: "maple", version: "0.0.35" },
        agentCapabilities: { loadSession: true }
      }
    });
    return;
  }
  if (method === "session/new") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: "maple-sess-1",
        models: {
          currentModelId: currentModel,
          availableModels: availableModels.map((m) => ({ modelId: m, name: m }))
        },
        configOptions: configOptions()
      }
    });
    return;
  }
  if (method === "session/load") {
    loadedSessionId = params.sessionId;
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: params.sessionId,
        models: {
          currentModelId: currentModel,
          availableModels: availableModels.map((m) => ({ modelId: m, name: m }))
        },
        configOptions: configOptions()
      }
    });
    return;
  }
  if (method === "session/set_config_option") {
    if (params.configId === "model" && availableModels.includes(params.value)) {
      currentModel = params.value;
    }
    if (params.configId === "thought_level") {
      currentThought = params.value;
    }
    send({ jsonrpc: "2.0", id, result: { configOptions: configOptions() } });
    return;
  }
  if (method === "session/prompt") {
    const leaked = Boolean(process.env.OA_SESSION_SECRET || process.env.OPENAGENTS_API_KEY);
    const promptText = (params.prompt && params.prompt[0] && params.prompt[0].text) || "";
    const reply = JSON.stringify({
      model: currentModel,
      thought: currentThought,
      loadedSessionId,
      leaked,
      prompt: promptText
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } }
      }
    });
    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    return;
  }
  send({ jsonrpc: "2.0", id, result: {} });
});
`;
    fs.writeFileSync(mockMapleBin, mockMapleScript, { mode: 0o755 });

    const prevSessionSecret = process.env.OA_SESSION_SECRET;
    const prevApiKey = process.env.OPENAGENTS_API_KEY;
    process.env.OA_SESSION_SECRET = "should-not-leak-to-maple";
    process.env.OPENAGENTS_API_KEY = "oa_test_should_not_leak";

    try {
      const manager = new DesktopAcpManager({
        specs: [mapleSpec!],
        resolveExecutable: (spec) => (spec.id === "maple" ? mockMapleBin : null),
        killGraceMs: 200,
      });
      activeManagers.push(manager);

      const agents = await manager.listAgents(true);
      expect(agents).toHaveLength(1);
      expect(agents[0]).toMatchObject({
        id: "maple",
        name: "Maple",
        installed: true,
        ready: true,
        version: "0.0.35",
        defaultModel: "deepseek-v4-1-flash-1214",
        supportsEffort: true,
      });
      expect(agents[0]?.models.map((m) => m.id)).toEqual([
        "deepseek-v4-1-flash-1214",
        "glm-5-3",
        "kimi-k3-1-pro",
        "inkling-2-small-uncensored",
      ]);

      const turn1Events = await runTurnAndWait(manager, {
        runId: "maple-run-1",
        threadId: "maple-thread-1",
        agentId: "maple",
        model: "glm-5-3",
        effort: "high",
        prompt: "hello maple",
        cwd: tmpDir,
      });
      const turn1Result = turn1Events.find((e) => e.type === "result") as
        | Extract<AgyStreamEvent, { type: "result" }>
        | undefined;
      expect(turn1Result?.conversationId).toBe("maple-sess-1");
      expect(JSON.parse(turn1Result?.response ?? "{}")).toEqual({
        model: "glm-5-3",
        thought: "high",
        loadedSessionId: null,
        leaked: false,
        prompt: "hello maple",
      });

      // Cold resume on a new thread id exercises session/load with prior conversationId.
      const turn2Events = await runTurnAndWait(manager, {
        runId: "maple-run-2",
        threadId: "maple-thread-resumed",
        conversationId: "maple-sess-1",
        agentId: "maple",
        prompt: "follow up",
        cwd: tmpDir,
      });
      const turn2Result = turn2Events.find((e) => e.type === "result") as
        | Extract<AgyStreamEvent, { type: "result" }>
        | undefined;
      expect(JSON.parse(turn2Result?.response ?? "{}")).toMatchObject({
        loadedSessionId: "maple-sess-1",
        leaked: false,
        prompt: "follow up",
      });
    } finally {
      if (prevSessionSecret === undefined) delete process.env.OA_SESSION_SECRET;
      else process.env.OA_SESSION_SECRET = prevSessionSecret;
      if (prevApiKey === undefined) delete process.env.OPENAGENTS_API_KEY;
      else process.env.OPENAGENTS_API_KEY = prevApiKey;
    }
  });
});
