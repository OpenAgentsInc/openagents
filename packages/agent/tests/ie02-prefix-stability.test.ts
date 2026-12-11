import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  canonicalizeOpenAiToolsForPrefix,
  computeQwen4SnapshotASha256,
  CONFIDENTIAL_QWEN4_MODEL_ID,
  deriveStableSessionCacheSalt,
  MAX_DYNAMIC_NAMESPACE_LOOKUP_BYTES,
  MAX_QWEN4_GPU_TOP_K,
  normalizeQwen4MessagesForPrefix,
  OPENAGENTS_PROVIDER_ID,
  OpenAgentsEngine,
  PSIONIC_PROVIDER_ID,
  PSIONIC_QWEN4_MODEL_ID
} from "../src/index.ts"

interface CapturedWireRequest {
  readonly url: string
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly body: Record<string, unknown>
}

/**
 * Mirrors `psionic/lib/qwen4/chat-encode.coax` (`q4_chat_encode_json`) segment byte rendering
 * so we can verify exact token/byte prefix identity across prewarm and Turns 1..10.
 */
const encodeQwen4PromptBytesForTest = (
  body: Record<string, unknown>,
  opts?: { readonly includeGenerationPrompt?: boolean }
): string => {
  const effort = String(body["reasoning_effort"] ?? "high").trim().toLowerCase()
  const effortLine = `Reasoning effort is set to ${effort}.`
  const tools = Array.isArray(body["tools"]) ? body["tools"] : []
  let out = `<|im_start|>system\n${effortLine}`
  if (tools.length > 0) {
    out +=
      "\n\n# Tools\n\nYou may call one or more functions to assist with the user query.\n\nYou are provided with function signatures within <tools></tools> XML tags:\n<tools>\n"
    for (const t of tools) {
      out += `${JSON.stringify(t)}\n`
    }
    out +=
      "</tools>\n\nIf you choose to call a function, use exactly this format:\n<tool_call>\n<function={function-name}>\n<parameter={parameter-name}>\n{parameter-value}\n</parameter>\n</function>\n</tool_call>"
  }
  out += "<|im_end|>\n"

  const messages = Array.isArray(body["messages"])
    ? (body["messages"] as ReadonlyArray<Record<string, unknown>>)
    : []
  for (const m of messages) {
    const role = String(m["role"] ?? "")
    const rawContent = m["content"]
    const textContent =
      typeof rawContent === "string"
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent
              .map((p) =>
                typeof p === "object" && p !== null && typeof (p as Record<string, unknown>)["text"] === "string"
                  ? ((p as Record<string, unknown>)["text"] as string)
                  : ""
              )
              .join("")
          : ""
    if (role === "system") {
      out += `<|im_start|>system\n${textContent}<|im_end|>\n`
    } else if (role === "user") {
      out += `<|im_start|>user\n${textContent}<|im_end|>\n`
    } else if (role === "assistant") {
      const reason =
        typeof m["reasoning_content"] === "string" ? m["reasoning_content"].trim() : ""
      out += `<|im_start|>assistant\n<think>${reason}</think>`
      if (textContent.trim().length > 0) {
        out += textContent.trim()
      }
      const toolCalls = Array.isArray(m["tool_calls"])
        ? (m["tool_calls"] as ReadonlyArray<Record<string, unknown>>)
        : []
      for (const tc of toolCalls) {
        const fn = (tc["function"] as Record<string, unknown> | undefined) ?? tc
        const fnName = String(fn["name"] ?? "")
        const rawArgs = fn["arguments"]
        const parsedArgs =
          typeof rawArgs === "string" && rawArgs.trim().startsWith("{")
            ? (JSON.parse(rawArgs) as Record<string, unknown>)
            : typeof rawArgs === "object" && rawArgs !== null
              ? (rawArgs as Record<string, unknown>)
              : {}
        out += `<tool_call>\n<function=${fnName}>\n`
        for (const [k, v] of Object.entries(parsedArgs)) {
          const renderedVal = typeof v === "string" ? v : JSON.stringify(v)
          out += `<parameter=${k}>\n${renderedVal}\n</parameter>\n`
        }
        out += "</function>\n</tool_call>"
      }
      out += "<|im_end|>\n"
    } else if (role === "tool") {
      out += `<|im_start|>tool\n${textContent}\n<|im_end|>\n`
    }
  }

  if (opts?.includeGenerationPrompt) {
    out += "<|im_start|>assistant\n<think>"
    if (effort === "off") out += "</think>"
  }
  return out
}

describe("IE-02 Prompt Prefix-Stability & Snapshot A Prewarm (#14645)", () => {
  const tempDirs: Array<string> = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("canonicalizes tool JSON schemas, assistant <think>+<tool_call> messages, and Snapshot A SHA-256 keys deterministically", () => {
    const toolsOrderA = [
      {
        function: {
          parameters: {
            $schema: "http://json-schema.org/draft-07/schema#",
            required: ["oldString", "filePath"],
            type: "object",
            properties: {
              oldString: { description: "Old", type: "string" },
              filePath: { type: "string", description: "Path" }
            }
          },
          description: "Edit file",
          name: "edit",
          strict: false
        },
        type: "function"
      },
      {
        type: "function",
        function: {
          name: "read",
          description: "Read file",
          parameters: {
            type: "object",
            additionalProperties: false,
            properties: { filePath: { type: "string", description: "Path" } },
            required: ["filePath"]
          }
        }
      }
    ]

    const toolsOrderB = [
      {
        type: "function",
        function: {
          name: "read",
          description: "Read file",
          parameters: {
            required: ["filePath"],
            properties: { filePath: { description: "Path", type: "string" } },
            type: "object"
          }
        }
      },
      {
        type: "function",
        function: {
          name: "edit",
          description: "Edit file",
          parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
              filePath: { description: "Path", type: "string" },
              oldString: { type: "string", description: "Old" }
            },
            required: ["filePath", "oldString"]
          }
        }
      }
    ]

    const canonA = canonicalizeOpenAiToolsForPrefix(toolsOrderA)
    const canonB = canonicalizeOpenAiToolsForPrefix(toolsOrderB)
    expect(JSON.stringify(canonA)).toBe(JSON.stringify(canonB))
    expect(canonA.map((t) => t.function.name)).toEqual(["edit", "read"])

    const key1 = computeQwen4SnapshotASha256({
      modelIdentityKey: "Qwen4-35B-A3B-Q4_K_M.gguf:21000000000",
      backend: "metal",
      mtpActive: true,
      reasoningEffort: "high",
      systemPrompt: "You are OpenAgents.",
      tools: toolsOrderA
    })
    const key2 = computeQwen4SnapshotASha256({
      modelIdentityKey: "Qwen4-35B-A3B-Q4_K_M.gguf:21000000000",
      backend: "metal",
      mtpActive: true,
      reasoningEffort: "high",
      systemPrompt: "You are OpenAgents.",
      tools: toolsOrderB
    })
    const keyChangedLora = computeQwen4SnapshotASha256({
      modelIdentityKey: "Qwen4-35B-A3B-Q4_K_M.gguf:21000000000",
      backend: "metal",
      mtpActive: true,
      loraKey: "v15_L11_24.safetensors:abc123",
      reasoningEffort: "high",
      systemPrompt: "You are OpenAgents.",
      tools: toolsOrderB
    })
    expect(key1).toBe(key2)
    expect(keyChangedLora).not.toBe(key1)

    const msgNorm = normalizeQwen4MessagesForPrefix([
      {
        role: "assistant",
        content: "<think>\nInspect target.ts first.\n</think>\n\n",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: {
              name: "edit",
              arguments: '{"oldString":"a","filePath":"target.ts"}'
            }
          }
        ]
      }
    ])
    expect(msgNorm.changed).toBe(true)
    const normalizedAsst = msgNorm.messages[0] as Record<string, unknown>
    expect(normalizedAsst["reasoning_content"]).toBe("Inspect target.ts first.")
    expect(normalizedAsst["content"]).toBeNull()
    // Exact argument key order emitted by the model MUST remain untouched for Snapshot B parity!
    expect(
      ((normalizedAsst["tool_calls"] as Array<Record<string, unknown>>)[0]?.["function"] as Record<
        string,
        unknown
      >)?.["arguments"]
    ).toBe('{"oldString":"a","filePath":"target.ts"}')
  })

  it("proves 100% prefix byte-identity across prewarm + a 10-turn multi-tool session (including dynamic MCP connect, git edits, memory, and pinned context) + cross-session Snapshot A parity", async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ie02-10turn-"))
    tempDirs.push(repoDir)
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["config", "user.email", "ie02@openagents.com"], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["config", "user.name", "IE-02 Test"], { cwd: repoDir, stdio: "ignore" })
    fs.writeFileSync(path.join(repoDir, "calc.ts"), "export const add = (a: number, b: number) => a + b\n", "utf8")
    execFileSync("git", ["add", "calc.ts"], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" })

    const capturedPrewarms: Array<CapturedWireRequest> = []
    const capturedChatReqs: Array<CapturedWireRequest> = []
    let turnScriptStep = 0

    // Script a 10-user-turn session where odd turns invoke tools (`read`, `edit`, `get_dynamic_tools`, `call_dynamic_tool`)
    // before answering, exercising both intra-turn Snapshot B tool loops and cross-turn multi-turn follow-ups!
    const server = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8")
        const parsed = raw.trim().length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {}
        if (req.url === "/v1/prefix/prewarm" || req.url === "/v1/prefix-prewarm") {
          capturedPrewarms.push({ url: req.url, headers: req.headers, body: parsed })
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              status: "ok",
              prompt_tokens: 2800,
              cached_tokens: 0,
              prefilled_tokens: 2800,
              prefill_ms: 420.0,
              saved_to_disk: true
            })
          )
          return
        }
        if (req.url === "/v1/workspace-context") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        if (req.url === "/v1/chat/completions") {
          capturedChatReqs.push({ url: req.url, headers: req.headers, body: parsed })
          const msgs = Array.isArray(parsed["messages"])
            ? (parsed["messages"] as Array<Record<string, unknown>>)
            : []
          const lastRole = String(msgs[msgs.length - 1]?.["role"] ?? "")
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache"
          })

          // Emit a tool call when the latest message is `user` on turns 1, 3, 5, 7, 9
          let emitTool: { readonly id: string; readonly name: string; readonly args: Record<string, unknown> } | null = null
          if (lastRole === "user") {
            turnScriptStep += 1
            if (turnScriptStep === 1) {
              emitTool = {
                id: "call_t1_read",
                name: "read",
                args: { filePath: path.join(repoDir, "calc.ts") }
              }
            } else if (turnScriptStep === 3) {
              emitTool = {
                id: "call_t3_edit",
                name: "edit",
                args: {
                  filePath: path.join(repoDir, "calc.ts"),
                  oldString: "export const add = (a: number, b: number) => a + b",
                  newString: "export const add = (a: number, b: number): number => a + b"
                }
              }
            } else if (turnScriptStep === 5) {
              emitTool = {
                id: "call_t5_mem",
                name: "memory_remember",
                args: {
                  key: "calc-convention",
                  fact: "Explicit return types required in calc.ts",
                  scope: "project"
                }
              }
            } else if (turnScriptStep === 7) {
              emitTool = {
                id: "call_t7_read2",
                name: "read",
                args: { filePath: path.join(repoDir, "calc.ts") }
              }
            } else if (turnScriptStep === 9) {
              emitTool = {
                id: "call_t9_grep",
                name: "grep",
                args: { pattern: "add", path: repoDir }
              }
            }
          }

          if (emitTool) {
            const chunk1 = {
              id: `cmpl-${capturedChatReqs.length}`,
              object: "chat.completion.chunk",
              created: 1700000000 + capturedChatReqs.length,
              model: PSIONIC_QWEN4_MODEL_ID,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    reasoning_content: `Step ${turnScriptStep}: inspecting workspace deterministically.`
                  },
                  finish_reason: null
                }
              ]
            }
            const chunk2 = {
              id: `cmpl-${capturedChatReqs.length}`,
              object: "chat.completion.chunk",
              created: 1700000000 + capturedChatReqs.length,
              model: PSIONIC_QWEN4_MODEL_ID,
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: emitTool.id,
                        type: "function",
                        function: {
                          name: emitTool.name,
                          arguments: JSON.stringify(emitTool.args)
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ],
              usage: {
                prompt_tokens: 3000 + capturedChatReqs.length * 40,
                completion_tokens: 24,
                prompt_tokens_details: { cached_tokens: 2960 + capturedChatReqs.length * 40 }
              }
            }
            res.write(`data: ${JSON.stringify(chunk1)}\n\n`)
            res.write(`data: ${JSON.stringify(chunk2)}\n\n`)
            res.write("data: [DONE]\n\n")
            res.end()
            return
          }

          const replyChunk = {
            id: `cmpl-${capturedChatReqs.length}`,
            object: "chat.completion.chunk",
            created: 1700000000 + capturedChatReqs.length,
            model: PSIONIC_QWEN4_MODEL_ID,
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  reasoning_content: `Completed turn ${turnScriptStep}.`,
                  content: `Ack turn ${turnScriptStep}.`
                },
                finish_reason: "stop"
              }
            ],
            usage: {
              prompt_tokens: 3050 + capturedChatReqs.length * 40,
              completion_tokens: 16,
              prompt_tokens_details: { cached_tokens: 3010 + capturedChatReqs.length * 40 }
            }
          }
          res.write(`data: ${JSON.stringify(replyChunk)}\n\n`)
          res.write("data: [DONE]\n\n")
          res.end()
          return
        }
        res.writeHead(404)
        res.end()
      })
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port
    const baseUrl = `http://127.0.0.1:${port}/v1`

    let enabledDelegates: Array<"antigravity" | "claude"> = []
    const cfgDir = path.join(repoDir, ".oa-cfg")
    const engine = new OpenAgentsEngine({
      cwd: repoDir,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      getEnabledExternalDelegates: () => enabledDelegates,
      psionic: {
        ensureServerBaseUrl: async () => baseUrl,
        getContextLimit: () => 262_144,
        ensureQwen4ServerBaseUrl: async () => baseUrl,
        getQwen4ContextLimit: () => 262_144,
        getReasoningEffort: () => "medium"
      }
    })

    try {
      await engine.start()
      engine.setModel(`${PSIONIC_PROVIDER_ID}/${PSIONIC_QWEN4_MODEL_ID}`)

      // 0. Compact dynamic tool lookup check (`<= 8 KiB` instead of `25.5 KB`)
      const dynLookup = engine.getDynamicToolRegistry().lookup({ namespace: "openagents" })
      expect(Buffer.byteLength(dynLookup, "utf8")).toBeLessThanOrEqual(
        MAX_DYNAMIC_NAMESPACE_LOOKUP_BYTES
      )
      const parsedLookup = JSON.parse(dynLookup) as Record<string, unknown>
      expect(parsedLookup["mode"]).toBe("namespace")
      expect(parsedLookup["namespace"]).toBe("openagents")
      expect(Array.isArray(parsedLookup["tools"])).toBe(true)

      // 1. Idle boot prewarm BEFORE any session exists!
      const prewarmRes = await engine.prewarmInferenceConnection({ force: true })
      expect(prewarmRes.warmed).toBe(true)
      expect(capturedPrewarms).toHaveLength(1)
      const prewarmBody = capturedPrewarms[0]!.body
      expect(prewarmBody["system_only"]).toBe(true)
      expect(prewarmBody["reasoning_effort"]).toBe("high")
      const prewarmTools = prewarmBody["tools"] as Array<Record<string, unknown>>
      expect(Array.isArray(prewarmTools)).toBe(true)
      expect(prewarmTools.length).toBeGreaterThanOrEqual(6)

      // 2. Run 10 full user turns (with 5 tool-calling loops = 15 outbound LLM calls) while
      // mutating workspace files, connecting dynamic MCP tools, updating pinned context, and toggling delegates!
      for (let turn = 1; turn <= 10; turn += 1) {
        if (turn === 4) {
          // Connect a brand-new external MCP server mid-session — MUST NOT mutate static `tools` prefix!
          await engine.getDynamicToolRegistry().connectNamespace({
            namespace: "github_mcp",
            description: "GitHub MCP tools",
            tools: [
              {
                name: "list_prs",
                description: "List pull requests",
                inputSchema: Schema.Struct({ repo: Schema.String }),
                readOnly: true,
                execute: () => "[]"
              }
            ]
          })
        }
        if (turn === 6) {
          engine.setPinnedContext("Always keep pure functions in calc.ts.")
          fs.writeFileSync(path.join(repoDir, "extra.ts"), "export const MUL = 2\n", "utf8")
        }
        if (turn === 8) {
          enabledDelegates = ["antigravity"]
          engine.setTimezone("America/Chicago")
        }

        await engine.sendPrompt(`Turn ${turn}: continue working on calc.ts`, {
          conversationId: "conv-ie02-10turn"
        })
        await engine.waitForIdle()
      }

      // 10 user turns + 5 intra-turn tool continuations = 15 LLM requests
      expect(capturedChatReqs.length).toBe(15)
      expect(engine.getHarnessDiagnostics().prefixInvalidations).toBe(0)

      // 3. Verify Turn 1's `system + tools` is 100% BYTE-FOR-BYTE IDENTICAL to Boot Prewarm (`Snapshot A`)!
      const prewarmBytes = encodeQwen4PromptBytesForTest(prewarmBody, {
        includeGenerationPrompt: false
      })
      const turn1FullBytes = encodeQwen4PromptBytesForTest(capturedChatReqs[0]!.body, {
        includeGenerationPrompt: true
      })
      expect(turn1FullBytes.slice(0, prewarmBytes.length)).toBe(prewarmBytes)
      expect(JSON.stringify(capturedChatReqs[0]!.body["tools"])).toBe(
        JSON.stringify(prewarmBody["tools"])
      )
      const turn1SysMsg = (capturedChatReqs[0]!.body["messages"] as Array<Record<string, unknown>>)[0]!
      expect(turn1SysMsg["role"]).toBe("system")
      expect(turn1SysMsg["content"]).toBe(
        (prewarmBody["messages"] as Array<Record<string, unknown>>)[0]!["content"]
      )
      // Zero random `ses_...` IDs inside static `system` prompt!
      expect(String(turn1SysMsg["content"])).not.toMatch(/\bses_[A-Za-z0-9]+/)

      // 4. Verify across ALL 15 requests (Turns 1..10) that request `k` is a 100% exact prefix of request `k+1`
      // AND sampling defaults keep greedy GPU `dvocab` active (`temperature: 0`, `repeat_penalty: 1`, `top_k <= 40`)!
      for (let i = 0; i < capturedChatReqs.length; i += 1) {
        const reqBody = capturedChatReqs[i]!.body
        expect(reqBody["temperature"]).toBe(0)
        expect(reqBody["repeat_penalty"]).toBe(1)
        expect(reqBody["presence_penalty"]).toBe(0)
        expect(reqBody["frequency_penalty"]).toBe(0)
        expect(Number(reqBody["top_k"])).toBeLessThanOrEqual(MAX_QWEN4_GPU_TOP_K)
        expect(reqBody["preserve_thinking"]).toBe(true)
        expect(reqBody["cache_prompt"]).toBe(true)
        expect(JSON.stringify(reqBody["tools"])).toBe(JSON.stringify(prewarmBody["tools"]))

        if (i > 0) {
          const prevWithoutGenPrompt = encodeQwen4PromptBytesForTest(
            capturedChatReqs[i - 1]!.body,
            { includeGenerationPrompt: false }
          )
          const currWithGenPrompt = encodeQwen4PromptBytesForTest(reqBody, {
            includeGenerationPrompt: true
          })
          expect(currWithGenPrompt.startsWith(prevWithoutGenPrompt)).toBe(true)
        }
      }

      // 5. Start a BRAND-NEW Session 2 after git dirtiness + memory + MCP connect:
      // Its static `Snapshot A` (`system + tools`) MUST still match Boot Prewarm 100% byte-for-byte!
      enabledDelegates = []
      const beforeSession2Count = capturedChatReqs.length
      await engine.sendPrompt("Quick question in brand new session.", {
        conversationId: "conv-ie02-session-2"
      })
      await engine.waitForIdle("conv-ie02-session-2")
      expect(capturedChatReqs.length).toBe(beforeSession2Count + 1)
      const session2Req = capturedChatReqs[beforeSession2Count]!.body
      const session2Bytes = encodeQwen4PromptBytesForTest(session2Req, {
        includeGenerationPrompt: true
      })
      expect(session2Bytes.startsWith(prewarmBytes)).toBe(true)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 45_000)

  it("injects stable X-Psionic-Cache-Salt, preserve_thinking, reasoning_content replay, and greedy sampling defaults on confidential/psionic-qwen4", async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ie02-conf-qwen4-"))
    tempDirs.push(repoDir)
    const seen: Array<CapturedWireRequest> = []
    let callNum = 0

    const cloudMock = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        if (req.method === "OPTIONS") {
          res.writeHead(204)
          res.end()
          return
        }
        const raw = Buffer.concat(chunks).toString("utf8")
        const parsed = JSON.parse(raw) as Record<string, unknown>
        seen.push({ url: req.url ?? "", headers: req.headers, body: parsed })
        callNum += 1
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        if (callNum === 1) {
          res.write(
            `data: ${JSON.stringify({
              id: "conf-1",
              object: "chat.completion.chunk",
              created: 1,
              model: CONFIDENTIAL_QWEN4_MODEL_ID,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    reasoning_content: "Reading target file in TEE.",
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_conf_1",
                        type: "function",
                        function: {
                          name: "glob",
                          arguments: JSON.stringify({ pattern: "*.ts" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ],
              usage: { prompt_tokens: 3200, completion_tokens: 20 }
            })}\n\n`
          )
        } else {
          res.write(
            `data: ${JSON.stringify({
              id: `conf-${callNum}`,
              object: "chat.completion.chunk",
              created: 2,
              model: CONFIDENTIAL_QWEN4_MODEL_ID,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    reasoning_content: "Answering user.",
                    content: "Done."
                  },
                  finish_reason: "stop"
                }
              ],
              usage: { prompt_tokens: 3260, completion_tokens: 10 }
            })}\n\n`
          )
        }
        res.write("data: [DONE]\n\n")
        res.end()
      })
    })

    await new Promise<void>((resolve) => cloudMock.listen(0, "127.0.0.1", () => resolve()))
    const port = (cloudMock.address() as AddressInfo).port

    const engine = new OpenAgentsEngine({
      cwd: repoDir,
      configDir: path.join(repoDir, ".cfg"),
      databasePath: ":memory:",
      apiOrigin: `http://127.0.0.1:${port}`,
      initialAuthHeader: "Bearer oa_test_token",
      enableRequestCompression: false
    })

    try {
      await engine.start()
      engine.setModel(`${OPENAGENTS_PROVIDER_ID}/${CONFIDENTIAL_QWEN4_MODEL_ID}`)
      await engine.sendPrompt("Check files", { conversationId: "conv-conf-1" })
      await engine.waitForIdle()
      await engine.sendPrompt("Follow up turn 2", { conversationId: "conv-conf-1" })
      await engine.waitForIdle()

      expect(seen.length).toBe(3)
      const salt0 = String(seen[0]!.headers["x-psionic-cache-salt"] ?? "")
      expect(salt0).toMatch(/^[0-9a-f]{32}$/)
      expect(seen[1]!.headers["x-psionic-cache-salt"]).toBe(salt0)
      expect(seen[2]!.headers["x-psionic-cache-salt"]).toBe(salt0)
      expect(deriveStableSessionCacheSalt("ses_abc", "team_1")).toHaveLength(32)

      // Turn 2 follow-up MUST preserve Turn 1's `reasoning_content` (`preserve_thinking: true`)
      const turn2Body = seen[2]!.body
      expect(turn2Body["preserve_thinking"]).toBe(true)
      expect(turn2Body["cache_prompt"]).toBe(true)
      expect(turn2Body["temperature"]).toBe(0)
      expect(turn2Body["repeat_penalty"]).toBe(1)
      const turn2Msgs = turn2Body["messages"] as Array<Record<string, unknown>>
      const replayedAsst = turn2Msgs.find((m) => m["role"] === "assistant")
      expect(replayedAsst).toMatchObject({ reasoning_content: "Reading target file in TEE." })

      // Exact prefix continuity across Turn 1 -> Tool Continuation -> Turn 2
      const step1Prefix = encodeQwen4PromptBytesForTest(seen[0]!.body, {
        includeGenerationPrompt: false
      })
      const step2Full = encodeQwen4PromptBytesForTest(seen[1]!.body, {
        includeGenerationPrompt: true
      })
      const step2Prefix = encodeQwen4PromptBytesForTest(seen[1]!.body, {
        includeGenerationPrompt: false
      })
      const step3Full = encodeQwen4PromptBytesForTest(seen[2]!.body, {
        includeGenerationPrompt: true
      })
      expect(step2Full.startsWith(step1Prefix)).toBe(true)
      expect(step3Full.startsWith(step2Prefix)).toBe(true)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => cloudMock.close(() => resolve()))
    }
  }, 30_000)
})
