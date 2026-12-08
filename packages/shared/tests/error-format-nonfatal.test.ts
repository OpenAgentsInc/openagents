import { Effect, Logger, References } from "effect"
import { describe, expect, it, vi } from "vitest"
import {
  recordNonFatalError,
  recordNonFatalErrorEffect
} from "../src/error-format.ts"

describe("recordNonFatalError & recordNonFatalErrorEffect (#14542)", () => {
  it("emits structured debug logs when OA_DEBUG_ERRORS=1 and stays silent when unset", () => {
    const prevDebug = process.env["OA_DEBUG_ERRORS"]
    const prevGeneric = process.env["DEBUG"]
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {})
    try {
      delete process.env["OA_DEBUG_ERRORS"]
      delete process.env["DEBUG"]
      recordNonFatalError("test/scope", new Error("hidden"), "step-a")
      expect(debugSpy).not.toHaveBeenCalled()

      process.env["OA_DEBUG_ERRORS"] = "1"
      recordNonFatalError("test/scope", new Error("boom"), "step-b")
      expect(debugSpy).toHaveBeenCalledWith(
        "[test/scope] non-fatal error (step-b): boom"
      )
    } finally {
      debugSpy.mockRestore()
      if (prevDebug === undefined) delete process.env["OA_DEBUG_ERRORS"]
      else process.env["OA_DEBUG_ERRORS"] = prevDebug
      if (prevGeneric === undefined) delete process.env["DEBUG"]
      else process.env["DEBUG"] = prevGeneric
    }
  })

  it("routes recordNonFatalErrorEffect through Effect.logDebug with structured scope & detail", async () => {
    const logged: Array<string> = []
    const captureLogger = Logger.make(({ message }) => {
      logged.push(String(message))
    })

    await Effect.runPromise(
      recordNonFatalErrorEffect("agent/neon-provider", new Error("refresh failed"), "auth-refresh-soft").pipe(
        Effect.provide(Logger.layer([captureLogger])),
        Effect.provideService(References.MinimumLogLevel, "Debug")
      )
    )

    expect(logged.some((m) => m.includes("[agent/neon-provider] non-fatal error (auth-refresh-soft): refresh failed"))).toBe(true)
  })
})
