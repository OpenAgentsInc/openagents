// Firm reason: 6 (Opt-in live Metal 4 / CUDA end-to-end verification of Snapshot A mmap <120ms cold Turn-1 TTFT and >=95% multi-turn prefix cache hit rate #14645)

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  OpenAgentsEngine,
  PSIONIC_PROVIDER_ID,
  PSIONIC_QWEN4_MODEL_ID,
  type PsionicStreamProgress,
  type PsionicTurnTelemetry
} from "@openagentsinc/agent"
import { Qwen4LocalSupervisor, isValidQwen4SnapshotBinFile } from "./index.ts"

const LIVE_ENABLED = process.env["OA_RUN_IE02_LIVE_QWEN4"] === "1"
const LIVE_PORT = Number.parseInt(process.env["OA_IE02_LIVE_PORT"] ?? "18401", 10) || 18401

describe.runIf(LIVE_ENABLED)(
  "IE-02 Live Qwen4-35B-A3B Snapshot A mmap (<120ms Cold Turn-1 TTFT) & Multi-Turn Cache Hit (#14645)",
  () => {
    it(
      "persists Snapshot A .bin on Launch 1, mmaps at cold Launch 2 for <120ms Turn-1 TTFT, and sustains >=95% cached_tokens across Turns 2-5",
      async () => {
        const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ie02-live-e2e-"))
        const fakeHome = path.join(scratchRoot, "home")
        const wsDir = path.join(scratchRoot, "workspace")
        fs.mkdirSync(path.join(fakeHome, ".openagents"), { recursive: true })
        fs.mkdirSync(path.join(wsDir, "src"), { recursive: true })

        const realOa = path.join(os.homedir(), ".openagents")
        fs.symlinkSync(path.join(realOa, "bin"), path.join(fakeHome, ".openagents", "bin"))
        fs.symlinkSync(path.join(realOa, "models"), path.join(fakeHome, ".openagents", "models"))
        const appResources = "/Applications/OpenAgents.app/Contents/Resources"
        const resourcesPath = fs.existsSync(path.join(appResources, "psionic"))
          ? appResources
          : undefined

        execFileSync("git", ["init", "-q"], { cwd: wsDir })
        execFileSync("git", ["config", "user.email", "ie02@openagents.com"], { cwd: wsDir })
        execFileSync("git", ["config", "user.name", "IE-02 Verifier"], { cwd: wsDir })
        fs.writeFileSync(
          path.join(wsDir, "src", "math.ts"),
          ["export function multiply(a: number, b: number): number {", "  return a + b;", "}", ""].join(
            "\n"
          ),
          "utf8"
        )
        execFileSync("git", ["add", "."], { cwd: wsDir })
        execFileSync("git", ["commit", "-qm", "initial math module"], { cwd: wsDir })

        let persistedBinPath = ""
        let persistedSha256 = ""
        let persistedBinBytes = 0

        try {
          // 1. Cold Launch #1: Materialize & persist `~/.openagents/cache/psionic/prefix-<sha256>.bin`
          const sup1 = new Qwen4LocalSupervisor({
            homeDir: fakeHome,
            ...(resourcesPath ? { resourcesPath } : {}),
            defaultPort: LIVE_PORT,
            ctxTokens: 32_768,
            getMmprojEnabled: () => false,
            autoPrewarmPrefix: true,
            getPrewarmCwd: () => wsDir
          })
          const engine1 = new OpenAgentsEngine({
            cwd: wsDir,
            configDir: path.join(scratchRoot, "cfg1"),
            databasePath: ":memory:",
            requireAuth: false,
            psionic: {
              ensureServerBaseUrl: async () => `http://127.0.0.1:${LIVE_PORT}/v1`,
              getContextLimit: () => 32_768,
              getReasoningEffort: () => "low",
              ensureQwen4ServerBaseUrl: () => sup1.ensureServerBaseUrl(),
              restartQwen4Server: () => sup1.restartServerBaseUrl(),
              getQwen4ContextLimit: () => 32_768,
              isQwen4MtpActive: () => sup1.isMtpActive(),
              isQwen4VisionReady: () => false,
              onBeforeQwen4Request: () => sup1.abortActivePrewarm()
            }
          })
          sup1.setTurnActivePredicate(() => engine1.getDiagnostics().turnActive)
          sup1.setPrewarmCwdResolver(() => wsDir)
          sup1.setPrewarmPayloadProvider(async () => {
            const p = await engine1.buildLocalQwen4PrewarmPayload({
              providerID: PSIONIC_PROVIDER_ID,
              cwd: wsDir,
              contextTokens: 32_768
            })
            return {
              systemPrompt: p.systemPrompt,
              tools: p.tools,
              reasoningEffort: "low"
            }
          })

          try {
            await engine1.start()
            const warmUrl = await sup1.prewarm()
            expect(warmUrl).toContain(`127.0.0.1:${LIVE_PORT}`)
            await sup1.waitForPrewarmIdle()

            persistedSha256 = sup1.getLastSnapshotASha256() ?? ""
            persistedBinPath = sup1.getLastLoadedSnapshotAPath() ?? ""
            expect(persistedSha256).toMatch(/^[0-9a-f]{64}$/)
            expect(isValidQwen4SnapshotBinFile(persistedBinPath)).toBe(true)
            persistedBinBytes = fs.statSync(persistedBinPath).size
            expect(persistedBinBytes).toBeGreaterThan(10 * 1024 * 1024)
          } finally {
            await engine1.close()
            await sup1.dispose()
          }

          // 2. Cold Launch #2: Spawn fresh `psionic-qwen4-serve --prefix-snapshot-load` with HTTP prewarm OFF
          const turnTelemetry: Array<PsionicTurnTelemetry> = []
          const firstStreamProgressByReq: Array<PsionicStreamProgress> = []
          let seenProgressForCurrentReq = false

          const sup2 = new Qwen4LocalSupervisor({
            homeDir: fakeHome,
            ...(resourcesPath ? { resourcesPath } : {}),
            defaultPort: LIVE_PORT,
            ctxTokens: 32_768,
            getMmprojEnabled: () => false,
            autoPrewarmPrefix: false,
            getPrewarmCwd: () => wsDir
          })
          const engine2 = new OpenAgentsEngine({
            cwd: wsDir,
            configDir: path.join(scratchRoot, "cfg2"),
            databasePath: ":memory:",
            requireAuth: false,
            psionic: {
              ensureServerBaseUrl: async () => `http://127.0.0.1:${LIVE_PORT}/v1`,
              getContextLimit: () => 32_768,
              getReasoningEffort: () => "low",
              ensureQwen4ServerBaseUrl: async () => {
                seenProgressForCurrentReq = false
                return await sup2.ensureServerBaseUrl()
              },
              restartQwen4Server: () => sup2.restartServerBaseUrl(),
              getQwen4ContextLimit: () => 32_768,
              isQwen4MtpActive: () => sup2.isMtpActive(),
              isQwen4VisionReady: () => false,
              onBeforeQwen4Request: () => sup2.abortActivePrewarm(),
              onQwen4StreamProgress: (prog) => {
                if (!seenProgressForCurrentReq && prog.ttftMs > 0) {
                  seenProgressForCurrentReq = true
                  firstStreamProgressByReq.push(prog)
                }
              },
              onTelemetry: (tel) => {
                turnTelemetry.push(tel)
              }
            }
          })
          sup2.setTurnActivePredicate(() => engine2.getDiagnostics().turnActive)
          sup2.setPrewarmCwdResolver(() => wsDir)
          sup2.setPrewarmPayloadProvider(async () => {
            const p = await engine2.buildLocalQwen4PrewarmPayload({
              providerID: PSIONIC_PROVIDER_ID,
              cwd: wsDir,
              contextTokens: 32_768
            })
            return {
              systemPrompt: p.systemPrompt,
              tools: p.tools,
              reasoningEffort: "low"
            }
          })

          try {
            await engine2.start()
            engine2.setModel(`${PSIONIC_PROVIDER_ID}/${PSIONIC_QWEN4_MODEL_ID}`)

            await sup2.ensureServerBaseUrl()
            expect(sup2.getLastLoadedSnapshotAPath()).toBe(persistedBinPath)

            const convId = "conv-ie02-live-5turn"
            const prompts = [
              "Read src/math.ts and fix multiply so it returns a * b using edit, then reply in one short sentence.",
              "What does multiply(6, 7) return now? Reply in one short sentence without calling tools.",
              "Add an exported add(a: number, b: number): number function to src/math.ts using edit, then reply in one sentence.",
              "Summarize both exported functions in src/math.ts in one sentence without calling tools.",
              "Reply with the single word Verified."
            ]

            for (let i = 0; i < prompts.length; i += 1) {
              if (i === 3) {
                await engine2.getDynamicToolRegistry().connectNamespace({
                  namespace: "linear_live_test",
                  description: "Linear issue tracker MCP",
                  tools: [
                    {
                      name: "get_issue",
                      description: "Fetch issue by ID",
                      inputSchema: Schema.Struct({ id: Schema.String }),
                      readOnly: true,
                      execute: () => "{}"
                    }
                  ]
                })
              }
              await engine2.sendPrompt(prompts[i]!, { conversationId: convId })
              await engine2.waitForIdle(convId)
            }

            const diag = engine2.getHarnessDiagnostics()
            const editedMath = fs.readFileSync(path.join(wsDir, "src", "math.ts"), "utf8")

            expect(turnTelemetry.length).toBeGreaterThanOrEqual(5)
            const req1 = turnTelemetry[0]!
            const req1ClientTtftMs = firstStreamProgressByReq[0]?.ttftMs ?? req1.prefillMs
            const subsequentRates = turnTelemetry.slice(1).map((t) => t.cacheHitRate)
            const minSubsequentRate = Math.min(...subsequentRates)
            const avgSubsequentRate =
              subsequentRates.reduce((acc, r) => acc + r, 0) / subsequentRates.length

            const receipt = {
              timestamp: new Date().toISOString(),
              port: LIVE_PORT,
              snapshotABinPath: path.basename(persistedBinPath),
              snapshotASha256: persistedSha256,
              snapshotAMiB: Number((persistedBinBytes / (1024 * 1024)).toFixed(2)),
              coldTurn1ServerPrefillMs: Number(req1.prefillMs.toFixed(2)),
              coldTurn1ClientStreamTtftMs: Number(req1ClientTtftMs.toFixed(2)),
              coldTurn1PromptTokens: req1.promptTokens,
              coldTurn1CachedTokens: req1.cachedTokens,
              coldTurn1CacheHitRate: Number(req1.cacheHitRate.toFixed(4)),
              turns2To5MinCacheHitRate: Number(minSubsequentRate.toFixed(4)),
              turns2To5AvgCacheHitRate: Number(avgSubsequentRate.toFixed(4)),
              prefixInvalidations: diag.prefixInvalidations,
              mathTsFixed: editedMath.includes("a * b"),
              requests: turnTelemetry.map((t, idx) => ({
                reqIndex: idx + 1,
                promptTokens: t.promptTokens,
                cachedTokens: t.cachedTokens,
                cacheHitRate: Number(t.cacheHitRate.toFixed(4)),
                prefillMs: Number(t.prefillMs.toFixed(2)),
                clientStreamTtftMs: Number(
                  (firstStreamProgressByReq[idx]?.ttftMs ?? t.prefillMs).toFixed(2)
                ),
                decodeTokPerSec: Number(t.decodeTokPerSec.toFixed(2)),
                avgAccept: t.avgAccept ?? null
              }))
            }
            const outReceipt = process.env["OA_IE02_RECEIPT_OUT"]?.trim()
            if (outReceipt) {
              fs.mkdirSync(path.dirname(outReceipt), { recursive: true })
              fs.writeFileSync(outReceipt, `${JSON.stringify(receipt, null, 2)}\n`, "utf8")
            }
            console.log("[IE-02 LIVE RECEIPT]", JSON.stringify(receipt, null, 2))

            expect(diag.prefixInvalidations).toBe(0)
            expect(editedMath).toContain("a * b")
            expect(req1.prefillMs).toBeLessThan(120)
            expect(req1.cacheHitRate).toBeGreaterThanOrEqual(0.95)
            expect(avgSubsequentRate).toBeGreaterThanOrEqual(0.95)
          } finally {
            await engine2.close()
            await sup2.dispose()
          }
        } finally {
          fs.rmSync(scratchRoot, { recursive: true, force: true })
        }
      },
      210_000
    )
  }
)
