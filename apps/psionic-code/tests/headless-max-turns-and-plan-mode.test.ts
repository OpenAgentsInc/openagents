import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Schema from "effect/Schema"
import { afterEach, describe, expect, it } from "vitest"
import { parseCliArgs } from "../src/cli.ts"
import { formatHelp } from "../src/cliArgs.ts"
import { CLI_PERMISSION_MODE_VALUES } from "../src/cli/commands.ts"
import {
  HeadlessJsonResultSchema,
  HeadlessNdjsonEvent,
  runHeadlessPrompt
} from "../src/modes/headless.ts"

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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("Headless --max-turns tool-round cap & --permission-mode plan", () => {
  it("caps multi-step sequential tool round-trips with --max-turns 1 and reports accurate turns & stopReason", async () => {
    const cwd = makeTempDir("psionic-max-turns-1-")
    const homeDir = makeTempDir("psionic-max-turns-1-home-")
    let llmRoundTrips = 0
    let jsonOut = ""

    const exitCode = await runHeadlessPrompt({
      cwd,
      homeDir,
      prompt: "Run 3 sequential bash commands",
      maxTurns: 1,
      outputFormat: "json",
      permissionMode: "bypassPermissions",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => {
        jsonOut += c
      },
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
        }
        llmRoundTrips += 1
        if (llmRoundTrips <= 3) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: `bash_step_${llmRoundTrips}`,
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({
                            command: `echo step_${llmRoundTrips} > step_${llmRoundTrips}.txt`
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
            choices: [{ delta: { content: "All 3 steps done." }, finish_reason: "stop" }]
          })
        ])
      }
    })

    expect(exitCode).toBe(1)
    expect(llmRoundTrips).toBe(1)
    expect(fs.existsSync(path.join(cwd, "step_1.txt"))).toBe(true)
    expect(fs.existsSync(path.join(cwd, "step_2.txt"))).toBe(false)
    expect(fs.existsSync(path.join(cwd, "step_3.txt"))).toBe(false)

    const envelope = Schema.decodeUnknownSync(HeadlessJsonResultSchema)(JSON.parse(jsonOut.trim()))
    expect(envelope.ok).toBe(false)
    expect(envelope.exitCode).toBe(1)
    expect(envelope.turns).toBe(1)
    expect(envelope.stopReason).toBe("max_turns")
  })

  it("caps multi-step sequential tool round-trips at --max-turns 2 and allows single-round completions at --max-turns 1", async () => {
    const cwd = makeTempDir("psionic-max-turns-2-")
    const homeDir = makeTempDir("psionic-max-turns-2-home-")

    // Case 1: --max-turns 2 stops after 2 LLM round-trips on a 3-step tool chain
    let llmRoundTrips = 0
    const ndjsonOut: Array<string> = []
    const exitCode2 = await runHeadlessPrompt({
      cwd,
      homeDir,
      prompt: "Run 3 sequential bash commands",
      maxTurns: 2,
      outputFormat: "stream-json",
      permissionMode: "bypassPermissions",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => ndjsonOut.push(c),
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
        }
        llmRoundTrips += 1
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `bash_step_${llmRoundTrips}`,
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({ command: `echo step_${llmRoundTrips}` })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
    })

    expect(exitCode2).toBe(1)
    expect(llmRoundTrips).toBe(2)
    const events = ndjsonOut
      .join("")
      .trim()
      .split("\n")
      .map((line) => Schema.decodeUnknownSync(HeadlessNdjsonEvent)(JSON.parse(line)))
    expect(
      events.some((e) => e.type === "budget_exceeded" && e.reason === "max_turns" && e.turns === 2)
    ).toBe(true)
    expect(
      events.some(
        (e) =>
          e.type === "result" &&
          e.ok === false &&
          e.turns === 2 &&
          e.stopReason === "max_turns"
      )
    ).toBe(true)

    // Case 2: --max-turns 1 succeeds cleanly when model finishes in 1 round with no tool calls
    let singleOut = ""
    const exitCodeSingle = await runHeadlessPrompt({
      cwd,
      homeDir,
      prompt: "Just say hi",
      maxTurns: 1,
      outputFormat: "json",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => {
        singleOut += c
      },
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "Hi!" }, finish_reason: "stop" }]
          })
        ])
      }
    })

    expect(exitCodeSingle).toBe(0)
    const singleEnv = Schema.decodeUnknownSync(HeadlessJsonResultSchema)(
      JSON.parse(singleOut.trim())
    )
    expect(singleEnv.ok).toBe(true)
    expect(singleEnv.turns).toBe(1)
    expect(singleEnv.stopReason).toBe("end_turn")
  })

  it("parses --permission-mode plan and lists plan in --permission-mode help text", () => {
    expect(CLI_PERMISSION_MODE_VALUES).toContain("plan")
    expect(parseCliArgs(["-p", "inspect repo", "--permission-mode", "plan"])).toMatchObject({
      mode: "print",
      prompt: "inspect repo",
      permissionMode: "plan"
    })
    expect(parseCliArgs(["-p", "inspect repo", "--perm=plan"])).toMatchObject({
      mode: "print",
      permissionMode: "plan"
    })
    const help = formatHelp()
    expect(help).toContain("auto|ask|manual|acceptEdits|dontAsk|plan|bypassPermissions")
  })

  it("enforces --permission-mode plan in headless mode: allows read-only tools and blocks writes cleanly without 'Decision server unavailable'", async () => {
    const cwd = makeTempDir("psionic-plan-mode-")
    const homeDir = makeTempDir("psionic-plan-mode-home-")
    fs.writeFileSync(path.join(cwd, "README.md"), "hello plan mode\n", "utf8")

    let round = 0
    const toolResultMessages: Array<string> = []
    let stderrText = ""
    let jsonOut = ""

    const exitCode = await runHeadlessPrompt({
      cwd,
      homeDir,
      prompt: "Read README.md, list files, then try writing blocked.txt",
      permissionMode: "plan",
      outputFormat: "json",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      // Leave decisionSettings at default (no decision server running) to verify
      // plan mode never hangs or prints "Decision server unavailable".
      installSignalHandlers: false,
      writeStdout: (c) => {
        jsonOut += c
      },
      writeStderr: (c) => {
        stderrText += c
      },
      fetchImpl: async (input, init) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), { status: 200 })
        }
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string; content?: string }>
        }
        for (const msg of body.messages ?? []) {
          if (msg.role === "tool" && typeof msg.content === "string") {
            toolResultMessages.push(msg.content)
          }
        }
        round += 1
        if (round === 1) {
          // Read-only tools + safe read-only bash
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_read",
                        function: {
                          name: "read",
                          arguments: JSON.stringify({ filePath: "README.md" })
                        }
                      },
                      {
                        index: 1,
                        id: "call_glob",
                        function: {
                          name: "glob",
                          arguments: JSON.stringify({ pattern: "*.md" })
                        }
                      },
                      {
                        index: 2,
                        id: "call_bash_ro",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({ command: "ls" })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        if (round === 2) {
          // Mutating write + mutating bash write — both must be denied cleanly
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_write",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({
                            filePath: "blocked_write.txt",
                            content: "should not exist\n"
                          })
                        }
                      },
                      {
                        index: 1,
                        id: "call_bash_write",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({ command: "echo nope > blocked_bash.txt" })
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
              { delta: { content: "Plan complete; writes were blocked." }, finish_reason: "stop" }
            ]
          })
        ])
      }
    })

    expect(exitCode).toBe(0)
    expect(fs.existsSync(path.join(cwd, "blocked_write.txt"))).toBe(false)
    expect(fs.existsSync(path.join(cwd, "blocked_bash.txt"))).toBe(false)

    const allToolOutputs = toolResultMessages.join("\n")
    expect(allToolOutputs).toContain("hello plan mode")
    expect(allToolOutputs).toContain("README.md")
    expect(allToolOutputs).toContain("Sealed plan mode blocks mutating tool")
    expect(allToolOutputs).not.toContain("Decision server unavailable")
    expect(stderrText).not.toContain("Decision server unavailable")

    const envelope = Schema.decodeUnknownSync(HeadlessJsonResultSchema)(JSON.parse(jsonOut.trim()))
    expect(envelope.ok).toBe(true)
    expect(envelope.text).toContain("Plan complete")
  })
})
