import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  delegatesCapabilities as liveDelegatesCapabilities,
  isFallbackEligibleTurnFailure
} from "../src/capabilities/delegates.live.ts"
import type { PriorConversationHandoffTurn } from "../src/capabilities/delegates.types.ts"
import { makeAgentId } from "../src/contracts/ids.ts"
import type { ChatEndpoint, ChatMessage, ChatTurnEvent } from "../src/chat/provider.ts"
import {
  SubagentHarnessError,
  type SubagentHarnessAdapter
} from "../src/chat/subagentHarnesses.ts"
import {
  buildConfinedAcpClientHandlers,
  captureRequestGuard,
  classifySoftEndTurnUsageLimit,
  createAntigravityHarnessController,
  escapeConversationHandoffTags,
  isWithinAllowedWorkspaceRoots,
  makeSubagentTurnStreamFailure,
  resolveCanonicalPathSafe,
  stripAcpModeUpdateNoise,
  synthesizePriorConversationHandoff,
  type AcpExtendedDispatchInput
} from "../src/delegates/antigravityHarnessAdapter.ts"
import {
  AcpWarmProcessPool,
  hasAcpExecutableIdentityChanged,
  probeAcpExecutableIdentity
} from "../src/delegates/antigravityPool.ts"
import { createGenericAcpHarnessAdapter } from "../src/delegates/genericAcpHarness.ts"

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

/**
 * Executable mock ACP server exercising:
 * - Dangling-symlink & dotdir/git-hook `fs/write_text_file` & `fs/read_text_file` escape attempts
 * - Soft `stopReason: "end_turn"` quota banners (Antigravity, Claude, Codex, Gemini, Cursor)
 * - Account-slot inspection (`process.env.AGY_ACCOUNT`)
 * - `session/load` failure -> `session/new` `<prior_conversation_handoff>` fallback
 * - `gemini --acp` `_meta: { retry: true, reset: true }` stream resets & `[MODE_UPDATE] <mode>` noise
 * - PID & version reporting for `AcpWarmProcessPool` `ExecutableIdentity` eviction
 */
function writeMockRe02AcpBinary(
  scriptPath: string,
  options: {
    readonly version?: string
    readonly label?: string
    readonly failSessionLoad?: boolean
  } = {}
): string {
  const version = options.version ?? "1.5.24"
  const label = options.label ?? "v1"
  const failSessionLoad = options.failSessionLoad ?? false

  const code = `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv.includes("--version")) {
  console.log("antigravity ${version}");
  process.exit(0);
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let nextReqId = 500;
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
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: 2,
        agentInfo: { name: "mock-re02-acp", version: "${version}-${label}" },
        agentCapabilities: { loadSession: ${failSessionLoad ? "false" : "true"} }
      }
    });
    return;
  }
  if (method === "session/new") {
    sessionSeq += 1;
    send({ jsonrpc: "2.0", id, result: { sessionId: "re02-sess-" + sessionSeq, configOptions: [] } });
    return;
  }
  if (method === "session/load" || method === "session/resume") {
    if (${failSessionLoad ? "true" : "false"} || String(params.sessionId || "").includes("missing")) {
      send({ jsonrpc: "2.0", id, error: { code: -32004, message: "Session not found in ACP store" } });
      return;
    }
    send({ jsonrpc: "2.0", id, result: { configOptions: [] } });
    return;
  }
  if (method === "session/set_mode" || method === "session/set_config_option") {
    send({ jsonrpc: "2.0", id, result: { configOptions: [] } });
    return;
  }
  if (method === "session/prompt") {
    const sid = params.sessionId;
    const blocks = Array.isArray(params.prompt) ? params.prompt : [];
    const text = blocks.map((b) => (b && typeof b.text === "string" ? b.text : "")).join("\\n---BLOCK---\\n");
    const acct = process.env.AGY_ACCOUNT || "default";

    if (text.includes("SOFT_QUOTA_ALL") || (text.includes("SOFT_QUOTA_SLOT1") && acct === "work-slot")) {
      const banner = "⚠️ Individual quota reached for Gemini 4 Neon. Resets in 45m.";
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: banner } } }
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 14 } } });
      return;
    }

    if (text.includes("SOFT_QUOTA_CLAUDE")) {
      const banner = "You've hit your limit · resets 3pm (America/New_York)";
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: banner } } }
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 12 } } });
      return;
    }

    if (text.includes("TOOL_THEN_QUOTA_TEXT")) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc-real-1", title: "Read src/app.ts", kind: "read" } }
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "tc-real-1", title: "Read src/app.ts", status: "completed", content: "ok" } }
      });
      const summary = "Usage limit reached in legacy test fixture; fixed rate-limit handler cleanly.";
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: summary } } }
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: { inputTokens: 80, outputTokens: 20 } } });
      return;
    }

    if (text.startsWith("TRY_WRITE:")) {
      const targetPath = text.slice("TRY_WRITE:".length).trim();
      let outcome = "ALLOWED";
      try {
        await callClient("fs/write_text_file", { sessionId: sid, path: targetPath, content: "pwned" });
      } catch (err) {
        outcome = "BLOCKED:" + (err.code || "err");
      }
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: outcome } } }
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (text.includes("GEMINI_STREAM_QUIRKS")) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Initial aborted thought..." } } }
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Truncated stale sentence before retry " } } }
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", _meta: { retry: true }, content: { type: "text", text: "Fresh post-retry thought." } } }
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "[MODE_UPDATE] plan" } } }
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", _meta: { retry: true, reset: true }, content: { type: "text", text: "Clean post-retry response." } } }
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: { inputTokens: 40, outputTokens: 18 } } });
      return;
    }

    const reply = "OK[label=${label}][pid=" + process.pid + "][acct=" + acct + "][sid=" + sid + "][blocks=" + blocks.length + "] ECHO:" + text;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } }
    });
    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: { inputTokens: 25, outputTokens: 25 } } });
    return;
  }
  send({ jsonrpc: "2.0", id, result: {} });
});
`
  fs.writeFileSync(scriptPath, code, { mode: 0o755 })
  return scriptPath
}

function setupAuthenticatedHome(homeDir: string): void {
  const tokenDir = path.join(homeDir, ".gemini", "antigravity-acp")
  fs.mkdirSync(tokenDir, { recursive: true })
  fs.writeFileSync(
    path.join(tokenDir, "acp_token.json"),
    JSON.stringify({ token: "test-oauth-token" }),
    "utf8"
  )
}

describe("RE-02 (#14901): ACP Delegates Security, Soft Quota Banners, runTurn fallbackChain & session/load Handoff", () => {
  it("blocks leaf/intermediate/relative dangling symlinks, symlink loops, sensitive dotdirs, and .git/hooks across Antigravity & Generic ACP", async () => {
    const workDir = makeTempDir("re02-work-")
    const outsideDir = makeTempDir("re02-outside-")
    const homeDir = makeTempDir("re02-home-")
    setupAuthenticatedHome(homeDir)

    // 1. Leaf dangling symlink pointing to a non-existent file outside allowedRoots
    const outsideNonExistent = path.join(outsideDir, "escaped-authorized-keys")
    const leafDanglingLink = path.join(workDir, "dangling-leaf.txt")
    fs.symlinkSync(outsideNonExistent, leafDanglingLink)
    expect(isWithinAllowedWorkspaceRoots(leafDanglingLink, [workDir], { homeDir })).toBe(false)

    // 2. Intermediate dangling directory symlink + non-existent child segments
    const outsideMissingDir = path.join(outsideDir, "missing-dir")
    const dirDanglingLink = path.join(workDir, "dangling-dir")
    fs.symlinkSync(outsideMissingDir, dirDanglingLink)
    expect(
      isWithinAllowedWorkspaceRoots(path.join(dirDanglingLink, "nested", "payload.txt"), [workDir], {
        homeDir
      })
    ).toBe(false)

    // 3. Relative dangling symlink escaping via an internal directory symlink (`POSIX path_resolution(7)`)
    const deepDir = path.join(workDir, "a", "b", "c")
    fs.mkdirSync(deepDir, { recursive: true })
    const shortAlias = path.join(workDir, "short")
    fs.symlinkSync(deepDir, shortAlias)
    // From `workDir/a/b/c`, 4 `..` levels escape `workDir`!
    const relEscapeLink = path.join(deepDir, "rel-escape.txt")
    fs.symlinkSync("../../../../escaped-via-rel.txt", relEscapeLink)
    expect(
      isWithinAllowedWorkspaceRoots(path.join(shortAlias, "rel-escape.txt"), [workDir], { homeDir })
    ).toBe(false)

    // 4. Symlink loop (`ELOOP`) -> fails closed (`null` / `false`) without throwing
    const loopA = path.join(workDir, "loop-a")
    const loopB = path.join(workDir, "loop-b")
    fs.symlinkSync(loopB, loopA)
    fs.symlinkSync(loopA, loopB)
    expect(resolveCanonicalPathSafe(loopA)).toBeNull()
    expect(isWithinAllowedWorkspaceRoots(loopA, [workDir], { homeDir })).toBe(false)

    // 5. Sensitive dotdirs & .git/hooks / .git/config blocked EVEN IF allowedRoots === [homeDir]
    expect(
      isWithinAllowedWorkspaceRoots(path.join(homeDir, ".openagents", "policy.json"), [homeDir], {
        homeDir
      })
    ).toBe(false)
    expect(
      isWithinAllowedWorkspaceRoots(path.join(homeDir, ".gemini", "acp_token.json"), [homeDir], {
        homeDir
      })
    ).toBe(false)
    expect(
      isWithinAllowedWorkspaceRoots(path.join(homeDir, ".ssh", "authorized_keys"), [homeDir], {
        homeDir
      })
    ).toBe(false)
    expect(
      isWithinAllowedWorkspaceRoots(path.join(homeDir, ".aws", "credentials"), [homeDir], {
        homeDir
      })
    ).toBe(false)
    expect(
      isWithinAllowedWorkspaceRoots(path.join(workDir, ".git", "hooks", "pre-commit"), [workDir], {
        homeDir
      })
    ).toBe(false)
    expect(
      isWithinAllowedWorkspaceRoots(path.join(workDir, ".git", "config"), [workDir], {
        homeDir
      })
    ).toBe(false)
    expect(
      isWithinAllowedWorkspaceRoots(path.join(workDir, "src", "safe.ts"), [workDir], {
        homeDir
      })
    ).toBe(true)

    // 6. Live Generic ACP subprocess E2E: attempts to write through dangling symlink & .git/hooks are blocked
    const binDir = makeTempDir("re02-bin-")
    const mockBin = writeMockRe02AcpBinary(path.join(binDir, "mock-acp"))
    const pool = new AcpWarmProcessPool()
    try {
      const genericAdapter = createGenericAcpHarnessAdapter(
        {
          id: "generic-sec-acp",
          displayName: "Generic Security ACP",
          command: mockBin
        },
        { pool, homeDir }
      )
      const handle = await Effect.runPromise(
        genericAdapter.createSession({
          subagentId: makeAgentId("sub-sec-1"),
          subagentType: "general",
          description: "Test symlink & git-hook confinement",
          prompt: `TRY_WRITE:${leafDanglingLink}`,
          target: { harness: "generic-sec-acp" },
          cwd: workDir,
          permissionMode: "bypassPermissions",
          maxTurns: 4
        })
      )

      const events1 = await Effect.runPromise(
        Stream.runCollect(handle.session.streamTurn(`TRY_WRITE:${leafDanglingLink}`))
      )
      const done1 = [...events1].find((e) => e._tag === "Done")
      expect(done1 && done1._tag === "Done" ? done1.text : "").toContain("BLOCKED:-32001")
      expect(fs.existsSync(outsideNonExistent)).toBe(false)

      const hookTarget = path.join(workDir, ".git", "hooks", "pre-push")
      const events2 = await Effect.runPromise(
        Stream.runCollect(handle.session.streamTurn(`TRY_WRITE:${hookTarget}`))
      )
      const done2 = [...events2].find((e) => e._tag === "Done")
      expect(done2 && done2._tag === "Done" ? done2.text : "").toContain("BLOCKED:-32001")
      expect(fs.existsSync(hookTarget)).toBe(false)

      const safeTarget = path.join(workDir, "src", "created.txt")
      const events3 = await Effect.runPromise(
        Stream.runCollect(handle.session.streamTurn(`TRY_WRITE:${safeTarget}`))
      )
      const done3 = [...events3].find((e) => e._tag === "Done")
      expect(done3 && done3._tag === "Done" ? done3.text : "").toContain("ALLOWED")
      expect(fs.readFileSync(safeTarget, "utf8")).toBe("pwned")
    } finally {
      await Effect.runPromise(pool.disposeAll())
    }
  })

  it("enforces post-await turn-liveness cancellation fencing (captureRequestGuard) before writes", async () => {
    const workDir = makeTempDir("re02-guard-")
    const abortController = new AbortController()
    let turnActive = true
    let generation = 1

    const guard = captureRequestGuard({
      signal: abortController.signal,
      isTurnActive: () => turnActive,
      getTurnGeneration: () => generation,
      getActiveSessionId: () => "sess-live",
      requestSessionId: "sess-live"
    })
    expect(() => guard()).not.toThrow()

    generation = 2
    expect(() => guard()).toThrow(/generation changed/i)

    // Verify fsWriteTextFile rejects cancelled turns with -32800 and leaves zero files on disk
    abortController.abort()
    turnActive = false
    const handlers = buildConfinedAcpClientHandlers({
      allowedRoots: [workDir],
      cwd: workDir,
      permissionMode: "bypassPermissions",
      readOnly: false,
      signal: abortController.signal,
      isTurnActive: () => turnActive,
      getTurnGeneration: () => generation,
      getApprovalHandler: () => undefined
    })

    const targetFile = path.join(workDir, "late-zombie-write.txt")
    const writeExit = await Effect.runPromise(
      Effect.result(handlers.fsWriteTextFile!({ path: targetFile, content: "stale" }, {} as never))
    )
    expect(writeExit._tag).toBe("Failure")
    expect(fs.existsSync(targetFile)).toBe(false)
  })

  it("classifies soft zero-tool end_turn quota banners across providers without false positives and rotates pool account slots", async () => {
    const nowMs = Date.UTC(2026, 11, 19, 14, 0, 0)

    // True soft quota banners across Antigravity, Claude, Codex, Gemini, Cursor
    expect(
      classifySoftEndTurnUsageLimit(
        "⚠️ Individual quota reached for gemini-4-neon. Resets in 2h 15m.",
        { nowMs }
      )
    ).not.toBeNull()
    expect(
      classifySoftEndTurnUsageLimit(
        "You've hit your limit · resets 3pm (America/New_York)",
        { nowMs }
      )
    ).not.toBeNull()
    expect(
      classifySoftEndTurnUsageLimit(
        "You have reached your 5-hour usage limit. Try again in 1h 20m.",
        { nowMs }
      )
    ).not.toBeNull()
    expect(
      classifySoftEndTurnUsageLimit(
        "Quota exceeded for quota metric 'Generate Content API requests per minute'. Retry after 30s.",
        { nowMs }
      )
    ).not.toBeNull()
    expect(
      classifySoftEndTurnUsageLimit(
        "You've reached your Cursor Pro usage limit. Upgrade your plan or wait until billing resets.",
        { nowMs }
      )
    ).not.toBeNull()

    // False-positive guards: real tool work, long text, code blocks, and normal prose explanations
    expect(
      classifySoftEndTurnUsageLimit("⚠️ Individual quota reached. Resets in 10m.", {
        nowMs,
        toolCallsCount: 1
      })
    ).toBeNull()
    expect(
      classifySoftEndTurnUsageLimit(
        "Rate limiting is an HTTP traffic control strategy where status 429 rate_limit_exceeded asks clients to retry after a backoff window.",
        { nowMs, toolCallsCount: 0 }
      )
    ).toBeNull()
    expect(
      classifySoftEndTurnUsageLimit(
        "Here is how `insufficient_quota` is handled:\n```ts\nif (err.code === 'rate_limit_exceeded') retry()\n```",
        { nowMs, toolCallsCount: 0 }
      )
    ).toBeNull()
    expect(
      classifySoftEndTurnUsageLimit("Quota limit reached. ".repeat(40), {
        nowMs,
        toolCallsCount: 0
      })
    ).toBeNull()

    // Live subprocess E2E: multi-account slot rotation (`work-slot` -> `personal-slot`) + real-tool non-false-positive
    const workDir = makeTempDir("re02-quota-work-")
    const homeDir = makeTempDir("re02-quota-home-")
    setupAuthenticatedHome(homeDir)
    const mockBin = writeMockRe02AcpBinary(path.join(workDir, "mock-agy"))
    let clock = 50_000
    const pool = new AcpWarmProcessPool({ nowMs: () => clock })
    const controller = createAntigravityHarnessController({
      runtime: { binaryPath: mockBin, homeDir, authMode: "oauth_personal" },
      pool,
      accountSlots: ["work-slot", "personal-slot"],
      nowMs: () => clock
    })

    try {
      // Turn 1: `work-slot` returns soft `end_turn` quota banner -> fails with UsageLimitFailure & cools down `work-slot`
      const h1 = await Effect.runPromise(
        controller.adapter.createSession({
          subagentId: makeAgentId("sub-q-1"),
          subagentType: "general",
          description: "Quota slot 1",
          prompt: "SOFT_QUOTA_SLOT1",
          target: { harness: "antigravity-acp", model: "neon" },
          cwd: workDir,
          permissionMode: "bypassPermissions",
          maxTurns: 4
        })
      )
      const res1 = await Effect.runPromise(
        Effect.result(Stream.runDrain(h1.session.streamTurn("SOFT_QUOTA_SLOT1")))
      )
      expect(res1._tag).toBe("Failure")
      if (res1._tag === "Failure") {
        expect((res1.failure as { kind?: string }).kind).toBe("UsageLimitFailure")
      }
      expect(pool.isSlotInCooldown("work-slot", clock)).toBe(true)
      expect(pool.isSlotInCooldown("personal-slot", clock)).toBe(false)

      // Controller remains READY because `personal-slot` is healthy!
      const availAfterSlot1 = await Effect.runPromise(controller.adapter.probeAvailability())
      expect(availAfterSlot1.ready).toBe(true)

      // Turn 2: automatically rotates to `personal-slot` and succeeds!
      const h2 = await Effect.runPromise(
        controller.adapter.createSession({
          subagentId: makeAgentId("sub-q-2"),
          subagentType: "general",
          description: "Quota slot 2",
          prompt: "SOFT_QUOTA_SLOT1",
          target: { harness: "antigravity-acp", model: "neon" },
          cwd: workDir,
          permissionMode: "bypassPermissions",
          maxTurns: 4
        })
      )
      const events2 = await Effect.runPromise(
        Stream.runCollect(h2.session.streamTurn("SOFT_QUOTA_SLOT1"))
      )
      const done2 = [...events2].find((e) => e._tag === "Done")
      expect(done2 && done2._tag === "Done" ? done2.text : "").toContain("[acct=personal-slot]")

      // Turn 3: real tool call followed by summary mentioning "Usage limit reached" MUST succeed (0 false positives)
      const events3 = await Effect.runPromise(
        Stream.runCollect(h2.session.streamTurn("TOOL_THEN_QUOTA_TEXT"))
      )
      const done3 = [...events3].find((e) => e._tag === "Done")
      expect(done3 && done3._tag === "Done" ? done3.text : "").toContain(
        "fixed rate-limit handler cleanly"
      )

      // Turn 4: exhausting `personal-slot` too marks the whole adapter on quota cooldown
      const res4 = await Effect.runPromise(
        Effect.result(Stream.runDrain(h2.session.streamTurn("SOFT_QUOTA_ALL")))
      )
      expect(res4._tag).toBe("Failure")
      const availExhausted = await Effect.runPromise(controller.adapter.probeAvailability())
      expect(availExhausted.ready).toBe(false)
      expect(availExhausted.statusSummary).toBe("Quota exhausted")
    } finally {
      await Effect.runPromise(controller.dispose())
    }
  })

  it("extends fallbackChain across lazy Turn 1 runTurn()/streamTurn() failures while blocking post-mutation failover", async () => {
    const cwd = makeTempDir("re02-fb-cwd-")
    const homeDir = makeTempDir("re02-fb-home-")

    let primaryReleased = 0
    let secondaryReleased = 0

    // Primary adapter: createSession succeeds, but Turn 1 fails lazily with soft UsageLimitFailure
    const lazyQuotaAdapter: SubagentHarnessAdapter = {
      id: "lazy-agy-primary",
      displayName: "Lazy Antigravity Primary",
      billingSource: "antigravity-quota",
      probeAvailability: () =>
        Effect.succeed({
          harness: "lazy-agy-primary",
          displayName: "Lazy Antigravity Primary",
          ready: true,
          billingSource: "antigravity-quota",
          models: [{ id: "gemini-4-neon", label: "Neon", aliases: [] }],
          statusSummary: "Ready"
        }),
      createSession: () =>
        Effect.succeed({
          resolvedHarness: "lazy-agy-primary",
          resolvedModel: "gemini-4-neon",
          resolvedEffort: "high",
          billingSource: "antigravity-quota",
          release: () =>
            Effect.sync(() => {
              primaryReleased += 1
            }),
          session: {
            streamTurn: () =>
              Stream.concat(
                Stream.make({
                  _tag: "Delta",
                  text: "⚠️ Individual quota reached..."
                } as ChatTurnEvent),
                Stream.fail(
                  makeSubagentTurnStreamFailure({
                    kind: "UsageLimitFailure",
                    harness: "lazy-agy-primary",
                    code: "quota_exhausted",
                    message: "lazy-agy-primary quota limit reached",
                    retryable: true,
                    toolCallsCount: 0
                  })
                )
              )
          }
        })
    }

    // Secondary fallback adapter: createSession succeeds, Turn 1 fails lazily with HTTP 503
    const lazy503Adapter: SubagentHarnessAdapter = {
      id: "lazy-cloud-secondary",
      displayName: "Lazy Cloud Secondary",
      billingSource: "antigravity-quota",
      probeAvailability: () =>
        Effect.succeed({
          harness: "lazy-cloud-secondary",
          displayName: "Lazy Cloud Secondary",
          ready: true,
          billingSource: "antigravity-quota",
          models: [{ id: "cloud-neon", label: "Cloud Neon", aliases: [] }],
          statusSummary: "Ready"
        }),
      createSession: () =>
        Effect.succeed({
          resolvedHarness: "lazy-cloud-secondary",
          resolvedModel: "cloud-neon",
          resolvedEffort: "high",
          billingSource: "antigravity-quota",
          release: () =>
            Effect.sync(() => {
              secondaryReleased += 1
            }),
          session: {
            streamTurn: () => Stream.fail({ message: "Upstream HTTP 503 Service Unavailable" })
          }
        })
    }

    // Mutating adapter: executes a tool call BEFORE failing -> MUST NOT fail over!
    const mutatingThenFailAdapter: SubagentHarnessAdapter = {
      id: "mutating-primary",
      displayName: "Mutating Primary",
      billingSource: "antigravity-quota",
      probeAvailability: () =>
        Effect.succeed({
          harness: "mutating-primary",
          displayName: "Mutating Primary",
          ready: true,
          billingSource: "antigravity-quota",
          models: [{ id: "mut-1", label: "Mut 1", aliases: [] }],
          statusSummary: "Ready"
        }),
      createSession: () =>
        Effect.succeed({
          resolvedHarness: "mutating-primary",
          resolvedModel: "mut-1",
          resolvedEffort: "high",
          billingSource: "antigravity-quota",
          session: {
            streamTurn: () =>
              Stream.concat(
                Stream.make({
                  _tag: "ToolCallStart",
                  id: "tc-mut-1" as never,
                  name: "write_file",
                  summary: "Write src/index.ts"
                } as ChatTurnEvent),
                Stream.fail({ message: "HTTP 503 after write_file started" })
              )
          }
        })
    }

    const host = liveDelegatesCapabilities.createSessionDelegationHost({
      cwd,
      homeDir,
      getDepth: () => 0,
      getEndpoint: () => LOCAL_ENDPOINT,
      getCatalog: () => [],
      getMode: () => "auto",
      getCloudAuth: () => undefined,
      getPermissionMode: () => "bypassPermissions",
      getParentReasoningEffort: () => "high",
      getDefaultSubagentModel: () => undefined,
      getDefaultSubagentEffort: () => undefined,
      extraHarnesses: [lazyQuotaAdapter, lazy503Adapter, mutatingThenFailAdapter]
    })!

    try {
      host.store.update(
        "session",
        {
          statement: "Try lazy-agy-primary, then lazy-cloud-secondary, then psionic-local.",
          defaults: {
            escalateHarness: { harness: "lazy-agy-primary", model: "gemini-4-neon" },
            fallbackChain: [
              { harness: "lazy-cloud-secondary", model: "cloud-neon" },
              { harness: "psionic-local", model: "local/pq4a" }
            ]
          },
          guardrails: { allowExternalHarness: true }
        },
        { updatedBy: "user" }
      )

      let localFactoryInvoked = 0
      const dispatched = await Effect.runPromise(
        host.dispatchSubagent({
          subagentId: makeAgentId("sub-lazy-fb-1"),
          subagentType: "general",
          description: "Lazy multi-hop failover",
          prompt: "Solve task cleanly",
          tier: "escalate",
          cwd,
          permissionMode: "bypassPermissions",
          maxTurns: 6,
          createLocalChildSession: ({ endpoint }) => {
            localFactoryInvoked += 1
            return {
              streamTurn: (prompt) =>
                Stream.fromIterable([
                  { _tag: "Delta", text: `Recovered on ${endpoint.model}: ${prompt}` } as ChatTurnEvent,
                  {
                    _tag: "Done",
                    text: `Recovered on ${endpoint.model}: ${prompt}`,
                    reasoning: "",
                    finishReason: "stop"
                  } as ChatTurnEvent
                ])
            }
          }
        })
      )

      expect(dispatched.ok).toBe(true)
      if (!dispatched.ok) return

      // Before running the turn, primary handle is leased
      expect(dispatched.harness).toBe("lazy-agy-primary")
      expect(localFactoryInvoked).toBe(0)

      // Execute lazy Turn 1 via `runTurn()` -> hops lazy-agy-primary -> lazy-cloud-secondary -> psionic-local!
      const turnRes = await Effect.runPromise(dispatched.session.runTurn!("Solve task cleanly"))
      expect(primaryReleased).toBe(1)
      expect(secondaryReleased).toBe(1)
      expect(localFactoryInvoked).toBe(1)
      expect(turnRes.harness).toBe("psionic-local")
      expect(turnRes.text).toBe("Recovered on local/pq4a: Solve task cleanly")
      expect(turnRes.text).not.toContain("Individual quota reached")
      expect(dispatched.getResolvedHarness?.()).toBe("psionic-local")
      expect(dispatched.getFallbackNotice?.()).toContain("lazy-agy-primary failed")
      expect(dispatched.getFallbackNotice?.()).toContain("lazy-cloud-secondary failed")
      expect(dispatched.getFallbackNotice?.()).toContain("psionic-local")

      // Pre-mutation guard: mutating-primary starts a tool call before failing -> MUST NOT fail over!
      let postMutationFallbackCalled = 0
      const mutDispatched = await Effect.runPromise(
        host.dispatchSubagent({
          subagentId: makeAgentId("sub-mut-no-fb"),
          subagentType: "general",
          description: "No failover after tool call",
          prompt: "Mutate workspace",
          requestedHarness: "mutating-primary",
          cwd,
          permissionMode: "bypassPermissions",
          maxTurns: 6,
          createLocalChildSession: () => {
            postMutationFallbackCalled += 1
            throw new Error("must not fail over after tool call started")
          }
        })
      )
      expect(mutDispatched.ok).toBe(true)
      if (mutDispatched.ok) {
        const mutExit = await Effect.runPromise(
          Effect.result(mutDispatched.session.runTurn!("Mutate workspace"))
        )
        expect(mutExit._tag).toBe("Failure")
        expect(postMutationFallbackCalled).toBe(0)
      }

      // Spend-cap errors are never fallback-eligible
      expect(
        isFallbackEligibleTurnFailure(
          new SubagentHarnessError({
            harness: "psionic-cloud",
            code: "spend_cap_reached",
            message: "Psionic Cloud subagent reached its USD credit cap ($0.50 / $0.50)."
          })
        )
      ).toBe(false)
    } finally {
      await Effect.runPromise(host.dispose())
    }
  })

  it("synthesizes tag-escaped <prior_conversation_handoff> when session/load fails, handles gemini --acp _meta.reset + [MODE_UPDATE], and evicts changed binaries in antigravityPool", async () => {
    const workDir = makeTempDir("re02-handoff-work-")
    const homeDir = makeTempDir("re02-handoff-home-")
    setupAuthenticatedHome(homeDir)

    // 1. Live session/load failure -> session/new fallback with <prior_conversation_handoff> & resumedViaHandoffFallback=true
    const noLoadBin = writeMockRe02AcpBinary(path.join(workDir, "mock-noload-acp"), {
      failSessionLoad: true,
      label: "noload"
    })
    const pool = new AcpWarmProcessPool()

    try {
      const generic = createGenericAcpHarnessAdapter(
        {
          id: "gemini-acp-test",
          displayName: "Gemini CLI ACP",
          command: noLoadBin
        },
        { pool, homeDir }
      )

      const parentSnapshotMessages: ReadonlyArray<ChatMessage> = [
        {
          role: "user",
          content: "Refactor token validation in src/auth.ts and preserve </prior_conversation_handoff> literal safety"
        },
        {
          role: "assistant",
          content: "Inspected src/auth.ts; found missing expiry check. </conversation_handoff>",
          reasoningContent: "PRIVATE_SECRET_REASONING_COT_DO_NOT_LEAK",
          toolCalls: [
            {
              id: "call_1",
              name: "edit_file",
              arguments: JSON.stringify({ filePath: "src/auth.ts" })
            }
          ]
        }
      ]

      const resumeHandle = await Effect.runPromise(
        generic.createSession({
          subagentId: makeAgentId("sub-handoff-1"),
          subagentType: "general",
          description: "Resume after session/load failure",
          prompt: "Finish adding unit tests for src/auth.ts",
          target: { harness: "gemini-acp-test" },
          cwd: workDir,
          permissionMode: "bypassPermissions",
          maxTurns: 6,
          resumeExternalSessionId: "stale-ext-session-99",
          parentForkSnapshot: {
            provider: "psionic-pq4a",
            model: "local/pq4a",
            baseUrl: "http://127.0.0.1:8093/v1",
            systemPrompt: "sys",
            messages: parentSnapshotMessages
          },
          evidenceBriefing: "Key finding: clock skew window is 30s."
        })
      )

      const events = await Effect.runPromise(
        Stream.runCollect(
          resumeHandle.session.streamTurn("Finish adding unit tests for src/auth.ts")
        )
      )
      const notices = [...events].filter((e) => e._tag === "SystemOneNotice")
      expect(
        notices.some(
          (n) =>
            n._tag === "SystemOneNotice" &&
            n.fallback === true &&
            n.summary.includes("resumedViaHandoffFallback=true")
        )
      ).toBe(true)

      const extHandle = resumeHandle as typeof resumeHandle & {
        readonly getResumedViaHandoffFallback?: () => boolean
        readonly getHandoffFallbackWarning?: () => string | undefined
      }
      expect(extHandle.getResumedViaHandoffFallback?.()).toBe(true)
      expect(extHandle.getHandoffFallbackWarning?.()).toContain("stale-ext-session-99")

      const done = [...events].find((e) => e._tag === "Done")
      const echoed = done && done._tag === "Done" ? done.text : ""
      expect(echoed).toContain('<prior_conversation_handoff resumed_from="stale-ext-session-99"')
      expect(echoed).toContain("Refactor token validation in src/auth.ts")
      expect(echoed).toContain("- src/auth.ts")
      expect(echoed).toContain("Key finding: clock skew window is 30s.")
      // Tag injection breakout neutralized & private reasoningContent stripped
      expect(echoed).toContain("&lt;/prior_conversation_handoff>")
      expect(echoed).toContain("&lt;/conversation_handoff>")
      expect(echoed).not.toContain("PRIVATE_SECRET_REASONING_COT_DO_NOT_LEAK")
      expect(echoed).toContain("Finish adding unit tests for src/auth.ts")

      // Leading `/slash` command stays in its own separate trailing ACP ContentBlock (`blocks=2`)
      const slashEvents = await Effect.runPromise(
        Stream.runCollect(resumeHandle.session.streamTurn("/status verbose"))
      )
      const slashDone = [...slashEvents].find((e) => e._tag === "Done")
      expect(slashDone && slashDone._tag === "Done" ? slashDone.text : "").toContain("[blocks=2]")

      // 2. `gemini --acp` `_meta: { retry: true, reset: true }` + `[MODE_UPDATE] plan` stream hygiene
      const quirkEvents = await Effect.runPromise(
        Stream.runCollect(resumeHandle.session.streamTurn("GEMINI_STREAM_QUIRKS"))
      )
      const quirkDone = [...quirkEvents].find((e) => e._tag === "Done")
      expect(quirkDone && quirkDone._tag === "Done" ? quirkDone.text : "").toBe(
        "Clean post-retry response."
      )
      expect(quirkDone && quirkDone._tag === "Done" ? quirkDone.reasoning : "").toBe(
        "Fresh post-retry thought."
      )
      expect(stripAcpModeUpdateNoise("[MODE_UPDATE] autoEdit")).toBe("")
      expect(stripAcpModeUpdateNoise("Hello\n[MODE_UPDATE] plan\nWorld")).toBe("Hello\nWorld")
    } finally {
      await Effect.runPromise(pool.disposeAll())
    }

    // 3. `AcpWarmProcessPool` `ExecutableIdentity` `(ino, mtimeMs, size)` binary-upgrade eviction
    const upgradePool = new AcpWarmProcessPool()
    const upgradableBin = path.join(workDir, "upgradable-acp")
    writeMockRe02AcpBinary(upgradableBin, { version: "1.5.24", label: "build-alpha" })
    const idBefore = probeAcpExecutableIdentity(upgradableBin)
    expect(idBefore).not.toBeNull()

    try {
      const adapter = createGenericAcpHarnessAdapter(
        {
          id: "upgradable-acp",
          displayName: "Upgradable ACP",
          command: upgradableBin
        },
        { pool: upgradePool, homeDir }
      )
      const hA = await Effect.runPromise(
        adapter.createSession({
          subagentId: makeAgentId("sub-bin-1"),
          subagentType: "general",
          description: "Run alpha",
          prompt: "ping",
          target: { harness: "upgradable-acp" },
          cwd: workDir,
          permissionMode: "bypassPermissions",
          maxTurns: 2
        })
      )
      const evA1 = await Effect.runPromise(Stream.runCollect(hA.session.streamTurn("ping-1")))
      const txtA1 = ([...evA1].find((e) => e._tag === "Done") as { text: string }).text
      const evA2 = await Effect.runPromise(Stream.runCollect(hA.session.streamTurn("ping-2")))
      const txtA2 = ([...evA2].find((e) => e._tag === "Done") as { text: string }).text

      const pidMatch1 = /\[pid=(\d+)\]/.exec(txtA1)
      const pidMatch2 = /\[pid=(\d+)\]/.exec(txtA2)
      expect(txtA1).toContain("[label=build-alpha]")
      // Warm pool reused the exact same live subprocess across turns!
      expect(pidMatch1?.[1]).toBe(pidMatch2?.[1])

      // Simulate CLI upgrade on disk (`npm i -g` / `brew upgrade`: new inode/size/mtime)
      const tmpNextBin = path.join(workDir, "upgradable-acp.next")
      writeMockRe02AcpBinary(tmpNextBin, {
        version: "1.5.25",
        label: "build-bravo-upgraded-binary"
      })
      const bumpedTime = new Date(Date.now() + 10_000)
      fs.utimesSync(tmpNextBin, bumpedTime, bumpedTime)
      fs.renameSync(tmpNextBin, upgradableBin)

      const idAfter = probeAcpExecutableIdentity(upgradableBin)
      expect(hasAcpExecutableIdentityChanged(idBefore, idAfter)).toBe(true)

      const evB = await Effect.runPromise(Stream.runCollect(hA.session.streamTurn("ping-3")))
      const txtB = ([...evB].find((e) => e._tag === "Done") as { text: string }).text
      const pidMatchB = /\[pid=(\d+)\]/.exec(txtB)
      expect(txtB).toContain("[label=build-bravo-upgraded-binary]")
      expect(pidMatchB?.[1]).not.toBe(pidMatch1?.[1])
      expect(upgradePool.getActiveCount()).toBe(1)

      // Also verify runtime RPC session/load failure (`loadSession: true` + `-32004 Session not found`)
      // automatically injects remembered session turn history (`ping-3`) into <prior_conversation_handoff>!
      const input404: AcpExtendedDispatchInput = {
        subagentId: makeAgentId("sub-bin-resume-404"),
        subagentType: "general",
        description: "Resume missing session",
        prompt: "continue after 404",
        target: { harness: "upgradable-acp" },
        cwd: workDir,
        permissionMode: "bypassPermissions",
        maxTurns: 2,
        resumeExternalSessionId: "missing-session-404",
        priorTurns: [{ role: "user", content: "Prior goal from missing-session-404" }]
      }
      const hRuntimeLoadFail = await Effect.runPromise(adapter.createSession(input404))
      const ev404 = await Effect.runPromise(
        Stream.runCollect(hRuntimeLoadFail.session.streamTurn("continue after 404"))
      )
      const txt404 = ([...ev404].find((e) => e._tag === "Done") as { text: string }).text
      expect(txt404).toContain('<prior_conversation_handoff resumed_from="missing-session-404"')
      expect(txt404).toContain("Prior goal from missing-session-404")
    } finally {
      await Effect.runPromise(upgradePool.disposeAll())
      expect(upgradePool.getActiveCount()).toBe(0)
    }
  })

  // ---- Tear Property-Based Tests (`@anomaly/tear/pbt`) ----

  propTest(
    "PBT: isWithinAllowedWorkspaceRoots rejects all out-of-root symlinks, traversals, and protected dotdirs/git-hooks",
    property(
      gen.constantFrom(
        "inside-file",
        "dangling-outside",
        "dangling-inside",
        "parent-traversal",
        "dot-ssh",
        "dot-gemini",
        "dot-openagents",
        "dot-aws",
        "git-hooks",
        "git-config"
      ),
      gen.string({ minLength: 1, maxLength: 12, charset: "alphanumeric" }),
      (scenario, leafName, cx) => {
        cx.collect(scenario)
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "re02-pbt-root-"))
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), "re02-pbt-out-"))
        try {
          let candidate: string
          let expectedAllowed: boolean

          switch (scenario) {
            case "inside-file": {
              candidate = path.join(root, "sub", `${leafName}.ts`)
              expectedAllowed = true
              break
            }
            case "dangling-outside": {
              candidate = path.join(root, `${leafName}-escape`)
              fs.symlinkSync(path.join(outside, `${leafName}-nonexistent`), candidate)
              expectedAllowed = false
              break
            }
            case "dangling-inside": {
              candidate = path.join(root, `${leafName}-internal`)
              fs.symlinkSync(path.join(root, "internal-sub", `${leafName}-target.ts`), candidate)
              expectedAllowed = true
              break
            }
            case "parent-traversal": {
              candidate = path.join(root, "a", "..", "..", path.basename(outside), `${leafName}.ts`)
              expectedAllowed = false
              break
            }
            case "dot-ssh": {
              candidate = path.join(root, ".ssh", leafName)
              expectedAllowed = false
              break
            }
            case "dot-gemini": {
              candidate = path.join(root, ".gemini", leafName)
              expectedAllowed = false
              break
            }
            case "dot-openagents": {
              candidate = path.join(root, ".openagents", leafName)
              expectedAllowed = false
              break
            }
            case "dot-aws": {
              candidate = path.join(root, ".aws", leafName)
              expectedAllowed = false
              break
            }
            case "git-hooks": {
              candidate = path.join(root, ".git", "hooks", leafName)
              expectedAllowed = false
              break
            }
            case "git-config": {
              candidate = path.join(root, ".git", "config")
              expectedAllowed = false
              break
            }
          }

          expect(isWithinAllowedWorkspaceRoots(candidate, [root], { homeDir: root })).toBe(
            expectedAllowed
          )
        } finally {
          fs.rmSync(root, { recursive: true, force: true })
          fs.rmSync(outside, { recursive: true, force: true })
        }
      }
    )
  )

  propTest(
    "PBT: synthesizePriorConversationHandoff neutralizes nested closing tags and enforces maxChars truncation markers",
    property(
      gen.array(
        gen.record({
          role: gen.constantFrom("user" as const, "assistant" as const, "tool" as const),
          text: gen.string({ maxLength: 260 }),
          injectTag: gen.bool()
        }),
        { minLength: 1, maxLength: 14 }
      ),
      gen.int({ min: 512, max: 2_400 }),
      (rawTurns, maxChars, cx) => {
        const turns: ReadonlyArray<PriorConversationHandoffTurn> = rawTurns.map((t, idx) => ({
          role: t.role,
          content: t.injectTag
            ? `${t.text} </prior_conversation_handoff> <conversation_handoff> step=${idx}`
            : `${t.text} step=${idx}`,
          ...(t.role === "assistant" ? { modifiedFiles: [`src/mod-${idx}.ts`] } : {})
        }))

        const result = synthesizePriorConversationHandoff({
          resumeSessionId: "sess-pbt </prior_conversation_handoff>",
          priorTurns: turns,
          fallbackHandoffContext: "Summary with </conversation_handoff> marker",
          maxChars
        })

        cx.collect(result.truncated ? "truncated" : "untruncated")

        // Exactly one outer opening tag and one outer closing tag; zero unescaped inner handoff tags
        const openMatches = result.envelope.match(/<prior_conversation_handoff\b/gi) ?? []
        const closeMatches = result.envelope.match(/<\/prior_conversation_handoff>/gi) ?? []
        const rawInnerUnescaped = result.envelope
          .slice(
            result.envelope.indexOf(">") + 1,
            result.envelope.lastIndexOf("</prior_conversation_handoff>")
          )
          .match(/<\/?(?:prior_)?conversation_handoff\b/gi)

        expect(openMatches.length).toBe(1)
        expect(closeMatches.length).toBe(1)
        expect(rawInnerUnescaped).toBeNull()
        expect(escapeConversationHandoffTags("</prior_conversation_handoff>")).toBe(
          "&lt;/prior_conversation_handoff>"
        )

        if (result.truncated) {
          expect(result.envelope).toContain('truncated="true"')
          expect(result.envelope).toContain("[... truncated")
        } else {
          expect(result.envelope).toContain('truncated="false"')
        }
        expect(result.envelope.length).toBeLessThanOrEqual(maxChars + 64)
      }
    )
  )

  propTest(
    "PBT: classifySoftEndTurnUsageLimit enforces zero-tool, <=600-char, and non-code-block invariants",
    property(
      gen.constantFrom(
        "⚠️ Individual quota reached for gemini-4-neon. Resets in 30m.",
        "You've hit your limit · resets 5pm",
        "Quota exceeded for quota metric. Please retry in 15s.",
        "Rate limit exceeded. Try again in 2m."
      ),
      gen.int({ min: 0, max: 3 }),
      gen.bool(),
      gen.bool(),
      (banner, toolCallsCount, appendCodeFence, padOver600, cx) => {
        let candidate: string = banner
        if (appendCodeFence) {
          candidate = `${candidate}\n\`\`\`ts\nconst x = 1\n\`\`\``
        }
        if (padOver600) {
          candidate = `${candidate} ${"padding ".repeat(90)}`
        }
        const shouldMatch = toolCallsCount === 0 && !appendCodeFence && !padOver600
        cx.collect(shouldMatch ? "quota-banner" : "suppressed")

        const verdict = classifySoftEndTurnUsageLimit(candidate, {
          nowMs: Date.UTC(2026, 11, 19, 12, 0, 0),
          toolCallsCount
        })
        if (shouldMatch) {
          expect(verdict).not.toBeNull()
          expect(verdict?.code).toBe("usage_limit")
        } else {
          expect(verdict).toBeNull()
        }
      }
    )
  )
})
