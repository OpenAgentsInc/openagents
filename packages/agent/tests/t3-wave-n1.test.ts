import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { afterEach, describe, expect, it } from "vitest"
import type { Query as ClaudeSdkQuery, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import {
  AcpAgentRunner,
  capTerminalOutputHeadTail,
  extractAntigravityTranscriptExecutedModel,
  isWithinAllowedWorkspaceRoots,
  MAX_ACP_TOOL_TERMINAL_BYTES,
  type AcpRunnerStreamEvent
} from "../src/delegates/antigravityAcpRunner.ts"
import {
  AntigravityQuotaCache,
  buildAntigravitySubprocessEnv,
  readAntigravityUsageQuota
} from "../src/delegates/antigravityAuth.ts"
import {
  MIN_ANTIGRAVITY_ACP_VERSION,
  RECOMMENDED_ANTIGRAVITY_ACP_VERSION
} from "../src/delegates/antigravityDelegateTypes.ts"
import {
  formatAntigravityMissingNodeError,
  installOrUpdateAntigravityCli,
  isAntigravityVersionSupported,
  normalizeAntigravityRuntimeError,
  resolveAntigravityBinaryPath,
  setDirectoryOwnerWritableRecursive
} from "../src/delegates/antigravityInstaller.ts"
import {
  ClaudeDelegateManager,
  hasClaudeSkillMention,
  normalizeClaudeTurnStartSkillPrompt
} from "../src/delegates/claudeDelegateManager.ts"
import { DEFAULT_CLAUDE_DELEGATE_CONFIG } from "../src/delegates/claudeDelegateTypes.ts"
import type { ExternalSubagentEvent } from "../src/engine/engineTypes.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

function buildSimpleTarGz(
  entries: ReadonlyArray<{ readonly name: string; readonly content: string; readonly mode?: number }>
): { readonly gz: Buffer; readonly sha512: string } {
  const blocks: Array<Buffer> = []
  for (const entry of entries) {
    const body = Buffer.from(entry.content, "utf8")
    const header = Buffer.alloc(512, 0)
    header.write(entry.name, 0, 100, "utf8")
    header.write((entry.mode ?? 0o755).toString(8).padStart(7, "0") + "\0", 100, 8, "ascii")
    header.write("0000000\0", 108, 8, "ascii")
    header.write("0000000\0", 116, 8, "ascii")
    header.write(body.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii")
    header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136, 12, "ascii")
    header.fill(0x20, 148, 156)
    header[156] = 0x30
    header.write("ustar\0", 257, 6, "ascii")
    header.write("00", 263, 2, "ascii")
    let sum = 0
    for (let i = 0; i < 512; i += 1) sum += header[i]!
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii")
    blocks.push(header)
    blocks.push(body)
    const pad = (512 - (body.length % 512)) % 512
    if (pad > 0) blocks.push(Buffer.alloc(pad, 0))
  }
  blocks.push(Buffer.alloc(1024, 0))
  const gz = zlib.gzipSync(Buffer.concat(blocks))
  const sha512 = createHash("sha512").update(gz).digest("hex")
  return { gz, sha512 }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      setDirectoryOwnerWritableRecursive(dir)
    } catch {
      // ignore
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave T3-N1 Antigravity runtime, ACP runner, and subagent/steer quirks (#14416)", () => {
  it("enforces >= 1.5.1 < 2.0.0 version gate, PATH-first resolution with managed fallback, and missing Node.js message (#43087, #47244, #50130)", async () => {
    expect(MIN_ANTIGRAVITY_ACP_VERSION).toBe("1.5.1")
    expect(RECOMMENDED_ANTIGRAVITY_ACP_VERSION).toBe("1.5.22")
    expect(isAntigravityVersionSupported("1.5.0")).toBe(false)
    expect(isAntigravityVersionSupported("1.5.1")).toBe(true)
    expect(isAntigravityVersionSupported("1.5.22")).toBe(true)
    expect(isAntigravityVersionSupported("2.0.0")).toBe(false)

    // Missing `node` ENOENT diagnostic (#50130)
    const enoentErr = Object.assign(new Error("spawn node ENOENT"), {
      code: "ENOENT",
      syscall: "spawn node",
      path: "node"
    })
    expect(normalizeAntigravityRuntimeError(enoentErr, "Antigravity sign-in")).toBe(
      formatAntigravityMissingNodeError("Antigravity sign-in")
    )
    expect(normalizeAntigravityRuntimeError(enoentErr)).toContain("Node.js is required on PATH")

    // PATH-first with SHA-512 managed fallback (#47244)
    const runtimesDir = makeTempDir("oa-n1-runtimes-")
    const pathBinBroken = makeTempDir("oa-n1-path-broken-")
    const pathBinHealthy = makeTempDir("oa-n1-path-healthy-")

    fs.writeFileSync(path.join(pathBinBroken, "agy"), "#!/bin/sh\necho '1.5.0'\n", { mode: 0o755 })
    fs.writeFileSync(path.join(pathBinHealthy, "agy"), "#!/bin/sh\necho '1.5.22'\n", { mode: 0o755 })

    const archive = buildSimpleTarGz([
      { name: "antigravity", content: "#!/bin/sh\necho '1.5.24'\n", mode: 0o755 }
    ])
    await installOrUpdateAntigravityCli({
      runtimesDir,
      manifestBaseUrl: "https://example.test",
      skipOriginCheckForTest: true,
      fetchImpl: (async (url: string | URL | Request) => {
        const u = String(url)
        if (u.endsWith(".json")) {
          return new Response(
            JSON.stringify({
              version: "1.5.24",
              url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24/darwin-arm/cli_mac_arm64.tar.gz",
              sha512: archive.sha512
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(new Uint8Array(archive.gz), { status: 200 })
      }) as typeof fetch
    })

    // Healthy PATH binary (`1.5.22`) wins over managed (`1.5.24`)
    const fromHealthyPath = await resolveAntigravityBinaryPath({
      runtimesDir,
      env: { PATH: `${pathBinHealthy}${path.delimiter}/usr/bin:/bin` }
    })
    expect(fromHealthyPath.source).toBe("system")
    expect(fromHealthyPath.detectedVersion).toBe("1.5.22")
    expect(fromHealthyPath.minVersionMet).toBe(true)

    // Broken PATH binary (`1.5.0`) automatically falls back to SHA-512 managed runtime (`1.5.24`)!
    const fallbackToManaged = await resolveAntigravityBinaryPath({
      runtimesDir,
      env: { PATH: `${pathBinBroken}${path.delimiter}/usr/bin:/bin` }
    })
    expect(fallbackToManaged.source).toBe("managed")
    expect(fallbackToManaged.detectedVersion).toBe("1.5.24")
    expect(fallbackToManaged.minVersionMet).toBe(true)
  })

  it("enforces quota probing hygiene: agy usage --json only, skips when access denied, and refreshes when forced or expired (#43026, #48546, #48745)", async () => {
    const profilesDir = makeTempDir("oa-n1-profiles-")
    const launchEnv = buildAntigravitySubprocessEnv({
      authMode: "oauth_personal",
      profileMode: "isolated",
      profilesRootDir: profilesDir
    })

    let denied = false
    const seenInvocations: Array<ReadonlyArray<string>> = []

    const firstDenied = await readAntigravityUsageQuota({
      binaryPath: "/fake/agy",
      authMode: "oauth_personal",
      launchEnv,
      detectedVersion: "1.5.22",
      usageAccessAllowed: () => !denied,
      onAccessDenied: () => {
        denied = true
      },
      execUsageFn: async (_bin, args) => {
        seenInvocations.push(args)
        return { stdout: "", stderr: "Error: PERMISSION_DENIED: Authentication required (-32000)" }
      }
    })
    expect(firstDenied).toEqual([])
    expect(denied).toBe(true)
    expect(seenInvocations[0]?.slice(0, 2)).toEqual(["usage", "--json"])

    // Subsequent probe skips spawning `agy usage` while access is denied (#48546)
    const skipped = await readAntigravityUsageQuota({
      binaryPath: "/fake/agy",
      authMode: "oauth_personal",
      launchEnv,
      detectedVersion: "1.5.22",
      usageAccessAllowed: () => !denied,
      execUsageFn: async (_bin, args) => {
        seenInvocations.push(args)
        return { stdout: "{}" }
      }
    })
    expect(skipped).toEqual([])
    expect(seenInvocations).toHaveLength(1)

    // AntigravityQuotaCache: forced refresh supersedes stale in-flight read and re-reads expired reset windows (#48745)
    let fakeNow = 1_000_000
    const cache = new AntigravityQuotaCache({ ttlMs: 300_000, now: () => fakeNow })
    let calls = 0
    const b1 = await cache.getOrRefresh(async () => {
      calls += 1
      return [
        {
          modelGroup: "gemini-3.1-pro",
          bucketName: "5h",
          window: "5h",
          windowDurationMins: 300,
          usedPercent: 100,
          remainingFraction: 0,
          resetsAtMs: fakeNow + 10_000,
          disabled: true
        }
      ]
    })
    expect(calls).toBe(1)
    expect(b1[0]?.usedPercent).toBe(100)

    // Advance past bucket `resetsAtMs` (10s < 5m TTL) -> must auto-refresh instead of serving stale 100% bucket!
    fakeNow += 15_000
    const b2 = await cache.getOrRefresh(async () => {
      calls += 1
      return [
        {
          modelGroup: "gemini-3.1-pro",
          bucketName: "5h",
          window: "5h",
          windowDurationMins: 300,
          usedPercent: 0,
          remainingFraction: 1,
          resetsAtMs: fakeNow + 18_000_000,
          disabled: false
        }
      ]
    })
    expect(calls).toBe(2)
    expect(b2[0]?.usedPercent).toBe(0)
  })

  it("caps terminal output at 1.25 MiB with head+tail preservation and confines fs/read_text_file while allowing ..foo filenames (#49863, #40454, #48738)", () => {
    expect(MAX_ACP_TOOL_TERMINAL_BYTES).toBe(1_310_720)
    const headMarker = "HEAD_START_MARKER_12345\n"
    const tailMarker = "\nTAIL_END_MARKER_67890"
    const huge = headMarker + "x".repeat(1_600_000) + tailMarker
    const capped = capTerminalOutputHeadTail(huge)
    expect(Buffer.byteLength(capped, "utf8")).toBeLessThanOrEqual(MAX_ACP_TOOL_TERMINAL_BYTES)
    expect(capped.startsWith(headMarker)).toBe(true)
    expect(capped.endsWith(tailMarker)).toBe(true)
    expect(capped).toContain("...[truncated ")

    const ws = makeTempDir("oa-n1-ws-")
    const extraDir = makeTempDir("oa-n1-extra-")
    const outsideDir = makeTempDir("oa-n1-outside-")
    const dotDotFile = path.join(ws, "..foo.env")
    fs.writeFileSync(dotDotFile, "OK=1\n", "utf8")
    fs.writeFileSync(path.join(extraDir, "shared.txt"), "EXTRA=1\n", "utf8")
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "NOPE\n", "utf8")

    expect(isWithinAllowedWorkspaceRoots(dotDotFile, [ws, extraDir])).toBe(true)
    expect(isWithinAllowedWorkspaceRoots(path.join(extraDir, "shared.txt"), [ws, extraDir])).toBe(true)
    expect(isWithinAllowedWorkspaceRoots(path.join(ws, "..", path.basename(outsideDir), "secret.txt"), [ws, extraDir])).toBe(false)
    expect(isWithinAllowedWorkspaceRoots(path.join(outsideDir, "secret.txt"), [ws, extraDir])).toBe(false)
  })

  it("handles Turn-1 httpMcp override, Default model sentinel, effort discovery when default has none, update_steps, non-zero exit/failed edit, swarm/subagent transcript model, steer ordering, and 404 recovery", async () => {
    const ws = makeTempDir("oa-n1-acp-ws-")
    const geminiHome = makeTempDir("oa-n1-gemini-home-")
    fs.writeFileSync(path.join(ws, "..config"), "line1\nline2\nline3\n", "utf8")

    // Prepare child subagent transcript with executed model (`#48952`)
    const childSubId = "sub-conv-77"
    const transcriptDir = path.join(
      geminiHome,
      "antigravity-acp",
      "brain",
      childSubId,
      ".system_generated",
      "logs"
    )
    fs.mkdirSync(transcriptDir, { recursive: true })
    const transcriptLine = JSON.stringify({
      step: {
        type: "PLANNER_RESPONSE",
        plannerResponse: { model: "gemini-3.1-pro-high" }
      }
    })
    expect(extractAntigravityTranscriptExecutedModel(transcriptLine)).toBe("gemini-3.1-pro-high")
    fs.writeFileSync(path.join(transcriptDir, "transcript.jsonl"), `${transcriptLine}\n`, "utf8")

    const stateFile = path.join(ws, "mock-agy-state.json")
    fs.writeFileSync(stateFile, JSON.stringify({ spawns: 0, mcpSeen: [], setModels: [] }), "utf8")

    const mockAgyScript = `
const fs = require("node:fs");
const readline = require("node:readline");
const stateFile = process.env.MOCK_STATE_FILE;
const readState = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
const writeState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s));
const st0 = readState();
st0.spawns += 1;
const spawnNum = st0.spawns;
writeState(st0);

let currentModel = "orchestrator-default";
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

const makeConfigOptions = () => [
  {
    id: "model",
    currentValue: currentModel,
    options: [
      { value: "orchestrator-default", name: "Orchestrator" },
      { value: "gemini-3.1-pro", name: "Gemini 3.1 Pro" }
    ]
  },
  ...(currentModel === "gemini-3.1-pro"
    ? [{
        id: "thought_level",
        currentValue: "medium",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" }
        ]
      }]
    : [])
];

let promptCountThisProcess = 0;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    // Advertise NO mcpCapabilities.http on Turn 1 (#47463, #48019)
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "antigravity", version: "1.5.22" },
        agentCapabilities: {
          loadSession: false,
          sessionCapabilities: { resume: {} }
        }
      }
    });
    return;
  }
  if (msg.method === "session/new") {
    const s = readState();
    s.mcpSeen.push(msg.params.mcpServers || []);
    writeState(s);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "sess_n1_" + spawnNum,
        configOptions: makeConfigOptions(),
        modes: { currentModeId: "auto", availableModes: [{ id: "auto" }, { id: "default" }] }
      }
    });
    return;
  }
  if (msg.method === "session/resume") {
    // Simulate session 404 on resume so waterfall falls back to session/new with kept context (#46283)
    send({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32002, message: "Session not found" }
    });
    return;
  }
  if (msg.method === "session/set_config_option") {
    const s = readState();
    s.setModels.push({ id: msg.params.configId, value: msg.params.value });
    writeState(s);
    if (msg.params.configId === "model") {
      currentModel = msg.params.value;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { configOptions: makeConfigOptions() }
    });
    return;
  }
  if (msg.method === "session/prompt") {
    promptCountThisProcess += 1;
    const text = (msg.params.prompt || []).map((b) => b.text || "").join("");
    if (spawnNum === 1 && promptCountThisProcess === 1) {
      // Read ..config via relative path (#40454, #48738)
      send({ jsonrpc: "2.0", id: "r_fs", method: "fs/read_text_file", params: { sessionId: msg.params.sessionId, path: "..config", line: 2, limit: 1 } });
      // Emit update_steps (#41923)
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "tc_steps", name: "update_steps", rawInput: { steps: [{ title: "Step one", status: "done" }] } } } });
      // Emit non-zero shell command marked completed by agy (#48973)
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "tc_cmd", name: "run_command", kind: "execute", rawInput: { CommandLine: "false" } } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "tc_cmd", status: "completed", rawOutput: { exitCode: 2, output: "boom" } } } });
      // Emit failed edit tool (#47152)
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "tc_edit", name: "edit_file", kind: "edit", rawInput: { Path: "..config" } } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "tc_edit", status: "completed", content: [{ type: "text", text: "Encountered error in tool execution: target content not found in the file" }] } } });
      // Emit swarm add subagent + mid-turn subagent completion (#42649, #48952, #44099)
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "tc_swarm", title: "Run swarm", rawInput: { action: "add", name: "audit", brief: "Check auth" } } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "tc_swarm", status: "in_progress", rawOutput: { conversation_id: "${childSubId}" } } } });
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "subagent_completed", conversationId: "${childSubId}", status: "completed", reply: "Audit clean" } } });

      // Begin initial reply segment (held open for 30ms before usage_update so steer queues cleanly! #49057)
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Initial segment." } } } });
      setTimeout(() => {
        send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "usage_update", usage: { inputTokens: 10, outputTokens: 5 } } } });
        setTimeout(() => {
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        }, 25);
      }, 30);
      return;
    }
    if (spawnNum === 1 && promptCountThisProcess === 2) {
      // Simulate transient 404 after mid-turn steer (#46283)
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32002, message: "HTTP 404 Not Found" } });
      return;
    }
    // Recovered process (spawnNum === 2) handles the steered prompt with kept context!
    const hasPriorContext = text.includes("<prior_turn_context>") && text.includes("Initial segment.");
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: hasPriorContext ? "Steered segment with context." : "Steered without context." } } } });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`
    const scriptPath = path.join(ws, "mock-agy.cjs")
    fs.writeFileSync(scriptPath, mockAgyScript, "utf8")

    const events: Array<AcpRunnerStreamEvent> = []
    let steerTriggered = false
    let steerPromise: Promise<void> | null = null

    const runner = new AcpAgentRunner({
      binaryPath: process.execPath,
      args: [scriptPath],
      cwd: ws,
      env: {
        PATH: process.env["PATH"],
        GEMINI_HOME: geminiHome,
        MOCK_STATE_FILE: stateFile,
        SSH_CONNECTION: "1"
      },
      // Omit capabilityOverrides to verify Turn-1 Antigravity default httpMcp override when binary/agentInfo is antigravity (#47463, #48019)
      mcpServers: [{ type: "http", name: "oa-gateway", url: "http://127.0.0.1:9999/mcp", headers: [] }],
      onEvent: (ev) => {
        events.push(ev)
        if (ev.kind === "text_delta" && ev.text.includes("Initial segment.") && !steerTriggered) {
          steerTriggered = true
          steerPromise = runner.steer("Please add summary.")
        }
      }
    })

    try {
      const result = await runner.runTurn({
        prompt: "Run checks",
        model: "Default", // Must NEVER send literal "Default" (#48754)
        executionMode: "auto"
      })
      if (steerPromise) await steerPromise

      const recorded = JSON.parse(fs.readFileSync(stateFile, "utf8")) as {
        spawns: number
        mcpSeen: Array<Array<{ name: string }>>
        setModels: Array<{ id: string; value: string }>
      }

      // 1. Turn-1 httpMcp override forwarded oa-gateway on Turn 1 (#47463, #48019)
      expect(recorded.mcpSeen[0]?.map((m) => m.name)).toEqual(["oa-gateway"])

      // 2. Literal "Default" was NEVER sent to setConfigOption (#48754), while effort discovery probed gemini-3.1-pro (#48039)
      expect(recorded.setModels.some((m) => m.value.toLowerCase() === "default")).toBe(false)
      expect(
        runner
          .getDiscoveredConfig()
          ?.models.find((m) => m.id === "gemini-3.1-pro")?.supportedEfforts
      ).toEqual(["low", "medium", "high"])

      // 3. `update_steps` emitted a normalized `plan` checklist event without raw tool noise (#41923)
      const plans = events.filter((e) => e.kind === "plan")
      expect(plans.length).toBeGreaterThanOrEqual(1)
      expect(plans[0]?.kind === "plan" && plans[0].plan.entries).toEqual([
        { content: "Step one", status: "completed" }
      ])
      expect(events.some((e) => e.kind === "tool" && e.tool.toolName === "update_steps")).toBe(false)

      // 4. Non-zero shell exitCode (`2`, #48973) and failed edit (`#47152`) recorded as `status: "failed"`
      const cmdFinished = events.find(
        (e) => e.kind === "tool" && e.tool.toolCallId === "tc_cmd" && e.tool.status !== "started"
      )
      expect(cmdFinished?.kind === "tool" && cmdFinished.tool.status).toBe("failed")
      expect(cmdFinished?.kind === "tool" && cmdFinished.tool.exitCode).toBe(2)

      const editFinished = events.find(
        (e) => e.kind === "tool" && e.tool.toolCallId === "tc_edit" && e.tool.status !== "started"
      )
      expect(editFinished?.kind === "tool" && editFinished.tool.status).toBe("failed")
      expect(editFinished?.kind === "tool" && editFinished.tool.diffText).toBe("")

      // 5. Swarm subagent settled mid-turn with executedModel from child transcript.jsonl (#42649, #48952, #44099)
      const swarmSettled = events.find(
        (e) => e.kind === "tool" && e.tool.toolCallId === "tc_swarm" && e.tool.status === "completed"
      )
      expect(swarmSettled?.kind === "tool" && swarmSettled.tool.isSubagentTask).toBe(true)
      expect(swarmSettled?.kind === "tool" && swarmSettled.tool.executedModel).toBe("gemini-3.1-pro-high")

      // 6. Steer waited for reply boundary (`#49057`) and auto-recovered from 404 with kept context (`#46283`)
      expect(recorded.spawns).toBe(2)
      expect(result.reply).toBe("Initial segment.\n\nSteered segment with context.")
    } finally {
      await runner.close()
    }
  })

  it("settles open tools and disconnects half-open MCP-init sessions on child crash (#41243, #41256, #46652)", async () => {
    const ws = makeTempDir("oa-n1-crash-ws-")
    const crashScript = path.join(ws, "crash-agy.cjs")
    fs.writeFileSync(
      crashScript,
      `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "antigravity", version: "1.5.22" }, agentCapabilities: {} } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s_crash", configOptions: [] } });
  } else if (msg.method === "session/prompt") {
    send({ jsonrpc: "2.0", id: "mcp_1", method: "mcp/connect", params: { connectionId: "conn_half_open" } });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s_crash", update: { sessionUpdate: "tool_call", toolCallId: "tc_dangling", name: "run_command", rawInput: { CommandLine: "sleep 99" } } } });
    setTimeout(() => { process.stderr.write("fatal panic\\n"); process.exit(9); }, 25);
  }
});
`,
      "utf8"
    )

    const events: Array<AcpRunnerStreamEvent> = []
    const runner = new AcpAgentRunner({
      binaryPath: process.execPath,
      args: [crashScript],
      cwd: ws,
      env: { PATH: process.env["PATH"], SSH_CONNECTION: "1" },
      onEvent: (ev) => events.push(ev)
    })

    try {
      await expect(runner.runTurn({ prompt: "Trigger crash" })).rejects.toThrow()
      const settled = events.find(
        (e) => e.kind === "tool" && e.tool.toolCallId === "tc_dangling" && e.tool.status === "failed"
      )
      expect(settled).toBeDefined()
    } finally {
      await runner.close()
    }
  })
})

describe("Wave T3-N1 ClaudeDelegateManager compaction, unloaded session, pre-init exit, steer ID, truncation, and $skill quirks (#14416)", () => {
  function makeClaudeHarness(
    queryImpl: (params: {
      prompt: string
      options?: Record<string, unknown> | undefined
      callIndex: number
    }) => AsyncGenerator<SDKMessage | Record<string, unknown>, void, unknown>
  ) {
    const ws = makeTempDir("oa-n1-claude-")
    const fakeBin = path.join(ws, "claude")
    fs.writeFileSync(fakeBin, "#!/bin/sh\necho '2.1.330'\n", { mode: 0o755 })
    const claudeCfgDir = path.join(ws, ".claude")
    fs.mkdirSync(claudeCfgDir, { recursive: true })
    fs.writeFileSync(path.join(claudeCfgDir, ".credentials.json"), "{}", "utf8")

    const emitted: Array<ExternalSubagentEvent> = []
    const seenCalls: Array<{ prompt: string; resume: string | undefined }> = []
    let callIndex = 0
    let ticket = 0

    const manager = new ClaudeDelegateManager({
      getConfig: () => ({
        ...DEFAULT_CLAUDE_DELEGATE_CONFIG,
        enabled: true,
        binaryPath: fakeBin,
        authMode: "local_cli"
      }),
      getApiKey: () => null,
      getDefaultCwd: () => ws,
      getActiveConversationId: () => "conv_claude_n1",
      getActiveSessionId: () => "sess_parent_n1",
      nextTicket: () => ++ticket,
      emitEvent: (ev) => emitted.push(ev),
      resolveEnv: async () => ({
        PATH: process.env["PATH"] ?? "/usr/bin:/bin",
        CLAUDE_CONFIG_DIR: claudeCfgDir
      }),
      execVersion: async () => "2.1.330",
      loadSdk: async () => ({
        query: ({ prompt, options }) => {
          const idx = ++callIndex
          seenCalls.push({
            prompt,
            resume: (options as { resume?: string } | undefined)?.resume
          })
          const gen = queryImpl({
            prompt,
            options: options as Record<string, unknown> | undefined,
            callIndex: idx
          })
          return Object.assign(gen, {
            interrupt: async () => {
              ;(options?.abortController as AbortController | undefined)?.abort()
            },
            close: () => {
              ;(options?.abortController as AbortController | undefined)?.abort()
            }
          }) as unknown as ClaudeSdkQuery
        }
      })
    })

    return { manager, emitted, seenCalls, ws }
  }

  it("queues follow-ups sent during automatic compaction and mid-turn $skill-name prompts for the next turn boundary (#50129, #48547)", async () => {
    expect(hasClaudeSkillMention("Please run $deploy-check now")).toBe(true)
    expect(hasClaudeSkillMention("Cost is $$x + y$$ or $100")).toBe(false)
    expect(normalizeClaudeTurnStartSkillPrompt("$deploy-check --staging")).toBe("/deploy-check --staging")

    let managerRef: ClaudeDelegateManager | null = null
    const { manager, seenCalls, emitted } = makeClaudeHarness(async function* ({ callIndex }) {
      if (callIndex === 1) {
        yield { type: "system", subtype: "init", session_id: "claude_sess_1" }
        yield { type: "system", subtype: "status", status: "compacting", session_id: "claude_sess_1" }
        // Send both a normal follow-up during compaction (#50129) AND a $skill-name prompt (#48547)
        const spawned = emitted.find((e) => e.kind === "subagent_spawned")
        if (spawned && spawned.kind === "subagent_spawned" && managerRef) {
          await managerRef.sendMessage(spawned.id, "Post-compaction follow-up")
          await managerRef.sendMessage(spawned.id, "$review-pr src/auth.ts")
        }
        yield { type: "system", subtype: "compact_boundary", session_id: "claude_sess_1" }
        yield {
          type: "assistant",
          session_id: "claude_sess_1",
          message: { content: [{ type: "text", text: "Turn 1 done." }] }
        }
        yield { type: "result", subtype: "success", is_error: false, session_id: "claude_sess_1" }
        return
      }
      if (callIndex === 2) {
        yield {
          type: "assistant",
          session_id: "claude_sess_1",
          message: { content: [{ type: "text", text: "Turn 2 post-compaction done." }] }
        }
        yield { type: "result", subtype: "success", is_error: false, session_id: "claude_sess_1" }
        return
      }
      yield {
        type: "assistant",
        session_id: "claude_sess_1",
        message: { content: [{ type: "text", text: "Turn 3 skill done." }] }
      }
      yield { type: "result", subtype: "success", is_error: false, session_id: "claude_sess_1" }
    })
    managerRef = manager

    const out = await manager.runTask({
      description: "Compaction + skill test",
      prompt: "Initial task"
    })
    expect(out.ok).toBe(true)
    expect(seenCalls).toEqual([
      { prompt: "Initial task", resume: undefined },
      { prompt: "Post-compaction follow-up", resume: "claude_sess_1" },
      { prompt: "/review-pr src/auth.ts", resume: "claude_sess_1" }
    ])
  })

  it("recovers from idle-unloaded conversation-not-found without firing empty background turns, and starts fresh on pre-init exit (#50227, #48683, #48908)", async () => {
    const { manager, seenCalls } = makeClaudeHarness(async function* ({ callIndex }) {
      if (callIndex === 1) {
        yield { type: "system", subtype: "init", session_id: "stale_sess_99" }
        yield {
          type: "assistant",
          session_id: "stale_sess_99",
          message: { content: [{ type: "text", text: "Saved context." }] }
        }
        yield { type: "result", subtype: "success", is_error: false, session_id: "stale_sess_99" }
        return
      }
      if (callIndex === 2) {
        // Idle-unloaded conversation on background wake -> must NOT fire a 3rd empty turn (#48683)
        throw new Error("No conversation found with session ID: stale_sess_99")
      }
      if (callIndex === 3) {
        // Explicit user prompt on a new session that exits before init on resume -> starts fresh! (#48908, #50227)
        yield { type: "system", subtype: "init", session_id: "fresh_sess_100" }
        yield {
          type: "assistant",
          session_id: "fresh_sess_100",
          message: { content: [{ type: "text", text: "Recovered on fresh session." }] }
        }
        yield { type: "result", subtype: "success", is_error: false, session_id: "fresh_sess_100" }
      }
    })

    const first = await manager.runTask({ description: "Initial", prompt: "First turn" })
    expect(first.claudeSessionId).toBe("stale_sess_99")

    // Background wake hits conversation-not-found -> settles cleanly with ZERO extra fresh turn!
    const bgWake = await manager.runTask({
      sessionId: first.subagentId,
      description: "Wake",
      prompt: "wake",
      isBackgroundWake: true
    })
    expect(bgWake.ok).toBe(true)
    expect(seenCalls).toHaveLength(2)

    // Subsequent explicit follow-up starts a fresh session cleanly (#50227)
    const explicitFollowUp = await manager.runTask({
      sessionId: first.subagentId,
      description: "Follow up",
      prompt: "Continue work"
    })
    expect(explicitFollowUp.ok).toBe(true)
    expect(explicitFollowUp.claudeSessionId).toBe("fresh_sess_100")
    expect(seenCalls).toHaveLength(3)
    expect(seenCalls[2]?.resume).toBeUndefined()
  })

  it("preserves resume session ID after stopping a steered turn and marks stopped thinking / truncated streams incomplete (#47447, #45599, #45621)", async () => {
    let managerRef: ClaudeDelegateManager | null = null
    const { manager, emitted } = makeClaudeHarness(async function* ({ callIndex, options }) {
      const abortSignal = (options?.abortController as AbortController | undefined)?.signal
      if (callIndex === 1) {
        yield { type: "system", subtype: "init", session_id: "keep_sess_47447" }
        yield {
          type: "stream_event",
          session_id: "keep_sess_47447",
          event: { type: "content_block_start", index: 0, content_block: { type: "thinking" } }
        }
        yield {
          type: "stream_event",
          session_id: "keep_sess_47447",
          event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Deep thought in progress" } }
        }
        const spawned = emitted.find((e) => e.kind === "subagent_spawned")
        if (spawned && spawned.kind === "subagent_spawned" && managerRef) {
          await managerRef.steerRun(spawned.id, "Steer now")
        }
        if (abortSignal?.aborted) {
          throw new Error("Interrupted for steer")
        }
        return
      }
      if (callIndex === 2) {
        // Stop during steered turn BEFORE new init frame arrives (#47447)
        const spawned = emitted.find((e) => e.kind === "subagent_spawned")
        if (spawned && spawned.kind === "subagent_spawned" && managerRef) {
          await managerRef.stop(spawned.id)
        }
        if (abortSignal?.aborted) {
          throw new Error("Stopped by user")
        }
        return
      }
      // Call 3: truncated stream (`max_tokens` without completion, #45621)
      yield { type: "system", subtype: "init", session_id: "keep_sess_47447" }
      yield {
        type: "stream_event",
        session_id: "keep_sess_47447",
        event: { type: "content_block_start", index: 0, content_block: { type: "thinking" } }
      }
      yield {
        type: "stream_event",
        session_id: "keep_sess_47447",
        event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Cut off mid-thought" } }
      }
      yield {
        type: "stream_event",
        session_id: "keep_sess_47447",
        event: { type: "message_delta", delta: { stop_reason: "max_tokens" } }
      }
    })
    managerRef = manager

    const stoppedSteer = await manager.runTask({
      description: "Steer then stop",
      prompt: "Start thinking"
    })
    expect(stoppedSteer.status).toBe("stopped")
    // Preserved `claudeSessionId` across steered turn stop (#47447)!
    expect(stoppedSteer.claudeSessionId).toBe("keep_sess_47447")

    // Truncated stream on resumed session must NOT be marked `"completed"` (#45621, #45599)
    const truncated = await manager.runTask({
      sessionId: stoppedSteer.subagentId,
      description: "Resume and truncate",
      prompt: "Try again"
    })
    expect(truncated.ok).toBe(false)
    expect(truncated.status).toBe("failed")
    const detail = manager.getDetail(stoppedSteer.subagentId)
    const incompleteThoughts = detail?.activity.filter(
      (a) => a.kind === "thought" && a.text?.includes("[incomplete]")
    )
    expect((incompleteThoughts ?? []).length).toBeGreaterThanOrEqual(1)
  })
})
