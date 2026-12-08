// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q6.4 live in-stream Class-E tests & Seam-2 benchmark)
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  AGENT_Q_MODEL_OPTION_ID,
  DEFAULT_OPENAGENTS_MODULES_DIR,
  MODULE_NUMERIC_IDS,
  OpenAgentsEngine,
  QClassEModuleRegistry,
  computeCh234TraceDigest,
  type QClassEExecReceipt
} from "../src/index.ts"

const cleanupDirs: Array<string> = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

const mkTmp = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

const VALID_INPUTS_BY_MODULE: Readonly<Record<string, ReadonlyArray<number>>> = {
  "oa-exec-diff-verify": [10, 4, 10, 6, 100, 3, 3],
  "oa-exec-json-schema": [1, 24, 128, 1, 40, 1, 48, 256],
  "oa-exec-dep-sched": [0, 0, 2, 8, 5, 0],
  "oa-exec-arith-budget": [5000, 1000, 200, 4000, 10, 50],
  "oa-exec-patch-rebase": [10, 4, 7, 25, 3, 2, 100],
  "oa-exec-glob-match": [4, 4, 0, 2, 2, 1, 1],
  "oa-exec-semver-solve": [1, 4, 2, 1, 2, 0, 2],
  "oa-exec-wire-bounds": [3, 16, 2, 2, 40, 48, 1024],
  "oa-exec-regex-nfa": [12, 4, 20, 1, 1, 0],
  "oa-exec-conf-lint": [14, 14, 6, 6, 0, 0],
  "oa-exec-edit-anchor": [1, 1, 10, 4, 7, 25, 3, 2, 100],
  "oa-exec-schema-diff-linked": [1, 30, 256, 12, 4, 12, 7, 100, 3, 3],
  "oa-exec-wire-patch-linked": [2, 16, 64, 10, 4, 7, 25, 3, 2, 100]
}

describe("Phase Q6.4 (#14379) — Live In-Stream <exec_call> Class-E Exact Cores & Seam-2 Benchmark", () => {
  it("executes all 13 exec-vm-v1 binary64 modules across chunk-split SSE streams with Ch 234 SHA-256 receipts and typed <exec_refuse>", async () => {
    const moduleNames = Object.keys(MODULE_NUMERIC_IDS)
    expect(moduleNames).toHaveLength(13)

    const spans = [
      ...moduleNames.map(
        (name) => `${name}: <exec_call module="${name}">${JSON.stringify(VALID_INPUTS_BY_MODULE[name])}</exec_call>`
      ),
      `bad_json: <exec_call module="oa-exec-conf-lint">[1,2,oops]</exec_call>`,
      `bad_arity: <exec_call module="oa-exec-regex-nfa">[1,2]</exec_call>`,
      `bad_mod: <exec_call module="oa-exec-nonexistent">[1,2,3]</exec_call>`
    ].join("\n")

    // Split SSE stream at awkward 19-char boundaries right through `<exec_call` tags & JSON arrays!
    const srv = http.createServer((req, res) => {
      if (req.url?.includes("/prefix-prewarm") || req.url?.includes("/workspace-context")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      req.resume()
      req.on("end", () => {
        res.writeHead(200, { "content-type": "text/event-stream" })
        let idx = 0
        let step = 0
        while (idx < spans.length) {
          const piece = spans.slice(idx, idx + 19)
          idx += 19
          step += 1
          const chunk = {
            id: "chatcmpl_q64_all13",
            object: "chat.completion.chunk",
            choices: [
              {
                index: 0,
                delta: step === 1 ? { role: "assistant", content: piece } : { content: piece },
                finish_reason: null
              }
            ]
          }
          res.write(`data: ${JSON.stringify(chunk)}\n\n`)
        }
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl_q64_all13",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 120, completion_tokens: 240, total_tokens: 360 }
          })}\n\n`
        )
        res.write("data: [DONE]\n\n")
        res.end()
      })
    })
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()))
    const port = (srv.address() as AddressInfo).port

    const ws = mkTmp("oa-q6-4-all13-")
    const receipts: Array<QClassEExecReceipt> = []
    let finalReply = ""

    const engine = new OpenAgentsEngine({
      cwd: ws,
      configDir: path.join(ws, ".opencode-cfg"),
      sessionsDir: path.join(ws, ".oa-sessions"),
      storesDir: path.join(ws, ".oa-stores"),
      searchDbPath: path.join(ws, ".oa-search", "conversations.db"),
      projectsDir: path.join(ws, ".oa-projects"),
      indexDir: path.join(ws, ".oa-index"),
      databasePath: ":memory:",
      harness: { qStepZeroProbes: false },
      agentQ: {
        mode: "psionic-qwen4",
        enablePrefixPrewarm: false,
        ensureQwen4ServerBaseUrl: async () => `http://127.0.0.1:${port}/v1`,
        onClassEExecReceipt: (r) => receipts.push(r)
      },
      onEvent: (ev) => {
        if (ev.kind === "reply") finalReply += ev.text
      }
    })

    try {
      await engine.start()
      await engine.sendPrompt("Run all 13 Class-E cores and refusal checks.", {
        model: AGENT_Q_MODEL_OPTION_ID
      })
      await engine.waitForIdle()

      const diag = engine.getHarnessDiagnostics()
      expect(diag.qClassEExecCalls).toBe(16)
      expect(diag.qClassEExecRefusals).toBe(3)
      expect(receipts).toHaveLength(16)

      // Verify all 13 modules evaluated with `ok: true` and exact Ch 234 SHA-256 digests
      for (const name of moduleNames) {
        const rec = receipts.find((r) => r.moduleId === name && r.ok)
        expect(rec, `missing ok receipt for ${name}`).toBeDefined()
        const expectedDigest = computeCh234TraceDigest(
          MODULE_NUMERIC_IDS[name]!,
          VALID_INPUTS_BY_MODULE[name]!,
          rec!.outputs
        )
        expect(rec!.sha256Receipt).toBe(expectedDigest)
        expect(finalReply).toContain(
          `<exec_return module="${name}" ok="true" receipt="sha256:${expectedDigest.slice(0, 16)}">`
        )
      }

      // Verify typed `<exec_refuse>` tags with 0 silent hallucinations
      expect(finalReply).toContain(`<exec_refuse module="oa-exec-conf-lint" code="malformed_exec_args"`)
      expect(finalReply).toContain(`<exec_refuse module="oa-exec-regex-nfa" code="arity_mismatch"`)
      expect(finalReply).toContain(`<exec_refuse module="oa-exec-nonexistent" code="unknown_module"`)
      expect(finalReply).not.toContain("<exec_call")
    } finally {
      await engine.close().catch(() => undefined)
      await new Promise<void>((r) => srv.close(() => r()))
    }
  }, 45_000)

  it("fails closed on 1-bit weights.safetensors tamper both at load time and mid-session before execution", async () => {
    if (!fs.existsSync(DEFAULT_OPENAGENTS_MODULES_DIR)) return
    const copyRoot = mkTmp("oa-q6-4-tamper-mods-")
    for (const sub of fs.readdirSync(DEFAULT_OPENAGENTS_MODULES_DIR)) {
      const srcSub = path.join(DEFAULT_OPENAGENTS_MODULES_DIR, sub)
      if (!fs.statSync(srcSub).isDirectory()) continue
      const dstSub = path.join(copyRoot, sub)
      fs.mkdirSync(dstSub, { recursive: true })
      for (const f of fs.readdirSync(srcSub)) {
        fs.copyFileSync(path.join(srcSub, f), path.join(dstSub, f))
      }
    }

    const reg = new QClassEModuleRegistry(copyRoot)
    expect(reg.getLoadedModule("oa-exec-edit-anchor")).toBeDefined()

    // Find `oa-exec-edit-anchor`'s `weights.safetensors` and flip 1 bit on disk mid-session!
    let tamperedWeightsPath = ""
    for (const sub of fs.readdirSync(copyRoot)) {
      const mf = path.join(copyRoot, sub, "manifest.json")
      if (!fs.existsSync(mf)) continue
      const j = JSON.parse(fs.readFileSync(mf, "utf8")) as { readonly name: string }
      if (j.name === "oa-exec-edit-anchor") {
        tamperedWeightsPath = path.join(copyRoot, sub, "weights.safetensors")
        break
      }
    }
    expect(tamperedWeightsPath.length).toBeGreaterThan(0)
    const rawBuf = fs.readFileSync(tamperedWeightsPath)
    rawBuf[rawBuf.length - 1] = rawBuf[rawBuf.length - 1]! ^ 0x01
    fs.writeFileSync(tamperedWeightsPath, rawBuf)

    // 1. Mid-session invoke MUST fail closed with `weight_digest_mismatch` before executing corrupted weights!
    const midSessionRes = await reg.invoke("oa-exec-edit-anchor", [1, 1, 10, 4, 7, 25, 3, 2, 100])
    expect(midSessionRes.ok).toBe(false)
    expect(midSessionRes.code).toBe("weight_digest_mismatch")

    // 2. Fresh registry load MUST throw `[Class-E Tamper Refusal] weight_digest_mismatch`!
    expect(() => new QClassEModuleRegistry(copyRoot)).toThrow(/weight_digest_mismatch/)
  })

  it("benchmarks Seam-2 in-stream <exec_call> (0 extra HTTP turns) against shell-out verifiers on regex/conf-lint/edit-anchor + live Qwen4", async () => {
    const ws = mkTmp("oa-q6-4-bench-")

    // 1. Seam-2 In-Stream `<exec_call>` run: verifies regex-nfa + conf-lint + edit-anchor in 1 HTTP turn!
    let seam2HttpTurns = 0
    let seam2PromptTokens = 0
    const seam2Srv = http.createServer((req, res) => {
      if (req.url?.includes("/prefix-prewarm") || req.url?.includes("/workspace-context")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      let raw = ""
      req.on("data", (c) => (raw += String(c)))
      req.on("end", () => {
        seam2HttpTurns += 1
        seam2PromptTokens += Math.ceil(raw.length / 4)
        res.writeHead(200, { "content-type": "text/event-stream" })
        const content = [
          'Regex: <exec_call module="oa-exec-regex-nfa">[12,4,20,1,1,0]</exec_call>',
          'ConfLint: <exec_call module="oa-exec-conf-lint">[14,14,6,6,0,0]</exec_call>',
          'EditAnchor: <exec_call module="oa-exec-edit-anchor">[1,1,10,4,7,25,3,2,100]</exec_call>',
          "All 3 exact checks passed."
        ].join("\n")
        res.write(
          `data: ${JSON.stringify({
            id: "seam2_1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
            usage: { prompt_tokens: 180, completion_tokens: 64, total_tokens: 244 }
          })}\n\n`
        )
        res.write("data: [DONE]\n\n")
        res.end()
      })
    })
    await new Promise<void>((r) => seam2Srv.listen(0, "127.0.0.1", () => r()))
    const seam2Port = (seam2Srv.address() as AddressInfo).port

    // 2. Shell-Out Verifier baseline: requires 4 sequential HTTP turns (3 shell-out tool calls + final reply)
    let shellHttpTurns = 0
    let shellPromptTokens = 0
    const shellSteps = [
      `<tool_call>\n<function=shell>\n<parameter=command>node -e "console.log(JSON.stringify([1,8,1]))"</parameter>\n</function>\n</tool_call>`,
      `<tool_call>\n<function=shell>\n<parameter=command>node -e "console.log(JSON.stringify([1,0,0]))"</parameter>\n</function>\n</tool_call>`,
      `<tool_call>\n<function=shell>\n<parameter=command>node -e "console.log(JSON.stringify([1,28,102]))"</parameter>\n</function>\n</tool_call>`,
      "All 3 shell-out checks passed."
    ]
    const shellSrv = http.createServer((req, res) => {
      if (req.url?.includes("/prefix-prewarm") || req.url?.includes("/workspace-context")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      let raw = ""
      req.on("data", (c) => (raw += String(c)))
      req.on("end", () => {
        const reply = shellSteps[shellHttpTurns] ?? "Done."
        shellHttpTurns += 1
        shellPromptTokens += Math.ceil(raw.length / 4)
        res.writeHead(200, { "content-type": "text/event-stream" })
        res.write(
          `data: ${JSON.stringify({
            id: `sh_${shellHttpTurns}`,
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: reply }, finish_reason: "stop" }],
            usage: { prompt_tokens: 240, completion_tokens: 48, total_tokens: 288 }
          })}\n\n`
        )
        res.write("data: [DONE]\n\n")
        res.end()
      })
    })
    await new Promise<void>((r) => shellSrv.listen(0, "127.0.0.1", () => r()))
    const shellPort = (shellSrv.address() as AddressInfo).port

    const runBenchEngine = async (port: number) => {
      const sub = mkTmp("oa-q6-4-sub-")
      let replyText = ""
      const eng = new OpenAgentsEngine({
        cwd: sub,
        configDir: path.join(sub, ".cfg"),
        sessionsDir: path.join(sub, ".ses"),
        storesDir: path.join(sub, ".st"),
        searchDbPath: path.join(sub, ".srch", "c.db"),
        projectsDir: path.join(sub, ".prj"),
        indexDir: path.join(sub, ".idx"),
        databasePath: ":memory:",
        harness: { qStepZeroProbes: false },
        agentQ: {
          mode: "psionic-qwen4",
          enablePrefixPrewarm: false,
          ensureQwen4ServerBaseUrl: async () => `http://127.0.0.1:${port}/v1`
        },
        onEvent: (ev) => {
          if (ev.kind === "reply") replyText = ev.text
        }
      })
      await eng.start()
      const t0 = performance.now()
      try {
        await eng.sendPrompt("Verify regex, config lint, and edit anchors.", {
          model: AGENT_Q_MODEL_OPTION_ID
        })
        await eng.waitForIdle()
        return { wallMs: Math.round(performance.now() - t0), replyText }
      } finally {
        await eng.close().catch(() => undefined)
      }
    }

    try {
      const seam2Res = await runBenchEngine(seam2Port)
      const shellRes = await runBenchEngine(shellPort)

      console.info(
        JSON.stringify({
          q64Seam2VsShellBench: {
            seam2: { httpTurns: seam2HttpTurns, wallMs: seam2Res.wallMs, estPromptTokens: seam2PromptTokens },
            shellOut: { httpTurns: shellHttpTurns, wallMs: shellRes.wallMs, estPromptTokens: shellPromptTokens }
          }
        })
      )

      expect(seam2HttpTurns).toBe(1) // 0 extra HTTP turn round-trips!
      expect(shellHttpTurns).toBe(4) // 3 extra HTTP turn round-trips!
      expect(seam2Res.wallMs).toBeLessThan(shellRes.wallMs)
      expect(seam2PromptTokens).toBeLessThan(shellPromptTokens)
      expect(seam2Res.replyText).toContain("[1,8,1]</exec_return>")
      expect(seam2Res.replyText).toContain("[1,0,0]</exec_return>")
      expect(seam2Res.replyText).toContain("[1,28,102]</exec_return>")
    } finally {
      await new Promise<void>((r) => seam2Srv.close(() => r()))
      await new Promise<void>((r) => shellSrv.close(() => r()))
    }

    // Also exercise live `psionic-qwen4-serve` (127.0.0.1:8093) emitting a real `<exec_call>` span!
    let qwen4Live = false
    try {
      const h = await fetch("http://127.0.0.1:8093/health", { signal: AbortSignal.timeout(1_500) })
      qwen4Live = h.ok
    } catch {
      qwen4Live = false
    }
    if (qwen4Live) {
      const liveReceipts: Array<QClassEExecReceipt> = []
      let liveReply = ""
      const liveEng = new OpenAgentsEngine({
        cwd: ws,
        configDir: path.join(ws, ".live-cfg"),
        sessionsDir: path.join(ws, ".live-ses"),
        storesDir: path.join(ws, ".live-st"),
        searchDbPath: path.join(ws, ".live-srch", "c.db"),
        projectsDir: path.join(ws, ".live-prj"),
        indexDir: path.join(ws, ".live-idx"),
        databasePath: ":memory:",
        harness: { qStepZeroProbes: false },
        agentQ: {
          mode: "psionic-qwen4",
          enablePrefixPrewarm: false,
          ensureQwen4ServerBaseUrl: async () => "http://127.0.0.1:8093/v1",
          onClassEExecReceipt: (r) => liveReceipts.push(r)
        },
        onEvent: (ev) => {
          if (ev.kind === "reply") liveReply = ev.text
        }
      })
      try {
        await liveEng.start()
        await liveEng.sendPrompt(
          'Output the exact XML string `<exec_call module="oa-exec-conf-lint">[14,14,6,6,0,0]</exec_call>` in your response with no tool calls.',
          { model: AGENT_Q_MODEL_OPTION_ID }
        )
        await liveEng.waitForIdle()
        expect(liveReceipts.length).toBeGreaterThanOrEqual(1)
        expect(liveReceipts[0]?.moduleId).toBe("oa-exec-conf-lint")
        expect(liveReceipts[0]?.ok).toBe(true)
        expect(liveReply).toContain('<exec_return module="oa-exec-conf-lint" ok="true"')
      } finally {
        await liveEng.close().catch(() => undefined)
      }
    }
  }, 60_000)
})
