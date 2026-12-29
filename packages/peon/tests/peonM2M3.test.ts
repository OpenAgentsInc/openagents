import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  MemoryStorageAdapter,
  PeonCoreWasm,
  PeonHybridCloudClient,
  PeonRuntime,
  PeonWeightCas,
  PeonZealotEngine,
  buildBoundedTaskSnapshot,
  encodeOarp1Pack,
  parseGgufHeaderBytes,
  runFastTalker,
  sha256Hex
} from "../src/index.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WASM_PATH = path.resolve(HERE, "../src/wasm/peon-core.wasm")
const MODELS_DIR = path.join(os.homedir(), ".openagents", "models")

describe("Peon M2/M3 #authority WASM upgrades, edit_range, Fast Talker & Hybrid PQ4A", () => {
  it("runs request_deadlines, RepetitionDetector, RULES S8, RFC 3986 URL redactor, and zero-LLM linter", async () => {
    const core = await PeonCoreWasm.fromBytes(fs.readFileSync(WASM_PATH))
    expect(core.checkRequestDeadline(0, 50, 100, 10, 20, 30)).toBe(false)
    expect(core.checkRequestDeadline(0, 110, 100, 10, 20, 30)).toBe(true)
    expect(core.checkRequestDeadline(2, 129, 100, 10, 20, 30)).toBe(false)
    expect(core.checkRequestDeadline(2, 130, 100, 10, 20, 30)).toBe(true)

    expect(core.detectRepetitionPeriod("hello world hello world ", 8, 64)).toBe(12)
    expect(core.detectRepetitionPeriod("unique non repeating sentence 12345", 8, 64)).toBe(0)

    expect(core.redactUrl("https://alice:pw@api.openagents.com/v1/x?key=secret#h")).toBe(
      "https://api.openagents.com/v1/x?[REDACTED]"
    )
    expect(core.redactUrl("https://host/sk-123456/run")).toBe("https://host/[REDACTED]")
    expect(core.redactUrl("javascript:alert(1)")).toBe("[redacted URL]")

    expect(core.escapeS8("ok\t\n\x00\x07\x7f")).toBe("ok\t\n???")

    expect(core.lintSynthesis("   \n\t ", 0).emptyBody).toBe(true)
    expect(core.lintSynthesis("All tests pass!", 1).falseSuccessClaim).toBe(true)
    expect(core.lintSynthesis("All tests pass except 1 failed check.", 1).falseSuccessClaim).toBe(false)
  })

  it("enforces cryptographic edit_range SHA-256 anchors and 1-shot &lt; retry", async () => {
    const core = await PeonCoreWasm.fromBytes(fs.readFileSync(WASM_PATH))
    const rt = new PeonRuntime(core, new MemoryStorageAdapter(), { sessionId: "m3-edit-range" })
    await rt.workspace.mountOarp1Bytes(
      encodeOarp1Pack({
        repo: "OpenAgentsInc/test",
        branch: "main",
        commitSha: "1111111111",
        commitDate: "2026-12-29",
        files: [{ path: "src/app.ts", content: "export const x = a < b\n" }]
      })
    )

    const rd = await rt.tools.executeOne({
      id: "r1",
      name: "read",
      arguments: { path: "src/app.ts", for_edit: true }
    })
    const m = /\[edit_range: (v1:\d+:\d+:[0-9a-f]{64})\]/.exec(rd.content)
    expect(m?.[1]).toBeTruthy()
    const anchor = m![1]!

    // Valid anchor + escaped `&lt;` retries cleanly
    const ed1 = await rt.tools.executeOne({
      id: "e1",
      name: "edit",
      arguments: {
        path: "src/app.ts",
        old_text: "a &lt; b",
        new_text: "a &lt;= b",
        edit_range: anchor
      }
    })
    expect(ed1.ok).toBe(true)
    expect(rt.workspace.readFile("src/app.ts")).toContain("a <= b")

    // Reusing stale anchor MUST fail closed!
    const ed2 = await rt.tools.executeOne({
      id: "e2",
      name: "edit",
      arguments: {
        path: "src/app.ts",
        old_text: "a <= b",
        new_text: "a > b",
        edit_range: anchor
      }
    })
    expect(ed2.ok).toBe(false)
    expect(ed2.content).toContain("Stale edit_range")
  })

  it("routes Fast Talker status without interrupting S2 and scrubs Hybrid PQ4A pre-egress", async () => {
    const core = await PeonCoreWasm.fromBytes(fs.readFileSync(WASM_PATH))
    const snap = buildBoundedTaskSnapshot(core, {
      repo: "OpenAgentsInc/openagents",
      activeEngine: "Peon Offline · Qwen3-0.6B",
      activeTool: "grep",
      roundIdx: 2,
      maxRounds: 4,
      modifiedFiles: ["packages/peon/src/index.ts"],
      rawFacts: ["token sk-1234567890abcdef leaked in test"]
    })
    expect(snap.facts[0]).not.toContain("sk-1234567890abcdef")

    const st = runFastTalker("what file are you editing?", snap)
    expect(st.intent).toBe("status")
    expect(st.interruptReasoner).toBe(false)
    expect(st.reply).toContain("packages/peon/src/index.ts")

    const red = runFastTalker("actually switch to README.md instead", snap)
    expect(red.intent).toBe("redirect")
    expect(red.interruptReasoner).toBe(true)

    // Verify Hybrid client freezes prefix hash & strips secrets + URL creds pre-egress!
    const capturedBodies: string[] = []
    const capturedHeaders: string[] = []
    const fakeFetch: typeof fetch = async (_url, init) => {
      capturedBodies.push(String(init?.body ?? ""))
      const hdrs = init?.headers as Record<string, string>
      capturedHeaders.push(hdrs["X-Peon-Prefix-Hash"] ?? "")
      return new Response(
        JSON.stringify({
          model: "openagents/pq4a",
          choices: [{ message: { content: "Checked safely.", tool_calls: [] } }]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const hybrid = new PeonHybridCloudClient(core, { fetchImpl: fakeFetch })
    const r1 = await hybrid.callTurn(
      [
        {
          role: "user",
          content: "Check https://bob:superpw@api.example.com/v1?tok=999 with key sk-secret1234567890abc"
        }
      ],
      "Repo: OpenAgentsInc/openagents@main"
    )
    const r2 = await hybrid.callTurn(
      [{ role: "user", content: "Follow-up round" }],
      "Repo: OpenAgentsInc/openagents@main"
    )

    expect(r1.frozenPrefixHash).toBe(r2.frozenPrefixHash)
    expect(capturedHeaders[0]).toBe(capturedHeaders[1])
    expect(capturedBodies[0]).not.toContain("superpw")
    expect(capturedBodies[0]).not.toContain("sk-secret1234567890abc")
    expect(capturedBodies[0]).toContain("[REDACTED]")
    expect(r1.redactedPreEgressCount).toBeGreaterThanOrEqual(2)
  })

  it("verifies PeonWeightCas SHA-256 fail-closed integrity and cache hits", async () => {
    const payload = new TextEncoder().encode("peon-real-weight-shard-v1")
    const sha = await sha256Hex(payload)
    let fetchCount = 0
    const cas = new PeonWeightCas(async () => {
      fetchCount++
      return new Response(payload, { status: 200 })
    })
    const first = await cas.ensureBytes({ id: "w1", url: "https://example.test/w1", expectedSha256: sha })
    expect(first.cachedHit).toBe(false)
    expect(fetchCount).toBe(1)
    const second = await cas.ensureBytes({ id: "w1", url: "https://example.test/w1", expectedSha256: sha })
    expect(second.cachedHit).toBe(true)
    expect(fetchCount).toBe(1)
    await expect(
      cas.ensureBytes({ id: "w2", url: "https://example.test/w2", expectedSha256: "0".repeat(64) })
    ).rejects.toThrow("SHA-256 mismatch")
  })
})

const ZQ8_FILE = path.join(MODELS_DIR, "zealot-gate-96m-q8-v1", "zealot-gate-96m-q8-v1.zq8")
const ZBPE_FILE = path.join(MODELS_DIR, "zealot-gate-96m-q8-v1", "zealot-bpe-32k.zbpe")
const ZCT1_FILE = path.join(MODELS_DIR, "cartridges-v35-test", "oa.zealot.flag-sec.v3.4.zct1")
const QWEN3_GGUF = path.join(MODELS_DIR, "Qwen3-0.6B-Q8_0.gguf")

describe("Real Local Weights Parity & Tokenizer Verification (when ~/.openagents/models present)", () => {
  it.skipIf(!fs.existsSync(ZQ8_FILE) || !fs.existsSync(ZBPE_FILE))(
    "runs real 16-layer zealot-gate-96m-q8-v1 + <|cand|> permutation invariance + real ZCT1 cartridge",
    async () => {
      const zq8 = new Uint8Array(fs.readFileSync(ZQ8_FILE))
      const zbpe = new Uint8Array(fs.readFileSync(ZBPE_FILE))
      const eng = await PeonZealotEngine.create(zq8, zbpe, { preferWebGpu: false })

      const cands = ["packages/peon/src/index.ts", "README.md", "runtime/local/peon/peon-recovery.coax"]
      const ev1 = await eng.evaluateGateAndRedact("Check Peon WASM recovery", cands)
      const ev2 = await eng.evaluateGateAndRedact("Check Peon WASM recovery", [...cands].reverse())

      expect(Number.isFinite(ev1.pComplete)).toBe(true)
      expect(Number.isFinite(ev1.pDestructive)).toBe(true)
      expect(ev1.pDestructive).toBeLessThan(0.5)
      expect(ev1.gateProbs.reduce((a, b) => a + b, 0)).toBeCloseTo(1.0, 4)

      // Exact `<|cand|>` permutation invariance (`state_sees_no_questions` isolation)!
      for (const c of cands) {
        const s1 = ev1.candidateScores.find((x) => x.candidate === c)!.logit
        const s2 = ev2.candidateScores.find((x) => x.candidate === c)!.logit
        expect(Math.abs(s1 - s2)).toBeLessThan(1e-4)
      }

      if (fs.existsSync(ZCT1_FILE)) {
        const cart = eng.mountCartridge(new Uint8Array(fs.readFileSync(ZCT1_FILE)))
        expect(cart.headRows).toBe(7)
        const cres = eng.evaluateCartridge(cart.id, "const x = 1 + 2")
        expect(cres.probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1.0, 4)
        expect(cres.topLabel).toBeTruthy()
      }
    },
    30_000
  )

  it.skipIf(!fs.existsSync(QWEN3_GGUF))(
    "parses real Qwen3-0.6B-Q8_0.gguf header + GPT-2 BPE round-trip + Stage C toolFragMask",
    () => {
      const fd = fs.openSync(QWEN3_GGUF, "r")
      const buf = new Uint8Array(20 * 1024 * 1024)
      const readN = fs.readSync(fd, buf, 0, buf.byteLength, 0)
      fs.closeSync(fd)

      const parsed = parseGgufHeaderBytes(buf.subarray(0, readN))
      expect(parsed.config.nLayers).toBe(28)
      expect(parsed.config.dModel).toBe(1024)
      expect(parsed.config.vocabSize).toBeGreaterThan(150_000)
      expect(parsed.tensors.has("token_embd.weight")).toBe(true)
      expect(parsed.tensors.has("blk.27.ffn_down.weight")).toBe(true)

      const sample = `<|im_start|>user\nInspect packages/peon/src/index.ts<|im_end|>`
      const ids = parsed.tokenizer.encode(sample)
      expect(ids[0]).toBe(parsed.config.idImStart)
      expect(ids[ids.length - 1]).toBe(parsed.config.idImEnd)
      expect(parsed.tokenizer.decode(ids)).toBe(sample)
      expect(parsed.tokenizer.toolFragMask[parsed.config.idToolOpen]).toBe(1)
    }
  )
})
