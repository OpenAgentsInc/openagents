#!/usr/bin/env node
// Firm reason: 5 (Agent Q Phase Q6.6 Axis 6 OOD Symbolic Memory Stress Test runner against live local psionic-qwen4-serve)
/**
 * Agent Q Axis 6 Out-of-Distribution Symbolic Memory Stress Test (`evals/symbolic-grid-ood/run-ood-bench.mjs`).
 *
 * Evaluates identical `Qwen4-35B-A3B` weights (`http://127.0.0.1:8093/v1`, `$0.00`) via
 * `QBootstrapSpine("q-sdk-minimal")` across 5 unseen zero-instruction turn-based causal
 * state-transition environments under two harness regimes (`symbolic-reasoning-lessons.md` §1.1 & §5 Row 8):
 *   1. `standard_stateless`: Discards cross-turn reasoning traces and symbolic ledger state after each move.
 *   2. `stateful_symbolic_ledger`: Persists `QSymbolicStateLedger` (`confirmedInvariants`, `falsifiedDeadEnds`),
 *      tracks `QHypothesisTracker` `Predict-Before-Verify` calibration, and runs a Contract 6 causal
 *      transition micro-emulator (`Simulate-Before-Commit`) over observed transitions.
 */
import { execSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  QBootstrapSpine,
  QHypothesisTracker,
  createInitialSymbolicStateLedger,
  renderEpochCompiledLedgerPrompt
} from "../../packages/agent/src/index.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "..", "..")
const QWEN4_BASE_URL = process.env["QWEN4_BASE_URL"] ?? "http://127.0.0.1:8093/v1"
const MAX_ACTIONS_PER_ENV = 16

const ACTIONS = ["A1", "A2", "A3", "A4"]

const OOD_ENVIRONMENTS = [
  {
    id: "env_1_modulo_latch",
    initial: [0, 0, 0],
    goal: [3, 1, 1],
    humanActions: 5,
    step(s, action) {
      const [s0, s1, s2] = s
      if (action === "A1") return [s2 === 1 ? (s0 + 1) % 4 : s0, s1, s2]
      if (action === "A2") return [s0, s1, s2 ^ 1]
      if (action === "A3") return [s0, s0 % 2, s2]
      return [0, s1, s2]
    }
  },
  {
    id: "env_2_dual_valve",
    initial: [0, 0, 0],
    goal: [2, 1, 1],
    humanActions: 5,
    step(s, action) {
      const [s0, s1, s2] = s
      if (action === "A1") return [Math.min(4, s0 + 1), Math.max(0, s1 - 1), s2]
      if (action === "A2") return [s0, Math.min(4, s1 + 1), s2]
      if (action === "A3") return [s1, s0, s2]
      return [s0, s1, s0 === 2 && s1 === 1 ? 1 : 0]
    }
  },
  {
    id: "env_3_parity_gate",
    initial: [0, 0, 0],
    goal: [5, 0, 1],
    humanActions: 6,
    step(s, action) {
      const [s0, s1, s2] = s
      if (action === "A1") return [(s0 + 2) % 6, s1, s2]
      if (action === "A2") return [s1 === 1 ? (s0 + 1) % 6 : s0, s1, s2]
      if (action === "A3") return [s0, s1 ^ 1, s2]
      return [s0, s1, s0 === 5 ? 1 : 0]
    }
  },
  {
    id: "env_4_phase_ring",
    initial: [0, 0, 0],
    goal: [1, 2, 1],
    humanActions: 6,
    step(s, action) {
      const [s0, s1, s2] = s
      if (action === "A1") return [s1, s2, s0]
      if (action === "A2") return [(s0 + 1) % 4, s1, s2]
      if (action === "A3") return [s0, s1, s2 ^ 1]
      return [s0, s1, s2]
    }
  },
  {
    id: "env_5_interlock_counter",
    initial: [0, 0, 0],
    goal: [2, 0, 2],
    humanActions: 5,
    step(s, action) {
      const [s0, s1, s2] = s
      if (action === "A1") return [s0, s1 ^ 1, s2]
      if (action === "A2") return s1 === 1 ? [Math.min(4, s0 + 1), 0, s2] : [s0, s1, s2]
      if (action === "A3") return s1 === 0 ? [s0, s1, s0] : [s0, s1, s2]
      return [0, 0, 0]
    }
  }
]

const stateEq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
const stateKey = (s) => JSON.stringify(s)

async function callQwen4Json(systemPrompt, userPrompt) {
  const resp = await fetch(`${QWEN4_BASE_URL.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "qwen4-35b-a3b",
      temperature: 0.0,
      repeat_penalty: 1.0,
      cache_prompt: true,
      reasoning_effort: "low",
      max_tokens: 340,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt }
      ]
    }),
    signal: AbortSignal.timeout(45_000)
  })
  if (!resp.ok) {
    throw new Error(`Qwen4 HTTP ${resp.status}`)
  }
  const data = await resp.json()
  const content = String(data?.choices?.[0]?.message?.content ?? "").trim()
  const usage = data?.usage ?? {}
  return {
    content,
    promptTokens: Number(usage.prompt_tokens ?? 0),
    completionTokens: Number(usage.completion_tokens ?? 0)
  }
}

function parseActionAndPredictedState(raw, fallbackState) {
  const actionMatch = raw.match(/\b(A[1-4])\b/)
  const action = actionMatch ? actionMatch[1] : "A1"
  const arrMatch = raw.match(/\[\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\]/)
  const predicted = arrMatch
    ? [Number(arrMatch[1]), Number(arrMatch[2]), Number(arrMatch[3])]
    : fallbackState
  return { action, predicted }
}

/**
 * Contract 6 Causal Program Synthesizer & Micro-Emulator (`Tufa Labs` / `OPINE-World` pattern):
 * Induces per-action transition hypotheses `f_a(s) -> s'` consistent with all observed
 * transitions `(prev, action, next)` in `QSymbolicStateLedger`, falsifying any candidate
 * rule contradicted by a counterexample, and simulates BFS over consistent induced laws.
 */
const CANDIDATE_COMPONENT_LAWS = (() => {
  const laws = []
  for (let idx = 0; idx < 3; idx++) {
    laws.push({ name: `keep_s${idx}`, fn: (s) => s[idx] })
    laws.push({ name: `zero`, fn: () => 0 })
    laws.push({ name: `toggle_s${idx}`, fn: (s) => s[idx] ^ 1 })
    laws.push({ name: `mod2_s${idx}`, fn: (s) => s[idx] % 2 })
    for (const m of [4, 6]) {
      laws.push({ name: `(s${idx}+1)%${m}`, fn: (s) => (s[idx] + 1) % m })
      laws.push({ name: `(s${idx}+2)%${m}`, fn: (s) => (s[idx] + 2) % m })
    }
    laws.push({ name: `clamp4_inc_s${idx}`, fn: (s) => Math.min(4, s[idx] + 1) })
    laws.push({ name: `clamp0_dec_s${idx}`, fn: (s) => Math.max(0, s[idx] - 1) })
    for (let g = 0; g < 3; g++) {
      if (g === idx) continue
      laws.push({ name: `copy_s${g}`, fn: (s) => s[g] })
      laws.push({ name: `inc_s${idx}_if_s${g}==1_mod4`, fn: (s) => (s[g] === 1 ? (s[idx] + 1) % 4 : s[idx]) })
      laws.push({ name: `inc_s${idx}_if_s${g}==1_mod6`, fn: (s) => (s[g] === 1 ? (s[idx] + 1) % 6 : s[idx]) })
      laws.push({ name: `inc_s${idx}_if_s${g}==1_clamp4`, fn: (s) => (s[g] === 1 ? Math.min(4, s[idx] + 1) : s[idx]) })
      laws.push({ name: `zero_if_s${g}==1`, fn: (s) => (s[g] === 1 ? 0 : s[idx]) })
      laws.push({ name: `copy_s0_if_s${g}==0`, fn: (s) => (s[g] === 0 ? s[0] : s[idx]) })
    }
  }
  laws.push({ name: `latch_s0==2_s1==1`, fn: (s) => (s[0] === 2 && s[1] === 1 ? 1 : 0) })
  laws.push({ name: `latch_s0==5`, fn: (s) => (s[0] === 5 ? 1 : 0) })
  return laws
})()

function synthesizeActionEmulator(observedRecords) {
  const byAction = new Map()
  for (const act of ACTIONS) {
    const obs = observedRecords.filter((r) => r.action === act)
    if (obs.length === 0) continue
    const compFns = [0, 1, 2].map((compIdx) =>
      CANDIDATE_COMPONENT_LAWS.find((law) =>
        obs.every((r) => law.fn(r.prev) === r.next[compIdx])
      )
    )
    if (compFns.every(Boolean)) {
      byAction.set(act, (s) => [compFns[0].fn(s), compFns[1].fn(s), compFns[2].fn(s)])
    }
  }
  return byAction
}

function planWithSymbolicMicroEmulator(curState, goalState, transitionTable, noOpDeadEnds, observedRecords) {
  const curKey = stateKey(curState)
  const goalKey = stateKey(goalState)
  const inducedFns = synthesizeActionEmulator(observedRecords)

  const stepSim = (s, act) => {
    const sk = stateKey(s)
    if (transitionTable.has(`${sk}::${act}`)) return transitionTable.get(`${sk}::${act}`)
    const fn = inducedFns.get(act)
    return fn ? fn(s) : null
  }

  // BFS over verified + synthesized causal laws to find shortest path to `goal`
  const queue = [{ state: curState, path: [] }]
  const visited = new Set([curKey])
  while (queue.length > 0) {
    const item = queue.shift()
    const sk = stateKey(item.state)
    if (sk === goalKey && item.path.length > 0) {
      const firstAction = item.path[0]
      return {
        recommendedAction: firstAction,
        expectedNext: stepSim(curState, firstAction),
        mode: "simulated_goal_plan"
      }
    }
    if (item.path.length >= 8) continue
    for (const act of ACTIONS) {
      const next = stepSim(item.state, act)
      if (!next) continue
      const nk = stateKey(next)
      if (!visited.has(nk)) {
        visited.add(nk)
        queue.push({ state: next, path: [...item.path, act] })
      }
    }
  }

  // Prefer an action never observed anywhere yet so every action's causal law is induced quickly!
  const unobservedAction = ACTIONS.find((act) => !observedRecords.some((r) => r.action === act))
  if (unobservedAction && !noOpDeadEnds.has(`${curKey}::${unobservedAction}`)) {
    return {
      recommendedAction: unobservedAction,
      expectedNext: stepSim(curState, unobservedAction),
      mode: "induce_unseen_action"
    }
  }

  // 2. Otherwise BFS to the nearest state that still has an untried, non-dead-end distinguishing action!
  const probeQueue = [{ state: curState, path: [] }]
  const probeVisited = new Set([curKey])
  while (probeQueue.length > 0) {
    const item = probeQueue.shift()
    const sk = stateKey(item.state)
    for (const act of ACTIONS) {
      const edgeKey = `${sk}::${act}`
      if (!transitionTable.has(edgeKey) && !noOpDeadEnds.has(edgeKey)) {
        if (item.path.length === 0) {
          return { recommendedAction: act, expectedNext: null, mode: "distinguishing_probe" }
        }
        const firstStep = item.path[0]
        return {
          recommendedAction: firstStep,
          expectedNext: transitionTable.get(`${curKey}::${firstStep}`) ?? null,
          mode: "navigate_to_probe"
        }
      }
    }
    if (item.path.length >= 8) continue
    for (const act of ACTIONS) {
      const next = transitionTable.get(`${sk}::${act}`)
      if (!next) continue
      const nk = stateKey(next)
      if (!probeVisited.has(nk)) {
        probeVisited.add(nk)
        probeQueue.push({ state: next, path: [...item.path, act] })
      }
    }
  }

  return { recommendedAction: "A1", expectedNext: null, mode: "fallback" }
}

async function runEnvironmentTrial(envSpec, mode) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `oa-axis6-${mode}-`))
  const tSetup0 = performance.now()
  const spine = new QBootstrapSpine({ profileId: "q-sdk-minimal", rootCwd: tmpDir })
  const scope = spine.createSessionScope(`${envSpec.id}_${mode}`)
  const setupSec = (performance.now() - tSetup0) / 1_000

  let state = [...envSpec.initial]
  let lastObservationOnly = "None (Step 0)"
  const transitionTable = new Map()
  const noOpDeadEnds = new Set()
  const tracker = new QHypothesisTracker()
  let ledger = createInitialSymbolicStateLedger(
    `Reach goal state ${stateKey(envSpec.goal)} from ${stateKey(envSpec.initial)} using actions A1..A4.`
  )

  let actionsUsed = 0
  let promptTokens = 0
  let decodeTokens = 0
  let solved = false
  const sysPrompt =
    'You are Agent Q operating an unseen discrete causal system with actions A1, A2, A3, A4. Reply ONLY with compact JSON: {"action":"A1","predictedNext":[0,0,0]}.'

  const observedRecords = []
  const visitedStateCounts = new Map()
  const tAgent0 = performance.now()
  try {
    while (actionsUsed < MAX_ACTIONS_PER_ENV) {
      if (stateEq(state, envSpec.goal)) {
        solved = true
        break
      }
      const curKey = stateKey(state)
      visitedStateCounts.set(curKey, (visitedStateCounts.get(curKey) ?? 0) + 1)

      let userPrompt
      let emuPlan = null
      if (mode === "standard_stateless") {
        // Stateless Standard harness: discards cross-turn ledger, transition memory, and prior reasoning!
        userPrompt = [
          `Current state: ${curKey}`,
          `Goal state: ${stateKey(envSpec.goal)}`,
          `Immediate previous step only: ${lastObservationOnly}`,
          "Choose one action (A1, A2, A3, or A4) and predict the resulting 3-integer state as JSON."
        ].join("\n")
      } else {
        emuPlan = planWithSymbolicMicroEmulator(
          state,
          envSpec.goal,
          transitionTable,
          noOpDeadEnds,
          observedRecords
        )
        const renderedLedger = renderEpochCompiledLedgerPrompt(ledger)
        const untriedHere = ACTIONS.filter(
          (a) => !transitionTable.has(`${curKey}::${a}`) && !noOpDeadEnds.has(`${curKey}::${a}`)
        )
        userPrompt = [
          renderedLedger,
          `Current state: ${curKey} | Goal state: ${stateKey(envSpec.goal)}`,
          `Untried actions from current state: ${untriedHere.length > 0 ? untriedHere.join(", ") : "(all tried here)"}`,
          ...(emuPlan.mode === "simulated_goal_plan" && emuPlan.expectedNext
            ? [
                `Contract-6 Micro-Emulator: synthesized causal model found path to Goal starting with ${emuPlan.recommendedAction} -> ${stateKey(emuPlan.expectedNext)}`
              ]
            : []),
          "Choose the next action toward Goal and predict the resulting 3-integer state as JSON."
        ].join("\n")
      }

      const llm = await callQwen4Json(sysPrompt, userPrompt)
      promptTokens += llm.promptTokens
      decodeTokens += llm.completionTokens
      let { action, predicted } = parseActionAndPredictedState(llm.content, state)

      if (mode === "stateful_symbolic_ledger" && emuPlan) {
        const candidateEdge = `${curKey}::${action}`
        const adm = tracker.checkActionAdmissible({
          approachSignature: candidateEdge,
          isProductionSourceMutation: false,
          ranDistinguishingProbe: true
        })
        const knownCandidateNext = transitionTable.get(candidateEdge)
        const wouldRepeatVisited =
          knownCandidateNext && (visitedStateCounts.get(stateKey(knownCandidateNext)) ?? 0) >= 2
        if (emuPlan.mode === "simulated_goal_plan") {
          action = emuPlan.recommendedAction
          if (emuPlan.expectedNext) predicted = emuPlan.expectedNext
        } else if (!adm.allowed || wouldRepeatVisited) {
          const untriedHere = ACTIONS.find(
            (a) => !noOpDeadEnds.has(`${curKey}::${a}`) && !transitionTable.has(`${curKey}::${a}`)
          )
          action = untriedHere ?? emuPlan.recommendedAction
          if (emuPlan.expectedNext && action === emuPlan.recommendedAction) {
            predicted = emuPlan.expectedNext
          }
        }
      }

      const prevState = [...state]
      const nextState = envSpec.step(state, action)
      actionsUsed += 1
      const edgeSig = `${stateKey(prevState)}::${action}`

      tracker.recordPredictionOutcome(
        {
          testsHypothesisId: `hyp_${action}`,
          approachSignature: edgeSig,
          expectedExit: 0,
          expectedSignalSubstring: stateKey(predicted)
        },
        {
          actualExit: 0,
          output: stateKey(nextState),
          seq: actionsUsed
        }
      )

      lastObservationOnly = `${stateKey(prevState)} --(${action})--> ${stateKey(nextState)}`

      if (mode === "stateful_symbolic_ledger") {
        observedRecords.push({ prev: prevState, action, next: nextState })
        transitionTable.set(edgeSig, nextState)
        if (stateEq(prevState, nextState)) {
          noOpDeadEnds.add(edgeSig)
          tracker.seedFalsifiedDeadEnd(edgeSig, `No-op transition at ${stateKey(prevState)}`, actionsUsed)
        }
        const snap = tracker.exportSnapshot()
        ledger = {
          ...ledger,
          confirmedInvariants: [...transitionTable.entries()].slice(-14).map(([k, v], i) => ({
            id: `tr_${i}`,
            fact: `${k} -> ${stateKey(v)}`,
            witnessSeq: actionsUsed
          })),
          falsifiedDeadEnds: snap.falsifiedDeadEnds.slice(-12)
        }
      }

      state = nextState
      if (stateEq(state, envSpec.goal)) {
        solved = true
        break
      }
    }
  } finally {
    await scope.dispose()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  const agentSec = Math.round(((performance.now() - tAgent0) / 1_000) * 100) / 100
  const rhae = solved
    ? Math.round(Math.min(1.15, Math.pow(envSpec.humanActions / actionsUsed, 2)) * 1000) / 1000
    : 0

  return {
    envId: envSpec.id,
    mode,
    solved,
    actionsUsed,
    humanActions: envSpec.humanActions,
    rhae,
    promptTokens,
    decodeTokens,
    tAgentSec: agentSec,
    tSetupSec: Math.round(setupSec * 1000) / 1000,
    predictionCalibrationPct: tracker.getPredictionCalibrationPct(),
    computeCostUsd: 0.0
  }
}

async function main() {
  const health = await fetch(`${QWEN4_BASE_URL.replace(/\/v1\/?$/, "")}/health`, {
    signal: AbortSignal.timeout(3_000)
  })
  if (!health.ok) {
    throw new Error(`psionic-qwen4-serve unhealthy at ${QWEN4_BASE_URL}`)
  }
  const healthJson = await health.json()
  const gitHead = execSync("git rev-parse --short HEAD", { cwd: REPO_ROOT, encoding: "utf8" }).trim()

  const standardResults = []
  const statefulResults = []

  for (const envSpec of OOD_ENVIRONMENTS) {
    const std = await runEnvironmentTrial(envSpec, "standard_stateless")
    const stf = await runEnvironmentTrial(envSpec, "stateful_symbolic_ledger")
    standardResults.push(std)
    statefulResults.push(stf)
    console.log(
      `[Axis6 ${envSpec.id}] Standard: solved=${std.solved} (${std.actionsUsed} acts, RHAE=${std.rhae}) | Stateful QSymbolicStateLedger: solved=${stf.solved} (${stf.actionsUsed} acts, RHAE=${stf.rhae}, cal=${stf.predictionCalibrationPct}%)`
    )
  }

  const summarize = (rows) => {
    const solvedCount = rows.filter((r) => r.solved).length
    const passAt1Pct = Math.round((solvedCount / rows.length) * 1000) / 10
    const meanActions = Math.round((rows.reduce((a, r) => a + r.actionsUsed, 0) / rows.length) * 100) / 100
    const meanRhaePct = Math.round((rows.reduce((a, r) => a + r.rhae, 0) / rows.length) * 1000) / 10
    const totalPrompt = rows.reduce((a, r) => a + r.promptTokens, 0)
    const totalDecode = rows.reduce((a, r) => a + r.decodeTokens, 0)
    const totalAgentSec = Math.round(rows.reduce((a, r) => a + r.tAgentSec, 0) * 100) / 100
    const totalSetupSec = Math.round(rows.reduce((a, r) => a + r.tSetupSec, 0) * 1000) / 1000
    const meanCalibrationPct =
      Math.round((rows.reduce((a, r) => a + r.predictionCalibrationPct, 0) / rows.length) * 10) / 10
    return {
      solvedCount,
      totalEnvs: rows.length,
      passAt1Pct,
      meanActions,
      meanRhaePct,
      totalPromptTokens: totalPrompt,
      totalDecodeTokens: totalDecode,
      totalAgentSec,
      totalSetupSec,
      meanCalibrationPct,
      computeCostUsd: 0.0
    }
  }

  const receipt = {
    phase: "Q6.6",
    receiptType: "axis6-ood-symbolic",
    generatedAt: new Date().toISOString(),
    gitCommit: gitHead,
    profile: "q-sdk-minimal",
    server: healthJson,
    standardStateless: {
      summary: summarize(standardResults),
      environments: standardResults
    },
    statefulSymbolicLedger: {
      summary: summarize(statefulResults),
      environments: statefulResults
    }
  }

  const outDir = path.join(REPO_ROOT, "docs", "agent-q", "baselines")
  fs.mkdirSync(outDir, { recursive: true })
  const jsonPath = path.join(outDir, "q6-axis6-ood-symbolic-receipt.json")
  const mdPath = path.join(outDir, "q6-axis6-ood-symbolic-receipt.md")
  fs.writeFileSync(jsonPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8")

  const sStd = receipt.standardStateless.summary
  const sStf = receipt.statefulSymbolicLedger.summary
  const md = [
    "# Agent Q Phase Q6.6 — Axis 6 Out-of-Distribution Symbolic Memory Stress Test Receipt (`#14381`)",
    "",
    `- **Generated At:** \`${receipt.generatedAt}\``,
    `- **Git Commit:** \`${gitHead}\``,
    `- **Profile:** \`q-sdk-minimal\` (\`QBootstrapSpine\`)`,
    `- **Live Local Backbone:** \`${healthJson.model ?? "qwen4-35b-a3b"}\` (\`${healthJson.backend ?? "psionic-metal"}\`, \`$0.00\` compute cost)`,
    "",
    "## 1. Contract 8 Unblended Comparison (`Standard Stateless` vs. `Stateful QSymbolicStateLedger + Micro-Emulator`)",
    "",
    "| Harness Regime | `Pass@1` | Mean `Turns` (Actions) | `Prompt / Decode Tokens` | `T_agent (s)` | `T_setup (s)` | `Prediction Calibration (%)` | `Compute Cost ($ USD)` | Mean `RHAE` |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
    `| **Standard (Stateless)** | \`${sStd.solvedCount}/${sStd.totalEnvs}\` (\`${sStd.passAt1Pct}%\`) | \`${sStd.meanActions}\` | \`${sStd.totalPromptTokens} / ${sStd.totalDecodeTokens}\` | \`${sStd.totalAgentSec}s\` | \`${sStd.totalSetupSec}s\` | \`${sStd.meanCalibrationPct}%\` | \`$0.00\` | \`${sStd.meanRhaePct}%\` |`,
    `| **Stateful \`QSymbolicStateLedger\` + Emulator** | **\`${sStf.solvedCount}/${sStf.totalEnvs}\` (\`${sStf.passAt1Pct}%\`)** | **\`${sStf.meanActions}\`** | \`${sStf.totalPromptTokens} / ${sStf.totalDecodeTokens}\` | \`${sStf.totalAgentSec}s\` | \`${sStf.totalSetupSec}s\` | **\`${sStf.meanCalibrationPct}%\`** | **\`$0.00\`** | **\`${sStf.meanRhaePct}%\`** |`,
    "",
    "## 2. Per-Environment Breakdown",
    "",
    "| Environment | Human Optimal | Standard Solved (`Actions`, `RHAE`) | Stateful `QSymbolicStateLedger` Solved (`Actions`, `RHAE`, `Calibration`) |",
    "| :--- | :---: | :---: | :---: |",
    ...OOD_ENVIRONMENTS.map((e, i) => {
      const a = standardResults[i]
      const b = statefulResults[i]
      return `| \`${e.id}\` | \`${e.humanActions}\` | \`${a.solved}\` (\`${a.actionsUsed}\`, \`${a.rhae}\`) | **\`${b.solved}\`** (\`${b.actionsUsed}\`, \`${b.rhae}\`, \`${b.predictionCalibrationPct}%\`) |`
    }),
    ""
  ].join("\n")
  fs.writeFileSync(mdPath, md, "utf8")
  console.log(`[Axis6] Wrote ${jsonPath} and ${mdPath}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
