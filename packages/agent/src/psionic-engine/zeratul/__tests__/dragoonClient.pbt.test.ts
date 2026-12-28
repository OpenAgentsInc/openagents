import { describe, expect, it } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  DEFAULT_DRAGOON_COMPACT_TIMEOUT_MS,
  applyEditSketchWithDragoon,
  buildUnifiedSketchFromReplacement,
  checkBalancedDelimiters,
  compactToolOutputWithDragoon,
  extractCriticalErrorCodeAnchors,
  extractCriticalPathAnchors,
  extractCriticalTailErrors,
  getDragoonTelemetrySnapshot,
  resetDragoonHealthCache,
  resetDragoonTelemetry,
  resolveDragoonConfig,
  validateMergedCodeSyntax,
  verifyCompactedPreservesCriticalErrors
} from "../dragoonClient.ts"

describe("Dragoon-300M client & deterministic safety verifiers", () => {
  it("resolves disabled config cleanly when OA_DRAGOON_BASE_URL is empty or off", () => {
    const off1 = resolveDragoonConfig({ baseUrl: "" })
    expect(off1.baseUrl).toBeUndefined()
    expect(off1.compactEnabled).toBe(false)
    expect(off1.applyEnabled).toBe(false)

    const off2 = resolveDragoonConfig({ baseUrl: "off" })
    expect(off2.baseUrl).toBeUndefined()

    const compactOnly = resolveDragoonConfig({
      baseUrl: "http://127.0.0.1:8095/",
      compactEnabled: true,
      applyEnabled: false
    })
    expect(compactOnly.baseUrl).toBe("http://127.0.0.1:8095")
    expect(compactOnly.compactEnabled).toBe(true)
    expect(compactOnly.applyEnabled).toBe(false)
    expect(compactOnly.ffnWidth).toBe(1408)
    expect(DEFAULT_DRAGOON_COMPACT_TIMEOUT_MS).toBe(1_200)
    expect(compactOnly.compactTimeoutMs).toBe(1_200)

    const prevEnv = process.env["OA_DRAGOON_COMPACT_TIMEOUT_MS"]
    try {
      process.env["OA_DRAGOON_COMPACT_TIMEOUT_MS"] = "1850"
      expect(resolveDragoonConfig({ baseUrl: "http://127.0.0.1:8095" }).compactTimeoutMs).toBe(1_850)
    } finally {
      if (prevEnv === undefined) delete process.env["OA_DRAGOON_COMPACT_TIMEOUT_MS"]
      else process.env["OA_DRAGOON_COMPACT_TIMEOUT_MS"] = prevEnv
    }
  })

  it("rejects compacted output that drops critical tail errors, exit code, or hallucinates unseen errors", () => {
    const raw = [
      "[INFO] running 140 tests...",
      "FAILED tests/test_auth.py::test_token_verify - AssertionError: bad sig",
      "src/auth.py:88: error: invalid signature",
      "Process exited with exit code 1"
    ].join("\n")

    const good = [
      "STATUS: FAIL (exit=1)",
      "VERBATIM_ERRORS:",
      "FAILED tests/test_auth.py::test_token_verify - AssertionError: bad sig",
      "src/auth.py:88: error: invalid signature"
    ].join("\n")
    expect(verifyCompactedPreservesCriticalErrors(raw, good, 1).ok).toBe(true)

    const droppedErr = "STATUS: FAIL (exit=1)\nVERBATIM_ERRORS:\nsrc/auth.py:88: error: invalid signature\n"
    const resDrop = verifyCompactedPreservesCriticalErrors(raw, droppedErr, 1)
    expect(resDrop.ok).toBe(false)
    expect(resDrop.missingErrors.length).toBeGreaterThan(0)

    const hallucinated = [
      "STATUS: FAIL (exit=1)",
      "VERBATIM_ERRORS:",
      "FAILED tests/test_wal_recovery.py::test_recover_committed_frames - AssertionError: assert 5 == 7",
      "FAILED tests/test_auth.py::test_token_verify - AssertionError: bad sig",
      "src/auth.py:88: error: invalid signature"
    ].join("\n")
    const resHall = verifyCompactedPreservesCriticalErrors(raw, hallucinated, 1)
    expect(resHall.ok).toBe(false)
    expect(resHall.hallucinatedLines.length).toBe(1)

    const droppedExit =
      "STATUS: PASS\nVERBATIM_ERRORS:\nFAILED tests/test_auth.py::test_token_verify - AssertionError: bad sig\nsrc/auth.py:88: error: invalid signature\n"
    const resExit = verifyCompactedPreservesCriticalErrors(raw, droppedExit, 2)
    expect(resExit.ok).toBe(false)
    expect(resExit.missingExitCode).toBe(true)
  })

  it("rejects Dragoon-Compact v6.2 outputs that drop verbatim file paths or error codes (#15072)", async () => {
    // Real v6.2 dropped-path case 1: vitest-fail-2 dropped apps/psionic-code/src/systemone/decisionGate.test.ts
    const vitestFail2Raw = [
      " RUN  v5.1.2 /work/openagents",
      "✓ apps/psionic-code/src/systemone/manifest.test.ts (18 tests) 19ms",
      "× apps/psionic-code/src/systemone/decisionGate.test.ts > enforces Layer-1 dominance",
      "TypeError: Cannot read properties of undefined (reading 'verdict')",
      "    at apps/psionic-code/src/systemone/decisionGate.test.ts:211:12",
      "Test Files  1 failed | 1 passed (2)",
      "exit code 1"
    ].join("\n")
    const vitestFail2Dropped = [
      "STATUS: FAIL (exit=1)",
      "VERBATIM_ERRORS:",
      "TypeError: Cannot read properties of undefined (reading 'verdict')",
      "Test Files  1 failed | 1 passed (2)",
      "exit code 1"
    ].join("\n")
    const v2Check = verifyCompactedPreservesCriticalErrors(vitestFail2Raw, vitestFail2Dropped, 1)
    expect(v2Check.ok).toBe(false)
    expect(v2Check.missingPaths).toContain("apps/psionic-code/src/systemone/decisionGate.test.ts")

    // Real v6.2 dropped-path case 2: rg-3-long-2048ctx dropped psionic/platform/zealot-gate-serve.c
    const rg3Raw = [
      "psionic/platform/zealot-gate-serve.c:364:    if (memcmp(m->mmap_base, \"ZQ8L0001\", 8) == 0) {",
      "psionic/platform/zealot-gate-serve.c:372:        memcpy(m->hdr.magic, \"ZQ8L0001\", 8);",
      "exit=0"
    ].join("\n")
    const rg3Dropped = "STATUS: PASS (exit=0)\nOMITTED: 22 boilerplate/context lines\nVERBATIM_TAIL:\n"
    const rg3Check = verifyCompactedPreservesCriticalErrors(rg3Raw, rg3Dropped, 0)
    expect(rg3Check.ok).toBe(false)
    expect(rg3Check.missingPaths).toContain("psionic/platform/zealot-gate-serve.c")

    // Dropped structured compiler error code (TS2304 / E0381 / ENOENT)
    const tscRaw = [
      "packages/agent/src/foo.ts(12,5): error TS2304: Cannot find name 'MissingSymbol'.",
      "exit code 2"
    ].join("\n")
    expect(extractCriticalErrorCodeAnchors(tscRaw)).toContain("TS2304")
    expect(extractCriticalPathAnchors(tscRaw)).toContain("packages/agent/src/foo.ts")
    const tscDroppedCode = [
      "STATUS: FAIL (exit=2)",
      "packages/agent/src/foo.ts: Cannot find name 'MissingSymbol'."
    ].join("\n")
    const tscCheck = verifyCompactedPreservesCriticalErrors(tscRaw, tscDroppedCode, 2)
    expect(tscCheck.ok).toBe(false)
    expect(tscCheck.missingErrorCodes).toContain("TS2304")

    // End-to-end client fallback returns dropped_file_path cleanly
    resetDragoonTelemetry()
    resetDragoonHealthCache()
    const mockFetch: typeof fetch = (async (input) => {
      const url = String(input)
      if (url.endsWith("/health")) {
        return new Response(
          JSON.stringify({ ok: true, models: { compact: { loaded: true }, apply: { loaded: false } } }),
          { status: 200 }
        )
      }
      return new Response(JSON.stringify({ compacted: rg3Dropped, rawInputTokens: 738, outputTokens: 20 }), {
        status: 200
      })
    }) as typeof fetch
    const clientRes = await compactToolOutputWithDragoon({
      goal: "rg ZQ8L0001",
      toolOutput: rg3Raw,
      exitCode: 0,
      config: resolveDragoonConfig({ baseUrl: "http://127.0.0.1:8095" }),
      fetchImpl: mockFetch
    })
    expect(clientRes.ok).toBe(false)
    expect(clientRes.fallbackReason).toBe("dropped_file_path")
  })

  it("bounds compact timeout strictly and falls back without throwing", async () => {
    resetDragoonTelemetry()
    resetDragoonHealthCache()

    const mockFetch: typeof fetch = (async (input, init) => {
      const url = String(input)
      if (url.endsWith("/health")) {
        return new Response(
          JSON.stringify({ ok: true, models: { compact: { loaded: true }, apply: { loaded: true } } }),
          { status: 200 }
        )
      }
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const e = new Error("aborted")
          e.name = "AbortError"
          reject(e)
        })
      })
    }) as typeof fetch

    const t0 = performance.now()
    const res = await compactToolOutputWithDragoon({
      goal: "pytest",
      toolOutput: "FAILED tests/a.py::test_x\n",
      exitCode: 1,
      config: resolveDragoonConfig({
        baseUrl: "http://127.0.0.1:8095",
        compactTimeoutMs: 60
      }),
      fetchImpl: mockFetch
    })
    const dt = performance.now() - t0
    expect(res.ok).toBe(false)
    expect(res.fallbackReason).toBe("timeout")
    expect(dt).toBeLessThan(350)
    expect(getDragoonTelemetrySnapshot().compactFallbacks).toBe(1)
  })

  it("validates merged code syntax deterministically and rejects syntax drift or truncation", async () => {
    resetDragoonTelemetry()
    resetDragoonHealthCache()

    expect(validateMergedCodeSyntax("a.json", '{"a":1}', '{"a":2}').ok).toBe(true)
    expect(validateMergedCodeSyntax("a.json", '{"a":1}', '{"a":').ok).toBe(false)
    expect(validateMergedCodeSyntax("a.py", "def f():\n    return 1\n", "def f():\n    return 2\n").ok).toBe(true)
    expect(validateMergedCodeSyntax("a.py", "def f():\n    return 1\n", "def f(:\n    return 2\n").ok).toBe(false)
    expect(validateMergedCodeSyntax("a.ts", "function f() { return 1 }\n", "function f() { return 2\n").ok).toBe(false)

    const longOrig = "x".repeat(400)
    expect(validateMergedCodeSyntax("a.ts", longOrig, "short").ok).toBe(false)

    const mockFetch: typeof fetch = (async (input) => {
      const url = String(input)
      if (url.endsWith("/health")) {
        return new Response(
          JSON.stringify({ ok: true, models: { compact: { loaded: true }, apply: { loaded: true } } }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({ merged: "def broken(:\n    pass\n", tokPerSec: 175.0 }),
        { status: 200 }
      )
    }) as typeof fetch

    const applyRes = await applyEditSketchWithDragoon({
      filePath: "app.py",
      originalFile: "def ok():\n    return 1\n",
      editSketch: buildUnifiedSketchFromReplacement("return 1", "return 2"),
      config: resolveDragoonConfig({ baseUrl: "http://127.0.0.1:8095" }),
      fetchImpl: mockFetch
    })
    expect(applyRes.ok).toBe(false)
    expect(applyRes.fallbackReason).toBe("py_compile_failed")
    const snap = getDragoonTelemetrySnapshot()
    expect(snap.applyCalls).toBe(1)
    expect(snap.applyAstFailed).toBe(1)
    expect(snap.applyAstPassRate).toBe(0)
  })

  propTest(
    "verbatim error verifier accepts every raw tail error when echoed verbatim and rejects when omitted",
    property(
      gen.array(gen.string({ minLength: 5, maxLength: 40 }), { minLength: 1, maxLength: 20 }),
      gen.int({ min: 1, max: 9999 }),
      gen.int({ min: 1, max: 127 }),
      (noiseLines, testId, exitCode) => {
        const cleanNoise = noiseLines.map((l) => l.replace(/FAILED|ERROR|Traceback|error:|error\[/gi, "info"))
        const errLine = `FAILED tests/test_mod_${testId}.py::test_case_${testId} - AssertionError: assert 1 == 2`
        const raw = [...cleanNoise, errLine, `Command exited with exit code ${exitCode}`].join("\n")
        const extracted = extractCriticalTailErrors(raw)
        expect(extracted.some((l) => l.includes(`test_case_${testId}`))).toBe(true)

        const good = `STATUS: FAIL (exit=${exitCode})\nVERBATIM_ERRORS:\n${errLine}\n`
        expect(verifyCompactedPreservesCriticalErrors(raw, good, exitCode).ok).toBe(true)

        const bad = `STATUS: FAIL (exit=${exitCode})\nVERBATIM_ERRORS:\n`
        expect(verifyCompactedPreservesCriticalErrors(raw, bad, exitCode).ok).toBe(false)

        // Dropping the verbatim file path while keeping the error message must still be rejected
        const droppedPathOnly = `STATUS: FAIL (exit=${exitCode})\nVERBATIM_ERRORS:\nAssertionError: assert 1 == 2\n`
        const resDroppedPath = verifyCompactedPreservesCriticalErrors(raw, droppedPathOnly, exitCode)
        expect(resDroppedPath.ok).toBe(false)
        expect(resDroppedPath.missingPaths).toContain(`tests/test_mod_${testId}.py`)
      }
    )
  )

  propTest(
    "balanced delimiter checker accepts matching nested braces/parens/brackets and rejects single unmatched opener",
    property(gen.int({ min: 1, max: 8 }), (depth) => {
      const open = "({[".repeat(depth)
      const close = "]})".repeat(depth)
      expect(checkBalancedDelimiters(`${open}x${close}`)).toBe(true)
      expect(checkBalancedDelimiters(`${open}x${close.slice(1)}`)).toBe(false)
    })
  )
})
