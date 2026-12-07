#!/usr/bin/env node
// Firm reason: 3 (Live GPU paired interleaved ABBA benchmark for FastPathBench v1 against psionic-qwen4-serve measuring Turn-1 TTFT, Turn-2 Snapshot A prewarm lift, Turn-2 Pass@1, Snapshot B invalidations, McNemar, and B=10,000 bootstrap CIs).
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  AGENT_Q_MODEL_OPTION_ID,
  OpenAgentsEngine
} from "../../packages/agent/src/index.ts"
import {
  acquireGpuLock,
  clusterBootstrapPairedDiff,
  computeFastPathLossUnits,
  exactMcNemarOneSidedPValue,
  summarizeLatencies
} from "./stats.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "../..")
const splitsPath = path.join(repoRoot, "docs/agent-q/splits/fastpath-bench-v1.json")

function parseArgs(argv) {
  const out = {
    baseUrl: process.env["OA_QWEN4_BASE_URL"]?.trim() || "http://127.0.0.1:8093",
    split: "fp_dev_canary",
    maxPairs: 6,
    mode: "fastpath_abba", // "fastpath_abba" | "prewarm_ablation"
    prewarmPauseMs: 1200,
    turnTimeoutMs: 65_000,
    outJson: "",
    lockPath: path.join(os.homedir(), ".openagents/fastpath-bench/gpu-local-m5max.lock")
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "--base-url") out.baseUrl = argv[++i]
    else if (a === "--split") out.split = argv[++i]
    else if (a === "--max-pairs") out.maxPairs = Number(argv[++i])
    else if (a === "--mode") out.mode = argv[++i]
    else if (a === "--prewarm-pause-ms") out.prewarmPauseMs = Number(argv[++i])
    else if (a === "--turn-timeout-ms") out.turnTimeoutMs = Number(argv[++i])
    else if (a === "--out") out.outJson = argv[++i]
    else if (a === "--lock-path") out.lockPath = argv[++i]
  }
  out.baseUrl = out.baseUrl.replace(/\/v1\/?$/, "")
  return out
}

function createPairRepo(pair) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `oa-fp-live-${pair.id}-`))
  execFileSync("git", ["init", "-b", pair.repoFixture.branch], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["config", "user.email", "bench@openagents.com"], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["config", "user.name", "FastPath Bench"], { cwd: dir, stdio: "ignore" })
  for (const [rel, content] of Object.entries(pair.repoFixture.files ?? {})) {
    const full = path.join(dir, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, "utf8")
  }
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", `init ${pair.id}`], { cwd: dir, stdio: "ignore" })
  for (const [rel, content] of Object.entries(pair.repoFixture.dirtyFiles ?? {})) {
    const full = path.join(dir, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, "utf8")
  }
  return dir
}

async function runSingleTurn(engine, setHandler, { conversationId, prompt, cwd, bypassFastPath, timeoutMs }) {
  return await new Promise((resolve, reject) => {
    let settled = false
    let firstTokenMs = null
    let replyText = ""
    const startedAt = performance.now()

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      setHandler(null)
      reject(new Error(`Turn timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    setHandler((ev) => {
      if (ev.conversationId && ev.conversationId !== conversationId) return
      if (ev.kind === "delta" || ev.kind === "reply") {
        if (firstTokenMs === null) {
          firstTokenMs = Math.round((performance.now() - startedAt) * 100) / 100
        }
        if (ev.kind === "reply" && typeof ev.text === "string") {
          replyText = replyText.length > 0 && !ev.text.startsWith(replyText) ? replyText + ev.text : ev.text
        } else if (ev.kind === "delta" && typeof ev.delta === "string") {
          replyText += ev.delta
        }
      } else if (ev.kind === "ended") {
        if (settled) return
        settled = true
        clearTimeout(timer)
        setHandler(null)
        const wallMs = Math.round((performance.now() - startedAt) * 100) / 100
        const stats = ev.stats ?? {}
        const ttftMs =
          typeof stats.fastPath?.elapsedMs === "number"
            ? Math.round(stats.fastPath.elapsedMs * 100) / 100
            : typeof stats.ttftMs === "number" && stats.ttftMs > 0
              ? Math.round(stats.ttftMs * 100) / 100
              : firstTokenMs ?? wallMs
        const finalReply =
          typeof ev.text === "string" && ev.text.length >= replyText.length ? ev.text : replyText
        resolve({
          ok: ev.ending === "finished",
          ending: ev.ending,
          reply: finalReply.trim(),
          ttftMs,
          wallMs,
          fastPath: stats.fastPath ?? null,
          tokPerSec: stats.tokPerSec ?? 0,
          outputTokens: stats.outputTokens ?? 0
        })
      } else if (ev.kind === "error") {
        if (settled) return
        settled = true
        clearTimeout(timer)
        setHandler(null)
        reject(new Error(ev.message || "engine error"))
      }
    })

    engine
      .sendPrompt(prompt, {
        conversationId,
        model: AGENT_Q_MODEL_OPTION_ID,
        cwd,
        bypassFastPath
      })
      .catch((err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        setHandler(null)
        reject(err)
      })
  })
}

async function runArmTrial({
  pair,
  armLabel,
  baseUrl,
  enableFastPath,
  enablePrewarm,
  prewarmPauseMs,
  turnTimeoutMs
}) {
  const repoDir = createPairRepo(pair)
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), `oa-fp-cfg-${pair.id}-`))
  let prewarmTriggered = false
  let prewarmFinishedMs = null
  let prewarmPromise = null
  let activeEventHandler = null

  const engine = new OpenAgentsEngine({
    cwd: repoDir,
    configDir: cfgDir,
    databasePath: ":memory:",
    requireAuth: true,
    initialAuthHeader: null,
    agentQ: {
      mode: "psionic-qwen4",
      ensureQwen4ServerBaseUrl: async () => baseUrl,
      enableClassEStream: true
    },
    fastPath: {
      enabled: enableFastPath,
      backgroundPrewarmEnabled: enablePrewarm,
      telemetryFilePath: null,
      packsDir: path.join(cfgDir, "empty-fastpath.d")
    },
    fastPathLookupContextProvider: () => ({
      inferenceHostLabel: "This computer",
      inferenceBackend: "Metal 4",
      inferenceGpuName: "Apple M5 Max",
      inferenceTransportLabel: "local loopback",
      executionHostLabel: "This computer",
      delegatesSummary: { antigravityStatus: "ready", claudeStatus: "enabled" },
      creditsUsdFormatted: "$0.00"
    }),
    onFastPathPrewarmSnapshotA: async () => {
      if (!enablePrewarm) return
      prewarmTriggered = true
      const p0 = performance.now()
      prewarmPromise = (async () => {
        try {
          // Pre-boot OpenCode + warm Snapshot A KV cache while user reads the R0 reply!
          await engine.start()
          const r = await fetch(`${baseUrl}/v1/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              model: "qwen4-35b-a3b",
              max_tokens: 1,
              temperature: 0,
              messages: [
                { role: "system", content: "You are Agent Q, a local-first software engineering agent." },
                { role: "user", content: "ready" }
              ]
            }),
            signal: AbortSignal.timeout(10_000)
          })
          await r.text().catch(() => "")
          prewarmFinishedMs = Math.round((performance.now() - p0) * 100) / 100
        } catch {
          prewarmFinishedMs = -1
        }
      })()
      await prewarmPromise
    },
    onEvent: (ev) => {
      if (activeEventHandler) activeEventHandler(ev)
    }
  })
  engine.setModel(AGENT_Q_MODEL_OPTION_ID)

  try {
    const convId = `fpbench_${armLabel}_${pair.id}_${Date.now()}`
    let t1
    try {
      t1 = await runSingleTurn(engine, (fn) => { activeEventHandler = fn }, {
        conversationId: convId,
        prompt: pair.turn1Prompt,
        cwd: repoDir,
        bypassFastPath: !enableFastPath,
        timeoutMs: turnTimeoutMs
      })
    } catch (err) {
      return {
        pairId: pair.id,
        arm: armLabel,
        error: `turn1: ${err instanceof Error ? err.message : String(err)}`,
        turn1: { ttftMs: turnTimeoutMs, wallMs: turnTimeoutMs, intercepted: false, tier: null, ruleId: null },
        prewarm: { triggered: prewarmTriggered, finishedMs: prewarmFinishedMs },
        turn2: { ok: false, passed: false, ttftMs: 0, wallMs: 0, replySnippet: "" },
        totalWallMs: turnTimeoutMs,
        prefixInvalidations: 0
      }
    }

    if (prewarmPauseMs > 0) {
      await new Promise((r) => setTimeout(r, prewarmPauseMs))
    }
    if (prewarmPromise) {
      await prewarmPromise
    }

    let t2
    try {
      t2 = await runSingleTurn(engine, (fn) => { activeEventHandler = fn }, {
        conversationId: convId,
        prompt: pair.turn2Prompt,
        cwd: repoDir,
        bypassFastPath: false,
        timeoutMs: turnTimeoutMs
      })
    } catch (err) {
      return {
        pairId: pair.id,
        arm: armLabel,
        error: `turn2: ${err instanceof Error ? err.message : String(err)}`,
        turn1: {
          ttftMs: t1.ttftMs,
          wallMs: t1.wallMs,
          intercepted: Boolean(t1.fastPath),
          tier: t1.fastPath?.tier ?? null,
          ruleId: t1.fastPath?.ruleId ?? null
        },
        prewarm: { triggered: prewarmTriggered, finishedMs: prewarmFinishedMs },
        turn2: { ok: false, passed: false, ttftMs: turnTimeoutMs, wallMs: turnTimeoutMs, replySnippet: "" },
        totalWallMs: Math.round((t1.wallMs + turnTimeoutMs) * 100) / 100,
        prefixInvalidations: engine.getAgentQSymbolicLedger(convId).ledger?.metrics?.prefixInvalidations ?? 0
      }
    }

    const ledgerSnap = engine.getAgentQSymbolicLedger(convId)
    const prefixInvalidations = ledgerSnap.ledger?.metrics?.prefixInvalidations ?? 0
    const turn2Passed = Boolean(t2.ok && t2.reply.includes(pair.verifyToken))

    return {
      pairId: pair.id,
      arm: armLabel,
      turn1: {
        ttftMs: t1.ttftMs,
        wallMs: t1.wallMs,
        intercepted: Boolean(t1.fastPath),
        tier: t1.fastPath?.tier ?? null,
        ruleId: t1.fastPath?.ruleId ?? null
      },
      prewarm: {
        triggered: prewarmTriggered,
        finishedMs: prewarmFinishedMs
      },
      turn2: {
        ok: t2.ok,
        passed: turn2Passed,
        ttftMs: t2.ttftMs,
        wallMs: t2.wallMs,
        replySnippet: t2.reply.slice(0, 120)
      },
      totalWallMs: Math.round((t1.wallMs + t2.wallMs) * 100) / 100,
      prefixInvalidations
    }
  } finally {
    await engine.close().catch(() => undefined)
    fs.rmSync(repoDir, { recursive: true, force: true })
    fs.rmSync(cfgDir, { recursive: true, force: true })
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const healthResp = await fetch(`${args.baseUrl}/health`, { signal: AbortSignal.timeout(4_000) })
  if (!healthResp.ok) {
    throw new Error(`psionic-qwen4-serve health failed at ${args.baseUrl}/health: HTTP ${healthResp.status}`)
  }
  const health = await healthResp.json()
  const manifest = JSON.parse(fs.readFileSync(splitsPath, "utf8"))
  const sp = manifest.splits[args.split]
  if (!sp) throw new Error(`Unknown split: ${args.split}`)
  const pairs = sp.turn1ToTurn2Pairs.slice(0, args.maxPairs)

  const releaseLock = acquireGpuLock(args.lockPath, `fastpath-live-abba:${args.mode}`)
  try {
    const records = []
    for (let idx = 0; idx < pairs.length; idx += 1) {
      const pair = pairs[idx]
      // Interleaved ABBA schedule to cancel thermal/KV-cache drift
      const order = idx % 2 === 0 ? ["A", "B"] : ["B", "A"]
      const pairResult = {}
      for (const arm of order) {
        const enableFastPath = args.mode === "prewarm_ablation" ? true : arm === "B"
        const enablePrewarm = args.mode === "prewarm_ablation" ? arm === "B" : arm === "B"
        const res = await runArmTrial({
          pair,
          armLabel: arm,
          baseUrl: args.baseUrl,
          enableFastPath,
          enablePrewarm,
          prewarmPauseMs: args.mode === "prewarm_ablation" ? args.prewarmPauseMs : 250,
          turnTimeoutMs: args.turnTimeoutMs
        })
        pairResult[arm] = res
        console.error(
          `[${args.mode}] ${pair.id} arm=${arm} T1_ttft=${res.turn1.ttftMs}ms (fp=${res.turn1.intercepted}) T2_ttft=${res.turn2.ttftMs}ms T2_pass=${res.turn2.passed} inv=${res.prefixInvalidations}${res.error ? ` err=${res.error}` : ""}${!res.turn2.passed && res.turn2.replySnippet ? ` reply=${JSON.stringify(res.turn2.replySnippet.slice(0, 70))}` : ""}`
        )
      }
      records.push({ pairId: pair.id, bucket: pair.bucket, A: pairResult.A, B: pairResult.B })
    }

    const armA = records.map((r) => r.A)
    const armB = records.map((r) => r.B)
    let n01 = 0
    let n10 = 0
    for (const r of records) {
      if (!r.A.turn2.passed && r.B.turn2.passed) n01 += 1
      if (r.A.turn2.passed && !r.B.turn2.passed) n10 += 1
    }

    const t1Diffs = records.map((r) => ({ id: r.pairId, diff: r.B.turn1.ttftMs - r.A.turn1.ttftMs }))
    const t2Diffs = records.map((r) => ({ id: r.pairId, diff: r.B.turn2.ttftMs - r.A.turn2.ttftMs }))
    const totalDiffs = records.map((r) => ({ id: r.pairId, diff: r.B.totalWallMs - r.A.totalWallMs }))
    const passDiffs = records.map((r) => ({
      id: r.pairId,
      diff: (r.B.turn2.passed ? 1 : 0) - (r.A.turn2.passed ? 1 : 0)
    }))

    const t1A = summarizeLatencies(armA.map((x) => x.turn1.ttftMs))
    const t1B = summarizeLatencies(armB.map((x) => x.turn1.ttftMs))
    const t2A = summarizeLatencies(armA.map((x) => x.turn2.ttftMs))
    const t2B = summarizeLatencies(armB.map((x) => x.turn2.ttftMs))
    const totalA = summarizeLatencies(armA.map((x) => x.totalWallMs))
    const totalB = summarizeLatencies(armB.map((x) => x.totalWallMs))

    const passCountA = armA.filter((x) => x.turn2.passed).length
    const passCountB = armB.filter((x) => x.turn2.passed).length
    const invA = armA.reduce((s, x) => s + x.prefixInvalidations, 0)
    const invB = armB.reduce((s, x) => s + x.prefixInvalidations, 0)

    const report = {
      schema: "openagents.agent-q.fastpath-live-abba.v1",
      recordedAt: new Date().toISOString(),
      mode: args.mode,
      split: args.split,
      manifestSha256: manifest.manifestSha256,
      backend: {
        baseUrl: args.baseUrl,
        backend: health.backend,
        model: health.model,
        allocatedMb: health.allocated_mb,
        mtpReady: health.mtp_ready
      },
      schedule: "paired_interleaved_ABBA",
      pairsCount: records.length,
      armALabel: args.mode === "prewarm_ablation" ? "fastpath_on_prewarm_off" : "fastpath_off_cold_llm",
      armBLabel: args.mode === "prewarm_ablation" ? "fastpath_on_prewarm_on" : "fastpath_on_champion",
      summary: {
        turn1TtftMs: { A: t1A, B: t1B, speedupX: t1B.meanMs > 0 ? Math.round((t1A.meanMs / t1B.meanMs) * 10) / 10 : null, bootstrapDiff: clusterBootstrapPairedDiff(t1Diffs) },
        turn2TtftMs: { A: t2A, B: t2B, bootstrapDiff: clusterBootstrapPairedDiff(t2Diffs) },
        total2TurnWallMs: { A: totalA, B: totalB, bootstrapDiff: clusterBootstrapPairedDiff(totalDiffs) },
        turn2PassAt1: {
          A: `${passCountA}/${records.length}`,
          B: `${passCountB}/${records.length}`,
          discordantRescues: n01,
          discordantRegressions: n10,
          mcnemarOneSidedPValue: exactMcNemarOneSidedPValue(n01, n10),
          bootstrapDiff: clusterBootstrapPairedDiff(passDiffs)
        },
        snapshotBInvalidations: { A: invA, B: invB },
        lossUnits: {
          A: computeFastPathLossUnits({ meanTtftMs: t1A.meanMs, fpHijacks: 0, turn2Regressions: 0 }),
          B: computeFastPathLossUnits({ meanTtftMs: t1B.meanMs, fpHijacks: 0, turn2Regressions: n10 })
        }
      },
      records
    }

    if (args.outJson) {
      fs.mkdirSync(path.dirname(path.resolve(args.outJson)), { recursive: true })
      fs.writeFileSync(args.outJson, `${JSON.stringify(report, null, 2)}\n`, "utf8")
    }
    console.log(JSON.stringify(report, null, 2))
  } finally {
    releaseLock()
  }
}

await main()
