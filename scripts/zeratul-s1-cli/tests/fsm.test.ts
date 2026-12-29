import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { hasRawToolSpill, isDeferredIntentWithoutTool, parseFlags, runAgentTurn } from "../src/cli.ts"
import { evalCh226Asm } from "../src/dragoonClient.ts"
import { streamFillerCompletion } from "../src/localFiller.ts"
import { discoverRepoFiles, fastBashCommand, isSafeMergedEdit } from "../src/tools.ts"
import {
  REANCHOR_THRESHOLDS,
  decideRoundControl,
  toolCallSignature,
  type ActionScore
} from "../src/fsm.ts"
import {
  EVIDENCE_ITEM_MAX_BYTES,
  EVIDENCE_RING_MAX,
  FILE_SLOTS_MAX,
  HARD_MAX_CONTEXT_TOKENS,
  compileMicroContext,
  createWorkingMemory,
  pushEvidence,
  summarizeForActionGate,
  upsertFileSlot
} from "../src/workingMemory.ts"

const CLI_ROOT = path.resolve(import.meta.dirname, "..")

describe("z1 Working Memory & Hard <= 4,096-Token Ceiling", () => {
  it("enforces <= 4,096 compiled tokens, <= 4 file slots, and <= 8 evidence items (<= 1 KB each) across 12 rounds of large outputs", () => {
    let wm = createWorkingMemory("Inspect 12 huge log files and fix failing build ".repeat(30), "/tmp/repo")
    const hugeChunk = "ERROR src/module.ts:42 type mismatch in handler\n".repeat(400) // ~19 KB

    for (let round = 1; round <= 12; round += 1) {
      wm = { ...wm, round }
      wm = upsertFileSlot(wm, {
        path: `src/file_${round}.ts`,
        range: "1..120",
        excerpt: `// file ${round}\n${hugeChunk}`
      })
      wm = pushEvidence(wm, {
        tool: round % 2 === 0 ? "bash" : "read",
        summary: `round=${round} ${hugeChunk}`,
        ok: true,
        compacted: true,
        signature: toolCallSignature("read", { path: `src/file_${round}.ts` })
      })

      expect(wm.fileSlots.length).toBeLessThanOrEqual(FILE_SLOTS_MAX)
      expect(wm.evidenceRing.length).toBeLessThanOrEqual(EVIDENCE_RING_MAX)
      for (const ev of wm.evidenceRing) {
        expect(Buffer.byteLength(ev.summary, "utf8")).toBeLessThanOrEqual(EVIDENCE_ITEM_MAX_BYTES)
      }

      const compiled = compileMicroContext(wm)
      expect(compiled.tokens).toBeLessThanOrEqual(HARD_MAX_CONTEXT_TOKENS)
      expect(compiled.text).toContain("Goal:")
      expect(compiled.text).toContain("EvidenceRing:")
      expect(compiled.text).toContain("AlreadyExecuted:")
      // Static FileSlots prefix must come strictly before volatile State tail for KV-prefix reuse
      expect(compiled.text.indexOf("FileSlots:")).toBeLessThan(compiled.text.indexOf("State:"))
    }
  })
})

describe("z1 Control FSM & Conformal 3-Zone Action Gate", () => {
  const baseWm = { ...createWorkingMemory("Check package.json", "/tmp/repo"), round: 1 }

  it("enters Zone 1 (tools: [], toolChoice: 'none') when p(ANSWER) >= tauAnswer on conversational prompts, but blocks premature Zone 1 on repo prompts with 0 evidence", () => {
    const scores: ReadonlyArray<ActionScore> = [
      { action: "ANSWER", score: REANCHOR_THRESHOLDS.tauAnswer + 0.05, logit: 2.1 },
      { action: "read", score: 0.12, logit: -1.5 },
      { action: "bash", score: 0.08, logit: -2.0 }
    ]
    const chatWm = { ...createWorkingMemory("who are you", "/tmp/repo"), round: 1 }
    const d = decideRoundControl({ wm: chatWm, maxRounds: 8, scores })
    expect(d.zone).toBe("zone1_answer")
    expect(d.tools).toEqual([])
    expect(d.toolChoice).toBe("none")

    const repoWm = { ...createWorkingMemory("summarize the repo", "/tmp/repo"), round: 1 }
    const dRepo = decideRoundControl({ wm: repoWm, maxRounds: 8, scores })
    expect(dRepo.zone).toBe("zone3_abstain")
    expect(dRepo.tools.length).toBeGreaterThan(0)

    const writeWm = { ...pushEvidence({ ...createWorkingMemory("Write report.json from server.log", "/tmp/repo"), round: 2 }, { tool: "read", summary: "ok", ok: true, compacted: false }) }
    const dWrite = decideRoundControl({ wm: writeWm, maxRounds: 8, scores })
    expect(dWrite.zone).toBe("zone3_abstain")
  })

  it("deprioritizes exec_vm in Zone 3 on non-math tasks so core file tools stay available", () => {
    const scores: ReadonlyArray<ActionScore> = [
      { action: "ANSWER", score: 0.1, logit: -2 },
      { action: "exec_vm", score: 0.6, logit: 0.4 },
      { action: "write", score: 0.45, logit: -0.2 },
      { action: "edit", score: 0.35, logit: -0.6 },
      { action: "bash", score: 0.25, logit: -1.1 }
    ]
    const d = decideRoundControl({ wm: { ...createWorkingMemory("Fix router.mjs", "/tmp/repo"), round: 2 }, maxRounds: 8, scores })
    expect(d.tools).toEqual(["write", "edit", "bash"])
  })

  it("enters Zone 2 (tools: [t*], toolChoice: named(t*)) when p(t*) >= tauHigh and margin >= marginDelta", () => {
    const scores: ReadonlyArray<ActionScore> = [
      { action: "ANSWER", score: 0.05, logit: -2.8 },
      { action: "read", score: 0.91, logit: 2.3 },
      { action: "grep", score: 0.22, logit: -1.2 },
      { action: "bash", score: 0.11, logit: -2.1 }
    ]
    const d = decideRoundControl({ wm: baseWm, maxRounds: 8, scores })
    expect(d.zone).toBe("zone2_lock")
    expect(d.lockedTool).toBe("read")
    expect(d.tools).toEqual(["read"])
    expect(d.toolChoice).toEqual({ type: "function", function: { name: "read" } })
  })

  it("enters Zone 3 (<= 3 tools, toolChoice: 'auto') on abstain when margin < marginDelta", () => {
    const scores: ReadonlyArray<ActionScore> = [
      { action: "ANSWER", score: 0.2, logit: -1.3 },
      { action: "grep", score: 0.62, logit: 0.5 },
      { action: "read", score: 0.44, logit: -0.2 },
      { action: "bash", score: 0.31, logit: -0.8 },
      { action: "edit", score: 0.15, logit: -1.7 }
    ]
    const d = decideRoundControl({ wm: baseWm, maxRounds: 8, scores })
    expect(d.zone).toBe("zone3_abstain")
    expect(d.tools.length).toBeLessThanOrEqual(3)
    expect(d.tools).toEqual(["grep", "read", "bash"])
    expect(d.toolChoice).toBe("auto")
  })

  it("forces ANSWER deterministically on final round, consecToolErrors >= 2, and duplicate calls", () => {
    const lockScores: ReadonlyArray<ActionScore> = [
      { action: "ANSWER", score: 0.01, logit: -4.0 },
      { action: "read", score: 0.96, logit: 3.1 },
      { action: "bash", score: 0.04, logit: -3.2 }
    ]

    const finalRound = decideRoundControl({ wm: { ...baseWm, round: 8 }, maxRounds: 8, scores: lockScores })
    expect(finalRound.zone).toBe("zone1_answer")
    expect(finalRound.reason).toBe("final_round")
    expect(finalRound.tools).toEqual([])
    expect(finalRound.toolChoice).toBe("none")

    const errCeil = decideRoundControl({ wm: { ...baseWm, consecToolErrors: 2 }, maxRounds: 8, scores: lockScores })
    expect(errCeil.zone).toBe("zone1_answer")
    expect(errCeil.reason).toBe("consec_tool_errors")
    expect(errCeil.tools).toEqual([])

    const sig = toolCallSignature("read", { path: "package.json" })
    const wmWithHistory = pushEvidence(baseWm, { tool: "read", summary: "ok", ok: true, compacted: false, signature: sig })
    const dup = decideRoundControl({ wm: wmWithHistory, maxRounds: 8, scores: lockScores, proposedSignature: sig })
    expect(dup.zone).toBe("zone1_answer")
    expect(dup.reason).toBe("duplicate_call")
    expect(dup.toolChoice).toBe("none")
  })
})

describe("z1 Isolation, Ch. 226 VM & --s1-only NDJSON Pipeline", () => {
  it("contains zero imports from apps/psionic-code or packages/agent and stays <= 1,200 LOC", () => {
    const files: Array<string> = []
    for (const sub of ["bin", "src"]) {
      const dir = path.join(CLI_ROOT, sub)
      for (const name of fs.readdirSync(dir)) {
        if (name.endsWith(".ts") || name.endsWith(".mjs")) files.push(path.join(dir, name))
      }
    }
    let totalLoc = 0
    for (const f of files) {
      const content = fs.readFileSync(f, "utf8")
      totalLoc += content.split(/\r?\n/).length
      expect(content).not.toMatch(/apps\/psionic-code|packages\/agent|@openagentsinc\/agent/)
    }
    expect(totalLoc).toBeLessThanOrEqual(1200)
  })

  it("detects raw JSON / XML tool spills and deferred intent promises without false positives", () => {
    expect(isDeferredIntentWithoutTool("I'll take a look at the project to understand what we're working with.")).toBe(true)
    expect(isDeferredIntentWithoutTool("Let me explore the repo structure to give you a proper summary.")).toBe(true)
    expect(isDeferredIntentWithoutTool("The workspace name is openagents-monorepo and node is >=24.0.0.")).toBe(false)
    expect(hasRawToolSpill('Let me explore.\n{"name": "bash", "arguments": {"command": "ls"}}')).toBe(true)
    expect(hasRawToolSpill("<tool_call><function=read>")).toBe(true)
    expect(hasRawToolSpill("I'm Zeratul, a local-first coding agent.")).toBe(false)
  })

  it("formats [GoalSpec]/[RoundState]/[WorkingMemory] envelope for oa.zealot.action.v1", () => {
    const wm = { ...createWorkingMemory("Read package.json", "/tmp/repo"), round: 1 }
    const env = summarizeForActionGate(wm)
    expect(env).toContain("[GoalSpec] Read package.json")
    expect(env).toContain("[RoundState] round=0 editEpoch=0 consecReadOnly=0 failedVerify=0")
    expect(env).toContain("[WorkingMemory] none")
  })

  it("parses multi-index parallel SSE tool_calls by index instead of concatenating names", async () => {
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "bash", arguments: '{"command":"ls"}' } }] } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, function: { name: "bash", arguments: '{"command":"pwd"}' } }] } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 2, function: { name: "bash", arguments: '{"command":"whoami"}' } }] } }] })}\n\n`,
      "data: [DONE]\n\n"
    ].join("")
    const mockFetch: typeof fetch = async () =>
      new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close() } }), {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    const res = await Effect.runPromise(
      streamFillerCompletion({
        baseUrl: "http://127.0.0.1:8093",
        model: "qwen4-35b-a3b",
        decision: { zone: "zone3_abstain", reason: "s1_abstain_top3", tools: ["bash", "read", "edit"], toolChoice: "auto", answerProb: 0.1, topToolProb: 0.4, margin: 0.1 },
        microContext: "Goal: list",
        fetchImpl: mockFetch
      })
    )
    expect(res.ok).toBe(true)
    expect(res.toolCall).toEqual({ name: "bash", args: { command: "ls" } })
  })

  it("auto-prunes grep -r in bash and lexically pre-filters tracked repo files for S1 select", () => {
    expect(fastBashCommand('grep -r "zeratul" .')).toContain("--exclude-dir=node_modules")
    expect(fastBashCommand('grep -r --exclude-dir=foo "zeratul" .')).toBe('grep -r --exclude-dir=foo "zeratul" .')
    expect(fastBashCommand("rg zeratul .")).toBe("rg zeratul .")
    const hits = discoverRepoFiles(path.resolve(CLI_ROOT, "../.."), 48, "Inspect zeratul-s1-cli fsm.ts")
    expect(hits.some((f) => f.includes("scripts/zeratul-s1-cli/src/fsm.ts"))).toBe(true)
  })

  it("keeps distinct line-range FileSlots for the same file and rejects corrupt Dragoon-Apply merges", () => {
    let wm = { ...createWorkingMemory("Analyze server.log", "/tmp/repo"), round: 1 }
    wm = upsertFileSlot(wm, { path: "server.log", range: "1..42/129", excerpt: "chunk1" })
    wm = upsertFileSlot(wm, { path: "server.log", range: "43..84/129", excerpt: "chunk2" })
    expect(wm.fileSlots.length).toBe(2)
    wm = upsertFileSlot(wm, { path: "server.log", range: "edited", excerpt: "full" })
    expect(wm.fileSlots.length).toBe(1)
    expect(isSafeMergedEdit("function f() { return (1 + 2) }", "function f() { return (1 + 2")).toBe(false)
    expect(isSafeMergedEdit("function f() { return (1 + 2) }", "function f() { return (1 + 3) }")).toBe(true)
  })

  it("evaluates Ch. 226 stack-VM bytecode deterministically", () => {
    const out = evalCh226Asm("push 137; push 29; mul; push 42; add; out; ret")
    expect(out.ok).toBe(true)
    expect(out.values).toEqual([4015n])
  })

  it("runs --s1-only --json with 0 calls to :8093 and emits valid NDJSON events", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "z1-s1only-test-"))
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "demo-pkg", version: "1.0.0" }, null, 2))
    let fillerHitCount = 0
    const lines: Array<string> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.includes(":8093")) {
        fillerHitCount += 1
        return new Response("should not be called", { status: 500 })
      }
      if (url.endsWith(":8094/health")) {
        return new Response(JSON.stringify({ ok: true, model: "zealot", backend: "metal", cartridge_count: 10, cartridges: ["oa.zealot.action.v1", "oa.zealot.evidence.v3.7", "oa.zealot.verify.v3.8"] }))
      }
      if (url.endsWith(":8095/health")) {
        return new Response(JSON.stringify({ ok: true, backend: "metal4", models: { compact: { loaded: true }, apply: { loaded: true }, tassadar: { loaded: true } } }))
      }
      if (url.endsWith("/v1/zealot/cartridge")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { cartridge: string }
        if (body.cartridge === "oa.zealot.evidence.v3.7") {
          return new Response(JSON.stringify({ ok: true, cartridge: "oa.zealot.evidence.v3.7", latency_ms: 1.7, scores: [{ index: 0, score: 0.91, logit: 2.3 }], ranked_indices: [0] }))
        }
        if (body.cartridge === "oa.zealot.action.v1") {
          return new Response(JSON.stringify({ ok: true, cartridge: "oa.zealot.action.v1", latency_ms: 2.1, scores: [{ index: 0, score: 0.1, logit: -2 }, { index: 4, score: 0.92, logit: 2.4 }], ranked_indices: [4, 0] }))
        }
        return new Response(JSON.stringify({ ok: true, cartridge: "oa.zealot.verify.v3.8", latency_ms: 1.9, label: "VERIFIED", confidence: 0.96 }))
      }
      return new Response("not found", { status: 404 })
    }
    try {
      const flags = parseFlags(["--s1-only", "--json", "--cwd", tmpDir, "Read package.json"])
      const res = await Effect.runPromise(
        runAgentTurn({
          prompt: flags.prompt!,
          flags,
          stdout: { write: (chunk: string) => { lines.push(chunk); return true } },
          fetchImpl: mockFetch
        })
      )
      expect(res.ok).toBe(true)
      expect(res.fillerCalls).toBe(0)
      expect(fillerHitCount).toBe(0)
      const events = lines.join("").trim().split("\n").map((l) => JSON.parse(l) as { type: string })
      const types = events.map((e) => e.type)
      expect(types).toContain("round_s1_select")
      expect(types).toContain("round_s1_action")
      expect(types).toContain("tool_exec")
      expect(types).toContain("delta")
      expect(types).toContain("round_s1_verify")
      expect(types[types.length - 1]).toBe("done")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
