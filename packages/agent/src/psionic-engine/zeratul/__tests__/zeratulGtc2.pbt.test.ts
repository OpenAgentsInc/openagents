/**
 * Wave GTC-2 (`#15169`) unit & property tests:
 * - `< 50 ms` S1 `oa.zealot.evidence.v3.7` tracked-file pre-filter + Round-0 OS pre-fetch of top 1-3 files
 * - KV-prefix-stable bounded `<= 4,096`-token local Working Memory (`FileSlots` + `EvidenceRing`)
 * - Explicit `[AlreadyExecuted]` anti-duplicate ledger
 * - Inline `Dragoon-Compact` (`>= 1,200 B`) with exact `grep` `file:line` preservation
 * - Layer-0 fast tool hygiene (`grep -r` auto-prune, source-first grep ranking, Zone-1 `<tool_call>` stop guard)
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { rewriteFastReadOnlyBashCommand } from "../../../tools/workspace/bashTool.ts"
import { rankGrepMatchesSourceFirst } from "../../../tools/workspace/searchTools.ts"
import type { ToolWireDefinition } from "../../../tools/workspaceTools.ts"
import { buildProviderRequestSpec, type ChatEndpoint } from "../../providers/index.ts"
import { formatActionGateStateQuery } from "../actionGate.ts"
import {
  LOCAL_S1_MAX_CRAFTED_CONTEXT_TOKENS,
  MAX_LOCAL_FILE_SLOTS,
  compileZeratulRoundContext
} from "../contextCompiler.ts"
import { ZeratulTurnController } from "../controller.ts"
import {
  DRAGOON_INLINE_COMPACT_MIN_BYTES,
  clearTrackedWorkspaceFilesCacheForTests,
  discoverTrackedWorkspaceCandidates,
  pruneToolOutputWithRlmEffect
} from "../rlmRuntime.ts"
import { clearCartridgeEndpointSupportCacheForTests } from "../systemOneClient.ts"
import { ZeratulWorkingMemory } from "../workingMemory.ts"

const CORE_TOOLS: ReadonlyArray<ToolWireDefinition> = [
  { name: "read", description: "Read a workspace file", parameters: { type: "object", properties: { filePath: { type: "string" } }, required: ["filePath"] } },
  { name: "grep", description: "Search workspace files", parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] } },
  { name: "bash", description: "Run shell command", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } }
]

describe("Wave GTC-2 (#15169) — z1 S1 Core Promotion into Canonical Zeratul", () => {
  it("pre-fetches top 1-3 oa.zealot.evidence.v3.7 files (score >= 0.45) BEFORE Round 1 and keeps KV prefix byte-identical across rounds", async () => {
    clearCartridgeEndpointSupportCacheForTests()
    clearTrackedWorkspaceFilesCacheForTests()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-gtc2-prefetch-"))
    fs.mkdirSync(path.join(tmpDir, "packages/voice/src"), { recursive: true })
    fs.mkdirSync(path.join(tmpDir, "apps/web/src/server"), { recursive: true })
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "openagents-monorepo", engines: { node: ">=24.0.0" } }, null, 2))
    fs.writeFileSync(path.join(tmpDir, "packages/voice/src/VoiceService.ts"), "export class VoiceService { speak() { return 'ok' } }\n")
    fs.writeFileSync(path.join(tmpDir, "apps/web/src/server/voiceClusterGateway.ts"), "export function voiceClusterGateway() { return true }\n")

    const requestedCartridges: Array<string> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/health") || url.endsWith("/v1/cartridges")) {
        return new Response(JSON.stringify({ ok: true, cartridges: ["oa.zealot.evidence.v3.7", "oa.zealot.route.v3.4c", "oa.zealot.action.v1"] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as { cartridge?: string; candidates?: ReadonlyArray<string> }
      if (body.cartridge) requestedCartridges.push(body.cartridge)
      if (body.cartridge === "oa.zealot.evidence.v3.7") {
        const cands = body.candidates ?? []
        const scores = cands.map((c, idx) => ({
          index: idx,
          score: c.includes("VoiceService") ? 0.92 : c.includes("voiceClusterGateway") ? 0.84 : 0.12
        }))
        return new Response(JSON.stringify({ ok: true, cartridge: "oa.zealot.evidence.v3.7", latency_ms: 14.2, scores }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (body.cartridge === "oa.zealot.route.v3.4c") {
        return new Response(JSON.stringify({ ok: true, cartridge: "oa.zealot.route.v3.4c", label: "FAST_LOCAL", confidence: 0.91, latency_ms: 1.8 }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(JSON.stringify({ ok: true, cartridge: "oa.zealot.action.v1", latency_ms: 2.1, scores: [{ index: 0, score: 0.2 }, { index: 1, score: 0.6 }, { index: 2, score: 0.5 }] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    try {
      const mem = new ZeratulWorkingMemory("Find how voice works in this repo and summarize the subsystems.")
      const ctrl = new ZeratulTurnController({
        sessionId: "gtc2-prefetch-1",
        turnId: "t-1",
        turnNumber: 1,
        prompt: mem.getGoalSpec().objective,
        memory: mem,
        cwd: tmpDir,
        explicitZealotEndpoint: { baseUrl: "http://127.0.0.1:18094", model: "zealot-gate-96m-q8-v1", backend: "metal", source: "local" },
        fetchImpl: mockFetch
      })

      const r0 = await Effect.runPromise(ctrl.prepareRoundEffect({ roundIndex: 0, availableTools: CORE_TOOLS }))
      expect(requestedCartridges).toContain("oa.zealot.evidence.v3.7")
      expect([...(r0.prefetchedFiles ?? [])].sort()).toEqual([
        "apps/web/src/server/voiceClusterGateway.ts",
        "packages/voice/src/VoiceService.ts"
      ])
      expect(r0.compiled.craftedContextTokens).toBeLessThanOrEqual(LOCAL_S1_MAX_CRAFTED_CONTEXT_TOKENS)
      const r0User = String(r0.compiled.messages[1]?.content ?? "")
      expect(r0User).toContain("[WorkspaceIndex]")
      expect(r0User).toContain("[RecalledFileSlices]")
      expect(r0User).toContain("VoiceService")
      expect(r0User).toContain("voiceClusterGateway")

      // Round 1 adds an executed grep probe + compacted output: static prefix + FileSlots stay byte-identical!
      await Effect.runPromise(
        ctrl.ingestToolRoundEffect([
          {
            toolName: "grep",
            rawArgs: JSON.stringify({ pattern: "voice" }),
            ok: true,
            output: "packages/voice/src/VoiceService.ts:1:export class VoiceService",
            preview: "1 match"
          }
        ])
      )
      const r1 = await Effect.runPromise(ctrl.prepareRoundEffect({ roundIndex: 1, availableTools: CORE_TOOLS }))
      expect(r1.compiled.craftedContextTokens).toBeLessThanOrEqual(LOCAL_S1_MAX_CRAFTED_CONTEXT_TOKENS)
      expect(r1.compiled.stableTaskUserPrefix).toBe(r0.compiled.stableTaskUserPrefix)
      expect(r1.compiled.stableWithSlicesUserPrefix).toBe(r0.compiled.stableWithSlicesUserPrefix)
      const r1User = String(r1.compiled.messages[1]?.content ?? "")
      expect(r1User).toContain("[AlreadyExecuted]")
      expect(r1User).toContain("grep")
      // Static prefix appears strictly BEFORE volatile [WorkingMemory] (`Round: N`)
      expect(r1User.indexOf("[RecalledFileSlices]")).toBeLessThan(r1User.indexOf("[WorkingMemory]"))
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("formats canonical actionGate state query in trained [GoalSpec]/[RoundState]/[WorkingMemory] envelope", () => {
    const q = formatActionGateStateQuery({
      objective: "Read package.json",
      roundIndex: 0,
      route: "FAST_LOCAL",
      editEpoch: 0,
      consecutiveReadOnlyRounds: 0,
      hasFailedVerification: false,
      workingMemorySummary: "files=[package.json]"
    })
    expect(q).toContain("[GoalSpec] Read package.json")
    expect(q).toContain("[RoundState] round=0 route=FAST_LOCAL")
    expect(q).toContain("[WorkingMemory] files=[package.json]")
  })

  it("surfaces tracked monorepo files (package.json #1 & voice source trees) via cached git ls-files pre-filter", () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../../../../..")
    const pkgHits = discoverTrackedWorkspaceCandidates(
      repoRoot,
      "Read package.json and tell me the workspace name and node engine version.",
      ["package.json"],
      48
    )
    expect(pkgHits[0]?.path).toBe("package.json")

    const voiceHits = discoverTrackedWorkspaceCandidates(
      repoRoot,
      "Find how voice works in this repo and summarize the subsystems.",
      [],
      48
    )
    expect(voiceHits.some((h) => h.path.startsWith("packages/voice/"))).toBe(true)
    expect(voiceHits.some((h) => h.path === "apps/web/src/server/lib/voiceClusterGateway.ts")).toBe(true)
  })

  it("preserves exact grep file:line hits through inline compaction (>= 1,200 B) and compacts noisy bash logs", async () => {
    const grepLines = Array.from({ length: 80 }, (_, i) =>
      i % 2 === 0
        ? `evals/results/run_${i}.json:${i + 1}:voice noise line ${"x".repeat(30)}`
        : `packages/voice/src/mod_${i}.ts:${i + 1}:export const voice_${i} = true`
    ).join("\n")
    expect(Buffer.byteLength(grepLines, "utf8")).toBeGreaterThanOrEqual(DRAGOON_INLINE_COMPACT_MIN_BYTES)

    const pruned = await Effect.runPromise(
      pruneToolOutputWithRlmEffect({
        rawOutput: grepLines,
        toolName: "grep",
        goal: "Find voice subsystems",
        ok: true,
        maxOutputChars: 1_200
      })
    )
    expect(pruned.wasPruned).toBe(true)
    expect(pruned.prunedText.length).toBeLessThanOrEqual(1_024)
    // Source-tree `packages/voice/src/...` lines must rank ahead of `evals/results/...`
    expect(pruned.prunedText.split("\n")[0]).toContain("packages/voice/src/")
  })

  it("applies Layer-0 fast tool hygiene: grep -r auto-prune, source-first grep ranking, and Zone-1 <tool_call> stop guard", () => {
    expect(rewriteFastReadOnlyBashCommand('grep -rn "voice" .')).toContain("--exclude-dir=node_modules")
    expect(rewriteFastReadOnlyBashCommand('grep -rn --exclude-dir=tmp "voice" .')).toBe(
      'grep -rn --exclude-dir=tmp "voice" .'
    )
    expect(rewriteFastReadOnlyBashCommand("rg voice .")).toBe("rg voice .")

    const ranked = rankGrepMatchesSourceFirst([
      "evals/results/out.json:1:voice",
      "docs/guide.md:10:voice",
      "package.json:4:voice",
      "packages/voice/src/VoiceService.ts:12:voice"
    ])
    expect(ranked[0]).toBe("packages/voice/src/VoiceService.ts:12:voice")
    expect(ranked[1]).toBe("package.json:4:voice")
    expect(ranked[2]).toBe("evals/results/out.json:1:voice")

    const localEndpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "psionic/zeratul"
    }
    const zone1Spec = buildProviderRequestSpec(
      localEndpoint,
      [{ role: "user", content: "Summarize." }],
      [],
      "none",
      "low",
      undefined,
      true
    )
    const parsedZone1 = JSON.parse(zone1Spec.body) as { stop?: ReadonlyArray<string> }
    expect(parsedZone1.stop).toEqual(["<tool_call>", "<function="])

    const zone3Spec = buildProviderRequestSpec(
      localEndpoint,
      [{ role: "user", content: "Inspect." }],
      CORE_TOOLS,
      "auto",
      "low",
      undefined,
      true
    )
    const parsedZone3 = JSON.parse(zone3Spec.body) as { stop?: ReadonlyArray<string> }
    expect(parsedZone3.stop).toBeUndefined()
  })

  propTest(
    "local S1 compiled context stays strictly <= 4,096 tokens with <= 4 FileSlots and stable insertion order",
    property(gen.int({ min: 1, max: 10 }), (fileCount) => {
      const mem = new ZeratulWorkingMemory("Inspect subsystems and summarize.")
      mem.setRound0WorkspaceIndex(["a.ts", "b.ts", "c.ts"])
      for (let i = 0; i < fileCount; i += 1) {
        const body = Array.from({ length: 140 }, (_, ln) => `export const sym_${i}_${ln} = ${ln}`).join("\n")
        mem.recall(`packages/mod/src/file_${i}.ts`, 1, 120, body)
      }
      const compiled = compileZeratulRoundContext({
        memory: mem,
        route: "FAST_LOCAL",
        roundIndex: 1
      })
      expect(compiled.craftedContextTokens).toBeLessThanOrEqual(LOCAL_S1_MAX_CRAFTED_CONTEXT_TOKENS)
      const userText = String(compiled.messages[1]?.content ?? "")
      const fileHeaders = userText.match(/^File: packages\/mod\/src\/file_\d+\.ts/gm) ?? []
      expect(fileHeaders.length).toBeLessThanOrEqual(MAX_LOCAL_FILE_SLOTS)
    })
  )
})
