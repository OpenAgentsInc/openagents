import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { runHeadlessPrompt, type HeadlessJsonResult } from "../src/modes/headless.ts"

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

describe("Issue #14993 — Pre-flight and mid-stream --max-budget-usd enforcement in headless mode", () => {
  it("refuses pre-flight with 0 model calls and empty text stdout when --max-budget-usd cannot cover prompt + system/tool overhead", async () => {
    const cwd = makeTempDir("psionic-14993-preflight-")
    const homeDir = makeTempDir("psionic-14993-home-")
    let completionCalls = 0
    const mockFetch = (async (url: string | URL | Request) => {
      const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url
      if (urlStr.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      completionCalls += 1
      return new Response("should never be called", { status: 500 })
    }) as typeof fetch

    const paidEstimator = (u: {
      readonly inputTokens: number
      readonly outputTokens: number
    }): number => (u.inputTokens / 1_000_000) * 0.0216 + (u.outputTokens / 1_000_000) * 0.1296

    // 1. text mode: 0 model calls, empty stdout, clear stderr, exit 1
    const textStdout: Array<string> = []
    const textStderr: Array<string> = []
    const textExit = await runHeadlessPrompt({
      prompt: "Write a 500 word essay about psionics.",
      cwd,
      homeDir,
      outputFormat: "text",
      maxBudgetUsd: 0.00001,
      estimateCostUsd: paidEstimator,
      standalone: true,
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a",
      fetchImpl: mockFetch,
      noSessionPersistence: true,
      writeStdout: (s) => textStdout.push(s),
      writeStderr: (s) => textStderr.push(s)
    })
    expect(textExit).toBe(1)
    expect(completionCalls).toBe(0)
    expect(textStdout.join("")).toBe("")
    expect(textStderr.join("")).toContain("Refused pre-flight")
    expect(textStderr.join("")).toContain("--max-budget-usd")

    // 2. json mode: 0 model calls, structured budget state with abortedAt: "preflight"
    const jsonStdout: Array<string> = []
    const jsonExit = await runHeadlessPrompt({
      prompt: "Write a 500 word essay about psionics.",
      cwd,
      homeDir,
      outputFormat: "json",
      maxBudgetUsd: 0.00001,
      estimateCostUsd: paidEstimator,
      standalone: true,
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a",
      fetchImpl: mockFetch,
      noSessionPersistence: true,
      writeStdout: (s) => jsonStdout.push(s),
      writeStderr: () => {}
    })
    expect(jsonExit).toBe(1)
    expect(completionCalls).toBe(0)
    const parsed = JSON.parse(jsonStdout.join("")) as HeadlessJsonResult
    expect(parsed.ok).toBe(false)
    expect(parsed.exitCode).toBe(1)
    expect(parsed.turns).toBe(0)
    expect(parsed.text).toBe("")
    expect(parsed.stopReason).toBe("max_budget_usd")
    expect(parsed.budget).toBeDefined()
    expect(parsed.budget?.maxUsd).toBe(0.00001)
    expect(parsed.budget?.spentUsd).toBe(0)
    expect(parsed.budget?.estimatedUsd).toBeGreaterThan(0.00001)
    expect(parsed.budget?.exceeded).toBe(true)
    expect(parsed.budget?.abortedAt).toBe("preflight")
  })

  it("accounts for --json-schema full tool surface overhead in pre-flight budget estimation", async () => {
    const cwd = makeTempDir("psionic-14993-schema-")
    const homeDir = makeTempDir("psionic-14993-home-")
    const mockFetch = (async (url: string | URL | Request) => {
      const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url
      if (urlStr.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response("should not be called", { status: 500 })
    }) as typeof fetch

    const paidEstimator = (u: {
      readonly inputTokens: number
      readonly outputTokens: number
    }): number => (u.inputTokens / 1_000_000) * 1.0 + (u.outputTokens / 1_000_000) * 5.0

    const runWithSchema = async (withSchema: boolean): Promise<HeadlessJsonResult> => {
      const out: Array<string> = []
      await runHeadlessPrompt({
        prompt: "Return ok.",
        cwd,
        homeDir,
        outputFormat: "json",
        ...(withSchema
          ? { jsonSchema: JSON.stringify({ type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] }) }
          : {}),
        maxBudgetUsd: 0.000001,
        estimateCostUsd: paidEstimator,
        standalone: true,
        baseUrl: "http://127.0.0.1:18093/v1",
        model: "local/pq4a",
        fetchImpl: mockFetch,
        noSessionPersistence: true,
        writeStdout: (s) => out.push(s),
        writeStderr: () => {}
      })
      return JSON.parse(out.join("")) as HeadlessJsonResult
    }

    const plain = await runWithSchema(false)
    const withSchema = await runWithSchema(true)
    expect(plain.budget?.abortedAt).toBe("preflight")
    expect(withSchema.budget?.abortedAt).toBe("preflight")
    expect(withSchema.budget!.estimatedUsd!).toBeGreaterThan(plain.budget!.estimatedUsd!)
  })

  it("aborts mid-stream as soon as live estimated spend crosses --max-budget-usd and reports budget state", async () => {
    const cwd = makeTempDir("psionic-14993-stream-")
    const homeDir = makeTempDir("psionic-14993-home-")
    let streamStoppedEarly = false
    let chunksEmitted = 0

    const encoder = new TextEncoder()
    const chunkText = "word ".repeat(80) // 400 chars (~105 tokens) per chunk

    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url
      if (urlStr.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      let closed = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const stop = (controller?: ReadableStreamDefaultController<Uint8Array>) => {
        if (closed) return
        closed = true
        streamStoppedEarly = true
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        if (controller) {
          try {
            controller.close()
          } catch {}
        }
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const pushNext = () => {
            if (closed) return
            if (init?.signal?.aborted) {
              stop(controller)
              return
            }
            if (chunksEmitted >= 20) {
              closed = true
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    choices: [{ delta: {}, finish_reason: "stop" }],
                    usage: { prompt_tokens: 1000, completion_tokens: 2100 }
                  })}\n\n` + "data: [DONE]\n\n"
                )
              )
              controller.close()
              return
            }
            chunksEmitted += 1
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  choices: [{ delta: { content: `[chunk-${chunksEmitted}] ${chunkText}` } }]
                })}\n\n`
              )
            )
            timer = setTimeout(pushNext, 5)
          }
          init?.signal?.addEventListener("abort", () => stop(controller), { once: true })
          pushNext()
        },
        cancel() {
          stop()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }) as typeof fetch

    // Pre-flight passes (input cost small, output cost $0.01/token):
    // 64 min output tokens = $0.00064 (< $0.0025 cap), but ~300 streamed output tokens = $0.003 (> $0.0025 cap)
    const streamEstimator = (u: {
      readonly inputTokens: number
      readonly outputTokens: number
    }): number => u.inputTokens * 0.00000001 + u.outputTokens * 0.00001

    const jsonOut: Array<string> = []
    const exitCode = await runHeadlessPrompt({
      prompt: "Write a long essay.",
      cwd,
      homeDir,
      outputFormat: "json",
      maxBudgetUsd: 0.0025,
      estimateCostUsd: streamEstimator,
      standalone: true,
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a",
      fetchImpl: mockFetch,
      noSessionPersistence: true,
      writeStdout: (s) => jsonOut.push(s),
      writeStderr: () => {}
    })

    expect(exitCode).toBe(1)
    expect(streamStoppedEarly).toBe(true)
    expect(chunksEmitted).toBeLessThan(10)
    const parsed = JSON.parse(jsonOut.join("")) as HeadlessJsonResult
    expect(parsed.ok).toBe(false)
    expect(parsed.exitCode).toBe(1)
    expect(parsed.stopReason).toBe("max_budget_usd")
    expect(parsed.text).not.toContain("[chunk-20]")
    expect(parsed.budget).toBeDefined()
    expect(parsed.budget?.maxUsd).toBe(0.0025)
    expect(parsed.budget?.exceeded).toBe(true)
    expect(parsed.budget?.abortedAt).toBe("stream")
    expect(parsed.budget?.estimatedUsd).toBeGreaterThan(0.0025)
  })

  it("includes budget state (exceeded: false) on successful runs under --max-budget-usd", async () => {
    const cwd = makeTempDir("psionic-14993-ok-")
    const homeDir = makeTempDir("psionic-14993-home-")
    const mockFetch = (async (url: string | URL | Request) => {
      const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url
      if (urlStr.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      const sse =
        `data: ${JSON.stringify({ choices: [{ delta: { content: "OK" } }] })}\n\n` +
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 500, completion_tokens: 4 }
        })}\n\n` +
        "data: [DONE]\n\n"
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
    }) as typeof fetch

    const out: Array<string> = []
    const exitCode = await runHeadlessPrompt({
      prompt: "Say OK",
      cwd,
      homeDir,
      outputFormat: "json",
      maxBudgetUsd: 1.0,
      estimateCostUsd: (u) => (u.inputTokens / 1_000_000) * 0.0216 + (u.outputTokens / 1_000_000) * 0.1296,
      standalone: true,
      baseUrl: "http://127.0.0.1:18093/v1",
      model: "local/pq4a",
      fetchImpl: mockFetch,
      noSessionPersistence: true,
      writeStdout: (s) => out.push(s),
      writeStderr: () => {}
    })
    expect(exitCode).toBe(0)
    const parsed = JSON.parse(out.join("")) as HeadlessJsonResult
    expect(parsed.ok).toBe(true)
    expect(parsed.budget).toEqual({
      maxUsd: 1.0,
      spentUsd: parsed.estimatedCostUsd,
      exceeded: false
    })
  })
})
