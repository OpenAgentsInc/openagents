import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import * as Schema from "effect/Schema"
import { afterEach, describe, expect, it } from "vitest"
import { ChatSession, type ChatEndpoint } from "../src/index.ts"
import { McpManager } from "../src/mcp/client.ts"
import {
  DEFAULT_AUTO_PRINT_STDIN_PEEK_TIMEOUT_MS,
  HEADLESS_SCHEMA_VERSION,
  HeadlessControlChannel,
  HeadlessJsonResultSchema,
  HeadlessNdjsonEvent,
  StreamJsonInputReader,
  createHeadlessEventEmitter,
  detectNonTtyAutoPrint,
  dispatchHeadlessSlashCommand,
  extractUserMessageText,
  parseCanUseToolControlResponse,
  parseHeadlessStreamInputLine,
  runHeadlessPrompt,
  shouldAutoEnterPrintMode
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

function parseNdjsonEvents(raw: string): Array<HeadlessNdjsonEvent> {
  return raw
    .trim()
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => Schema.decodeUnknownSync(HeadlessNdjsonEvent)(JSON.parse(line)))
}

const localEndpoint: ChatEndpoint = {
  provider: "psionic-qwen4",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("Wave 1D (R2-06) — Bidirectional --input-format=stream-json NDJSON reader & control protocol", () => {
  it("parses user messages (string, content blocks, prompt/text), control_request (all 6 subtypes), control_response, and keep_alive", () => {
    expect(
      extractUserMessageText({
        type: "user",
        message: { role: "user", content: [{ type: "text", text: "line A" }, { type: "text", text: "line B" }] }
      })
    ).toBe("line A\nline B")

    const userParsed = parseHeadlessStreamInputLine(
      JSON.stringify({
        type: "user",
        uuid: "u-1",
        session_id: "sess-1",
        message: { role: "user", content: "hello multi-turn" }
      })
    )
    expect(userParsed.ok).toBe(true)
    if (userParsed.ok && userParsed.message.type === "user") {
      expect(userParsed.message.prompt).toBe("hello multi-turn")
      expect(userParsed.message.uuid).toBe("u-1")
    }

    const subtypes = [
      { subtype: "interrupt" },
      { subtype: "can_use_tool", tool_name: "write", input: { filePath: "a.ts" } },
      { subtype: "set_model", model: "local/pq4a-fast" },
      { subtype: "set_permission_mode", mode: "plan" },
      { subtype: "mcp_status" },
      { subtype: "rewind_files", steps: 1, mode: "code-only", dry_run: true }
    ]
    for (let i = 0; i < subtypes.length; i += 1) {
      const res = parseHeadlessStreamInputLine(
        JSON.stringify({
          type: "control_request",
          request_id: `req_${i}`,
          request: subtypes[i]
        })
      )
      expect(res.ok).toBe(true)
      if (res.ok && res.message.type === "control_request") {
        expect(res.message.request_id).toBe(`req_${i}`)
        expect(res.message.request.subtype).toBe(subtypes[i]!.subtype)
      }
    }

    const ctlResp = parseHeadlessStreamInputLine(
      JSON.stringify({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: "ctl_42",
          response: { behavior: "allow-session" }
        }
      })
    )
    expect(ctlResp.ok).toBe(true)
    if (ctlResp.ok && ctlResp.message.type === "control_response") {
      expect(ctlResp.message.request_id).toBe("ctl_42")
      expect(parseCanUseToolControlResponse(ctlResp.message.response)).toBe("allow-session")
    }

    expect(parseHeadlessStreamInputLine(JSON.stringify({ type: "keep_alive" }))).toEqual({
      ok: true,
      message: { type: "keep_alive" }
    })

    const badSubtype = parseHeadlessStreamInputLine(
      JSON.stringify({
        type: "control_request",
        request_id: "bad_1",
        request: { subtype: "unknown_op" }
      })
    )
    expect(badSubtype.ok).toBe(false)
    if (!badSubtype.ok) {
      expect(badSubtype.requestId).toBe("bad_1")
    }

    expect(parseHeadlessStreamInputLine("{broken json").ok).toBe(false)
  })

  it("correlates outbound control_request/control_response by request_id with timeout, abort, and dispose safety", async () => {
    const sent: Array<{ readonly id: string; readonly request: unknown }> = []
    const responses: Array<{ readonly id: string; readonly response: unknown }> = []

    const channel = new HeadlessControlChannel({
      defaultTimeoutMs: 500,
      emitControlRequest: (id, request) => {
        sent.push({ id, request })
      },
      emitControlResponse: (id, response) => {
        responses.push({ id, response })
      },
      handlers: {
        onInterrupt: () => ({ interrupted: true }),
        onCanUseTool: () => ({ behavior: "allow", allowed: true }),
        onSetModel: (model) => ({ model }),
        onSetPermissionMode: (mode) => ({ mode }),
        onMcpStatus: () => ({ servers: [] }),
        onRewindFiles: () => ({ ok: true })
      }
    })

    // 1. Out-of-order correlation by request_id
    const p1 = channel.sendControlRequest({ subtype: "can_use_tool", tool_name: "write" }, { requestId: "r-1" })
    const p2 = channel.sendControlRequest({ subtype: "can_use_tool", tool_name: "bash" }, { requestId: "r-2" })
    expect(channel.pendingCount()).toBe(2)

    channel.handleControlResponse({
      type: "control_response",
      request_id: "r-2",
      response: { subtype: "success", request_id: "r-2", response: { behavior: "deny" } }
    })
    channel.handleControlResponse({
      type: "control_response",
      request_id: "r-1",
      response: { subtype: "success", request_id: "r-1", response: { behavior: "allow" } }
    })

    const [res1, res2] = await Promise.all([p1, p2])
    expect(parseCanUseToolControlResponse(res1)).toBe("allow")
    expect(parseCanUseToolControlResponse(res2)).toBe("deny")
    expect(channel.pendingCount()).toBe(0)

    // 2. Timeout safety
    await expect(
      channel.sendControlRequest({ subtype: "can_use_tool", tool_name: "edit" }, { timeoutMs: 25 })
    ).rejects.toThrow(/timed out/i)
    expect(channel.pendingCount()).toBe(0)

    // 3. AbortSignal safety
    const ac = new AbortController()
    const abortedPromise = channel.sendControlRequest(
      { subtype: "can_use_tool", tool_name: "bash" },
      { signal: ac.signal, timeoutMs: 5_000 }
    )
    ac.abort()
    await expect(abortedPromise).rejects.toThrow(/aborted/i)
    expect(channel.pendingCount()).toBe(0)

    // 4. Dispose rejects remaining in-flight requests cleanly
    const dangling = channel.sendControlRequest({ subtype: "can_use_tool", tool_name: "write" })
    channel.dispose("eof")
    await expect(dangling).rejects.toThrow(/eof/i)
    expect(sent.length).toBe(5)
    expect(responses.length).toBe(0)
  })

  it("handles chunked NDJSON splits across frames in StreamJsonInputReader", async () => {
    const input = new PassThrough()
    const receivedControls: Array<string> = []
    const reader = new StreamJsonInputReader({
      stream: input,
      onControlRequest: (env) => receivedControls.push(env.request_id)
    })

    const frame1 = JSON.stringify({ type: "user", prompt: "turn 1" })
    const frame2 = JSON.stringify({
      type: "control_request",
      request_id: "split-1",
      request: { subtype: "mcp_status" }
    })
    const frame3 = JSON.stringify({ type: "user", prompt: "turn 2" })

    // Write split mid-JSON across chunks
    const combined = `${frame1}\n${frame2}\n${frame3}`
    input.write(combined.slice(0, 18))
    input.write(combined.slice(18, 55))
    input.end(combined.slice(55))

    const u1 = await reader.nextUserMessage()
    const u2 = await reader.nextUserMessage()
    const u3 = await reader.nextUserMessage()
    expect(u1?.prompt).toBe("turn 1")
    expect(u2?.prompt).toBe("turn 2")
    expect(u3).toBeUndefined()
    expect(receivedControls).toEqual(["split-1"])
    reader.dispose()
  })

  it("runs end-to-end bidirectional stream-json multi-turn prompts and all 6 control_request/control_response operations", async () => {
    const tmpDir = makeTempDir("psionic-w1d-bidir-")
    const targetFile = path.join(tmpDir, "notes.txt")
    fs.writeFileSync(targetFile, "original content\n", "utf8")

    const stdin = new PassThrough()
    const emittedChunks: Array<string> = []
    const seenModels: Array<string> = []
    const seenPrompts: Array<string> = []
    let approvalRound = 0
    let sentInterruptForSlowTurn = false

    const handleStdoutLine = (line: string): void => {
      const trimmed = line.trim()
      if (!trimmed) return
      const ev = Schema.decodeUnknownSync(HeadlessNdjsonEvent)(JSON.parse(trimmed))

      // React to outbound `can_use_tool` control_request from the agent
      if (ev.type === "control_request") {
        const req = ev.request as { subtype?: string; tool_name?: string; input?: { filePath?: string } }
        if (req.subtype === "can_use_tool") {
          approvalRound += 1
          const allow = req.input?.filePath !== "blocked.txt"
          stdin.write(
            `${JSON.stringify({
              type: "control_response",
              response: {
                subtype: "success",
                request_id: ev.request_id,
                response: { behavior: allow ? "allow" : "deny" }
              }
            })}\n`
          )
        }
      }

      // React to slow turn first delta by firing mid-turn `interrupt` control_request
      if (ev.type === "delta" && ev.text.includes("SLOW_PART_1") && !sentInterruptForSlowTurn) {
        sentInterruptForSlowTurn = true
        stdin.write(
          `${JSON.stringify({
            type: "control_request",
            request_id: "ctl-interrupt",
            request: { subtype: "interrupt" }
          })}\n`
        )
      }
    }

    const tmpHome = makeTempDir("psionic-w1d-bidir-home-")
    const mockMcp = new McpManager({ cwd: tmpDir, homeDir: tmpHome, trustedWorkspace: true })
    let lineBuf = ""

    const runPromise = runHeadlessPrompt({
      inputFormat: "stream-json",
      outputFormat: "stream-json",
      stdinStream: stdin,
      cwd: tmpDir,
      homeDir: tmpHome,
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      permissionMode: "ask",
      trustWorkspace: true,
      mcpManager: mockMcp,
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      controlRequestTimeoutMs: 5_000,
      writeStdout: (chunk) => {
        emittedChunks.push(chunk)
        lineBuf += chunk
        let idx = lineBuf.indexOf("\n")
        while (idx !== -1) {
          const line = lineBuf.slice(0, idx)
          lineBuf = lineBuf.slice(idx + 1)
          handleStdoutLine(line)
          idx = lineBuf.indexOf("\n")
        }
      },
      writeStderr: () => {},
      fetchImpl: async (input, init) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          model?: string
          messages?: Array<{ role: string; content: string }>
        }
        if (body.model) seenModels.push(body.model)
        const msgs = body.messages ?? []
        const last = msgs[msgs.length - 1]
        const lastUser = [...msgs].reverse().find((m) => m.role === "user")?.content ?? ""
        if (last?.role === "user") {
          seenPrompts.push(lastUser)
        }

        // Turn 1: read then write notes.txt (write triggers outbound can_use_tool -> allowed)
        if (lastUser.includes("WRITE_NOTES")) {
          const toolMsgs = msgs.filter((m) => m.role === "tool")
          if (toolMsgs.length === 0) {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_read_notes",
                          function: {
                            name: "read",
                            arguments: JSON.stringify({ filePath: "notes.txt" })
                          }
                        }
                      ]
                    }
                  }
                ]
              })
            ])
          }
          if (toolMsgs.length === 1) {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_write_notes",
                          function: {
                            name: "write",
                            arguments: JSON.stringify({
                              filePath: "notes.txt",
                              content: "mutated by turn 1\n"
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
              choices: [{ delta: { content: "Wrote notes.txt." }, finish_reason: "stop" }],
              usage: { prompt_tokens: 40, completion_tokens: 10 }
            })
          ])
        }

        // Turn 2: slow streaming turn interrupted mid-flight by `interrupt` control_request
        if (lastUser.includes("SLOW_STREAM")) {
          const signal = init?.signal
          const encoder = new TextEncoder()
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: "SLOW_PART_1..." } }] })}\n\n`
                )
              )
              const timer = setTimeout(() => {
                try {
                  controller.enqueue(
                    encoder.encode(
                      `data: ${JSON.stringify({ choices: [{ delta: { content: "SHOULD_NOT_FINISH" }, finish_reason: "stop" }] })}\n\n`
                    )
                  )
                  controller.enqueue(encoder.encode("data: [DONE]\n\n"))
                  controller.close()
                } catch {
                  // Closed
                }
              }, 4_000)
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

        // Turn 3: write blocked.txt (denied via outbound can_use_tool)
        if (lastUser.includes("WRITE_BLOCKED")) {
          if (last?.role !== "tool") {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_write_blocked",
                          function: {
                            name: "write",
                            arguments: JSON.stringify({
                              filePath: "blocked.txt",
                              content: "should not exist\n"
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
              choices: [{ delta: { content: "Blocked as expected." }, finish_reason: "stop" }],
              usage: { prompt_tokens: 30, completion_tokens: 8 }
            })
          ])
        }

        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: `Echo(${body.model}): ${lastUser}` }, finish_reason: "stop" }],
            usage: { prompt_tokens: 20, completion_tokens: 10 }
          })
        ])
      }
    })

    const waitForEvent = async (
      predicate: (ev: HeadlessNdjsonEvent) => boolean,
      timeoutMs = 3_000
    ): Promise<HeadlessNdjsonEvent> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const events = parseNdjsonEvents(emittedChunks.join(""))
        const hit = events.find(predicate)
        if (hit) return hit
        await new Promise((r) => setTimeout(r, 10))
      }
      throw new Error("Timed out waiting for NDJSON event")
    }

    await waitForEvent((e) => e.type === "session")

    // 1. Control op: set_model
    stdin.write(
      `${JSON.stringify({
        type: "control_request",
        request_id: "ctl-model",
        request: { subtype: "set_model", model: "local/pq4a-v2" }
      })}\n`
    )
    const modelResp = await waitForEvent(
      (e) => e.type === "control_response" && e.request_id === "ctl-model"
    )
    expect(modelResp.type === "control_response" && modelResp.response.subtype).toBe("success")

    // 2. Control op: mcp_status
    stdin.write(
      `${JSON.stringify({
        type: "control_request",
        request_id: "ctl-mcp",
        request: { subtype: "mcp_status" }
      })}\n`
    )
    const mcpResp = await waitForEvent(
      (e) => e.type === "control_response" && e.request_id === "ctl-mcp"
    )
    expect(mcpResp.type === "control_response" && mcpResp.response.subtype).toBe("success")

    // 3. Control op: inbound can_use_tool policy query
    stdin.write(
      `${JSON.stringify({
        type: "control_request",
        request_id: "ctl-can-use",
        request: { subtype: "can_use_tool", tool_name: "write", input: { filePath: "notes.txt" } }
      })}\n`
    )
    const canUseResp = await waitForEvent(
      (e) => e.type === "control_response" && e.request_id === "ctl-can-use"
    )
    expect(canUseResp.type === "control_response" && canUseResp.response.subtype).toBe("success")
    if (canUseResp.type === "control_response" && canUseResp.response.subtype === "success") {
      expect((canUseResp.response.response as { behavior?: string }).behavior).toBe("ask")
    }

    // 4. Multi-turn prompt #1: writes notes.txt (triggers outbound can_use_tool -> allowed)
    stdin.write(
      `${JSON.stringify({
        type: "user",
        message: { role: "user", content: "WRITE_NOTES" }
      })}\n`
    )
    await waitForEvent((e) => e.type === "done" && e.text.includes("Wrote notes.txt."))
    expect(fs.readFileSync(targetFile, "utf8")).toBe("mutated by turn 1\n")

    // 5. Control op: rewind_files restores notes.txt back to original content
    stdin.write(
      `${JSON.stringify({
        type: "control_request",
        request_id: "ctl-rewind",
        request: { subtype: "rewind_files", steps: 1, mode: "code-only" }
      })}\n`
    )
    const rewindResp = await waitForEvent(
      (e) => e.type === "control_response" && e.request_id === "ctl-rewind"
    )
    expect(rewindResp.type === "control_response" && rewindResp.response.subtype).toBe("success")
    if (rewindResp.type === "control_response" && rewindResp.response.subtype === "success") {
      const payload = rewindResp.response.response as { ok?: boolean; restoredFiles?: Array<string> }
      expect(payload.ok).toBe(true)
      expect(payload.restoredFiles?.some((f) => f.endsWith("notes.txt"))).toBe(true)
    }
    expect(fs.readFileSync(targetFile, "utf8")).toBe("original content\n")

    // 6. Multi-turn prompt #2: slow turn interrupted via mid-turn `interrupt` control_request
    stdin.write(`${JSON.stringify({ type: "user", prompt: "SLOW_STREAM" })}\n`)
    const intResp = await waitForEvent(
      (e) => e.type === "control_response" && e.request_id === "ctl-interrupt"
    )
    expect(intResp.type === "control_response" && intResp.response.subtype).toBe("success")
    await waitForEvent((e) => e.type === "aborted" && e.signal === "INTERRUPT")

    // 7. Multi-turn prompt #3 after interrupt: outbound can_use_tool -> denied
    stdin.write(`${JSON.stringify({ type: "user", prompt: "WRITE_BLOCKED" })}\n`)
    await waitForEvent((e) => e.type === "done" && e.text.includes("Blocked as expected."))
    expect(fs.existsSync(path.join(tmpDir, "blocked.txt"))).toBe(false)

    // 8. Control op: set_permission_mode (valid + invalid)
    stdin.write(
      `${JSON.stringify({
        type: "control_request",
        request_id: "ctl-perm-ok",
        request: { subtype: "set_permission_mode", mode: "dontAsk" }
      })}\n`
    )
    stdin.write(
      `${JSON.stringify({
        type: "control_request",
        request_id: "ctl-perm-bad",
        request: { subtype: "set_permission_mode", mode: "totally-invalid-mode" }
      })}\n`
    )
    const permOk = await waitForEvent(
      (e) => e.type === "control_response" && e.request_id === "ctl-perm-ok"
    )
    const permBad = await waitForEvent(
      (e) => e.type === "control_response" && e.request_id === "ctl-perm-bad"
    )
    expect(permOk.type === "control_response" && permOk.response.subtype).toBe("success")
    expect(permBad.type === "control_response" && permBad.response.subtype).toBe("error")

    // Close stdin to end bidirectional session cleanly
    stdin.end()
    const exitCode = await runPromise
    expect(exitCode).toBe(0)
    expect(approvalRound).toBe(2)
    expect(seenModels.every((m) => m === "local/pq4a-v2")).toBe(true)
    expect(seenPrompts).toHaveLength(3)
    expect(seenPrompts[0]).toContain("## Available skills")
    expect(seenPrompts[0]?.endsWith("\n\nWRITE_NOTES")).toBe(true)
    expect(seenPrompts.slice(1)).toEqual(["SLOW_STREAM", "WRITE_BLOCKED"])

    const allEvents = parseNdjsonEvents(emittedChunks.join(""))
    expect(allEvents.every((e) => e.schemaVersion === HEADLESS_SCHEMA_VERSION)).toBe(true)
    expect(allEvents.some((e) => e.type === "result" && e.ok && e.turns === 3)).toBe(true)
  }, 15_000)
})

describe("Wave 1D (R2-06) — Extended NDJSON events, --include-partial-messages & --include-hook-events", () => {
  it("emits and schema-validates hook_*, compact_boundary, task_*, api_retry, and rate_limit events via HeadlessEventEmitter", () => {
    const eventsWithHooks: Array<HeadlessNdjsonEvent> = []
    const emitterOn = createHeadlessEventEmitter({
      emit: (ev) => eventsWithHooks.push(ev),
      includePartialMessages: true,
      includeHookEvents: true
    })

    emitterOn.emitHookStarted({
      hookId: "h1",
      hookName: "guard",
      hookEvent: "PreToolUse",
      backend: "command",
      matcher: "bash"
    })
    emitterOn.emitHookProgress({
      hookId: "h1",
      hookName: "guard",
      hookEvent: "PreToolUse",
      output: "checking command"
    })
    emitterOn.emitHookResponse({
      hookId: "h1",
      hookName: "guard",
      hookEvent: "PreToolUse",
      backend: "command",
      ok: true,
      durationMs: 12,
      decision: "allow"
    })
    emitterOn.emitCompactBoundary({
      trigger: "manual",
      preTokens: 12000,
      postTokens: 3200,
      beforeMessages: 24,
      afterMessages: 4,
      summary: "Compacted thread"
    })
    emitterOn.emitTaskStarted({
      taskId: "task_1",
      kind: "local_bash",
      label: "pnpm test",
      startedAt: Date.now()
    })
    emitterOn.emitTaskProgress({
      taskId: "task_1",
      kind: "local_bash",
      label: "pnpm test",
      status: "running",
      outputOffset: 512
    })
    emitterOn.emitTaskNotification({
      taskId: "task_1",
      kind: "local_bash",
      status: "completed",
      label: "pnpm test",
      exitCode: 0,
      durationMs: 420
    })
    emitterOn.emitApiRetry({
      attempt: 1,
      maxRetries: 3,
      delayMs: 250,
      status: 503,
      reason: "HTTP 503",
      provider: "psionic-qwen4",
      model: "local/pq4a"
    })
    emitterOn.emitRateLimit({
      status: "rejected",
      retryAfterMs: 1000,
      message: "HTTP 429 rate limited",
      provider: "psionic-qwen4",
      model: "local/pq4a"
    })

    for (const ev of eventsWithHooks) {
      expect(() => Schema.decodeUnknownSync(HeadlessNdjsonEvent)(ev)).not.toThrow()
    }
    expect(eventsWithHooks.map((e) => e.type)).toEqual([
      "hook_started",
      "hook_progress",
      "hook_response",
      "compact_boundary",
      "task_started",
      "task_progress",
      "task_notification",
      "api_retry",
      "rate_limit"
    ])

    // When includeHookEvents is false (default), hook_* events are suppressed
    const eventsHooksOff: Array<HeadlessNdjsonEvent> = []
    const emitterOff = createHeadlessEventEmitter({
      emit: (ev) => eventsHooksOff.push(ev),
      includeHookEvents: false
    })
    emitterOff.emitHookStarted({ hookId: "h2", hookName: "g", hookEvent: "Stop" })
    emitterOff.emitHookProgress({ hookId: "h2", hookName: "g", hookEvent: "Stop", output: "x" })
    emitterOff.emitHookResponse({
      hookId: "h2",
      hookName: "g",
      hookEvent: "Stop",
      ok: true,
      durationMs: 1
    })
    expect(eventsHooksOff).toHaveLength(0)
  })

  it("gates partial streaming events via includePartialMessages and emits real hook_*, api_retry, rate_limit, and task_* events in runHeadlessPrompt", async () => {
    const tmpDir = makeTempDir("psionic-w1d-events-")
    const tmpHome = makeTempDir("psionic-w1d-events-home-")

    // 1. includePartialMessages: false suppresses delta/reasoning_delta/tool_call_draft while keeping done & result
    const noPartialOut: Array<string> = []
    const codeNoPartial = await runHeadlessPrompt({
      prompt: "hello",
      cwd: tmpDir,
      homeDir: tmpHome,
      outputFormat: "stream-json",
      includePartialMessages: false,
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => noPartialOut.push(c),
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { reasoning_content: "thinking...", content: "Final answer." }, finish_reason: "stop" }]
          })
        ])
      }
    })
    expect(codeNoPartial).toBe(0)
    const noPartialEvents = parseNdjsonEvents(noPartialOut.join(""))
    expect(noPartialEvents.some((e) => e.type === "delta")).toBe(false)
    expect(noPartialEvents.some((e) => e.type === "reasoning_delta")).toBe(false)
    expect(noPartialEvents.some((e) => e.type === "done" && e.text === "Final answer.")).toBe(true)
    expect(noPartialEvents.some((e) => e.type === "result" && e.text === "Final answer.")).toBe(true)

    // 2. includeHookEvents: true emits real hook_started + hook_response, while false suppresses them
    const hooks = [
      {
        name: "user-prompt-logger",
        event: "UserPromptSubmit" as const,
        type: "command" as const,
        command: `node -e 'process.stdout.write(JSON.stringify({ additionalContext: "hook-note" }))'`
      }
    ]

    const hookOnOut: Array<string> = []
    const codeHookOn = await runHeadlessPrompt({
      prompt: "run with hook",
      cwd: tmpDir,
      homeDir: tmpHome,
      outputFormat: "stream-json",
      includeHookEvents: true,
      trustWorkspace: true,
      hooks,
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => hookOnOut.push(c),
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })
        ])
      }
    })
    expect(codeHookOn).toBe(0)
    const hookOnEvents = parseNdjsonEvents(hookOnOut.join(""))
    expect(hookOnEvents.some((e) => e.type === "hook_started" && e.hookName === "user-prompt-logger")).toBe(true)
    expect(hookOnEvents.some((e) => e.type === "hook_progress" && e.output === "hook-note")).toBe(true)
    expect(hookOnEvents.some((e) => e.type === "hook_response" && e.hookName === "user-prompt-logger" && e.ok)).toBe(true)

    const hookOffOut: Array<string> = []
    const codeHookOff = await runHeadlessPrompt({
      prompt: "run without hook events",
      cwd: tmpDir,
      homeDir: tmpHome,
      outputFormat: "stream-json",
      includeHookEvents: false,
      trustWorkspace: true,
      hooks,
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => hookOffOut.push(c),
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })
        ])
      }
    })
    expect(codeHookOff).toBe(0)
    const hookOffEvents = parseNdjsonEvents(hookOffOut.join(""))
    expect(hookOffEvents.some((e) => e.type === "hook_started")).toBe(false)
    expect(hookOffEvents.some((e) => e.type === "hook_response")).toBe(false)

    // 3. HTTP 429 triggers real `rate_limit` + `api_retry` NDJSON events and recovers cleanly
    const retryOut: Array<string> = []
    let retryCalls = 0
    const codeRetry = await runHeadlessPrompt({
      prompt: "hit rate limit",
      cwd: tmpDir,
      homeDir: tmpHome,
      outputFormat: "stream-json",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => retryOut.push(c),
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        retryCalls += 1
        if (retryCalls === 1) {
          return new Response(JSON.stringify({ error: { message: "too many requests" } }), {
            status: 429,
            headers: { "retry-after": "0" }
          })
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Recovered after retry." }, finish_reason: "stop" }] })
        ])
      }
    })
    expect(codeRetry).toBe(0)
    const retryEvents = parseNdjsonEvents(retryOut.join(""))
    expect(retryEvents.some((e) => e.type === "rate_limit" && e.status === "rejected")).toBe(true)
    expect(retryEvents.some((e) => e.type === "api_retry" && e.status === 429)).toBe(true)
    expect(retryEvents.some((e) => e.type === "result" && e.ok && e.text === "Recovered after retry.")).toBe(true)

    // 4. Background bash tool triggers real `task_started` and `task_notification` NDJSON events
    const taskOut: Array<string> = []
    let taskCallCount = 0
    const codeTask = await runHeadlessPrompt({
      prompt: "run background bash",
      cwd: tmpDir,
      homeDir: tmpHome,
      outputFormat: "stream-json",
      permissionMode: "auto",
      trustWorkspace: true,
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => taskOut.push(c),
      writeStderr: () => {},
      fetchImpl: async (input, init) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        taskCallCount += 1
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string }>
        }
        const last = body.messages?.[body.messages.length - 1]
        if (taskCallCount === 1 && last?.role !== "tool") {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_bg_bash",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({
                            command: "echo task-hello",
                            run_in_background: true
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
        // Give the fast background echo 80ms to finish before turn completes
        await new Promise((r) => setTimeout(r, 80))
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Background task launched." }, finish_reason: "stop" }] })
        ])
      }
    })
    expect(codeTask).toBe(0)
    const taskEvents = parseNdjsonEvents(taskOut.join(""))
    expect(taskEvents.some((e) => e.type === "task_started" && e.kind === "local_bash")).toBe(true)
    expect(taskEvents.some((e) => e.type === "task_notification" && e.kind === "local_bash")).toBe(true)
  }, 15_000)
})

describe("Wave 1D (R2-06) — Non-TTY piped stdin auto-print (3000ms peek helper)", () => {
  it("exports 3000ms default peek constant and detects auto-print conditions cleanly", async () => {
    expect(DEFAULT_AUTO_PRINT_STDIN_PEEK_TIMEOUT_MS).toBe(3_000)

    expect(
      shouldAutoEnterPrintMode({ stdinIsTTY: true, stdoutIsTTY: true, explicitPrintFlag: false })
    ).toEqual({ shouldAutoPrint: false, reason: "interactive-tty" })

    expect(
      shouldAutoEnterPrintMode({ stdinIsTTY: true, stdoutIsTTY: false, explicitPrintFlag: false })
    ).toEqual({ shouldAutoPrint: true, reason: "non-tty-stdout" })

    expect(
      shouldAutoEnterPrintMode({ stdinIsTTY: false, stdoutIsTTY: true, inputFormat: "stream-json" })
    ).toEqual({ shouldAutoPrint: true, reason: "stream-json-input" })

    // 1. Piped stdin delivering text triggers auto-print without -p
    const s1 = new PassThrough()
    const p1 = detectNonTtyAutoPrint({
      stdin: s1,
      stdinIsTTY: false,
      stdoutIsTTY: true,
      peekTimeoutMs: 500
    })
    s1.end("explain this diff\n")
    const r1 = await p1
    expect(r1).toEqual({
      shouldAutoPrint: true,
      reason: "piped-stdin",
      stdinText: "explain this diff\n",
      timedOut: false
    })

    // 2. stream-json input does NOT consume stdin during auto-print detection
    const s2 = new PassThrough()
    const payload = `${JSON.stringify({ type: "user", prompt: "preserved" })}\n`
    s2.write(payload)
    const r2 = await detectNonTtyAutoPrint({
      stdin: s2,
      stdinIsTTY: false,
      stdoutIsTTY: false,
      inputFormat: "stream-json"
    })
    expect(r2).toEqual({
      shouldAutoPrint: true,
      reason: "stream-json-input",
      timedOut: false
    })
    expect(s2.read()?.toString("utf8")).toBe(payload)
    s2.destroy()

    // 3. Slow/idle non-TTY pipe emits slow-pipe stderr notice and times out cleanly without hanging
    const idlePipe = new PassThrough()
    let stderrOut = ""
    const r3 = await detectNonTtyAutoPrint({
      stdin: idlePipe,
      stdinIsTTY: false,
      stdoutIsTTY: false,
      peekTimeoutMs: 60,
      slowPipeNoticeMs: 20,
      writeStderr: (c) => {
        stderrOut += c
      }
    })
    expect(r3.shouldAutoPrint).toBe(true)
    expect(r3.reason).toBe("non-tty-stdout")
    expect(r3.timedOut).toBe(true)
    expect(stderrOut).toContain("Waiting for piped stdin")
    idlePipe.destroy()

    // 4. Interactive TTY stays interactive
    const r4 = await detectNonTtyAutoPrint({
      stdinIsTTY: true,
      stdoutIsTTY: true
    })
    expect(r4).toEqual({
      shouldAutoPrint: false,
      reason: "interactive-tty",
      timedOut: false
    })
  })
})

describe("Wave 1D (R2-06) — Headless -p '/...' non-interactive slash command & skill dispatch", () => {
  it("dispatches built-in non-interactive slash commands (/help, /tools, /compact, /diff, /mode) and ignores file paths", async () => {
    const tmpDir = makeTempDir("psionic-w1d-slash-")
    const tmpHome = makeTempDir("psionic-w1d-slash-home-")

    // Init tiny git repo so /diff works end-to-end
    execFileSync("git", ["init"], { cwd: tmpDir, stdio: "ignore" })
    fs.writeFileSync(path.join(tmpDir, "a.txt"), "hello\n", "utf8")
    execFileSync("git", ["add", "a.txt"], { cwd: tmpDir, stdio: "ignore" })
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@local", "commit", "-m", "init"],
      { cwd: tmpDir, stdio: "ignore" }
    )
    fs.writeFileSync(path.join(tmpDir, "a.txt"), "hello world\n", "utf8")

    const session = new ChatSession(
      localEndpoint,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      tmpDir,
      undefined,
      {
        homeDir: tmpHome,
        decisionSettings: { enabled: false },
        trustedWorkspace: true,
        headless: true
      }
    )

    // File path is NOT intercepted as slash command
    const pathRes = await dispatchHeadlessSlashCommand(session, "/Users/dev/app.ts explain this", {
      cwd: tmpDir
    })
    expect(pathRes.kind).toBe("not-slash")

    // /help runs locally without LLM
    const helpRes = await dispatchHeadlessSlashCommand(session, "/help", { cwd: tmpDir })
    expect(helpRes.kind).toBe("output")
    if (helpRes.kind === "output") {
      expect(helpRes.ok).toBe(true)
      expect(helpRes.text).toContain("Available commands:")
    }

    // /diff returns real workspace git diff
    const diffRes = await dispatchHeadlessSlashCommand(session, "/diff", { cwd: tmpDir })
    expect(diffRes.kind).toBe("output")
    if (diffRes.kind === "output") {
      expect(diffRes.ok).toBe(true)
      expect(diffRes.text).toContain("+hello world")
    }

    // /compact emits compact_boundary callback
    let sawCompactBoundary = false
    const compactRes = await dispatchHeadlessSlashCommand(session, "/compact", {
      cwd: tmpDir,
      onCompactBoundary: (info) => {
        sawCompactBoundary = info.trigger === "manual"
      }
    })
    expect(compactRes.kind).toBe("output")
    expect(sawCompactBoundary).toBe(true)

    // End-to-end runHeadlessPrompt with -p "/help" in json mode (zero LLM calls!)
    let llmCalls = 0
    let jsonOut = ""
    const codeHelp = await runHeadlessPrompt({
      prompt: "/help",
      cwd: tmpDir,
      homeDir: tmpHome,
      outputFormat: "json",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => {
        jsonOut += c
      },
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        llmCalls += 1
        return makeSseResponse([])
      }
    })
    expect(codeHelp).toBe(0)
    expect(llmCalls).toBe(0)
    const parsedHelp = Schema.decodeUnknownSync(HeadlessJsonResultSchema)(JSON.parse(jsonOut.trim()))
    expect(parsedHelp.ok).toBe(true)
    expect(parsedHelp.stopReason).toBe("slash_command")
    expect(parsedHelp.text).toContain("Available commands:")

    // Unknown slash command returns exit code 2 cleanly
    let errOut = ""
    const codeUnknown = await runHeadlessPrompt({
      prompt: "/definitely_unknown_slash_cmd",
      cwd: tmpDir,
      homeDir: tmpHome,
      outputFormat: "text",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: () => {},
      writeStderr: (c) => {
        errOut += c
      },
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        return makeSseResponse([])
      }
    })
    expect(codeUnknown).toBe(2)
    expect(errOut).toContain("Unknown command")
  })

  it("expands and runs workspace custom .md commands and SKILL.md skills in headless -p '/...'", async () => {
    const tmpDir = makeTempDir("psionic-w1d-skills-")
    const tmpHome = makeTempDir("psionic-w1d-skills-home-")

    // Create workspace custom command: .openagents/commands/audit-diff.md
    const cmdDir = path.join(tmpDir, ".openagents", "commands")
    fs.mkdirSync(cmdDir, { recursive: true })
    fs.writeFileSync(
      path.join(cmdDir, "audit-diff.md"),
      `---\ndescription: Audit target file\n---\nPerform a strict security audit of $ARGUMENTS.\n`,
      "utf8"
    )

    // Create workspace skill: .openagents/skills/quick-check/SKILL.md
    const skillDir = path.join(tmpDir, ".openagents", "skills", "quick-check")
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---\nname: quick-check\ndescription: Quick verification skill\n---\nRun quick verification for $ARGUMENTS.\n`,
      "utf8"
    )

    const capturedPrompts: Array<string> = []
    const streamOut: Array<string> = []

    // 1. Custom command in stream-json
    const codeCmd = await runHeadlessPrompt({
      prompt: "/audit-diff src/auth.ts",
      cwd: tmpDir,
      homeDir: tmpHome,
      trustWorkspace: true,
      outputFormat: "stream-json",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => streamOut.push(c),
      writeStderr: () => {},
      fetchImpl: async (input, init) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string; content: string }>
        }
        const userMsg = body.messages?.find((m) => m.role === "user")?.content ?? ""
        capturedPrompts.push(userMsg)
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Audit clean." }, finish_reason: "stop" }] })
        ])
      }
    })
    expect(codeCmd).toBe(0)
    expect(capturedPrompts[0]).toContain("Perform a strict security audit of src/auth.ts.")
    const cmdEvents = parseNdjsonEvents(streamOut.join(""))
    expect(cmdEvents.some((e) => e.type === "slash_command" && e.command === "audit-diff" && e.kind === "prompt")).toBe(true)
    expect(cmdEvents.some((e) => e.type === "result" && e.ok && e.text === "Audit clean.")).toBe(true)

    // 2. Workspace SKILL.md dispatch in text mode
    let skillOut = ""
    const codeSkill = await runHeadlessPrompt({
      prompt: "/quick-check packages/ui",
      cwd: tmpDir,
      homeDir: tmpHome,
      trustWorkspace: true,
      outputFormat: "text",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => {
        skillOut += c
      },
      writeStderr: () => {},
      fetchImpl: async (input, init) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          messages?: Array<{ role: string; content: string }>
        }
        const userMsg = body.messages?.find((m) => m.role === "user")?.content ?? ""
        capturedPrompts.push(userMsg)
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Skill verified." }, finish_reason: "stop" }] })
        ])
      }
    })
    expect(codeSkill).toBe(0)
    expect(skillOut).toBe("Skill verified.\n")
    expect(capturedPrompts[1]).toContain('<skill name="quick-check"')
    expect(capturedPrompts[1]).toContain("User request: packages/ui")

    // 2b. Forked SKILL.md (`context: fork`) dispatches via runForkedSkill
    const forkSkillDir = path.join(tmpDir, ".openagents", "skills", "fork-check")
    fs.mkdirSync(forkSkillDir, { recursive: true })
    fs.writeFileSync(
      path.join(forkSkillDir, "SKILL.md"),
      `---\nname: fork-check\ndescription: Isolated forked skill\ncontext: fork\n---\nCheck target in isolation.\n`,
      "utf8"
    )
    let forkOut = ""
    const codeForkSkill = await runHeadlessPrompt({
      prompt: "/fork-check src/index.ts",
      cwd: tmpDir,
      homeDir: tmpHome,
      trustWorkspace: true,
      outputFormat: "json",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => {
        forkOut += c
      },
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Forked skill summary." }, finish_reason: "stop" }] })
        ])
      }
    })
    expect(codeForkSkill).toBe(0)
    const forkEnv = Schema.decodeUnknownSync(HeadlessJsonResultSchema)(JSON.parse(forkOut.trim()))
    expect(forkEnv.ok).toBe(true)
    expect(forkEnv.text).toContain("Forked skill summary.")

    // 3. /compact inside bidirectional stream-json emits `compact_boundary` and `slash_command`
    const bidirIn = new PassThrough()
    const bidirOut: Array<string> = []
    bidirIn.end(`${JSON.stringify({ type: "user", prompt: "/compact" })}\n`)
    const codeBidirCompact = await runHeadlessPrompt({
      inputFormat: "stream-json",
      outputFormat: "stream-json",
      stdinStream: bidirIn,
      cwd: tmpDir,
      homeDir: tmpHome,
      trustWorkspace: true,
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => bidirOut.push(c),
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        return makeSseResponse([])
      }
    })
    expect(codeBidirCompact).toBe(0)
    const bidirEvents = parseNdjsonEvents(bidirOut.join(""))
    expect(bidirEvents.some((e) => e.type === "compact_boundary" && e.trigger === "manual")).toBe(true)
    expect(bidirEvents.some((e) => e.type === "slash_command" && e.command === "compact")).toBe(true)
  })
})
