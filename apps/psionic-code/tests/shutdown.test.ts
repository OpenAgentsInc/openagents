import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { runHeadlessPrompt } from "../src/modes/headless.ts"
import { SIGNAL_EXIT_CODES, ShutdownCoordinator } from "../src/runtime/shutdown.ts"
import { PSIONIC_CODE_VERSION } from "../src/version.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

describe("Graceful shutdown coordinator, headless abort, and version sync (#14748)", () => {
  it("runs registered finalizers in LIFO order, isolates errors, and is strictly idempotent", async () => {
    const order: Array<string> = []
    const coordinator = new ShutdownCoordinator({ timeoutMs: 1_000 })
    coordinator.register("first", () => {
      order.push("first")
    })
    coordinator.register("throwing", () => {
      order.push("throwing")
      throw new Error("boom")
    })
    coordinator.register("last", async () => {
      await new Promise((r) => setTimeout(r, 10))
      order.push("last")
    })

    const [code1, code2] = await Promise.all([
      coordinator.shutdown({ signal: "SIGTERM" }),
      coordinator.shutdown({ signal: "SIGINT" })
    ])
    expect(code1).toBe(SIGNAL_EXIT_CODES.SIGTERM)
    expect(code2).toBe(SIGNAL_EXIT_CODES.SIGTERM)
    expect(order).toEqual(["last", "throwing", "first"])
    expect(coordinator.isShuttingDown()).toBe(true)
  })

  it("enforces bounded failsafe timeout when a finalizer hangs", async () => {
    let timedOut = false
    const coordinator = new ShutdownCoordinator({
      timeoutMs: 60,
      onTimeout: () => {
        timedOut = true
      }
    })
    coordinator.register("hanging", () => new Promise<void>(() => {}))

    const started = Date.now()
    const code = await coordinator.shutdown({ signal: "SIGHUP" })
    expect(code).toBe(SIGNAL_EXIT_CODES.SIGHUP)
    expect(timedOut).toBe(true)
    expect(Date.now() - started).toBeLessThan(800)
  })

  it("aborts in-flight headless prompts cleanly and emits aborted NDJSON record with exit code 130", async () => {
    const abortCtrl = new AbortController()
    const stdoutChunks: Array<string> = []
    const stderrChunks: Array<string> = []

    const hangingFetch: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/models")) {
        return Promise.resolve(
          new Response(JSON.stringify({ data: [{ id: "mock-model" }] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        )
      }
      return new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal
        if (sig?.aborted) {
          reject(new DOMException("Aborted", "AbortError"))
          return
        }
        sig?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true }
        )
      })
    }

    setTimeout(() => abortCtrl.abort(), 30)
    const exitCode = await runHeadlessPrompt({
      prompt: "hello",
      mode: "local",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "mock-model",
      json: true,
      signal: abortCtrl.signal,
      installSignalHandlers: false,
      fetchImpl: hangingFetch,
      writeStdout: (c) => stdoutChunks.push(c),
      writeStderr: (c) => stderrChunks.push(c),
      decisionSettings: { enabled: false }
    })

    expect(exitCode).toBe(130)
    const records = stdoutChunks
      .join("")
      .trim()
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(records.some((r) => r.type === "aborted" && r.exitCode === 130)).toBe(true)
  })

  it("keeps PSIONIC_CODE_VERSION strictly synced with apps/psionic-code/package.json", () => {
    const pkgPath = path.resolve(__dirname, "../package.json")
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { readonly version: string }
    expect(PSIONIC_CODE_VERSION).toBe(pkg.version)
  })
})
