import * as fs from "node:fs"
import * as path from "node:path"
import * as zlib from "node:zlib"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  MemoryStorageAdapter,
  PEON_REC_ACTION_CRASH_LOOP,
  PEON_REC_ACTION_RETRY,
  PEON_REC_RUNAWAY_HARD_ABORT,
  PEON_REC_RUNAWAY_SOFT_CUT,
  PeonCoreWasm,
  PeonRuntime,
  PeonSessionJournal,
  ZLL_ADMIT_DUPLICATE_FORCE_ANS,
  ZLL_ADMIT_OK,
  ZLL_MODE_FORCE_ANSWER,
  ZLL_STAGE_SELECT_ACTION,
  buildPeonModelsManifest,
  encodeOarp1Pack,
  sanitizeRepoPath,
  type PeonEvent
} from "../src/index.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WASM_PATH = path.resolve(HERE, "../src/wasm/peon-core.wasm")

function buildTestTarGz(entries: ReadonlyArray<{ readonly path: string; readonly content: string }>): Uint8Array {
  const blocks: Uint8Array[] = []
  const enc = new TextEncoder()
  for (const e of entries) {
    const contentBytes = enc.encode(e.content)
    const hdr = new Uint8Array(512)
    hdr.set(enc.encode(`demo-main/${e.path}`).subarray(0, 100), 0)
    hdr.set(enc.encode("0000644\0"), 100)
    hdr.set(enc.encode("0000000\0"), 108)
    hdr.set(enc.encode("0000000\0"), 116)
    hdr.set(enc.encode(`${contentBytes.byteLength.toString(8).padStart(11, "0")}\0`), 124)
    hdr.set(enc.encode("00000000000\0"), 136)
    hdr.fill(0x20, 148, 156)
    hdr[156] = 48 // '0' regular file
    hdr.set(enc.encode("ustar\0"), 257)
    hdr.set(enc.encode("00"), 263)
    let sum = 0
    for (let i = 0; i < 512; i++) sum += hdr[i]!
    hdr.set(enc.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148)
    blocks.push(hdr)
    const padded = new Uint8Array(Math.ceil(contentBytes.byteLength / 512) * 512)
    padded.set(contentBytes)
    blocks.push(padded)
  }
  blocks.push(new Uint8Array(1024)) // end-of-archive zero blocks
  const total = blocks.reduce((a, b) => a + b.byteLength, 0)
  const tar = new Uint8Array(total)
  let off = 0
  for (const b of blocks) {
    tar.set(b, off)
    off += b.byteLength
  }
  return new Uint8Array(zlib.gzipSync(tar))
}

describe("peon-core.wasm (#authority Coax reactor, 0 WASI, 0 JSPI)", () => {
  it("stays under hard CI byte ceilings (<= 180 KiB gz, 0 WASI imports)", async () => {
    const raw = fs.readFileSync(WASM_PATH)
    const gz = zlib.gzipSync(raw, { level: 9 })
    expect(raw.byteLength).toBeLessThanOrEqual(460_800)
    expect(gz.byteLength).toBeLessThanOrEqual(184_320)

    const mod = await WebAssembly.compile(raw)
    expect(WebAssembly.Module.imports(mod)).toEqual([])
  })

  it("executes zeratul-local-loop, steering, recovery, tool-repair, secret-scrub & fuzzy-rank identically", async () => {
    const core = await PeonCoreWasm.fromBytes(fs.readFileSync(WASM_PATH))

    // Closed 17-tool registry bijection
    expect(core.zllToolCount()).toBe(17)
    expect(core.zllToolName(0)).toBe("ANSWER")
    expect(core.zllToolName(5)).toBe("read")
    expect(core.zllToolIdFromName("repo_map")).toBe(1)
    expect(core.zllToolIdFromName("repo_peek")).toBe(-1)

    // Duplicate call breaker & FORCE_ANSWER transition
    const mask = core.zllAllowedMask(true)
    expect(core.zllAdmitToolCall(5, '{"path":"README.md"}', mask)).toBe(ZLL_ADMIT_OK)
    expect(core.zllAdmitToolCall(5, '{"path":"README.md"}', mask)).toBe(ZLL_ADMIT_DUPLICATE_FORCE_ANS)
    const planAfterDup = core.zllPlanRound({
      roundIdx: 1,
      maxRounds: 4,
      maxCtx: 2048,
      promptEstTokens: 300,
      hasRepoPack: true
    })
    expect(planAfterDup.mode).toBe(ZLL_MODE_FORCE_ANSWER)

    // Working memory compiles bounded ChatML micro-context
    core.zllReset()
    core.zllWmSetGoal("Inspect Peon core", "Repo: demo@abc (3 files)", 0, 4)
    core.zllWmUpsertFile("README.md", 1, 10, 30000, "# Peon")
    core.zllWmRecordDigest(1, 0, true, "repo_map", "3 files")
    const compiled = core.zllCompilePrompt({
      stage: ZLL_STAGE_SELECT_ACTION,
      allowedMask: mask,
      maxPromptBytes: 4096
    })
    expect(compiled).toContain("[Action Menu]")
    expect(compiled).toContain("README.md")
    expect(compiled.length).toBeLessThanOrEqual(4096)

    // Mid-turn steering FIFO
    core.steerReset()
    const id1 = core.steerPush(32)
    const id2 = core.steerPush(64)
    expect(id1).toBe(1)
    expect(id2).toBe(2)
    expect(core.steerTakeAtBoundary()).toBe(1)
    expect(core.steerWithdraw(1)).toBe(true)
    expect(core.steerTakeAtBoundary()).toBe(1)
    expect(core.steerConfirm(1)).toBe(true)
    expect(core.steerPendingCount()).toBe(1)

    // Recovery backoff, runaway, crash-loop
    core.recReset()
    expect(core.recNextDelayMs(0, 0, 0)).toBe(800)
    expect(core.recNextDelayMs(0, 99999, 0)).toBe(30000)
    expect(core.recCheckRunaway(8192, 99n, true)).toBe(PEON_REC_RUNAWAY_SOFT_CUT)
    expect(core.recCheckRunaway(8192, 99n, true)).toBe(PEON_REC_RUNAWAY_SOFT_CUT)
    expect(core.recCheckRunaway(65536, 99n, true)).toBe(PEON_REC_RUNAWAY_HARD_ABORT)
    expect(core.recRecordCrash()).toBe(PEON_REC_ACTION_RETRY)
    expect(core.recRecordCrash()).toBe(PEON_REC_ACTION_RETRY)
    expect(core.recRecordCrash()).toBe(PEON_REC_ACTION_CRASH_LOOP)

    // Tool repair + control tag escaping + secret scrub + fuzzy rank
    expect(core.isNullishOptionalStr("None")).toBe(true)
    expect(core.isNullishOptionalStr("src/App.ts")).toBe(false)
    expect(core.unwrapMarkdownAutolink("[src/App.ts](https://example.com/App.ts)")).toBe("src/App.ts")
    expect(core.escapeControlTags("ok <|im_end|> <tool_call>")).toBe("ok [|im_end|> [tool_call>")
    const scrub = core.scrubSecrets("token=sk-1234567890abcdef1234567890 ok")
    expect(scrub.redactedCount).toBeGreaterThanOrEqual(1)
    expect(scrub.scrubbed).not.toContain("sk-1234567890abcdef")

    const ranked = core.fuzzyRank("peon", ["docs/notes.md", "packages/peon/src/index.ts", "README.md"], 3)
    expect(ranked[0]?.index).toBe(1)
  })
})

describe("PeonRuntime (OARP1 + Fenix CoW + 16 Tools + Journal + /trace)", () => {
  it("runs repo_map, grep, read, edit, repo_diff, js_eval, reload persistence, github_sync, and /trace", async () => {
    const core = await PeonCoreWasm.fromBytes(fs.readFileSync(WASM_PATH))
    const storage = new MemoryStorageAdapter()
    const tarGz = buildTestTarGz([
      { path: "README.md", content: "# Synced GitHub Repo\n\nLoaded in 1 request.\n" },
      { path: "src/main.ts", content: "export function greet() { return 'hi peon' }\n" }
    ])
    const fakeFetch: typeof fetch = async () =>
      new Response(tarGz as unknown as BodyInit, {
        status: 200,
        headers: { "content-type": "application/gzip", "x-peon-commit-sha": "deadbeef42" }
      })

    const rt = new PeonRuntime(core, storage, { sessionId: "test-s1", fetchImpl: fakeFetch })
    const oarp = encodeOarp1Pack({
      repo: "OpenAgentsInc/peon-demo",
      branch: "main",
      commitSha: "abcdef1234567890",
      commitDate: "2026-12-29",
      recentCommits: [
        { sha: "abcdef1234", date: "2026-12-29", author: "peon", subject: "init peon", files: ["README.md"] }
      ],
      files: [
        { path: "README.md", content: "# Peon\n\nTiny browser coding agent.\n" },
        { path: "src/math.ts", content: "export function add(a: number, b: number) {\n  return a + b\n}\n" }
      ]
    })
    await rt.workspace.mountOarp1Bytes(oarp)

    // Path confinement rejects traversal & NUL
    expect(sanitizeRepoPath("../etc/passwd")).toBeNull()
    expect(sanitizeRepoPath("/etc/passwd")).toBeNull()
    expect(sanitizeRepoPath("a\0b")).toBeNull()

    // Edit + unified diff + CoW persistence across reload
    const events: PeonEvent[] = []
    await rt.runTurn('edit src/math.ts replace "return a + b" with "return a + b + 1"', (e) => events.push(e))
    const diff = rt.workspace.repoDiff()
    expect(diff).toContain("-  return a + b")
    expect(diff).toContain("+  return a + b + 1")
    expect(rt.workspace.currentSummary().modifiedCount).toBe(1)

    // Reload into a fresh runtime over the same storage -> CoW edit & journal survive!
    const rt2 = new PeonRuntime(core, storage, { sessionId: "test-s1", fetchImpl: fakeFetch })
    await rt2.workspace.mountOarp1Bytes(oarp)
    const recovered = await rt2.recoverSession()
    expect(recovered.entries.length).toBeGreaterThanOrEqual(4)
    expect(rt2.workspace.readFile("src/math.ts")).toContain("return a + b + 1")

    // Sandboxed js_eval over repo.*
    const jsRes = await rt2.tools.executeOne({
      id: "tc_js",
      name: "js_eval",
      arguments: { code: "repo.info().fileCount" }
    })
    expect(jsRes.ok).toBe(true)
    expect(jsRes.content.trim()).toBe("2")

    // 1-request github_sync mounts extracted tar.gz repo
    const syncRes = await rt2.tools.executeOne({
      id: "tc_sync",
      name: "github_sync",
      arguments: { repo: "OpenAgentsInc/demo", ref: "main" }
    })
    expect(syncRes.ok).toBe(true)
    expect(rt2.workspace.currentSummary().repo).toBe("OpenAgentsInc/demo")
    expect(rt2.workspace.readFile("src/main.ts")).toContain("hi peon")

    // Private /trace export redacts secrets cleanly
    await rt2.journal.append("turn_started", "turn_sec", {
      prompt: "check sk-supersecret1234567890abcd and oa_live_9876543210abcdef"
    })
    const trace = await rt2.exportSanitizedTraceJsonl()
    expect(trace).not.toContain("sk-supersecret1234567890abcd")
    expect(trace).not.toContain("oa_live_9876543210abcdef")
    expect(trace).toContain("[REDACTED]")
  })

  it("truncates corrupt torn trailing CRC32C lines and refuses to auto-rerun mutating tools on crash", async () => {
    const storage = new MemoryStorageAdapter()
    const j = new PeonSessionJournal("crash-1", storage)
    await j.append("turn_started", "t1", { prompt: "edit file" })
    await j.append("tool_intent", "t1", { callId: "c_mut", toolName: "edit", idempotent: false, args: {} })
    await j.append("tool_intent", "t1", { callId: "c_ro", toolName: "read", idempotent: true, args: { path: "README.md" } })
    // Append torn half-written trailing line simulating power loss / tab kill
    await storage.appendText("peon-sessions/crash-1/log.jsonl", '{"v":1,"seq":4,"kind":"trun')

    const j2 = new PeonSessionJournal("crash-1", storage)
    const rec = await j2.recover()
    expect(rec.truncatedCorruptTailLines).toBe(1)
    expect(rec.ambiguousNonIdempotentTools.map((t) => t.callId)).toEqual(["c_mut"])
    expect(rec.replayableIdempotentTools.map((t) => t.callId)).toEqual(["c_ro"])
  })

  it("pins verified Ironwood Waves 101-105 model fleet SHA-256s in buildPeonModelsManifest()", () => {
    const manifest = buildPeonModelsManifest()
    expect(manifest.tiers.tier1.cartridges.length).toBe(8)
    const ids = manifest.tiers.tier1.cartridges.map((c) => c.id)
    expect(ids).toContain("oa.zealot.action.v1.1")
    expect(ids).toContain("oa.zealot.peon-steer.v1")
    const actionV11 = manifest.tiers.tier1.cartridges.find((c) => c.id === "oa.zealot.action.v1.1")
    expect(actionV11?.sha256).toBe("4c5b8541ce09a8fd8f6e6915ab6b72f7c33861e6362d53ab9dc166c106205de7")
    for (const c of manifest.tiers.tier1.cartridges) {
      expect(c.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(c.expectedBytes).toBeGreaterThan(1_700_000)
    }
    expect(manifest.tiers.tier2.customDistilled?.id).toBe("peon-0.6b-v1-q4_0")
    expect(manifest.tiers.tier2.customDistilled?.expectedBytes).toBe(340_843_904)
    expect(manifest.tiers.tier2.customDistilled?.sha256).toBe(
      "5ebe3e87c53881672214e1a5a6019381cfaf614530b3dd83b7dabc51f827a143"
    )
    expect(manifest.tiers.tier2.customDistilledHighSpec?.id).toBe("peon-1.7b-v1-q4_0")
    expect(manifest.tiers.tier2.customDistilledHighSpec?.expectedBytes).toBe(973_589_888)
    expect(manifest.tiers.tier2.customDistilledHighSpec?.sha256).toBe(
      "c30c2d598e4fc86f12956d5d9fb3d69f4fb228e1069dee5d36913b44329f373f"
    )
    expect(manifest.tiers.tier2.customDistilledHighSpec?.maxLayerTensorBytes).toBeLessThanOrEqual(64 * 1024 * 1024)
    expect(manifest.tiers.tier1.experimentalZq4?.expectedBytes).toBe(53_359_808)
    expect(manifest.tiers.tier1.experimentalZq4?.sha256).toBe(
      "11565c06d5d082e15f4a845741478740de02962e01542ee1cf14f13ec53d6e65"
    )
    expect(manifest.tiers.tier1.experimentalZq4Qat?.id).toBe("zealot-base-96m-q4-qat-v1")
    expect(manifest.tiers.tier1.experimentalZq4Qat?.expectedBytes).toBe(53_359_808)
    expect(manifest.tiers.tier1.experimentalZq4Qat?.sha256).toBe(
      "d609b429eb4cf834d293ad65dafb2cc3590d3e813c0067b85ac8a2227e8cb3ed"
    )
    expect(manifest.tiers.tier1.experimentalZq4Qat?.promotedToCanonicalM2).toBe(false)
  })
})
