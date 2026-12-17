import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { afterEach, describe, expect, it } from "vitest"
import { makeAcpClient, makeMemoryAcpTransportPair } from "@openagentsinc/effect-acp"
import { buildProfileCompileArgs } from "../scripts/build-npm.ts"
import { verifyLocalBundle } from "../scripts/verify-local-bundle.ts"
import type { PreferenceThemeName } from "../src/chat/preferences.ts"
import { isRemoteFeatureEnabled } from "../src/features.ts"
import {
  buildCliSettingsContext,
  main,
  matchesCliDebugFilter,
  parseCliArgs,
  resolveEffectiveSystemPrompt,
  runCli,
  writeCliDebugLog
} from "../src/cli.ts"
import { createPsionicAcpServer } from "../src/modes/acp.ts"
import {
  SUPPORTED_COMPLETION_SHELLS,
  V02_CLI_FLAGS,
  generateShellCompletion
} from "../src/modes/completionCli.ts"
import { HeadlessJsonResultSchema, runHeadlessPrompt } from "../src/modes/headless.ts"
import {
  clearActiveCliSettingsContext,
  setActiveCliSettingsContext
} from "../src/runtime/settingsCascade.ts"

const tempDirs: Array<string> = []
const SAVED_ENV_KEYS = [
  "PSIONIC_VERBOSE",
  "PSIONIC_DEBUG",
  "PSIONIC_DEBUG_TO_STDERR",
  "PSIONIC_DEBUG_FILE",
  "PSIONIC_APPEND_SYSTEM_PROMPT"
] as const
const initialEnvSnapshot: Record<string, string | undefined> = Object.fromEntries(
  SAVED_ENV_KEYS.map((k) => [k, process.env[k]])
)

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const lines = [...chunks.map((c) => `data: ${c}\n\n`), "data: [DONE]\n\n"].join("")
  return new Response(lines, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

afterEach(() => {
  clearActiveCliSettingsContext()
  for (const key of SAVED_ENV_KEYS) {
    const orig = initialEnvSnapshot[key]
    if (orig === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = orig
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("RC-06 — CLI Entrypoint, Headless --json-schema, ACP Plan Guard & Purity", () => {
  it("RC-B06: fails closed with exit code 2 for gated remote subcommands without leaking forbidden strings into the v0.2 bundle", async () => {
    const gatedList = isRemoteFeatureEnabled()
      ? []
      : ["self-hosted-runner", "remote-control", "rc", "bridge"]
    if (isRemoteFeatureEnabled()) {
      expect(parseCliArgs(["self-hosted-runner", "--url", "https://example.com"]).mode).toBe(
        "self-hosted-runner"
      )
    }
    for (const gatedCmd of gatedList) {
      const parsed = parseCliArgs([gatedCmd, "--url", "https://example.com"])
      expect(parsed.mode).toBe("error")
      expect(parsed.error).toContain(
        `${gatedCmd} is not included in Psionic Code v0.2 (local Psionic build).`
      )

      const fast = runCli([gatedCmd])
      expect(fast.exitCode).toBe(2)
      expect(fast.stdout).toBe("")
      expect(fast.stderr).toContain(
        `${gatedCmd} is not included in Psionic Code v0.2 (local Psionic build).`
      )

      let stderrOut = ""
      let stdoutOut = ""
      const origErr = process.stderr.write.bind(process.stderr)
      const origOut = process.stdout.write.bind(process.stdout)
      process.stderr.write = ((chunk: string | Uint8Array) => {
        stderrOut += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
        return true
      }) as typeof process.stderr.write
      process.stdout.write = ((chunk: string | Uint8Array) => {
        stdoutOut += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
        return true
      }) as typeof process.stdout.write

      try {
        const code = await main([gatedCmd])
        expect(code).toBe(2)
      } finally {
        process.stderr.write = origErr
        process.stdout.write = origOut
      }
      expect(stdoutOut).toBe("")
      expect(stderrOut).toContain(
        `${gatedCmd} is not included in Psionic Code v0.2 (local Psionic build).`
      )
    }

    // Prove Layer 1 (metafile graph) and Layer 2 (JS string scan) stay 100% clean
    const outDir = makeTempDir("psionic-rc06-purity-")
    const receipt = verifyLocalBundle({ outDir, skipBinaryLayers: true })
    expect(receipt.layer1.ok).toBe(true)
    expect(receipt.layer1.forbiddenModulesFound).toEqual([])
    expect(receipt.layer2.ok).toBe(true)
    expect(receipt.layer2.forbiddenStringsFound).toEqual([])
    expect(receipt.ok).toBe(true)
  })

  it("RC-B18: accepts all 8 --theme presets and --subagent-effort max (-> xhigh) in both space and = forms", () => {
    const allThemes: ReadonlyArray<PreferenceThemeName> = [
      "dark",
      "light",
      "dark-daltonized",
      "light-daltonized",
      "dark-ansi",
      "light-ansi",
      "none",
      "auto"
    ]

    for (const theme of allThemes) {
      const pSpace = parseCliArgs(["--theme", theme])
      expect(pSpace.mode).toBe("tui")
      expect(pSpace.themeName).toBe(theme)

      const pEq = parseCliArgs([`--theme=${theme.toUpperCase()}`])
      expect(pEq.mode).toBe("tui")
      expect(pEq.themeName).toBe(theme)
    }

    expect(parseCliArgs(["--theme", "solarized"]).mode).toBe("error")
    expect(parseCliArgs(["--theme=monokai"]).mode).toBe("error")

    const subMaxSpace = parseCliArgs(["--subagent-effort", "max"])
    expect(subMaxSpace.mode).toBe("tui")
    expect(subMaxSpace.subagentEffort).toBe("xhigh")

    const subMaxEq = parseCliArgs(["--subagent-effort=MAX"])
    expect(subMaxEq.mode).toBe("tui")
    expect(subMaxEq.subagentEffort).toBe("xhigh")

    const subInheritEq = parseCliArgs(["--subagent-effort=inherit"])
    expect(subInheritEq.mode).toBe("tui")
    expect(subInheritEq.subagentEffort).toBe("inherit")

    expect(parseCliArgs(["--subagent-effort", "ultra"]).mode).toBe("error")
    expect(parseCliArgs(["--subagent-effort=ultra"]).mode).toBe("error")
  })

  it("RC-B18: applies --append-system-prompt exactly once both alone and alongside --system-prompt", async () => {
    const cwd = makeTempDir("psionic-rc06-sysprompt-ws-")
    const homeDir = makeTempDir("psionic-rc06-sysprompt-home-")
    const baseUrl = "http://127.0.0.1:8093/v1"
    const seenSystemPrompts: Array<string> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }), { status: 200 })
      }
      if (url.endsWith("/props") || url.endsWith("/health")) {
        return new Response(JSON.stringify({ ok: true, status: "ok", n_ctx: 65536 }), {
          status: 200
        })
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
      }
      const sys = body.messages?.find((m) => m.role === "system")?.content ?? ""
      seenSystemPrompts.push(sys)
      return makeSseResponse([
        JSON.stringify({
          choices: [{ delta: { content: "ack" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 40, completion_tokens: 4 }
        })
      ])
    }

    const countOccurrences = (haystack: string, needle: string): number =>
      haystack.split(needle).length - 1

    // 1. Both --system-prompt and --append-system-prompt via CLI settings context + baseSystemPrompt
    const rawBoth = parseCliArgs([
      "-p",
      "hello",
      "--system-prompt",
      "BASE_ONLY_ONCE_RC06",
      "--append-system-prompt",
      "APPEND_ONLY_ONCE_RC06"
    ])
    const resolvedBoth = await resolveEffectiveSystemPrompt(rawBoth, cwd)
    expect(resolvedBoth.ok).toBe(true)
    if (!resolvedBoth.ok) return

    setActiveCliSettingsContext(
      buildCliSettingsContext(rawBoth, {
        env: {},
        resolvedAppendSystemPrompt: resolvedBoth.appendSystemPrompt
      })
    )
    const rcBoth = await runHeadlessPrompt({
      prompt: "hello",
      cwd,
      homeDir,
      baseUrl,
      mode: "local",
      model: "qwen4-35b-a3b",
      systemPrompt: resolvedBoth.baseSystemPrompt,
      appendSystemPrompt: resolvedBoth.appendSystemPrompt,
      noSessionPersistence: true,
      enforceWorkspaceTrust: false,
      installSignalHandlers: false,
      fetchImpl: mockFetch,
      writeStdout: () => {},
      writeStderr: () => {}
    })
    expect(rcBoth).toBe(0)
    expect(countOccurrences(seenSystemPrompts[0] ?? "", "BASE_ONLY_ONCE_RC06")).toBe(1)
    expect(countOccurrences(seenSystemPrompts[0] ?? "", "APPEND_ONLY_ONCE_RC06")).toBe(1)

    // 2. Also guard if a caller passes pre-concatenated `resolvedBoth.systemPrompt` directly
    const rcPreConcat = await runHeadlessPrompt({
      prompt: "hello again",
      cwd,
      homeDir,
      baseUrl,
      mode: "local",
      model: "qwen4-35b-a3b",
      systemPrompt: resolvedBoth.systemPrompt,
      appendSystemPrompt: resolvedBoth.appendSystemPrompt,
      noSessionPersistence: true,
      enforceWorkspaceTrust: false,
      installSignalHandlers: false,
      fetchImpl: mockFetch,
      writeStdout: () => {},
      writeStderr: () => {}
    })
    expect(rcPreConcat).toBe(0)
    expect(countOccurrences(seenSystemPrompts[1] ?? "", "BASE_ONLY_ONCE_RC06")).toBe(1)
    expect(countOccurrences(seenSystemPrompts[1] ?? "", "APPEND_ONLY_ONCE_RC06")).toBe(1)

    // 3. --append-system-prompt alone (no --system-prompt)
    clearActiveCliSettingsContext()
    const rawAppendOnly = parseCliArgs(["-p", "hello", "--append-system-prompt", "SOLO_APPEND_RC06"])
    const resolvedSolo = await resolveEffectiveSystemPrompt(rawAppendOnly, cwd)
    expect(resolvedSolo.ok).toBe(true)
    if (!resolvedSolo.ok) return
    setActiveCliSettingsContext(
      buildCliSettingsContext(rawAppendOnly, {
        env: {},
        resolvedAppendSystemPrompt: resolvedSolo.appendSystemPrompt
      })
    )
    const rcSolo = await runHeadlessPrompt({
      prompt: "hello",
      cwd,
      homeDir,
      baseUrl,
      mode: "local",
      model: "qwen4-35b-a3b",
      systemPrompt: resolvedSolo.baseSystemPrompt,
      appendSystemPrompt: resolvedSolo.appendSystemPrompt,
      noSessionPersistence: true,
      enforceWorkspaceTrust: false,
      installSignalHandlers: false,
      fetchImpl: mockFetch,
      writeStdout: () => {},
      writeStderr: () => {}
    })
    expect(rcSolo).toBe(0)
    expect(countOccurrences(seenSystemPrompts[2] ?? "", "SOLO_APPEND_RC06")).toBe(1)
  })

  it("RC-B18: wires --verbose and writeCliDebugLog category filtering to file and/or stderr without touching stdout", async () => {
    const verboseParsed = parseCliArgs(["--verbose"])
    const ctx = buildCliSettingsContext(verboseParsed, { env: {} })
    expect(ctx.cliFlags?.["verbose"]).toBe(true)
    expect(ctx.cliFlags?.["verboseTranscript"]).toBe(true)

    expect(matchesCliDebugFilter("startup", "*")).toBe(true)
    expect(matchesCliDebugFilter("session", "startup,session,!turn")).toBe(true)
    expect(matchesCliDebugFilter("turn", "startup,session,!turn")).toBe(false)
    expect(matchesCliDebugFilter("turn", "*,!turn")).toBe(false)
    expect(matchesCliDebugFilter("mcp", "startup,session")).toBe(false)

    const tmpDir = makeTempDir("psionic-rc06-debug-")
    const debugFile = path.join(tmpDir, "logs", "psi-debug.log")
    process.env["PSIONIC_DEBUG"] = "headless,session,!turn"
    process.env["PSIONIC_DEBUG_FILE"] = debugFile

    // Non-headless without PSIONIC_DEBUG_TO_STDERR writes ONLY to file (not stderr, never stdout)
    let nonHeadlessErr = ""
    writeCliDebugLog("session", "tui-session-ready", {
      headless: false,
      writeStderr: (c) => {
        nonHeadlessErr += c
      }
    })
    expect(nonHeadlessErr).toBe("")
    expect(fs.readFileSync(debugFile, "utf8")).toContain("[debug:session] tui-session-ready")

    // Headless run emits filtered debug lines to both PSIONIC_DEBUG_FILE and stderr, with clean stdout
    let stdoutOut = ""
    let stderrOut = ""
    const rc = await runHeadlessPrompt({
      prompt: "say pong",
      cwd: tmpDir,
      homeDir: tmpDir,
      baseUrl: "http://127.0.0.1:8093/v1",
      mode: "local",
      model: "qwen4-35b-a3b",
      noSessionPersistence: true,
      enforceWorkspaceTrust: false,
      installSignalHandlers: false,
      writeStdout: (c) => {
        stdoutOut += c
      },
      writeStderr: (c) => {
        stderrOut += c
      },
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }), { status: 200 })
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "pong" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 20, completion_tokens: 4 }
          })
        ])
      }
    })

    expect(rc).toBe(0)
    expect(stdoutOut.trim()).toBe("pong")
    expect(stdoutOut).not.toContain("[debug:")
    expect(stderrOut).toContain("[debug:headless] starting headless run")
    expect(stderrOut).toContain("[debug:session] initialized headless session")
    expect(stderrOut).not.toContain("[debug:turn]")
    const fileText = fs.readFileSync(debugFile, "utf8")
    expect(fileText).toContain("[debug:headless] starting headless run")
    expect(fileText).toContain("[debug:session] initialized headless session")
    expect(fileText).not.toContain("[debug:turn]")
  })

  it("RC-B15: wires headless --json-schema into synthetic_output tool and prefers getLastValidatedOutput() before text fallback", async () => {
    const tmpDir = makeTempDir("psionic-rc06-schema-")
    const schema = {
      type: "object",
      properties: {
        service: { type: "string" },
        healthy: { type: "boolean" },
        latencyMs: { type: "integer" }
      },
      required: ["service", "healthy", "latencyMs"],
      additionalProperties: false
    }

    // 1. Model calls `synthetic_output` tool and finishes with plain non-JSON prose -> 0 repair retries
    const seenToolNames: Array<ReadonlyArray<string>> = []
    let round = 0
    let jsonOut = ""
    const code1 = await runHeadlessPrompt({
      prompt: "Check service health",
      cwd: tmpDir,
      homeDir: tmpDir,
      outputFormat: "json",
      jsonSchema: JSON.stringify(schema),
      baseUrl: "http://127.0.0.1:8093/v1",
      mode: "local",
      model: "qwen4-35b-a3b",
      noSessionPersistence: true,
      enforceWorkspaceTrust: false,
      installSignalHandlers: false,
      writeStdout: (c) => {
        jsonOut += c
      },
      writeStderr: () => {},
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }), { status: 200 })
        }
        if (url.endsWith("/props") || url.endsWith("/health")) {
          return new Response(JSON.stringify({ ok: true, status: "ok", n_ctx: 65536 }), {
            status: 200
          })
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly tools?: ReadonlyArray<{
            readonly function: {
              readonly name: string
              readonly parameters?: Record<string, unknown>
            }
          }>
        }
        seenToolNames.push((body.tools ?? []).map((t) => t.function.name))
        round += 1
        if (round === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_synth_1",
                        function: {
                          name: "synthetic_output",
                          arguments: JSON.stringify({
                            service: "psionic-qwen4",
                            healthy: true,
                            latencyMs: 9
                          })
                        }
                      }
                    ]
                  }
                }
              ],
              usage: { prompt_tokens: 80, completion_tokens: 20 }
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: { content: "Submitted structured health report via synthetic_output." },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 100, completion_tokens: 12 }
          })
        ])
      }
    })

    expect(code1).toBe(0)
    expect(seenToolNames[0]).toContain("synthetic_output")
    const env1 = Schema.decodeUnknownSync(HeadlessJsonResultSchema)(JSON.parse(jsonOut.trim()))
    expect(env1.ok).toBe(true)
    expect(env1.turns).toBe(1)
    expect(env1.structuredOutput).toEqual({
      service: "psionic-qwen4",
      healthy: true,
      latencyMs: 9
    })

    // 2. Fallback: model skips `synthetic_output` and emits raw JSON text directly
    let fallbackOut = ""
    const code2 = await runHeadlessPrompt({
      prompt: "Check service health",
      cwd: tmpDir,
      homeDir: tmpDir,
      outputFormat: "json",
      jsonSchema: JSON.stringify(schema),
      baseUrl: "http://127.0.0.1:8093/v1",
      mode: "local",
      model: "qwen4-35b-a3b",
      noSessionPersistence: true,
      enforceWorkspaceTrust: false,
      installSignalHandlers: false,
      writeStdout: (c) => {
        fallbackOut += c
      },
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }), { status: 200 })
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({ service: "loopback", healthy: false, latencyMs: 42 })
                },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 60, completion_tokens: 16 }
          })
        ])
      }
    })
    expect(code2).toBe(0)
    const env2 = Schema.decodeUnknownSync(HeadlessJsonResultSchema)(JSON.parse(fallbackOut.trim()))
    expect(env2.ok).toBe(true)
    expect(env2.structuredOutput).toEqual({ service: "loopback", healthy: false, latencyMs: 42 })
  })

  it("RC-B02: prevents ACP sessions in plan mode from unilaterally escaping via exit_plan_mode unless approved by client", async () => {
    const tmpDir = makeTempDir("psionic-rc06-acp-plan-")
    const homeDir = makeTempDir("psionic-rc06-acp-home-")

    const makePlanEscapeFetch = (): typeof fetch => {
      return async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }), { status: 200 })
        }
        if (url.endsWith("/props") || url.endsWith("/health")) {
          return new Response(JSON.stringify({ ok: true, status: "ok", n_ctx: 65536 }), {
            status: 200
          })
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content?: string }>
        }
        const lastMsg = body.messages?.[body.messages.length - 1]
        if (lastMsg?.role !== "tool") {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_exit_plan_1",
                        function: {
                          name: "exit_plan_mode",
                          arguments: JSON.stringify({
                            plan: "# Plan\n1. Inspect files\n2. Apply patch"
                          })
                        }
                      }
                    ]
                  }
                }
              ],
              usage: { prompt_tokens: 60, completion_tokens: 20 }
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: { content: `Tool result: ${String(lastMsg.content ?? "")}` },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 80, completion_tokens: 20 }
          })
        ])
      }
    }

    // Subtest A: Client has NO requestPermission handler -> fails closed even if exit_plan_mode is allowed by rule, staying in "plan" mode
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const toolResults: Array<Record<string, unknown>> = []
          const server = yield* createPsionicAcpServer(pair.server, {
            cwd: tmpDir,
            homeDir,
            baseUrl: "http://127.0.0.1:8093/v1",
            model: "qwen4-35b-a3b",
            permissionMode: "plan",
            enforceWorkspaceTrust: false,
            decisionSettings: { enabled: false },
            fetchImpl: makePlanEscapeFetch()
          })
          const client = yield* makeAcpClient(pair.client, {
            onSessionUpdate: (ev) => {
              if (ev.update.sessionUpdate === "tool_call_update") {
                toolResults.push(ev.update as unknown as Record<string, unknown>)
              }
            }
          })

          yield* client.initialize({ clientInfo: { name: "test-acp", version: "1.0.0" } })
          const created = yield* client.session.new({ cwd: tmpDir })
          const session = server.getSession(created.sessionId)!
          session.setToolSurfaceMode("all")
          session.addSessionAllowRule("exit_plan_mode")
          expect(session.getPermissionMode()).toBe("plan")

          const res = yield* client.session.prompt({
            sessionId: created.sessionId,
            prompt: [{ type: "text", text: "Attempt to exit plan mode" }]
          })
          expect(res.stopReason).toBe("end_turn")
          expect(session.getPermissionMode()).toBe("plan")
          expect(toolResults.some((u) => u["name"] === "exit_plan_mode" && u["status"] === "failed")).toBe(
            true
          )
        })
      )
    )

    // Subtest B: Client explicitly approves plan via requestPermission ("allow_always") -> transitions cleanly
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const seenPermRequests: Array<Record<string, unknown>> = []
          const server = yield* createPsionicAcpServer(pair.server, {
            cwd: tmpDir,
            homeDir,
            baseUrl: "http://127.0.0.1:8093/v1",
            model: "qwen4-35b-a3b",
            permissionMode: "plan",
            enforceWorkspaceTrust: false,
            decisionSettings: { enabled: false },
            fetchImpl: makePlanEscapeFetch()
          })
          const client = yield* makeAcpClient(pair.client, {
            clientHandlers: {
              requestPermission: (params) =>
                Effect.sync(() => {
                  seenPermRequests.push((params ?? {}) as Record<string, unknown>)
                  return {
                    outcome: {
                      outcome: "selected",
                      optionId: "allow_always"
                    }
                  }
                })
            }
          })

          yield* client.initialize({ clientInfo: { name: "test-acp", version: "1.0.0" } })
          const created = yield* client.session.new({ cwd: tmpDir })
          const session = server.getSession(created.sessionId)!
          session.setToolSurfaceMode("all")
          session.addSessionAllowRule("exit_plan_mode")
          expect(session.getPermissionMode()).toBe("plan")

          const res = yield* client.session.prompt({
            sessionId: created.sessionId,
            prompt: [{ type: "text", text: "Submit plan for approval" }]
          })
          expect(res.stopReason).toBe("end_turn")
          expect(seenPermRequests.length).toBe(1)
          expect(session.getPermissionMode()).toBe("acceptEdits")
        })
      )
    )
  })

  it("RC-B20: gates --trust-workspace out of local-psionic completions while enabling workspace trust in dev/cloud build-npm profiles", () => {
    expect(V02_CLI_FLAGS.some((f) => f.long === "--trust-workspace")).toBe(false)

    for (const shell of SUPPORTED_COMPLETION_SHELLS) {
      const script = generateShellCompletion(shell)
      expect(script).not.toContain("trust-workspace")
      expect(script).not.toContain("/trust")
      expect(script).toContain("dark-daltonized")
    }

    const localArgs = buildProfileCompileArgs("local-psionic")
    const devArgs = buildProfileCompileArgs("dev")
    const cloudArgs = buildProfileCompileArgs("cloud")

    expect(localArgs).toContain("__PSIONIC_FEATURE_WORKSPACE_TRUST__=false")
    expect(devArgs).toContain("__PSIONIC_FEATURE_WORKSPACE_TRUST__=true")
    expect(cloudArgs).toContain("__PSIONIC_FEATURE_WORKSPACE_TRUST__=true")
  })
})
