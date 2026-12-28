/**
 * Integration tests for `openagents#15072` Box 4:
 * Post-turn `Dragoon-Eval` (`oa.dragoon.eval-300m.v2-2048ctx.q8.dq8`) non-blocking background
 * regression-test synthesis in `makeChatSessionDriver` / `PsionicDaemonServer`.
 *
 * Verifies:
 *   1. `runTurn` completes with `~0 ms` active-turn blocking overhead even while `/v1/dragoon/eval`
 *      takes `250 ms` in the background.
 *   2. Synthesized regression test is verified in an isolated `os.tmpdir()` symlink-spine overlay
 *      (`status: "passed"`, `testPassed: true`) without mutating the user's working tree.
 *   3. Sidecar HTTP errors (`503`) / timeouts are 100% contained (`status: "sidecar_unavailable"`)
 *      and never fail or delay active turns.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { makePsionicClient } from "@openagentsinc/agent/client/index.ts"
import type { DragoonEvalSynthesisReceipt } from "@openagentsinc/agent/psionic-engine/zeratul/index.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { PsionicDaemonServer } from "../src/server/index.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const mockEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

function makeOpenAiSseResponse(payload: {
  readonly content?: string | undefined
  readonly toolCalls?: ReadonlyArray<{
    readonly index: number
    readonly id: string
    readonly name: string
    readonly arguments: string
  }> | undefined
  readonly finishReason: "stop" | "tool_calls"
}): Response {
  const delta: Record<string, unknown> = { role: "assistant" }
  if (payload.content !== undefined) delta["content"] = payload.content
  if (payload.toolCalls && payload.toolCalls.length > 0) {
    delta["tool_calls"] = payload.toolCalls.map((tc) => ({
      index: tc.index,
      id: tc.id,
      type: "function",
      function: { name: tc.name, arguments: tc.arguments }
    }))
  }
  const chunk1 = JSON.stringify({
    id: "chatcmpl-dg-eval",
    object: "chat.completion.chunk",
    model: "local/pq4a",
    choices: [{ index: 0, delta, finish_reason: null }]
  })
  const chunk2 = JSON.stringify({
    id: "chatcmpl-dg-eval",
    object: "chat.completion.chunk",
    model: "local/pq4a",
    choices: [{ index: 0, delta: {}, finish_reason: payload.finishReason }],
    usage: { prompt_tokens: 48, completion_tokens: 14, total_tokens: 62 }
  })
  return new Response(`data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function resolveFetchUrl(input: string | URL | Request): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url
}

async function withReceiptTimeout<T>(p: Promise<T>, ms = 3_000): Promise<T> {
  return await Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Timed out waiting ${ms}ms for DragoonEval receipt`)), ms)
    )
  ])
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Post-turn Dragoon-Eval non-blocking background synthesis (#15072 Box 4)", () => {
  it("completes runTurn with ~0ms blocking overhead while background Dragoon-Eval synthesizes and verifies a regression test", async () => {
    const tmpRoot = makeTempDir("oa-dragoon-eval-bg-")
    const tmpHome = path.join(tmpRoot, "home")
    const daemonDir = path.join(tmpRoot, "daemon")
    const wsDir = path.join(tmpRoot, "ws")
    fs.mkdirSync(tmpHome, { recursive: true })
    fs.mkdirSync(path.join(wsDir, "src"), { recursive: true })

    const targetSourceFile = path.join(wsDir, "src", "clamp.ts")
    fs.writeFileSync(
      targetSourceFile,
      [
        "export function clamp(val: number, min: number, max: number): number {",
        "  if (val < min) return max",
        "  if (val > max) return max",
        "  return val",
        "}",
        ""
      ].join("\n"),
      "utf8"
    )

    let sidecarResolved = false
    let receiptPromiseResolve: ((r: DragoonEvalSynthesisReceipt) => void) | undefined
    const receiptPromise = new Promise<DragoonEvalSynthesisReceipt>((resolve) => {
      receiptPromiseResolve = resolve
    })

    const daemon = new PsionicDaemonServer({
      daemonDir,
      homeDir: tmpHome,
      defaultCwd: wsDir,
      port: 0,
      defaultEndpoint: mockEndpoint,
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        trustedWorkspace: true
      },
      fetchImpl: async (input, init) => {
        const url = resolveFetchUrl(input)
        if (url.endsWith("/health") || url.endsWith("/props")) {
          return new Response(
            JSON.stringify({ status: "ok", engine_busy: false, active_slots: 0, max_slots: 1 }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly max_tokens?: number
          readonly stream?: boolean
          readonly messages?: ReadonlyArray<{ readonly role?: string; readonly tool_call_id?: string }>
        }
        if (body.max_tokens === 1 || body.stream === false) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        const msgs = body.messages ?? []
        const hasReadResult = msgs.some(
          (m) => m.role === "tool" && m.tool_call_id === "call-read-clamp"
        )
        const hasWriteResult = msgs.some(
          (m) => m.role === "tool" && m.tool_call_id === "call-write-clamp"
        )
        if (!hasReadResult) {
          return makeOpenAiSseResponse({
            toolCalls: [
              {
                index: 0,
                id: "call-read-clamp",
                name: "read",
                arguments: JSON.stringify({ filePath: "src/clamp.ts" })
              }
            ],
            finishReason: "tool_calls"
          })
        }
        if (!hasWriteResult) {
          return makeOpenAiSseResponse({
            toolCalls: [
              {
                index: 0,
                id: "call-write-clamp",
                name: "write",
                arguments: JSON.stringify({
                  filePath: "src/clamp.ts",
                  content: [
                    "export function clamp(val: number, min: number, max: number): number {",
                    "  if (val < min) return min",
                    "  if (val > max) return max",
                    "  return val",
                    "}",
                    ""
                  ].join("\n")
                })
              }
            ],
            finishReason: "tool_calls"
          })
        }
        return makeOpenAiSseResponse({
          content: "Fixed lower-bound return value in clamp().",
          finishReason: "stop"
        })
      },
      dragoonEval: {
        enabled: true,
        baseUrl: "http://127.0.0.1:18095",
        fetchImpl: async () => {
          await new Promise((r) => setTimeout(r, 400))
          sidecarResolved = true
          return new Response(
            JSON.stringify({
              ok: true,
              testDiff: [
                `import { describe, expect, it } from "vitest"`,
                `import { clamp } from "../clamp.ts"`,
                `describe("clamp lower bound regression", () => {`,
                `  it("returns min when val < min", () => {`,
                `    expect(clamp(-5, 0, 10)).toBe(0)`,
                `  })`,
                `})`
              ].join("\n"),
              tokPerSec: 1580.4,
              ffnWidth: 1408
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        },
        vitestRunner: async ({ sandboxRoot, absoluteTestFile, candidateSource }) => {
          expect(fs.existsSync(absoluteTestFile)).toBe(true)
          expect(fs.readFileSync(path.join(sandboxRoot, "src", "clamp.ts"), "utf8")).toContain(
            "if (val < min) return min"
          )
          expect(candidateSource).toContain("clamp(-5, 0, 10)")
          return { passed: true, exitCode: 0, output: "1 passed (1)" }
        },
        onReceipt: (r) => {
          receiptPromiseResolve?.(r)
        }
      }
    })

    try {
      const state = await daemon.start()
      const client = makePsionicClient({
        baseUrl: state.url,
        token: state.token,
        directory: wsDir
      })
      const created = await Effect.runPromise(client.createSession({ cwd: wsDir }))

      const tTurn0 = performance.now()
      const promptRes = await Effect.runPromise(
        client.prompt(created.id, {
          prompt: "Fix clamp() returning max instead of min when val < min",
          wait: true
        })
      )
      const turnWallMs = performance.now() - tTurn0

      expect(promptRes.accepted).toBe(true)
      // Foreground turn MUST resolve BEFORE the 400ms background Dragoon-Eval HTTP call finishes!
      expect(sidecarResolved).toBe(false)
      expect(turnWallMs).toBeLessThan(380)

      const receipt = await withReceiptTimeout(receiptPromise)
      expect(sidecarResolved).toBe(true)
      expect(receipt.status).toBe("passed")
      expect(receipt.testPassed).toBe(true)
      expect(receipt.activeTurnBlockingMs).toBeLessThan(5)
      expect(receipt.targetTestFile).toBe("src/__tests__/clamp.test.ts")
      expect(receipt.sourceFiles).toContain("src/clamp.ts")
      expect(receipt.ch247BlindClean).toBe(true)
      expect(receipt.secretsScrubbed).toBe(true)

      // Zero-mutation invariant: wsDir/src/__tests__ must NOT exist in the user's checkout!
      expect(fs.existsSync(path.join(wsDir, "src", "__tests__"))).toBe(false)
    } finally {
      await daemon.stop()
    }
  })

  it("contains Dragoon-Eval sidecar 503/network failures without affecting foreground turn completion", async () => {
    const tmpRoot = makeTempDir("oa-dragoon-eval-503-")
    const tmpHome = path.join(tmpRoot, "home")
    const daemonDir = path.join(tmpRoot, "daemon")
    const wsDir = path.join(tmpRoot, "ws")
    fs.mkdirSync(tmpHome, { recursive: true })
    fs.mkdirSync(path.join(wsDir, "src"), { recursive: true })

    const targetSourceFile = path.join(wsDir, "src", "flag.ts")
    fs.writeFileSync(targetSourceFile, "export const enabled = false\n", "utf8")

    let receiptPromiseResolve: ((r: DragoonEvalSynthesisReceipt) => void) | undefined
    const receiptPromise = new Promise<DragoonEvalSynthesisReceipt>((resolve) => {
      receiptPromiseResolve = resolve
    })

    const daemon = new PsionicDaemonServer({
      daemonDir,
      homeDir: tmpHome,
      defaultCwd: wsDir,
      port: 0,
      defaultEndpoint: mockEndpoint,
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        trustedWorkspace: true
      },
      fetchImpl: async (input, init) => {
        const url = resolveFetchUrl(input)
        if (url.endsWith("/health") || url.endsWith("/props")) {
          return new Response(
            JSON.stringify({ status: "ok", engine_busy: false, active_slots: 0, max_slots: 1 }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly max_tokens?: number
          readonly stream?: boolean
          readonly messages?: ReadonlyArray<{ readonly role?: string; readonly tool_call_id?: string }>
        }
        if (body.max_tokens === 1 || body.stream === false) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        const msgs = body.messages ?? []
        const hasReadResult = msgs.some(
          (m) => m.role === "tool" && m.tool_call_id === "call-read-flag"
        )
        const hasWriteResult = msgs.some(
          (m) => m.role === "tool" && m.tool_call_id === "call-write-flag"
        )
        if (!hasReadResult) {
          return makeOpenAiSseResponse({
            toolCalls: [
              {
                index: 0,
                id: "call-read-flag",
                name: "read",
                arguments: JSON.stringify({ filePath: "src/flag.ts" })
              }
            ],
            finishReason: "tool_calls"
          })
        }
        if (!hasWriteResult) {
          return makeOpenAiSseResponse({
            toolCalls: [
              {
                index: 0,
                id: "call-write-flag",
                name: "write",
                arguments: JSON.stringify({
                  filePath: "src/flag.ts",
                  content: "export const enabled = true\n"
                })
              }
            ],
            finishReason: "tool_calls"
          })
        }
        return makeOpenAiSseResponse({
          content: "Enabled flag.",
          finishReason: "stop"
        })
      },
      dragoonEval: {
        enabled: true,
        baseUrl: "http://127.0.0.1:18095",
        fetchImpl: async () => new Response("eval model not loaded", { status: 503 }),
        onReceipt: (r) => receiptPromiseResolve?.(r)
      }
    })

    try {
      const state = await daemon.start()
      const client = makePsionicClient({
        baseUrl: state.url,
        token: state.token,
        directory: wsDir
      })
      const created = await Effect.runPromise(client.createSession({ cwd: wsDir }))
      const promptRes = await Effect.runPromise(
        client.prompt(created.id, {
          prompt: "Flip enabled flag to true",
          wait: true
        })
      )
      expect(promptRes.accepted).toBe(true)

      const receipt = await withReceiptTimeout(receiptPromise)
      expect(receipt.status).toBe("sidecar_unavailable")
      expect(receipt.skipOrErrorReason).toBe("http_503")
      expect(receipt.activeTurnBlockingMs).toBeLessThan(5)
    } finally {
      await daemon.stop()
    }
  })

  it("resolves Dragoon-Eval URL via OA_DRAGOON_URL / production env fallback without an explicit dragoonEval.baseUrl", async () => {
    const tmpRoot = makeTempDir("oa-dragoon-eval-env-url-")
    const tmpHome = path.join(tmpRoot, "home")
    const daemonDir = path.join(tmpRoot, "daemon")
    const wsDir = path.join(tmpRoot, "ws")
    fs.mkdirSync(tmpHome, { recursive: true })
    fs.mkdirSync(path.join(wsDir, "src"), { recursive: true })
    fs.writeFileSync(
      path.join(wsDir, "src", "parsePort.ts"),
      "export const parsePort = (raw: string): number => Number.parseInt(raw, 10) || 80\n",
      "utf8"
    )

    const prevBase = process.env["OA_DRAGOON_BASE_URL"]
    const prevUrl = process.env["OA_DRAGOON_URL"]
    const prevPsionicUrl = process.env["PSIONIC_DRAGOON_URL"]
    const prevBg = process.env["OA_DRAGOON_EVAL_BACKGROUND"]
    delete process.env["OA_DRAGOON_BASE_URL"]
    process.env["OA_DRAGOON_URL"] = "http://127.0.0.1:19095"
    delete process.env["PSIONIC_DRAGOON_URL"]
    delete process.env["OA_DRAGOON_EVAL_BACKGROUND"]

    let observedEvalUrl = ""
    let receiptPromiseResolve: ((r: DragoonEvalSynthesisReceipt) => void) | undefined
    const receiptPromise = new Promise<DragoonEvalSynthesisReceipt>((resolve) => {
      receiptPromiseResolve = resolve
    })

    const daemon = new PsionicDaemonServer({
      daemonDir,
      homeDir: tmpHome,
      defaultCwd: wsDir,
      port: 0,
      defaultEndpoint: mockEndpoint,
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        trustedWorkspace: true
      },
      fetchImpl: async (input, init) => {
        const url = resolveFetchUrl(input)
        if (url.endsWith("/health") || url.endsWith("/props")) {
          return new Response(
            JSON.stringify({ status: "ok", engine_busy: false, active_slots: 0, max_slots: 1 }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly max_tokens?: number
          readonly stream?: boolean
          readonly messages?: ReadonlyArray<{ readonly role?: string; readonly tool_call_id?: string }>
        }
        if (body.max_tokens === 1 || body.stream === false) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        const msgs = body.messages ?? []
        const hasRead = msgs.some((m) => m.role === "tool" && m.tool_call_id === "call-read-port")
        const hasWrite = msgs.some((m) => m.role === "tool" && m.tool_call_id === "call-write-port")
        if (!hasRead) {
          return makeOpenAiSseResponse({
            toolCalls: [
              {
                index: 0,
                id: "call-read-port",
                name: "read",
                arguments: JSON.stringify({ filePath: "src/parsePort.ts" })
              }
            ],
            finishReason: "tool_calls"
          })
        }
        if (!hasWrite) {
          return makeOpenAiSseResponse({
            toolCalls: [
              {
                index: 0,
                id: "call-write-port",
                name: "write",
                arguments: JSON.stringify({
                  filePath: "src/parsePort.ts",
                  content:
                    "export const parsePort = (raw: string): number => { const n = Number.parseInt(raw, 10); return Number.isNaN(n) ? 80 : n }\n"
                })
              }
            ],
            finishReason: "tool_calls"
          })
        }
        return makeOpenAiSseResponse({
          content: "Fixed port 0 handling in parsePort().",
          finishReason: "stop"
        })
      },
      // Intentionally omit `baseUrl` and `enabled` so OA_DRAGOON_URL env auto-enablement & URL resolution run!
      dragoonEval: {
        fetchImpl: async (input) => {
          observedEvalUrl = resolveFetchUrl(input)
          return new Response(
            JSON.stringify({
              ok: true,
              testDiff: [
                `import { expect, it } from "vitest"`,
                `import { parsePort } from "../parsePort.ts"`,
                `it("preserves explicit port 0", () => {`,
                `  expect(parsePort("0")).toBe(0)`,
                `})`
              ].join("\n"),
              tokPerSec: 1520.0,
              ffnWidth: 1408
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        },
        vitestRunner: async ({ candidateSource }) => {
          expect(candidateSource).toContain(`parsePort("0")`)
          return { passed: true, exitCode: 0, output: "Tests  1 passed (1)" }
        },
        onReceipt: (r) => receiptPromiseResolve?.(r)
      }
    })

    try {
      const state = await daemon.start()
      const client = makePsionicClient({
        baseUrl: state.url,
        token: state.token,
        directory: wsDir
      })
      const created = await Effect.runPromise(client.createSession({ cwd: wsDir }))
      const promptRes = await Effect.runPromise(
        client.prompt(created.id, {
          prompt: "Fix parsePort('0') returning 80 instead of 0",
          wait: true
        })
      )
      expect(promptRes.accepted).toBe(true)

      const receipt = await withReceiptTimeout(receiptPromise)
      expect(observedEvalUrl).toBe("http://127.0.0.1:19095/v1/dragoon/eval")
      expect(receipt.status).toBe("passed")
      expect(receipt.testPassed).toBe(true)
    } finally {
      await daemon.stop()
      if (prevBase === undefined) delete process.env["OA_DRAGOON_BASE_URL"]
      else process.env["OA_DRAGOON_BASE_URL"] = prevBase
      if (prevUrl === undefined) delete process.env["OA_DRAGOON_URL"]
      else process.env["OA_DRAGOON_URL"] = prevUrl
      if (prevPsionicUrl === undefined) delete process.env["PSIONIC_DRAGOON_URL"]
      else process.env["PSIONIC_DRAGOON_URL"] = prevPsionicUrl
      if (prevBg === undefined) delete process.env["OA_DRAGOON_EVAL_BACKGROUND"]
      else process.env["OA_DRAGOON_EVAL_BACKGROUND"] = prevBg
    }
  })
})
