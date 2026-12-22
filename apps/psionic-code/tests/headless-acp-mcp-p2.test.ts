import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Schema from "effect/Schema"
import { afterEach, describe, expect, it } from "vitest"
import { isCloudFeatureEnabled } from "../src/features.ts"
import {
  makeAcpClient,
  makeMemoryAcpTransportPair,
  type AcpSessionUpdateEnvelope
} from "@openagentsinc/effect-acp"
import { parseCliArgs } from "../src/cli.ts"
import { ChatSession, type ChatEndpoint } from "../src/index.ts"
import { createPsionicAcpServer } from "../src/modes/acp.ts"
import {
  HEADLESS_SCHEMA_VERSION,
  HeadlessJsonResultSchema,
  HeadlessNdjsonEvent,
  combinePromptWithStdin,
  installStdoutGuard,
  ndjsonSafeStringify,
  readPipedStdin,
  runHeadlessPrompt
} from "../src/modes/headless.ts"
import {
  MCP_SERVER_PROTOCOL_VERSION,
  createPsionicMcpServer,
  encodeMcpFrame,
  type McpJsonRpcResponse
} from "../src/modes/mcpServer.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of chunks) {
        controller.enqueue(encoder.encode(`data: ${line}\n\n`))
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const mockEndpoint: ChatEndpoint = {
  provider: "mock-cloud",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "openai/gpt-5.4"
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("Issue #14765 — Pillar 1: Headless CLI upgrade, piped stdin, NDJSON wire hygiene, --json-schema & caps", () => {
  it("parses new headless flags, piped stdin -p, acp, and mcp serve CLI subcommands without regressing legacy flags", () => {
    // Legacy behavior: -p with TTY stdin (default) remains an error
    expect(parseCliArgs(["-p"]).mode).toBe("error")
    // Piped stdin: -p with no positional text is accepted
    expect(parseCliArgs(["-p"], { stdinIsPiped: true })).toMatchObject({
      mode: "print",
      prompt: undefined
    })

    expect(
      parseCliArgs([
        "-p",
        "review diff",
        "--output-format=json",
        "--json-schema",
        '{"type":"object"}',
        "--max-turns",
        "3",
        ...(isCloudFeatureEnabled() ? ["--max-budget-usd", "$0.25"] : []),
        "--perm",
        "dontAsk",
        "--cwd",
        "/tmp/repo"
      ])
    ).toMatchObject({
      mode: "print",
      prompt: "review diff",
      outputFormat: "json",
      jsonSchema: '{"type":"object"}',
      maxTurns: 3,
      ...(isCloudFeatureEnabled() ? { maxBudgetUsd: 0.25 } : {}),
      permissionMode: "dontAsk",
      cwd: "/tmp/repo"
    })

    expect(parseCliArgs(["-p", "hi", "--output-format", "stream-json"]).outputFormat).toBe(
      "stream-json"
    )
    expect(parseCliArgs(["-p", "hi", "--output-format=xml"]).mode).toBe("error")
    expect(parseCliArgs(["-p", "hi", "--max-turns", "0"]).mode).toBe("error")
    expect(parseCliArgs(["-p", "hi", "--max-budget-usd", "-1"]).mode).toBe("error")

    expect(
      parseCliArgs(["acp", "--cwd", "/tmp/acp", "--perm", "ask", "--model", "mock/m", "--trust-workspace"])
    ).toMatchObject({
      mode: "acp",
      cwd: "/tmp/acp",
      permissionMode: "ask",
      model: "mock/m",
      trustWorkspace: true
    })

    expect(
      parseCliArgs(["mcp", "serve", "--cwd", "/tmp/mcp", "--permission-mode=dontAsk", "--trust-workspace"])
    ).toMatchObject({
      mode: "mcp-serve",
      cwd: "/tmp/mcp",
      permissionMode: "dontAsk",
      trustWorkspace: true
    })

    expect(parseCliArgs(["mcp", "bogus"]).mode).toBe("error")
  })

  it("reads piped stdin cleanly (stdin-only, stdin + positional prompt, TTY skip, and bounded readiness timeout on idle pipe)", async () => {
    // 1. Stdin-only
    const s1 = new PassThrough()
    const p1 = readPipedStdin({ stream: s1, isTTY: false, readinessTimeoutMs: 200 })
    s1.end("hello from pipe\n")
    const text1 = await p1
    expect(text1).toBe("hello from pipe\n")
    expect(combinePromptWithStdin(undefined, text1)).toBe("hello from pipe")

    // 2. Stdin + positional prompt
    const combined = combinePromptWithStdin("review this diff", "diff --git a/a.ts b/a.ts\n+ok\n")
    expect(combined).toContain("review this diff")
    expect(combined).toContain("<stdin>")
    expect(combined).toContain("diff --git a/a.ts b/a.ts")

    // 3. TTY returns undefined immediately
    const sTty = new PassThrough()
    expect(await readPipedStdin({ stream: sTty, isTTY: true, readinessTimeoutMs: 500 })).toBeUndefined()

    // 4. Open idle non-TTY pipe times out cleanly without deadlocking
    const idlePipe = new PassThrough()
    const started = Date.now()
    const idleResult = await readPipedStdin({
      stream: idlePipe,
      isTTY: false,
      readinessTimeoutMs: 40
    })
    const elapsed = Date.now() - started
    expect(idleResult).toBeUndefined()
    expect(elapsed).toBeLessThan(400)
    idlePipe.destroy()

    // 5. End-to-end runHeadlessPrompt with piped stdinStream + positional prompt
    let capturedUserMessage = ""
    const piped = new PassThrough()
    setTimeout(() => {
      piped.write("line1\n")
      piped.end("line2\n")
    }, 5)

    let out = ""
    const code = await runHeadlessPrompt({
      prompt: "Summarize:",
      stdinStream: piped,
      stdinReadinessTimeoutMs: 200,
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => {
        out += c
      },
      writeStderr: () => {},
      fetchImpl: async (input, init) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
        }
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string; content: string }>
        }
        capturedUserMessage = body.messages?.find((m) => m.role === "user")?.content ?? ""
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Summary ready." }, finish_reason: "stop" }] })
        ])
      }
    })
    expect(code).toBe(0)
    expect(out).toBe("Summary ready.\n")
    expect(capturedUserMessage).toContain("Summarize:")
    expect(capturedUserMessage).toContain("line1\nline2")
  })

  it("enforces NDJSON wire hygiene (U+2028/U+2029 escaping, installStdoutGuard diverting stray logs, and versioned Effect Schema)", async () => {
    // 1. ndjsonSafeStringify escapes U+2028 and U+2029
    const raw = { text: "before\u2028middle\u2029after" }
    const serialized = ndjsonSafeStringify(raw)
    expect(serialized).not.toContain("\u2028")
    expect(serialized).not.toContain("\u2029")
    expect(serialized).toContain("\\u2028")
    expect(serialized).toContain("\\u2029")
    expect(JSON.parse(serialized)).toEqual(raw)

    // 2. installStdoutGuard unit verification
    const protocolWrites: Array<string> = []
    const divertedWrites: Array<string> = []
    const fakeStdout = {
      write: ((chunk: string) => {
        protocolWrites.push(String(chunk))
        return true
      }) as typeof process.stdout.write
    }
    const fakeStderr = {
      write: ((chunk: string) => {
        divertedWrites.push(String(chunk))
        return true
      }) as typeof process.stderr.write
    }
    const guard = installStdoutGuard({ stdout: fakeStdout, stderr: fakeStderr })
    try {
      fakeStdout.write("STRAY STDOUT\n")
      console.log("STRAY CONSOLE LOG", 42)
      guard.writeProtocol('{"protocol":true}\n')
    } finally {
      guard.restore()
    }
    expect(protocolWrites).toEqual(['{"protocol":true}\n'])
    expect(divertedWrites.join("")).toContain("STRAY STDOUT")
    expect(divertedWrites.join("")).toContain("STRAY CONSOLE LOG 42")

    // 3. Full stream-json run where stray console.log & process.stdout.write happen mid-turn
    const stdoutLines: Array<string> = []
    const stderrChunks: Array<string> = []
    const exitCode = await runHeadlessPrompt({
      prompt: "emit tricky unicode",
      outputFormat: "stream-json",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => stdoutLines.push(c),
      writeStderr: (c) => stderrChunks.push(c),
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
        }
        console.log("STRAY_CONSOLE_NOISE_SHOULD_GO_TO_STDERR")
        process.stdout.write("STRAY_PROCESS_STDOUT_NOISE\n")
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "hi\u2028world\u2029!" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 20 }
          })
        ])
      }
    })

    expect(exitCode).toBe(0)
    const rawStdout = stdoutLines.join("")
    expect(rawStdout).not.toContain("\u2028")
    expect(rawStdout).not.toContain("\u2029")
    expect(rawStdout).not.toContain("STRAY_CONSOLE_NOISE")
    expect(rawStdout).not.toContain("STRAY_PROCESS_STDOUT_NOISE")
    expect(stderrChunks.join("")).toContain("STRAY_CONSOLE_NOISE_SHOULD_GO_TO_STDERR")
    expect(stderrChunks.join("")).toContain("STRAY_PROCESS_STDOUT_NOISE")

    const parsedEvents = rawStdout
      .trim()
      .split("\n")
      .map((line) => {
        const obj: unknown = JSON.parse(line)
        return Schema.decodeUnknownSync(HeadlessNdjsonEvent)(obj)
      })
    expect(parsedEvents.length).toBeGreaterThanOrEqual(4)
    expect(parsedEvents.every((e) => e.schemaVersion === HEADLESS_SCHEMA_VERSION)).toBe(true)
    expect(parsedEvents.some((e) => e.type === "session")).toBe(true)
    expect(parsedEvents.some((e) => e.type === "delta" && e.text === "hi\u2028world\u2029!")).toBe(true)
    expect(parsedEvents.some((e) => e.type === "done")).toBe(true)
    expect(parsedEvents.some((e) => e.type === "result" && e.ok)).toBe(true)
  })

  it("supports --output-format=json and --json-schema (valid pass, invalid->retry->pass, and unrecoverable failure)", async () => {
    const tmpDir = makeTempDir("psionic-json-schema-")
    const schemaObj = {
      type: "object",
      required: ["status", "score", "tags"],
      additionalProperties: false,
      properties: {
        status: { type: "string", enum: ["pass", "fail"] },
        score: { type: "integer", minimum: 0, maximum: 100 },
        tags: { type: "array", items: { type: "string" } }
      }
    }
    const schemaFilePath = path.join(tmpDir, "review.schema.json")
    fs.writeFileSync(schemaFilePath, JSON.stringify(schemaObj, null, 2), "utf8")

    // Case 1: valid pass on turn 1 using schema file path + --output-format=json
    let out1 = ""
    const code1 = await runHeadlessPrompt({
      prompt: "grade PR",
      cwd: tmpDir,
      outputFormat: "json",
      jsonSchema: schemaFilePath,
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => {
        out1 += c
      },
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: { content: JSON.stringify({ status: "pass", score: 95, tags: ["clean"] }) },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 200, completion_tokens: 40 }
          })
        ])
      }
    })
    expect(code1).toBe(0)
    const env1 = Schema.decodeUnknownSync(HeadlessJsonResultSchema)(JSON.parse(out1.trim()))
    expect(env1.ok).toBe(true)
    expect(env1.turns).toBe(1)
    expect(env1.structuredOutput).toEqual({ status: "pass", score: 95, tags: ["clean"] })
    expect(env1.usage.totalTokens).toBe(240)
    expect(env1.estimatedCostUsd).toBeGreaterThan(0)

    // Case 2: invalid turn 1 -> repair retry -> valid turn 2 (stream-json)
    let attempt = 0
    const streamOut: Array<string> = []
    const code2 = await runHeadlessPrompt({
      prompt: "grade PR",
      outputFormat: "stream-json",
      jsonSchema: JSON.stringify(schemaObj),
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => streamOut.push(c),
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
        }
        attempt += 1
        const reply =
          attempt === 1
            ? JSON.stringify({ status: "maybe", score: 120, extra: true }) // violates enum, max, required, additionalProperties
            : JSON.stringify({ status: "fail", score: 42, tags: ["needs-tests"] })
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: reply }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 20 }
          })
        ])
      }
    })
    expect(code2).toBe(0)
    expect(attempt).toBe(2)
    const events2 = streamOut
      .join("")
      .trim()
      .split("\n")
      .map((l) => Schema.decodeUnknownSync(HeadlessNdjsonEvent)(JSON.parse(l)))
    const repairEv = events2.find((e) => e.type === "schema_repair")
    expect(repairEv).toBeDefined()
    const resultEv = events2.find((e) => e.type === "result")
    expect(resultEv && resultEv.type === "result" && resultEv.structuredOutput).toEqual({
      status: "fail",
      score: 42,
      tags: ["needs-tests"]
    })

    // Case 3: unrecoverable invalid output -> fails after 2 retries with non-zero exit code
    let badAttempts = 0
    let out3 = ""
    const code3 = await runHeadlessPrompt({
      prompt: "grade PR",
      outputFormat: "json",
      jsonSchema: JSON.stringify(schemaObj),
      maxSchemaRetries: 2,
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => {
        out3 += c
      },
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
        }
        badAttempts += 1
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "not json at all" }, finish_reason: "stop" }]
          })
        ])
      }
    })
    expect(code3).toBe(1)
    expect(badAttempts).toBe(3) // initial + 2 retries
    const env3 = Schema.decodeUnknownSync(HeadlessJsonResultSchema)(JSON.parse(out3.trim()))
    expect(env3.ok).toBe(false)
    expect(env3.stopReason).toBe("schema_validation_failed")
  })

  it("enforces general --max-turns and --max-budget-usd caps cleanly outside /goal and /rsi", async () => {
    // 1. --max-turns cap blocks a persistent follow-up beyond turn 1
    let maxTurnCalls = 0
    const turnOut: Array<string> = []
    const turnCode = await runHeadlessPrompt({
      prompt: "Track checklist",
      persistent: true,
      maxTurns: 1,
      outputFormat: "stream-json",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => turnOut.push(c),
      writeStderr: () => {},
      fetchImpl: async (input, init) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
        }
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string }>
        }
        const last = body.messages?.[body.messages.length - 1]
        if (last?.role === "user") maxTurnCalls += 1
        if (last?.role !== "tool") {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "todo_1",
                        function: {
                          name: "todowrite",
                          arguments: JSON.stringify({
                            todos: [{ id: "1", content: "Still open", status: "pending" }]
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
          JSON.stringify({ choices: [{ delta: { content: "Turn 1 partial." }, finish_reason: "stop" }] })
        ])
      }
    })
    expect(turnCode).toBe(1)
    expect(maxTurnCalls).toBe(1)
    const turnEvents = turnOut
      .join("")
      .trim()
      .split("\n")
      .map((l) => Schema.decodeUnknownSync(HeadlessNdjsonEvent)(JSON.parse(l)))
    expect(
      turnEvents.some((e) => e.type === "budget_exceeded" && e.reason === "max_turns")
    ).toBe(true)

    // 2. --max-budget-usd cap stops execution when USD spend exceeds ceiling
    let budgetJsonOut = ""
    const budgetCode = await runHeadlessPrompt({
      prompt: "expensive query",
      maxBudgetUsd: 0.001,
      outputFormat: "json",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => {
        budgetJsonOut += c
      },
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "Done." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 500_000, completion_tokens: 100_000 }
          })
        ])
      }
    })
    expect(budgetCode).toBe(1)
    const budgetEnv = Schema.decodeUnknownSync(HeadlessJsonResultSchema)(
      JSON.parse(budgetJsonOut.trim())
    )
    expect(budgetEnv.ok).toBe(false)
    expect(budgetEnv.stopReason).toBe("max_budget_usd")
    const isLocalZeroDollarBuild =
      typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && !__PSIONIC_FEATURE_CLOUD__
    if (isLocalZeroDollarBuild) {
      expect(budgetEnv.estimatedCostUsd).toBe(0)
    } else {
      expect(budgetEnv.estimatedCostUsd).toBeGreaterThan(0.001)
    }
  })
})

describe("Issue #14765 — Pillar 2: Bidirectional @openagentsinc/effect-acp server", () => {
  it("runs full-duplex initialize -> session/new -> streaming session/prompt with bidirectional request_permission (allow & deny) and mid-turn session/cancel", async () => {
    const tmpDir = makeTempDir("psionic-acp-roundtrip-")
    const permissionRequests: Array<Record<string, unknown>> = []
    let nextPermissionChoice: "allow_once" | "reject_once" = "allow_once"
    let llmCall = 0

    const mockFetch: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
      }
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        messages?: Array<{ role: string; content: string }>
      }
      const last = body.messages?.[body.messages.length - 1]
      const userPrompt = [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? ""

      // Scenario 3: slow turn that gets cancelled mid-stream via session/cancel
      if (userPrompt.includes("SLOW_CANCEL_TEST")) {
        const signal = init?.signal
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: "Part 1..." } }] })}\n\n`
              )
            )
            const timer = setTimeout(() => {
              try {
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ choices: [{ delta: { content: "Part 2 (should not arrive)" }, finish_reason: "stop" }] })}\n\n`
                  )
                )
                controller.enqueue(encoder.encode("data: [DONE]\n\n"))
                controller.close()
              } catch {
                // Already closed/aborted
              }
            }, 5_000)
            signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer)
                controller.error(new DOMException("Aborted", "AbortError"))
              },
              { once: true }
            )
          }
        })
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }

      // Scenarios 1 & 2: call `write` tool so ChatSession invokes onApprovalRequest -> ACP session/request_permission
      llmCall += 1
      if (last?.role !== "tool") {
        const targetFile = userPrompt.includes("DENY_FILE") ? "denied.txt" : "approved.txt"
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  reasoning_content: "Planning file write.",
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_write_${llmCall}`,
                      function: {
                        name: "write",
                        arguments: JSON.stringify({
                          filePath: targetFile,
                          content: "hello acp\n"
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
        JSON.stringify({
          choices: [
            {
              delta: { content: `Tool outcome: ${last.content}` },
              finish_reason: "stop"
            }
          ],
          usage: { prompt_tokens: 150, completion_tokens: 30 }
        })
      ])
    }

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const updates: Array<AcpSessionUpdateEnvelope> = []

          const server = yield* createPsionicAcpServer(pair.server, {
            cwd: tmpDir,
            fetchImpl: mockFetch,
            createSession: ({ cwd, permissionMode }) =>
              new ChatSession(
                mockEndpoint,
                undefined,
                [],
                "cloud",
                undefined,
                undefined,
                cwd,
                undefined,
                {
                  permissionMode: permissionMode ?? "ask",
                  decisionSettings: { enabled: false },
                  trustedWorkspace: true,
                  headless: true
                }
              )
          })

          const client = yield* makeAcpClient(pair.client, {
            onSessionUpdate: (ev) => {
              updates.push(ev)
            },
            clientHandlers: {
              requestPermission: (params) =>
                Effect.sync(() => {
                  permissionRequests.push((params ?? {}) as Record<string, unknown>)
                  return {
                    outcome: {
                      outcome: "selected",
                      optionId: nextPermissionChoice
                    }
                  }
                })
            }
          })

          // 1. Initialize
          const initRes = yield* client.initialize({
            clientInfo: { name: "test-ide", version: "1.0.0" }
          })
          expect(initRes.protocolVersion).toBe(2)
          expect(initRes.agentInfo?.name).toBe("psionic-code")

          // 2. Create session + switch model & permission mode
          const created = yield* client.session.new({ cwd: tmpDir })
          expect(created.sessionId).toMatch(/^acp_/)

          const cfgRes = yield* client.session.setConfigOption({
            sessionId: created.sessionId,
            configId: "model",
            value: "google/gemini-4-neon"
          })
          expect(
            cfgRes.configOptions.find((o) => o.id === "model")?.currentValue
          ).toBe("google/gemini-4-neon")
          expect(server.getSession(created.sessionId)?.getEndpoint().model).toBe(
            "google/gemini-4-neon"
          )

          yield* client.session.setMode({ sessionId: created.sessionId, modeId: "ask" })
          expect(server.getSession(created.sessionId)?.getPermissionMode()).toBe("ask")

          // 3. Bidirectional permission approval -> file written + streaming updates received
          nextPermissionChoice = "allow_once"
          const approvedPrompt = yield* client.session.promptUntilIdle({
            sessionId: created.sessionId,
            prompt: [{ type: "text", text: "Write approved file" }]
          })
          expect(approvedPrompt.messageId).toMatch(/^msg_/)
          expect(approvedPrompt.stopReason).toBe("end_turn")
          expect(permissionRequests).toHaveLength(1)
          expect(fs.readFileSync(path.join(tmpDir, "approved.txt"), "utf8")).toBe("hello acp\n")
          expect(updates.some((u) => u.update.sessionUpdate === "agent_thought_chunk")).toBe(true)
          expect(updates.some((u) => u.update.sessionUpdate === "agent_message_chunk")).toBe(true)
          expect(updates.some((u) => u.update.sessionUpdate === "tool_call")).toBe(true)
          expect(updates.some((u) => u.update.sessionUpdate === "tool_call_update")).toBe(true)
          expect(updates.some((u) => u.update.sessionUpdate === "usage_update")).toBe(true)

          // 4. Bidirectional permission denial -> file NOT written
          nextPermissionChoice = "reject_once"
          const deniedPrompt = yield* client.session.promptUntilIdle({
            sessionId: created.sessionId,
            prompt: [{ type: "text", text: "Write DENY_FILE" }]
          })
          expect(deniedPrompt.messageId).toMatch(/^msg_/)
          expect(deniedPrompt.stopReason).toBe("end_turn")
          expect(permissionRequests).toHaveLength(2)
          expect(fs.existsSync(path.join(tmpDir, "denied.txt"))).toBe(false)

          // 5. Mid-turn session/cancel interrupt
          let sawFirstChunk = false
          const detachChunkWatch = client.onSessionUpdate((ev) => {
            if (
              ev.sessionId === created.sessionId &&
              ev.update.sessionUpdate === "agent_message_chunk"
            ) {
              const content = ev.update["content"] as { text?: string } | undefined
              if (content?.text?.includes("Part 1")) {
                sawFirstChunk = true
              }
            }
          })

          const promptFiber = yield* Effect.forkChild(
            client.session.promptUntilIdle({
              sessionId: created.sessionId,
              prompt: [{ type: "text", text: "SLOW_CANCEL_TEST" }]
            })
          )

          // Wait up to 2s for first streaming chunk then cancel mid-turn
          const deadline = Date.now() + 2_000
          while (!sawFirstChunk && Date.now() < deadline) {
            yield* Effect.sleep("10 millis")
          }
          expect(sawFirstChunk).toBe(true)
          yield* client.session.cancel({ sessionId: created.sessionId })

          const cancelOutcome = yield* Fiber.join(promptFiber)
          detachChunkWatch()
          expect(cancelOutcome.stopReason).toBe("cancelled")
        })
      )
    )
  }, 15_000)
})

describe("Issue #14765 — Pillar 3: Inverted MCP stdio server (`psionic-code mcp serve`)", () => {
  it("supports both newline-delimited and Content-Length framed JSON-RPC, enforces FileStateCache read-before-edit and permission modes", async () => {
    const tmpDir = makeTempDir("psionic-mcp-serve-inproc-")
    const targetFile = path.join(tmpDir, "sample.ts")
    fs.writeFileSync(targetFile, "export const value = 1\n", "utf8")

    const server = createPsionicMcpServer({
      cwd: tmpDir,
      permissionMode: "auto",
      trustWorkspace: true,
      loadSettingsPermissions: false,
      runToolEffect: Effect.runPromise
    })

    // 1. Test Content-Length framing over a PassThrough stream pair
    const clIn = new PassThrough()
    const clOut = new PassThrough()
    let clRawOut = ""
    clOut.on("data", (chunk: Buffer) => {
      clRawOut += chunk.toString("utf8")
    })
    const clHandle = server.attachStreams({ input: clIn, output: clOut })

    const sendCl = (payload: Record<string, unknown>): void => {
      const json = JSON.stringify(payload)
      clIn.write(`Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`)
    }
    sendCl({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } })
    sendCl({ jsonrpc: "2.0", method: "notifications/initialized" })
    sendCl({ jsonrpc: "2.0", id: 2, method: "ping" })
    sendCl({ jsonrpc: "2.0", id: 3, method: "tools/list" })
    clIn.end()
    await clHandle.done

    // Parse Content-Length framed responses
    const clResponses: Array<McpJsonRpcResponse> = []
    let rem = clRawOut
    while (rem.length > 0) {
      const headerEnd = rem.indexOf("\r\n\r\n")
      expect(headerEnd).toBeGreaterThan(0)
      const header = rem.slice(0, headerEnd)
      const match = /Content-Length:\s*(\d+)/i.exec(header)
      expect(match).not.toBeNull()
      const len = Number.parseInt(match![1]!, 10)
      const bodyStart = headerEnd + 4
      const bodyBuf = Buffer.from(rem.slice(bodyStart), "utf8")
      const jsonStr = bodyBuf.subarray(0, len).toString("utf8")
      clResponses.push(JSON.parse(jsonStr) as McpJsonRpcResponse)
      rem = bodyBuf.subarray(len).toString("utf8")
    }

    expect(clResponses).toHaveLength(3) // initialize, ping, tools/list (notification has NO response)
    expect(clResponses[0]?.result).toMatchObject({
      protocolVersion: MCP_SERVER_PROTOCOL_VERSION,
      serverInfo: { name: "psionic-code" },
      capabilities: { tools: {} }
    })
    expect(clResponses[1]?.result).toEqual({})
    const listedTools = (
      clResponses[2]?.result as { tools: ReadonlyArray<{ name: string }> }
    ).tools.map((t) => t.name)
    expect(listedTools).toContain("read")
    expect(listedTools).toContain("edit")
    expect(listedTools).toContain("bash")

    // 2. Test newline-delimited JSON-RPC + FileStateCache read-before-edit invariant!
    // Calling `edit` BEFORE `read` must fail with isError: true
    const editBeforeRead = await server.handleJsonRpc({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "edit",
        arguments: {
          filePath: "sample.ts",
          oldString: "value = 1",
          newString: "value = 2"
        }
      }
    })
    const editBeforeReadRes = editBeforeRead?.result as {
      isError: boolean
      content: ReadonlyArray<{ text: string }>
    }
    expect(editBeforeReadRes.isError).toBe(true)
    expect(fs.readFileSync(targetFile, "utf8")).toBe("export const value = 1\n")

    // Calling `read` populates FileStateCache, then `edit` succeeds!
    const readRes = await server.handleJsonRpc({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "read",
        arguments: { filePath: "sample.ts" }
      }
    })
    expect((readRes?.result as { isError: boolean }).isError).toBe(false)

    const editAfterRead = await server.handleJsonRpc({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: {
        name: "edit",
        arguments: {
          filePath: "sample.ts",
          oldString: "value = 1",
          newString: "value = 2"
        }
      }
    })
    expect((editAfterRead?.result as { isError: boolean }).isError).toBe(false)
    expect(fs.readFileSync(targetFile, "utf8")).toBe("export const value = 2\n")

    // 3. Permission mode enforcement: switching to `dontAsk` blocks `edit` while allowing `read`
    server.setPermissionMode("dontAsk")
    const deniedEdit = await server.handleJsonRpc({
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: {
        name: "edit",
        arguments: {
          filePath: "sample.ts",
          oldString: "value = 2",
          newString: "value = 3"
        }
      }
    })
    const deniedEditRes = deniedEdit?.result as {
      isError: boolean
      content: ReadonlyArray<{ text: string }>
    }
    expect(deniedEditRes.isError).toBe(true)
    expect(deniedEditRes.content[0]?.text).toContain("Permission denied")
    expect(fs.readFileSync(targetFile, "utf8")).toBe("export const value = 2\n")

    // Verify encodeMcpFrame produces clean newline & Content-Length strings
    expect(encodeMcpFrame({ jsonrpc: "2.0", id: 1, result: {} }, "newline")).toBe(
      '{"jsonrpc":"2.0","id":1,"result":{}}\n'
    )
    expect(encodeMcpFrame({ jsonrpc: "2.0", id: 1, result: {} }, "content-length")).toContain(
      "Content-Length: "
    )
  })

  it("runs a real child-process `psionic-code mcp serve` stdio round-trip (initialize -> tools/list -> read -> edit)", async () => {
    const tmpDir = makeTempDir("psionic-mcp-serve-child-")
    const targetFile = path.join(tmpDir, "notes.txt")
    fs.writeFileSync(targetFile, "alpha\nbeta\n", "utf8")

    const cliEntry = path.resolve(import.meta.dirname, "../src/cli.ts")
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        cliEntry,
        "mcp",
        "serve",
        "--cwd",
        tmpDir,
        "--perm",
        "auto",
        "--trust-workspace"
      ],
      {
        cwd: tmpDir,
        stdio: ["pipe", "pipe", "pipe"]
      }
    )

    let stderrText = ""
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => {
      stderrText += chunk
    })

    const receivedLines: Array<McpJsonRpcResponse> = []
    let stdoutBuf = ""
    const waiters = new Map<number, (resp: McpJsonRpcResponse) => void>()

    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      stdoutBuf += chunk
      let nl = stdoutBuf.indexOf("\n")
      while (nl !== -1) {
        const line = stdoutBuf.slice(0, nl).trim()
        stdoutBuf = stdoutBuf.slice(nl + 1)
        if (line.length > 0) {
          const parsed = JSON.parse(line) as McpJsonRpcResponse
          receivedLines.push(parsed)
          if (typeof parsed.id === "number") {
            const w = waiters.get(parsed.id)
            if (w) {
              waiters.delete(parsed.id)
              w(parsed)
            }
          }
        }
        nl = stdoutBuf.indexOf("\n")
      }
    })

    const rpcRequest = (
      id: number,
      method: string,
      params?: Record<string, unknown>
    ): Promise<McpJsonRpcResponse> =>
      new Promise<McpJsonRpcResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id)
          reject(new Error(`Timed out waiting for MCP child response id=${id} (${method}). stderr=${stderrText}`))
        }, 10_000)
        waiters.set(id, (resp) => {
          clearTimeout(timer)
          resolve(resp)
        })
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`
        )
      })

    try {
      const initResp = await rpcRequest(1, "initialize", { protocolVersion: "2024-11-05" })
      expect(initResp.result).toMatchObject({
        protocolVersion: "2024-11-05",
        serverInfo: { name: "psionic-code" },
        capabilities: { tools: {} }
      })

      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`)

      const listResp = await rpcRequest(2, "tools/list")
      const toolNames = (
        listResp.result as { tools: ReadonlyArray<{ name: string }> }
      ).tools.map((t) => t.name)
      expect(toolNames).toContain("read")
      expect(toolNames).toContain("edit")

      const readResp = await rpcRequest(3, "tools/call", {
        name: "read",
        arguments: { filePath: "notes.txt" }
      })
      const readResult = readResp.result as {
        isError: boolean
        content: ReadonlyArray<{ text: string }>
      }
      expect(readResult.isError).toBe(false)
      expect(readResult.content[0]?.text).toContain("alpha")

      const editResp = await rpcRequest(4, "tools/call", {
        name: "edit",
        arguments: {
          filePath: "notes.txt",
          oldString: "beta",
          newString: "gamma"
        }
      })
      expect((editResp.result as { isError: boolean }).isError).toBe(false)
      expect(fs.readFileSync(targetFile, "utf8")).toBe("alpha\ngamma\n")
      expect(receivedLines).toHaveLength(4)
    } finally {
      child.stdin.end()
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL")
          } catch {
            // ignore
          }
          resolve()
        }, 2_000)
        child.once("exit", () => {
          clearTimeout(killTimer)
          resolve()
        })
      })
    }
  }, 15_000)
})
