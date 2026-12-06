#!/usr/bin/env node
// Firm reason: 5 (Phase Q0 reproducible local Psionic Qwen4 + Paper-Lab + Docker container baseline benchmark runner)
/**
 * Agent Q Phase Q0 Baseline Ledger Runner (`packages/agent/scripts/bench-agent-q-q0.mjs`).
 *
 * Measures real local `Qwen4-35B-A3B` serving physics on `psionic-qwen4-serve`,
 * runs real `evals/paper-lab/probes/` coding tasks through `OpenAgentsEngine`,
 * executes an isolated Docker container coding verification slice, and emits
 * orthogonal completion/efficiency ledgers (`docs/agent-q/baselines/q0-baseline-ledger.{json,md}`).
 */
import { execFileSync, execSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { OpenAgentsEngine, QWEN4_LOCAL_MODEL_OPTION_ID } from "../src/index.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..")
const PROBES_ROOT = path.join(REPO_ROOT, "evals", "paper-lab", "probes")
const OUT_DIR = path.join(REPO_ROOT, "docs", "agent-q", "baselines")
const QWEN4_BASE_URL = process.env["OA_QWEN4_URL"]?.trim() || "http://127.0.0.1:8093/v1"

function probeHardwareAndProcess() {
  const cpuBrand = execSync("sysctl -n machdep.cpu.brand_string", { encoding: "utf8" }).trim()
  const memBytes = Number(execSync("sysctl -n hw.memsize", { encoding: "utf8" }).trim())
  const ramGb = Math.round(memBytes / (1024 ** 3))
  let rssMb = 0
  let pid = null
  try {
    const pids = execSync("pgrep -f psionic-qwen4-serve", { encoding: "utf8" })
      .trim()
      .split(/\s+/)
      .filter(Boolean)
    if (pids.length > 0) {
      pid = Number(pids[0])
      const rssKb = Number(execSync(`ps -o rss= -p ${pid}`, { encoding: "utf8" }).trim())
      rssMb = Math.round((rssKb / 1024) * 10) / 10
    }
  } catch {
    // process lookup optional
  }
  return { cpuBrand, ramGb, pid, rssMb }
}

async function measureRawQwen4Decode() {
  const measureStream = async (messages, maxTokens = 96) => {
    const t0 = performance.now()
    let firstTokenMs = null
    let chunks = 0
    let completionTokens = 0
    let promptTokens = 0
    let assistantText = ""

    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(new Error("bench_stream_timeout")), 60_000)
    try {
      const res = await fetch(`${QWEN4_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "qwen4-35b-a3b",
          stream: true,
          temperature: 0.0,
          max_tokens: maxTokens,
          stream_options: { include_usage: true },
          messages
        }),
        signal: ctrl.signal
      })
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} from ${QWEN4_BASE_URL}`)
      }
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let carry = ""
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        carry += dec.decode(value, { stream: true })
        const lines = carry.split("\n")
        carry = lines.pop() ?? ""
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed.startsWith("data:")) continue
          const payload = trimmed.slice(5).trim()
          if (!payload || payload === "[DONE]") continue
          const parsed = JSON.parse(payload)
          const delta = parsed?.choices?.[0]?.delta
          if (
            delta &&
            (typeof delta.content === "string" || typeof delta.reasoning_content === "string")
          ) {
            if (firstTokenMs === null) firstTokenMs = performance.now() - t0
            chunks += 1
            if (typeof delta.content === "string") assistantText += delta.content
          }
          if (parsed?.usage) {
            promptTokens = parsed.usage.prompt_tokens ?? promptTokens
            completionTokens = parsed.usage.completion_tokens ?? completionTokens
          }
        }
      }
    } finally {
      clearTimeout(timer)
    }

    const totalMs = performance.now() - t0
    const ttftMs = Math.round((firstTokenMs ?? totalMs) * 10) / 10
    const decodeMs = Math.max(1, totalMs - (firstTokenMs ?? totalMs))
    const outToks = completionTokens > 0 ? completionTokens : chunks
    const tokPerSec = outToks > 1 ? Math.round(((outToks - 1) / (decodeMs / 1000)) * 10) / 10 : 0
    return { ttftMs, decodeMs: Math.round(decodeMs), outToks, promptTokens, tokPerSec, assistantText }
  }

  const baseSystem = {
    role: "system",
    content: "You are Agent Q, a concise systems engineering assistant. Reply directly without filler."
  }
  const userTurn1 = {
    role: "user",
    content: "Write a 6-line Python function `fib(n: int) -> int` using iterative tuple unpacking."
  }
  const turn1 = await measureStream([baseSystem, userTurn1], 96)
  const turn2 = await measureStream(
    [
      baseSystem,
      userTurn1,
      { role: "assistant", content: turn1.assistantText || "def fib(n):\n    a, b = 0, 1\n    for _ in range(n): a, b = b, a + b\n    return a" },
      { role: "user", content: "Now add a 1-line assertion test for `fib(10) == 55`." }
    ],
    64
  )
  return { turn1, turn2 }
}

async function runPaperLabProbe(taskRelPath, opts = { runInDockerGrader: false }) {
  const setupStart = performance.now()
  const taskPath = path.join(PROBES_ROOT, taskRelPath)
  const task = JSON.parse(fs.readFileSync(taskPath, "utf8"))
  const categoryDir = path.dirname(path.dirname(taskPath))
  const fixtureDir = path.join(categoryDir, "fixtures", task.fixture)
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `oa-q0-${task.id}-`))
  fs.cpSync(fixtureDir, workDir, { recursive: true })
  execFileSync("git", ["init", "-q"], { cwd: workDir })
  execFileSync("git", ["config", "user.email", "q0-bench@openagents.com"], { cwd: workDir })
  execFileSync("git", ["config", "user.name", "Agent Q Bench"], { cwd: workDir })
  execFileSync("git", ["add", "."], { cwd: workDir })
  execFileSync("git", ["commit", "-qm", "fixture"], { cwd: workDir })
  const setupSec = Math.round(((performance.now() - setupStart) / 1000) * 100) / 100

  let turns = 0
  let promptTokens = 0
  let decodeTokens = 0
  let lastTokPerSec = 0
  let firstTtftMs = 0
  let timedOut = false
  const events = []

  const engine = new OpenAgentsEngine({
    cwd: workDir,
    configDir: path.join(workDir, ".opencode-cfg"),
    sessionsDir: path.join(workDir, ".oa-sessions"),
    storesDir: path.join(workDir, ".oa-stores"),
    searchDbPath: path.join(workDir, ".oa-search", "conversations.db"),
    projectsDir: path.join(workDir, ".oa-projects"),
    indexDir: path.join(workDir, ".oa-index"),
    databasePath: ":memory:",
    requireAuth: false,
    psionic: {
      ensureServerBaseUrl: async () => QWEN4_BASE_URL,
      ensureQwen4ServerBaseUrl: async () => QWEN4_BASE_URL,
      getContextLimit: () => 262_144,
      getQwen4ContextLimit: () => 262_144
    },
    onEvent: (ev) => {
      events.push(ev)
      if (ev.kind === "command" || ev.kind === "view") turns += 1
      if (ev.kind === "ended" && ev.stats) {
        promptTokens += ev.stats.promptTokens ?? 0
        decodeTokens += ev.stats.outputTokens ?? 0
        if (ev.stats.tokPerSec > 0) lastTokPerSec = ev.stats.tokPerSec
        if (firstTtftMs === 0 && ev.stats.ttftMs > 0) firstTtftMs = ev.stats.ttftMs
      }
    }
  })

  const agentStart = performance.now()
  try {
    await engine.start()
    for (const step of task.steps) {
      const timeoutMs = Math.min(90_000, (task.timeout_s ?? 120) * 1000)
      await Promise.race([
        (async () => {
          await engine.sendPrompt(step.send, { model: QWEN4_LOCAL_MODEL_OPTION_ID })
          await engine.waitForIdle()
        })(),
        new Promise((_, reject) =>
          setTimeout(() => {
            timedOut = true
            reject(new Error("probe_timeout"))
          }, timeoutMs)
        )
      ])
    }
  } catch (err) {
    if (!timedOut) {
      console.error(`[probe:${task.id}] error:`, err instanceof Error ? err.message : String(err))
    }
  } finally {
    await engine.close().catch(() => undefined)
  }
  const agentSec = Math.round(((performance.now() - agentStart) / 1000) * 100) / 100

  let passed = !timedOut
  let graderNote = "ok"
  for (const grader of task.graders) {
    if (grader.type === "command") {
      if (Array.isArray(grader.restore)) {
        for (const f of grader.restore) {
          fs.copyFileSync(path.join(fixtureDir, f), path.join(workDir, f))
        }
      }
      try {
        if (opts.runInDockerGrader) {
          execFileSync(
            "docker",
            [
              "run",
              "--rm",
              "-v",
              `${workDir}:/workspace:ro`,
              "-w",
              "/workspace",
              "python:3.12-slim",
              "sh",
              "-lc",
              grader.run
            ],
            { timeout: 30_000, stdio: "pipe" }
          )
        } else {
          execSync(grader.run, { cwd: workDir, timeout: 15_000, stdio: "pipe" })
        }
      } catch (err) {
        passed = false
        graderNote = err instanceof Error ? err.message.split("\n")[0] : "grader_failed"
      }
    }
  }

  fs.rmSync(workDir, { recursive: true, force: true })
  return {
    id: task.id,
    category: task.category,
    substrate: opts.runInDockerGrader ? "docker:python:3.12-slim" : "local-host",
    passed,
    toolSteps: turns,
    promptTokens,
    decodeTokens,
    agentSec,
    setupSec,
    tokPerSec: lastTokPerSec,
    ttftMs: firstTtftMs,
    costUsd: 0,
    graderNote
  }
}

async function main() {
  const gitHead = execSync("git rev-parse --short HEAD", { cwd: REPO_ROOT, encoding: "utf8" }).trim()
  const hwBefore = probeHardwareAndProcess()
  console.log(`[Q0 Bench] Probing live Psionic Qwen4 at ${QWEN4_BASE_URL} on ${hwBefore.cpuBrand} (${hwBefore.ramGb} GB)...`)
  const decodePhysics = await measureRawQwen4Decode()
  const hwAfterDecode = probeHardwareAndProcess()

  const probeList = [
    { rel: "edit_integrity/tasks/p_ei_01_fast_json_py_edit.json", docker: false },
    { rel: "faith_check/tasks/p_fc_01_grounded_test_verification.json", docker: false },
    { rel: "anti_spiral/tasks/p_sp_01_coupled_three_file_invariant.json", docker: true }
  ]

  const probeResults = []
  for (const item of probeList) {
    console.log(`[Q0 Bench] Running probe ${item.rel} (docker=${item.docker})...`)
    const res = await runPaperLabProbe(item.rel, { runInDockerGrader: item.docker })
    console.log(`  -> pass=${res.passed} steps=${res.toolSteps} agentSec=${res.agentSec}s setupSec=${res.setupSec}s`)
    probeResults.push(res)
  }

  const hwFinal = probeHardwareAndProcess()
  const peakRssMb = Math.max(hwBefore.rssMb, hwAfterDecode.rssMb, hwFinal.rssMb)
  const passedCount = probeResults.filter((r) => r.passed).length

  const ledger = {
    schema: "openagents.agent_q.baseline_ledger.v1",
    phase: "Q0",
    recordedAt: new Date().toISOString(),
    gitBaselineCommit: gitHead,
    model: {
      id: "psionic/qwen4-35b-a3b",
      weightsFile: "Qwen4-35B-A3B-Q4_K_M.gguf",
      maxContextTokens: 262_144,
      costUsd: 0
    },
    hardware: {
      host: hwFinal.cpuBrand,
      unifiedMemoryGb: hwFinal.ramGb,
      psionicServePid: hwFinal.pid,
      psionicServePeakRssMb: peakRssMb,
      rtx4080ReferenceStatus: "unmeasured_on_this_host (Apple M5 Max 128 GB measured live; CUDA 16 GB tier gated via CI/remote host)"
    },
    servingPhysics: {
      turn1TtftMs: decodePhysics.turn1.ttftMs,
      turn1DecodeTokPerSec: decodePhysics.turn1.tokPerSec,
      turn1OutputTokens: decodePhysics.turn1.outToks,
      turn2ContinuationTtftMs: decodePhysics.turn2.ttftMs,
      turn2DecodeTokPerSec: decodePhysics.turn2.tokPerSec,
      turn2OutputTokens: decodePhysics.turn2.outToks
    },
    codingProbes: {
      passCount: passedCount,
      totalCount: probeResults.length,
      passAt1: Math.round((passedCount / probeResults.length) * 1000) / 1000,
      results: probeResults
    }
  }

  fs.mkdirSync(OUT_DIR, { recursive: true })
  const jsonPath = path.join(OUT_DIR, "q0-baseline-ledger.json")
  const mdPath = path.join(OUT_DIR, "q0-baseline-ledger.md")
  fs.writeFileSync(jsonPath, `${JSON.stringify(ledger, null, 2)}\n`, "utf8")

  const md = [
    "# Agent Q — Phase Q0 Baseline Ledger",
    "",
    `- **Recorded At:** \`${ledger.recordedAt}\``,
    `- **Git Baseline:** \`${ledger.gitBaselineCommit}\` (\`v1.0.0-rc10+\`)`,
    `- **Local Substrate:** \`${ledger.model.id}\` (\`${ledger.model.weightsFile}\`, \`262,144\` max ctx, \`$0.00\`)`,
    `- **Measured Hardware:** ${ledger.hardware.host} (\`${ledger.hardware.unifiedMemoryGb} GB\` Unified Memory), \`psionic-qwen4-serve\` Peak RSS: **\`${peakRssMb} MB\`** *(Note: \`mmap\` weight pages reside in macOS Unified Memory file-backed cache outside anonymous RSS; RTX 4080 16 GB CUDA tier is unmeasured on this Mac host and tracked separately).*`,
    "",
    "## 1. Local Psionic Qwen4-35B-A3B Serving Physics",
    "",
    "| Metric | Measured Value | Notes |",
    "| :--- | ---: | :--- |",
    `| **Turn-1 TTFT** | \`${decodePhysics.turn1.ttftMs} ms\` | \`temperature=0.0\`, \`${decodePhysics.turn1.outToks}\` output tokens |`,
    `| **Turn-1 Decode Throughput (\`T=1\`)** | \`${decodePhysics.turn1.tokPerSec} tok/s\` | Live Metal 4 \`psionic-qwen4-serve\` on \`127.0.0.1:8093\` |`,
    `| **Turn-2 Continuation TTFT** | \`${decodePhysics.turn2.ttftMs} ms\` | Multi-turn prefix continuation |`,
    `| **Turn-2 Decode Throughput (\`T=1\`)** | \`${decodePhysics.turn2.tokPerSec} tok/s\` | \`${decodePhysics.turn2.outToks}\` output tokens |`,
    `| **Server Process RSS** | \`${peakRssMb} MB\` | Active \`psionic-qwen4-serve\` process RSS |`,
    "",
    "## 2. Live Coding & Container Verification Slice (Orthogonal Columns)",
    "",
    "| Probe ID | Category | Grader Substrate | Pass@1 | Tool Steps | Prompt Toks | Decode Toks | `T_agent` (s) | `T_setup` (s) | Cost ($ USD) |",
    "| :--- | :--- | :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...probeResults.map(
      (r) =>
        `| \`${r.id}\` | \`${r.category}\` | \`${r.substrate}\` | ${r.passed ? "**PASS**" : "**FAIL**"} | ${r.toolSteps} | ${r.promptTokens} | ${r.decodeTokens} | ${r.agentSec} | ${r.setupSec} | \`$0.00\` |`
    ),
    "",
    `**Aggregate Q0 Coding Slice Pass@1:** **\`${passedCount}/${probeResults.length}\` (\`${Math.round(ledger.codingProbes.passAt1 * 100)}%\`)** at **\`$0.00\`** total compute cost.`,
    ""
  ].join("\n")

  fs.writeFileSync(mdPath, md, "utf8")
  console.log(`[Q0 Bench] Wrote ${jsonPath} and ${mdPath}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
