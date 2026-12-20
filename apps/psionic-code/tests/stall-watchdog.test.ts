import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { cloudCapabilities } from "#capabilities/cloud"
import { BUILTIN_COMMAND_HANDLERS } from "../src/chat/commandRegistry.ts"
import { ChatTurnEvent, type ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  DEFAULT_LEVEL3_MAX_UNSTEERED_ROUNDS,
  StallWatchdog,
  normalizeConfiguredRoundCeiling,
  normalizeTimeoutTarget
} from "../src/chat/stallWatchdog.ts"
import { DEFAULT_MAX_GOAL_CONTINUATIONS } from "../src/chat/goalMode.ts"
import { parseCliArgs, buildCliSettingsContext } from "../src/cliArgs.ts"
import { readPsionicEnvOverrides, loadSettingsCascade } from "../src/runtime/settingsCascade.ts"
import { DEFAULT_MAX_ENGINE_ROUNDS } from "@openagentsinc/agent/psionic-engine/index.ts"
import { createSessionTranscript, parseSessionFile } from "../src/chat/transcript.ts"
import {
  computeLineHash,
  createDefaultWorkspaceTools,
  type WorkspaceTool
} from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const payload = [...chunks.map((c) => `data: ${c}\n\n`), "data: [DONE]\n\n"].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const mockLocalEndpoint: ChatEndpoint = {
  provider: "openai",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

describe("Stall-Triggered Advisor Watchdog & Runaway-Turn Circuit Breaker (#14887 / OMP-04)", () => {
  it("replays 0138587e 6x dedup-block trace: triggers Level 1 after 2nd dedup block and Level 3 clean pause at 4th (never grinding to forcedSynthesis)", async () => {
    const ws = makeTempDir("psionic-watchdog-0138587e-")
    for (let i = 1; i <= 10; i += 1) {
      fs.writeFileSync(path.join(ws, `file_${i}.ts`), `export const v_${i} = ${i}\n`, "utf8")
    }

    const transcript = createSessionTranscript({
      cwd: ws,
      endpoint: mockLocalEndpoint,
      sessionsDir: path.join(ws, ".sessions")
    })!

    const session = new ChatSession(
      mockLocalEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      ws,
      transcript,
      {
        permissionMode: "bypassPermissions",
        bare: true,
        decisionSettings: { enabled: false }
      }
    )

    let chatCalls = 0
    const seenPromptBodies: Array<string> = []
    const fetchImpl: typeof fetch = async (_input, init) => {
      chatCalls += 1
      seenPromptBodies.push(typeof init?.body === "string" ? init.body : "")
      // Exact `0138587e` pattern: each round pairs a fresh read (`file_${chatCalls}.ts`, so
      // `allDeduped` is false!) with the same repeated `grep` call, which previously escaped
      // `allDeduped` and ground through 6+ `Duplicate tool call` blocks until `forcedSynthesis=true`.
      if (chatCalls <= 8) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_fresh_read_${chatCalls}`,
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ filePath: `file_${chatCalls}.ts` })
                      }
                    },
                    {
                      index: 1,
                      id: `call_dup_${chatCalls}`,
                      type: "function",
                      function: {
                        name: "grep",
                        arguments: JSON.stringify({ pattern: "nonexistent_token_0138587e" })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          })
        ])
      }
      return makeSseResponse([
        JSON.stringify({
          choices: [{ delta: { content: "Should never reach round 9." }, finish_reason: "stop" }]
        })
      ])
    }

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("Investigate nonexistent_token_0138587e", { fetchImpl })
        )
      )
    )
    await transcript.flush()

    // Round 1 executes grep; Rounds 2, 3, 4, 5 are dedup blocks #1, #2 (Level 1), #3 (Level 2), #4 (Level 3 pause!)
    // Total LLM calls MUST be 5 (never 7+ and never forcedSynthesis `tool_choice: "none"`)
    expect(chatCalls).toBe(5)

    // After 2nd dedup block (Round 3 -> seen in Round 4 prompt body `seenPromptBodies[3]`), Level 1 `<stall_watchdog_intervention level="1"` was injected!
    expect(
      seenPromptBodies.some((b) =>
        b.includes('<stall_watchdog_intervention level=\\"1\\" reason=\\"consecutive_dedup_blocks\\">')
      )
    ).toBe(true)

    const doneEv = events.find((e) => ChatTurnEvent.guards.Done(e))
    expect(doneEv).toBeDefined()
    if (doneEv && ChatTurnEvent.guards.Done(doneEv)) {
      expect(doneEv.text).toContain("Watchdog Checkpoint — Turn Paused")
      expect(doneEv.text).toContain("4 consecutive duplicate tool-call blocks")
    }

    const loaded = parseSessionFile(transcript.filePath)
    expect(loaded).toBeDefined()
    expect(loaded!.watchdogInterventions).toBeDefined()
    const levels = loaded!.watchdogInterventions!.map((w) => w.level)
    expect(levels).toContain(1)
    expect(levels).toContain(3)

    // Verify assistant_turn in JSONL has `forcedSynthesis: false`
    const rawLines = fs
      .readFileSync(transcript.filePath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { readonly type: string; readonly forcedSynthesis?: boolean })
    const assistantRecord = rawLines.find((r) => r.type === "assistant_turn")
    expect(assistantRecord?.forcedSynthesis).toBe(false)
  })

  it("replays f02358fc 2 consecutive Vitest timeouts (180s -> 35s): triggers Level 1 targeted isolation & quarantines retries until file edit", async () => {
    expect(
      normalizeTimeoutTarget("bash", JSON.stringify({ command: "timeout 180 pnpm vitest run --testTimeout=180000" }))
    ).toBe(
      normalizeTimeoutTarget("bash", JSON.stringify({ command: "timeout 35 pnpm vitest run --testTimeout 35000" }))
    )

    const ws = makeTempDir("psionic-watchdog-timeout-")
    const targetFile = path.join(ws, "hanging.test.ts")
    fs.writeFileSync(targetFile, "export const hang = true\n", "utf8")

    let bashInvocations = 0
    const baseTools = createDefaultWorkspaceTools().filter((t) => t.name !== "bash")
    const mockTimeoutBash: WorkspaceTool = {
      name: "bash",
      description: "Run shell command",
      parameters: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"]
      },
      readOnly: false,
      origin: "builtin",
      concurrencySafe: false,
      destructive: true,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => true,
      summarizeArgs: (raw) => raw.slice(0, 60),
      executeRaw: (raw) =>
        Effect.sync(() => {
          bashInvocations += 1
          const parsed = JSON.parse(raw) as { readonly command: string }
          if (parsed.command.includes("hanging-single.test.ts")) {
            return { ok: true, mutated: false, preview: "exit 0", content: "PASS hanging-single.test.ts" }
          }
          const ms = bashInvocations === 1 ? 180_000 : 35_000
          return {
            ok: false,
            mutated: false,
            preview: `timed out after ${ms}ms`,
            content: `Command timed out after ${ms}ms running Vitest suite.`
          }
        })
    }

    const session = new ChatSession(
      mockLocalEndpoint,
      undefined,
      [],
      "local",
      undefined,
      [...baseTools, mockTimeoutBash],
      ws,
      undefined,
      {
        permissionMode: "bypassPermissions",
        bare: true,
        decisionSettings: { enabled: false }
      }
    )

    let step = 0
    const requestBodies: Array<string> = []
    const fetchImpl: typeof fetch = async (_input, init) => {
      step += 1
      requestBodies.push(typeof init?.body === "string" ? init.body : "")
      if (step === 1) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_t1",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({ command: "timeout 180 pnpm vitest run" })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      if (step === 2) {
        // 2nd timeout on same Vitest target (with 35s wrapper) -> MUST trigger Level 1 pivot!
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_t2",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({ command: "timeout 35 pnpm vitest run" })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      if (step === 3) {
        // Stubbornly tries 3rd time before editing -> quarantined immediately without invoking bash!
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_t3_blocked",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({ command: "timeout 20 pnpm vitest run" })
                      }
                    },
                    {
                      index: 1,
                      id: "call_read_file",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ filePath: "hanging.test.ts" })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      if (step === 4) {
        // Model edits hanging.test.ts -> lifts quarantine!
        const anchor1 = `1#${computeLineHash("export const hang = true")}`
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_edit_fix",
                      type: "function",
                      function: {
                        name: "edit",
                        arguments: JSON.stringify({
                          filePath: "hanging.test.ts",
                          edits: [
                            {
                              startAnchor: anchor1,
                              op: "replace",
                              content: "export const hang = false"
                            }
                          ]
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      if (step === 5) {
        // Runs targeted single test file after edit -> succeeds!
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_targeted_ok",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({
                          command: "timeout 30 pnpm vitest run hanging-single.test.ts"
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      return makeSseResponse([
        JSON.stringify({ choices: [{ delta: { content: "Isolated and fixed hanging test." } }] })
      ])
    }

    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Fix hanging Vitest suite", { fetchImpl }))
    )

    // Step 3's stubborn retry was blocked by quarantine, so bash only ran on steps 1, 2, and 5!
    expect(bashInvocations).toBe(3)
    expect(requestBodies[2]).toContain("repeated_timeout_target")
    expect(requestBodies[2]).toContain("isolate a single targeted test file")
    expect(requestBodies[3]).toContain("Stall watchdog blocked repeated command")
  })

  it("incurs zero extra LLM calls and zero interventions on healthy 15-round forward-progress turns", async () => {
    const ws = makeTempDir("psionic-watchdog-healthy-")
    fs.writeFileSync(path.join(ws, "app.ts"), "export const step = 0\n", "utf8")

    const transcript = createSessionTranscript({
      cwd: ws,
      endpoint: mockLocalEndpoint,
      sessionsDir: path.join(ws, ".sessions")
    })!

    const session = new ChatSession(
      mockLocalEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      ws,
      transcript,
      {
        permissionMode: "bypassPermissions",
        bare: true,
        decisionSettings: { enabled: false }
      }
    )

    let llmCalls = 0
    const fetchImpl: typeof fetch = async () => {
      llmCalls += 1
      if (llmCalls === 1) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_h_read",
                      type: "function",
                      function: { name: "read", arguments: JSON.stringify({ filePath: "app.ts" }) }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      if (llmCalls >= 2 && llmCalls <= 15) {
        const prevVal = llmCalls - 2
        const nextVal = llmCalls - 1
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_h_edit_${llmCalls}`,
                      type: "function",
                      function: {
                        name: "edit",
                        arguments: JSON.stringify({
                          filePath: "app.ts",
                          oldString: `export const step = ${prevVal}`,
                          newString: `export const step = ${nextVal}`
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      return makeSseResponse([
        JSON.stringify({ choices: [{ delta: { content: "All 15 forward-progress rounds done." } }] })
      ])
    }

    const events = Array.from(
      await Effect.runPromise(Stream.runCollect(session.streamTurn("Apply 14 sequential edits", { fetchImpl })))
    )
    await transcript.flush()

    // Exact 16 model calls (1 read + 14 edits + 1 final reply): ZERO advisor/extra calls!
    expect(llmCalls).toBe(16)
    expect(
      events.some(
        (e) => ChatTurnEvent.guards.SystemOneNotice(e) && e.component === "stall_watchdog"
      )
    ).toBe(false)

    const loaded = parseSessionFile(transcript.filePath)
    expect(loaded?.watchdogInterventions).toBeUndefined()
  })

  it("routes Level 2 cloud advisor strictly through OpenAgents API (/api/v1), stays 100% cloud-free in --local mode, and supports /continue", async () => {
    const observedAdvisorUrls: Array<{ readonly url: string; readonly auth: string | null }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const headers = new Headers(init?.headers)
      observedAdvisorUrls.push({ url, auth: headers.get("authorization") })
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  "- Read failing assertion in src/auth.ts\n- Edit token check directly\n- Run targeted vitest file with timeout 30"
              }
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const fakeCloudAuth = {
      origin: "https://oa-advisor-gateway.example.test",
      accountId: "acc_1",
      email: "dev@example.test",
      label: "Test",
      accessToken: "oa_advisor_tok",
      authKind: "api-key" as const
    }

    // 1. `--local` mode: 0 network calls even when `cloudAuth` is passed; returns deterministic local self-critique
    const localWatchdog = new StallWatchdog({ level2RoundsSinceProgress: 2 })
    await localWatchdog.evaluateRound({
      round: 0,
      userGoal: "fix auth",
      results: [
        {
          effectiveName: "read",
          effectiveRawArgs: '{"filePath":"a.ts"}',
          summary: "a.ts",
          ok: true,
          deduped: false,
          mutated: false,
          preview: "10 lines",
          content: "1#aa | const a = 1",
          durationMs: 5
        }
      ],
      mode: "local",
      activeEndpoint: mockLocalEndpoint,
      cloudAuth: fakeCloudAuth,
      fetchImpl: mockFetch
    })
    const localL2 = await localWatchdog.evaluateRound({
      round: 1,
      userGoal: "fix auth",
      results: [
        {
          effectiveName: "read",
          effectiveRawArgs: '{"filePath":"b.ts"}',
          summary: "b.ts",
          ok: true,
          deduped: false,
          mutated: false,
          preview: "10 lines",
          content: "1#bb | const b = 2",
          durationMs: 5
        }
      ],
      mode: "local",
      activeEndpoint: mockLocalEndpoint,
      cloudAuth: fakeCloudAuth,
      fetchImpl: mockFetch
    })
    expect(localL2.action).toBe("inject")
    if (localL2.action === "inject") {
      expect(localL2.level).toBe(2)
      expect(localL2.injectedBlock).toContain("<stall_watchdog_intervention level=\"2\"")
    }
    expect(observedAdvisorUrls).toHaveLength(0)

    // 2. Cloud mode (`cloudCapabilities.cloudEnabled`): routes strictly via `${origin}/api/v1/chat/completions`
    if (cloudCapabilities.cloudEnabled) {
      const cloudWatchdog = new StallWatchdog({ level2RoundsSinceProgress: 1 })
      const cloudL2 = await cloudWatchdog.evaluateRound({
        round: 0,
        userGoal: "fix auth",
        results: [
          {
            effectiveName: "bash",
            effectiveRawArgs: '{"command":"pnpm test"}',
            summary: "pnpm test",
            ok: false,
            deduped: false,
            mutated: false,
            preview: "exit 1",
            content: "FAIL src/auth.test.ts",
            durationMs: 120
          }
        ],
        mode: "auto",
        activeEndpoint: mockLocalEndpoint,
        cloudAuth: fakeCloudAuth,
        fetchImpl: mockFetch
      })
      expect(cloudL2.action).toBe("inject")
      if (cloudL2.action === "inject") {
        expect(cloudL2.level).toBe(2)
        expect(cloudL2.injectedBlock).toContain("Read failing assertion in src/auth.ts")
      }
      expect(observedAdvisorUrls).toHaveLength(1)
      expect(observedAdvisorUrls[0]!.url).toBe(
        "https://oa-advisor-gateway.example.test/api/v1/chat/completions"
      )
      expect(observedAdvisorUrls[0]!.auth).toBe("Bearer oa_advisor_tok")
      expect(observedAdvisorUrls[0]!.url).not.toContain("googleapis.com")
    }

    // 3. `/continue` slash command produces continuation prompt & resets budget on steering
    localWatchdog.resetOnUserSteering(2)
    expect(localWatchdog.snapshot(2).unsteeredRounds).toBe(0)
    expect(localWatchdog.snapshot(2).level2Fired).toBe(false)

    const action = BUILTIN_COMMAND_HANDLERS.continue!(
      "narrow to auth.test.ts",
      "/continue narrow to auth.test.ts",
      {} as never,
      {} as never
    )
    expect(action).toEqual({
      kind: "prompt",
      prompt:
        "Continue from the previous checkpoint with a fresh watchdog budget: narrow to auth.test.ts"
    })
  })

  it("defaults all round/continuation ceilings to Infinity (never stopping at 60 unsteered rounds or across 8+ edit-interleaved compactions) while honoring CLI/env/settings overrides", async () => {
    expect(DEFAULT_LEVEL3_MAX_UNSTEERED_ROUNDS).toBe(Number.POSITIVE_INFINITY)
    expect(DEFAULT_MAX_ENGINE_ROUNDS).toBe(Number.POSITIVE_INFINITY)
    expect(DEFAULT_MAX_GOAL_CONTINUATIONS).toBe(Number.POSITIVE_INFINITY)
    expect(normalizeConfiguredRoundCeiling(undefined)).toBe(Number.POSITIVE_INFINITY)
    expect(normalizeConfiguredRoundCeiling(null)).toBe(Number.POSITIVE_INFINITY)
    expect(normalizeConfiguredRoundCeiling(0)).toBe(Number.POSITIVE_INFINITY)
    expect(normalizeConfiguredRoundCeiling("infinite")).toBe(Number.POSITIVE_INFINITY)
    expect(normalizeConfiguredRoundCeiling("unlimited")).toBe(Number.POSITIVE_INFINITY)
    expect(normalizeConfiguredRoundCeiling(120)).toBe(120)

    // 1. Run 85 unsteered rounds + 8 mid-turn compactions with forward file edits -> NEVER pauses!
    const defaultWatchdog = new StallWatchdog()
    for (let r = 0; r < 85; r += 1) {
      if (r > 0 && r % 10 === 0) {
        defaultWatchdog.recordCompaction()
      }
      const decision = await defaultWatchdog.evaluateRound({
        round: r,
        userGoal: "Implement full multi-package feature without stopping",
        results: [
          {
            effectiveName: "edit",
            effectiveRawArgs: JSON.stringify({ filePath: `src/mod_${r % 5}.ts` }),
            summary: `src/mod_${r % 5}.ts`,
            ok: true,
            deduped: false,
            mutated: true,
            preview: "1 replacement",
            content: "Applied edit.",
            durationMs: 8
          }
        ],
        mode: "local",
        activeEndpoint: mockLocalEndpoint
      })
      expect(decision.action).toBe("none")
    }
    expect(defaultWatchdog.snapshot(85).unsteeredRounds).toBe(85)
    expect(defaultWatchdog.snapshot(85).midTurnCompactions).toBe(0)

    // 2. pauseOnStall: false prevents Level 3 pause even on 4 consecutive dedup blocks
    const nonPausingWatchdog = new StallWatchdog({ pauseOnStall: false })
    for (let r = 0; r < 6; r += 1) {
      const dec = await nonPausingWatchdog.evaluateRound({
        round: r,
        userGoal: "keep going",
        results: [
          {
            effectiveName: "grep",
            effectiveRawArgs: '{"pattern":"dup"}',
            summary: "dup",
            ok: false,
            deduped: true,
            mutated: false,
            preview: "dup",
            content: "Duplicate tool call blocked",
            durationMs: 1
          }
        ],
        mode: "local",
        activeEndpoint: mockLocalEndpoint
      })
      expect(dec.action).not.toBe("pause")
    }

    // 3. Explicit CLI flags (--max-rounds, --max-continuations) & env overrides (PSIONIC_*)
    const parsedInf = parseCliArgs(["--max-rounds", "infinite", "--max-continuations", "0", "-p", "go"])
    expect(parsedInf.maxRounds).toBe(Number.POSITIVE_INFINITY)
    expect(parsedInf.maxContinuations).toBe(Number.POSITIVE_INFINITY)

    const parsedFinite = parseCliArgs(["--max-rounds", "250", "--max-continuations", "500", "-p", "go"])
    expect(parsedFinite.maxRounds).toBe(250)
    expect(parsedFinite.maxContinuations).toBe(500)
    const cliCtx = buildCliSettingsContext(parsedFinite, { env: {} })
    expect(cliCtx.cliFlags?.maxToolRounds).toBe(250)
    expect(cliCtx.cliFlags?.maxUnsteeredRounds).toBe(250)
    expect(cliCtx.cliFlags?.maxContinuations).toBe(500)

    const envOverrides = readPsionicEnvOverrides({
      PSIONIC_MAX_TOOL_ROUNDS: "infinite",
      PSIONIC_MAX_UNSTEERED_ROUNDS: "150",
      PSIONIC_STALL_WATCHDOG: "0",
      PSIONIC_STALL_WATCHDOG_PAUSE: "false"
    })
    expect(envOverrides.maxToolRounds).toBe("infinite")
    expect(envOverrides.maxUnsteeredRounds).toBe(150)
    expect(envOverrides.stallWatchdogEnabled).toBe(false)
    expect(envOverrides.stallWatchdogPauseOnStall).toBe(false)

    const ws = makeTempDir("psionic-watchdog-settings-")
    const cfgDir = path.join(ws, "cfg")
    fs.mkdirSync(cfgDir, { recursive: true })
    fs.writeFileSync(
      path.join(cfgDir, "settings.json"),
      JSON.stringify({
        maxToolRounds: "infinite",
        stallWatchdog: { enabled: false, pauseOnStall: false, maxUnsteeredRounds: null }
      }),
      "utf8"
    )
    const resolved = loadSettingsCascade({ cwd: ws, configDir: cfgDir, env: {} })
    expect(resolved.settings.maxToolRounds).toBe("infinite")
    expect(resolved.settings.stallWatchdog?.enabled).toBe(false)
    expect(resolved.settings.stallWatchdog?.pauseOnStall).toBe(false)
  })
})
