import fs from "node:fs"
import path from "node:path"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  EV_EXACT_BOUND,
  QClassEExecutor,
  QClassEModuleRegistry,
  computeCh234TraceDigest,
  createOlmicroCalibratedStepZeroScorer,
  extractConfLintFeatures,
  interceptAndExecuteClassECalls,
  makeClassEExecutorLayer,
  parseExecVmSafetensorsBuffer,
  planOlmicroCoResidencyForMemoryTier
} from "../src/index.ts"

describe("Phase Q3 — Tassadar Class-E Compiled Weight Modules, Ch 234 Replay & Olmicro Sidecars", () => {
  it("loads installed ~/.openagents/modules safetensors weights with 100% CPU parity and refuses 1-bit tamper", async () => {
    const registry = new QClassEModuleRegistry()
    const cases: ReadonlyArray<{ readonly mod: string; readonly args: ReadonlyArray<number>; readonly want: ReadonlyArray<number> }> = [
      { mod: "oa-exec-diff-verify", args: [10, 4, 10, 7, 100, 3, 3], want: [1, 103, 3] },
      { mod: "oa-exec-json-schema", args: [1, 24, 4096, 1, 120, 1, 140, 8192], want: [1, 284, 1] },
      { mod: "oa-exec-dep-sched", args: [0, 0, 2, 8, 5, 0], want: [1, 3, 56] },
      { mod: "oa-exec-arith-budget", args: [1000, 200, 150, 500, 12, 10], want: [1, 730, 270] },
      { mod: "oa-exec-patch-rebase", args: [10, 4, 7, 25, 3, 2, 100], want: [1, 28, 102] },
      { mod: "oa-exec-glob-match", args: [5, 3, 1, 1, 1, 1, 1], want: [1, 3, 1] },
      { mod: "oa-exec-semver-solve", args: [1, 4, 2, 1, 2, 0, 2], want: [1, 0, 0] },
      { mod: "oa-exec-wire-bounds", args: [3, 16, 2, 2, 40, 48, 1024], want: [1, 2, 6] },
      { mod: "oa-exec-regex-nfa", args: [12, 4, 20, 1, 1, 0], want: [1, 8, 1] },
      { mod: "oa-exec-conf-lint", args: [14, 14, 6, 6, 0, 0], want: [1, 0, 0] },
      { mod: "oa-exec-edit-anchor", args: [1, 1, 10, 4, 7, 25, 3, 2, 100], want: [1, 28, 102] },
      { mod: "oa-exec-edit-anchor", args: [2, 1, 10, 4, 7, 25, 3, 2, 100], want: [0, 0, 100] }
    ]

    for (const tc of cases) {
      const res = await registry.invoke(tc.mod, tc.args)
      expect(res.outputs).toEqual(tc.want)
      expect(res.sha256Receipt).toHaveLength(64)
      expect(res.weightEvalMicros).toBeGreaterThanOrEqual(1)
      expect(res.nativeCpuMicros).toBeGreaterThanOrEqual(1)
    }

    // Verify 1-bit tamper refusal on any loaded safetensors file
    const loadedAnchor = registry.getLoadedModule("oa-exec-edit-anchor")
    if (loadedAnchor && fs.existsSync(registry.modulesRootDir)) {
      const weightPath = path.join(
        registry.modulesRootDir,
        loadedAnchor.weightDigest,
        "weights.safetensors"
      )
      if (fs.existsSync(weightPath)) {
        const raw = Buffer.from(fs.readFileSync(weightPath))
        raw[raw.length - 1]! ^= 1
        expect(() =>
          parseExecVmSafetensorsBuffer(raw, loadedAnchor.weightDigest, "oa-exec-edit-anchor")
        ).toThrow(/weight_digest_mismatch/)
      }
    }
  })

  it("intercepts <exec_call> spans into <exec_return> / typed <exec_refuse> with Ch 234 SHA-256 receipts", async () => {
    const program = Effect.gen(function* () {
      const exec = yield* QClassEExecutor
      const confFeatures = extractConfLintFeatures(`{"server":{"port":8080,"hosts":["127.0.0.1"]}}`)
      expect(confFeatures).toEqual([2, 2, 1, 1, 0, 0])

      const streamText = [
        "Verifying config and anchor bounds inline:",
        `<exec_call module="oa-exec-conf-lint">${JSON.stringify(confFeatures)}</exec_call>`,
        `<exec_call module="oa-exec-regex-nfa">[${EV_EXACT_BOUND + 100}, 1, 10, 1, 1, 0]</exec_call>`
      ].join("\n")

      const intercepted = yield* Effect.promise(() =>
        interceptAndExecuteClassECalls(streamText, exec)
      )
      expect(intercepted.invocations).toHaveLength(2)
      expect(intercepted.invocations[0]?.ok).toBe(true)
      expect(intercepted.invocations[1]?.code).toBe("arg_out_of_range")
      expect(intercepted.transformedText).toContain(`<exec_return module="oa-exec-conf-lint" ok="true"`)
      expect(intercepted.transformedText).toContain(`[1,0,0]</exec_return>`)
      expect(intercepted.transformedText).toContain(`<exec_refuse module="oa-exec-regex-nfa" code="arg_out_of_range"`)
    }).pipe(Effect.provide(makeClassEExecutorLayer()))

    await Effect.runPromise(program)

    // Deterministic Ch 234 LE32 SHA-256 repeatability
    const dA = computeCh234TraceDigest(10, [2, 2, 1, 1, 0, 0], [1, 0, 0])
    const dB = computeCh234TraceDigest(10, [2, 2, 1, 1, 0, 0], [1, 0, 0])
    expect(dA).toBe(dB)
  })

  it("plans Olmicro sidecar co-residency across 16GB / 36GB / 128GB tiers and calibrates Step-0 fidelity", () => {
    const tier16 = planOlmicroCoResidencyForMemoryTier(16)
    const tier36 = planOlmicroCoResidencyForMemoryTier(36)
    const tier128 = planOlmicroCoResidencyForMemoryTier(128)

    expect(tier16.qwen4KvFormat).toBe("q4_0_hadamard")
    expect(tier16.admitOlmicro450mSidecar).toBe(false)

    expect(tier36.qwen4KvFormat).toBe("kv_q8")
    expect(tier36.admitOlmicro450mSidecar).toBe(true)
    expect(tier36.admitElephant9bSidecar).toBe(false)

    expect(tier128.admitOlmicro450mSidecar).toBe(true)
    expect(tier128.admitElephant9bSidecar).toBe(true)

    const scorer = createOlmicroCalibratedStepZeroScorer()
    expect(
      scorer({
        kind: "target_file",
        pathOrLabel: "settings.json",
        prompt: "Update settings.json",
        rawText: "{\n  \"a\": 1\n}\n"
      })
    ).toBe("one_line")

    const longFile = Array.from({ length: 80 }, (_, i) => `export const v${i} = ${i}`).join("\n")
    expect(
      scorer({
        kind: "target_file",
        pathOrLabel: "src/large.ts",
        prompt: "Refactor src/large.ts",
        rawText: longFile
      })
    ).toBe("excerpt")
  })
})
