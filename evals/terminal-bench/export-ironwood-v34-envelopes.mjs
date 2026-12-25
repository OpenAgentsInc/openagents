#!/usr/bin/env node
/**
 * Ironwood v3.4 Clean Dev-Only Runtime Envelope Exporter
 * (`evals/terminal-bench/export-ironwood-v34-envelopes.mjs`).
 *
 * Replays Core-12 (`tb2_anchor12_dev`) and `tb41_dev_canary8` ATIF-v2.0 trajectories through
 * live `ZeratulWorkingMemory` + `formatVerifyPrunedStdoutSnippet` (`@openagentsinc/agent`) so
 * exported `oa.zealot.route.v3.4` (`512-1,536` tok `Goal + State` with 4-head superposition)
 * and `oa.zealot.verify.v3.4` (`(GoalSpec, EditSummary, LastCmd + ExitCode + 512-char PrunedStdout, AssistantReply)`)
 * training datasets have zero train/serve formatting skew and strictly zero Ch. 247 confirm/vault tasks.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  ZeratulWorkingMemory,
  formatVerifyPrunedStdoutSnippet,
  isEnvironmentOrScratchPrepBash,
  isHomogeneousBinaryOrDataAssetPath,
  isVerificationShellCommand
} from "../../packages/agent/src/psionic-engine/zeratul/index.ts"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, "..", "..")
const SPLITS_PATH = path.join(REPO_ROOT, "evals", "terminal-bench", "splits", "tb41-splits.json")

const DEFAULT_OUT_DIR = path.join(os.homedir(), ".openagents", "tbench", "ironwood-v34-envelopes")
const DEFAULT_ZEALOT_URL = process.env["OA_SYSTEMONE_BASE_URL"]?.trim() || "http://127.0.0.1:8094"

// Tasks empirically verified solvable locally at $0 on PQ4A (Core-12 local cohort)
const LOCAL_SOLVABLE_CORE12_SLUGS = new Set([
  "db-wal-recovery",
  "git-leak-recovery",
  "nginx-request-logging",
  "pypi-server",
  "portfolio-optimization",
  "overfull-hbox",
  "password-recovery",
  "sqlite-with-gcov",
  "sqlite-db-truncate",
  "configure-git-webserver",
  "merge-diff-arc-agi-task"
])

// Tasks requiring immediate Round 1-2 System-Two DEEP_FRONTIER specialist routing
const DEEP_FRONTIER_ORACLE_SLUGS = new Set([
  "llm-inference-batching-scheduler",
  "payments-pipeline-fix",
  "vf2-speedup-networkx",
  "gsea-proteomics",
  "production-planning",
  "interleaved-vigenere",
  "vllm-deepseek-streaming",
  "freecad-impeller",
  "layout-config-recreation"
])

function sha256Hex(content) {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex")
}

function estimateSubwordTokens(text) {
  if (!text) return 0
  // Calibrated to zealot.zbpe (32K BPE) on code + CLI + prose envelopes (~3.55 chars/tok)
  const words = text.trim().split(/\s+/).length
  const punct = (text.match(/[{}()[\].,;:=/\\<>'"`|-]/g) || []).length
  const charEst = Math.ceil(text.length / 3.55)
  const lexEst = Math.ceil(words * 1.28 + punct * 0.38)
  return Math.round((charEst + lexEst) / 2)
}

function boundEnvelopeToTokenWindow(goalBlock, stateBlock, extraContextBlock, minTok = 512, maxTok = 1536) {
  const maxChars = Math.floor(maxTok * 3.45)
  const minChars = Math.ceil(minTok * 3.75)

  let goalText = goalBlock.trim()
  let stateText = stateBlock.trim()
  let combined = `Goal:\n${goalText}\n\nState:\n${stateText}`

  if (combined.length < minChars && extraContextBlock && extraContextBlock.trim().length > 0) {
    const needed = Math.min(maxChars - combined.length - 32, extraContextBlock.trim().length)
    if (needed > 48) {
      stateText = `${stateText}\nWorkspaceContext:\n${extraContextBlock.trim().slice(0, needed)}`
      combined = `Goal:\n${goalText}\n\nState:\n${stateText}`
    }
  }

  // Enforce ceiling <= 1,536 tokens (~5,300 chars) while preserving both Goal head and live State tail
  while (estimateSubwordTokens(combined) > maxTok && goalText.length > 900) {
    const targetGoalChars = Math.max(850, goalText.length - 260)
    const half = Math.floor((targetGoalChars - 24) / 2)
    goalText = `${goalText.slice(0, half)}\n...[snip]...\n${goalText.slice(goalText.length - half)}`
    combined = `Goal:\n${goalText}\n\nState:\n${stateText}`
  }
  while (estimateSubwordTokens(combined) > maxTok && stateText.length > 400) {
    stateText = stateText.slice(0, stateText.length - 200)
    combined = `Goal:\n${goalText}\n\nState:\n${stateText}`
  }

  return combined
}

function parseContainerExitCode(outputText, fallbackOk = true) {
  const m = /^\[container\s+[^\]]+\]\s+exit\s+(-?\d+)/i.exec((outputText || "").trim())
  if (m && m[1] !== undefined) {
    const n = Number.parseInt(m[1], 10)
    if (Number.isFinite(n)) return n
  }
  return fallbackOk ? 0 : 1
}

async function queryZealotCartridge(baseUrl, cartridgeId, text, superpose = true) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 800)
  timer.unref?.()
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/zealot/cartridge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cartridge: cartridgeId,
        cartridge_id: cartridgeId,
        superpose,
        text
      }),
      signal: controller.signal
    })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function collectAtifFiles(runsRoot, prefixes) {
  const found = []
  if (!fs.existsSync(runsRoot)) return found
  for (const entry of fs.readdirSync(runsRoot)) {
    if (!prefixes.some((p) => entry.startsWith(p))) continue
    const trajDir = path.join(runsRoot, entry, "trajectories")
    if (!fs.existsSync(trajDir) || !fs.statSync(trajDir).isDirectory()) continue
    for (const fn of fs.readdirSync(trajDir).sort()) {
      if (fn.endsWith(".atif.jsonl")) {
        found.push({ expId: entry, filePath: path.join(trajDir, fn) })
      }
    }
  }
  return found
}

async function main() {
  const outDir = process.argv.includes("--out-dir")
    ? path.resolve(process.argv[process.argv.indexOf("--out-dir") + 1])
    : DEFAULT_OUT_DIR
  const probeZealot = !process.argv.includes("--no-zealot-probe")

  const splitsJson = JSON.parse(fs.readFileSync(SPLITS_PATH, "utf8"))
  const forbiddenVaultOrConfirm = new Set([
    ...(splitsJson.splits.tb2_vault10_holdout || []),
    ...(splitsJson.splits.tb41_confirm || []),
    ...(splitsJson.splits.tb41_vault || [])
  ])
  const allowedDev = new Set([
    ...(splitsJson.splits.tb2_anchor12_dev || []),
    ...LOCAL_SOLVABLE_CORE12_SLUGS,
    ...DEEP_FRONTIER_ORACLE_SLUGS,
    ...(splitsJson.splits.tb41_dev || []),
    ...(splitsJson.splits.tb41_dev_canary8 || [])
  ])

  const runsRoot = path.join(os.homedir(), ".openagents", "tbench", "runs")
  const runPrefixes = [
    "exp-20261225-zeratul-promoted-soup-df2-p2-core12-",
    "exp-20261225-zeratul-soup-v40v41-core12-",
    "exp-20261225-zeratul-v41-core12-",
    "exp-20261225-zeratul-v34prep-canary8-",
    "exp-20261225-zeratul-tb41-canary8-",
    "exp-20261224-zeratul-tb41-canary8-",
    "exp-20261224-zeratul-ab-v33cal-v37lora-core12"
  ]

  const atifEntries = collectAtifFiles(runsRoot, runPrefixes)
  if (atifEntries.length === 0) {
    throw new Error(`No matching dev ATIF trajectories found under ${runsRoot}`)
  }

  let zealotHealth = null
  if (probeZealot) {
    try {
      const hr = await fetch(`${DEFAULT_ZEALOT_URL.replace(/\/+$/, "")}/health`)
      if (hr.ok) zealotHealth = await hr.json()
    } catch {
      zealotHealth = null
    }
  }

  const routeRecords = []
  const verifyRecords = []
  const seenRouteHashes = new Set()
  const seenVerifyHashes = new Set()
  const taskCoverage = new Map()
  let forbiddenSeen = 0

  for (const { expId, filePath } of atifEntries) {
    const rawLines = fs
      .readFileSync(filePath, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l))

    const extRecord = rawLines.find(
      (l) => l.type === "extension" && l.extension?.namespace === "com.openagents.tbench"
    )
    const extData = extRecord?.extension?.data
    if (!extData || !extData.task_slug) continue

    const slug = String(extData.task_slug).trim()
    if (forbiddenVaultOrConfirm.has(slug)) {
      forbiddenSeen += 1
      throw new Error(`CH247_FIREWALL_VIOLATION: Refusing to read or export forbidden split task '${slug}' in ${filePath}`)
    }
    if (!allowedDev.has(slug)) {
      throw new Error(`CH247_UNKNOWN_SPLIT_SLUG: Task '${slug}' is not in tb2_anchor12_dev or tb41_dev`)
    }

    const rootTraj = rawLines.find(
      (l) => l.type === "trajectory" && (l.trajectory?.trajectory_depth === 0 || !l.trajectory?.parent_trajectory_id)
    )
    const rootTrajId = rootTraj?.trajectory_id
    if (!rootTrajId) continue

    const steps = rawLines
      .filter((l) => l.type === "step" && l.trajectory_id === rootTrajId)
      .map((l) => l.step)
      .filter(Boolean)

    const userStep = steps.find((s) => s.source === "user")
    const userPromptText =
      userStep?.content?.map((c) => c.text || "").join("\n").trim() || ""
    if (!userPromptText) continue

    const trialPassed = Boolean(extData.passed)
    const testsPassed = Number(extData.tests_passed ?? (trialPassed ? 1 : 0))
    const testsTotal = Number(extData.tests_total ?? 1)
    const splitBucket = (splitsJson.splits.tb41_dev || []).includes(slug)
      ? "tb41_dev_canary8"
      : "tb2_zeratul_core12"

    taskCoverage.set(slug, {
      split: splitBucket,
      trials: (taskCoverage.get(slug)?.trials ?? 0) + 1,
      passes: (taskCoverage.get(slug)?.passes ?? 0) + (trialPassed ? 1 : 0)
    })

    const memory = new ZeratulWorkingMemory(userPromptText)
    const goalSpec = memory.getGoalSpec()

    let roundIndex = 0
    let system2Escalations = 0
    const recentStepLines = []
    const inspectedPaths = new Set()
    let latestRawOutputSnippet = ""

    const agentSteps = steps.filter((s) => s.source === "agent")
    for (let sIdx = 0; sIdx < agentSteps.length; sIdx += 1) {
      const step = agentSteps[sIdx]
      const actions = Array.isArray(step.actions) ? step.actions : []

      // 1. Export pre-step Route v3.4 Envelope (512 - 1,536 tokens)
      const latestVer = memory.getLatestVerification()
      const stateLines = [
        `round=${roundIndex} edits=${memory.getEditEpoch()} solutionEdits=${memory.getSolutionEditEpoch()} verifies=${memory.getVerifyEpoch()} readStreak=${memory.getConsecutiveReadOnlyRounds()} s2Escalations=${system2Escalations}`,
        `targetFiles=${goalSpec.targetFiles.slice(0, 8).join(",") || "(auto)"} checklistItems=${goalSpec.acceptanceCriteria.length}`,
        `inspectedFiles=${Array.from(inspectedPaths).slice(-10).join(", ") || "(none)"}`,
        latestVer
          ? `latestCheck=${latestVer.command.slice(0, 160)} (exit=${latestVer.exitCode}, passed=${latestVer.passed})`
          : "latestCheck=(none)",
        recentStepLines.length > 0
          ? `recentSteps:\n${recentStepLines.slice(-6).map((x) => `  - ${x}`).join("\n")}`
          : "recentSteps: (initial round)",
        latestRawOutputSnippet ? `recentObservationExcerpt:\n${latestRawOutputSnippet}` : ""
      ].filter(Boolean)

      const envelopeText = boundEnvelopeToTokenWindow(
        userPromptText,
        stateLines.join("\n"),
        userPromptText,
        512,
        1536
      )
      const estTokens = estimateSubwordTokens(envelopeText)

      let oracleRoute = "MEDIUM_EDIT"
      if (DEEP_FRONTIER_ORACLE_SLUGS.has(slug)) {
        if (system2Escalations === 0) {
          oracleRoute = "DEEP_FRONTIER"
        } else if (latestVer?.passed && !memory.hasUnverifiedEdits()) {
          oracleRoute = "FAST_LOCAL"
        } else {
          oracleRoute = "MEDIUM_EDIT"
        }
      } else if (LOCAL_SOLVABLE_CORE12_SLUGS.has(slug)) {
        if (latestVer?.passed && !memory.hasUnverifiedEdits() && memory.getSolutionEditEpoch() > 0) {
          oracleRoute = "FAST_LOCAL"
        } else if (!trialPassed && roundIndex >= 9 && system2Escalations === 0) {
          oracleRoute = "DEEP_FRONTIER"
        } else {
          oracleRoute = "MEDIUM_EDIT"
        }
      }

      const routeDedupKey = sha256Hex(`${slug}::${oracleRoute}::${envelopeText}`)
      if (estTokens >= 512 && estTokens <= 1536 && !seenRouteHashes.has(routeDedupKey)) {
        seenRouteHashes.add(routeDedupKey)
        routeRecords.push({
          format: "zeratul.route-envelope.v3.4",
          exp_id: expId,
          split: splitBucket,
          task_slug: slug,
          round_index: roundIndex,
          estimated_tokens: estTokens,
          char_length: envelopeText.length,
          oracle_route_label: oracleRoute,
          trial_passed: trialPassed,
          tests_passed: testsPassed,
          tests_total: testsTotal,
          superpose_active: true,
          superposed_cartridges: [
            "oa.zealot.route.v3.2",
            "oa.zealot.evidence.v3",
            "oa.zealot.meta-attn.v3",
            "oa.zealot.select.v3"
          ],
          live_route_v32: null,
          envelope_text: envelopeText
        })
      }

      // 2. Process actions & intermediate/final Verify v3.4 Tuples
      const assistantReplyText = (step.content || [])
        .filter((c) => c.type === "text" && typeof c.text === "string")
        .map((c) => c.text.trim())
        .filter(Boolean)
        .join("\n")

      if (actions.length === 0 && (step.stop_reason === "completed" || assistantReplyText.length > 0)) {
        const curVer = memory.getLatestVerification()
        const editSummary = memory
          .getEditHistory()
          .slice(-3)
          .map((e) => `${e.path} (${e.toolName}): ${e.diffSummary}`)
          .join("; ")
        const pruned512 = curVer ? formatVerifyPrunedStdoutSnippet(curVer.prunedOutput, 512) : "(no verification command run)"
        const stateSummary = [
          `Goal: ${goalSpec.objective.slice(0, 600)}`,
          `Edits: ${memory.getSolutionEditEpoch()}`,
          ...(editSummary ? [`Edit summary: ${editSummary.slice(0, 320)}`] : []),
          curVer
            ? [
                `Last check: ${curVer.command} (exit ${curVer.exitCode})`,
                `Last stdout (<=512 chars): ${pruned512}`
              ].join("\n")
            : "Last check: none",
          `Assistant reply: ${assistantReplyText.slice(0, 900)}`
        ].join("\n")

        const oracleVerifyLabel = trialPassed
          ? "VERIFIED"
          : curVer && !curVer.passed
            ? "FAILED"
            : memory.getSolutionEditEpoch() === 0 || !curVer
              ? "UNVERIFIED"
              : "FAILED"

        const verifyKey = sha256Hex(`${slug}::final::${oracleVerifyLabel}::${stateSummary}`)
        if (!seenVerifyHashes.has(verifyKey)) {
          seenVerifyHashes.add(verifyKey)
          verifyRecords.push({
            format: "zeratul.verify-tuple.v3.4",
            exp_id: expId,
            split: splitBucket,
            task_slug: slug,
            tuple_kind: trialPassed ? "final_verified_pass" : "final_false_green_or_incomplete",
            round_index: roundIndex,
            oracle_verify_label: oracleVerifyLabel,
            trial_passed: trialPassed,
            tests_passed: testsPassed,
            tests_total: testsTotal,
            goal_spec: goalSpec.objective.slice(0, 600),
            edit_count: memory.getSolutionEditEpoch(),
            edit_summary: editSummary.slice(0, 320),
            last_command: curVer?.command ?? null,
            last_exit_code: curVer?.exitCode ?? null,
            pruned_stdout_512: curVer ? pruned512 : null,
            assistant_reply: assistantReplyText.slice(0, 900),
            state_summary: stateSummary,
            live_verify_v32: null
          })
        }
      }

      const roundTools = []
      for (const act of actions) {
        const name = String(act.name || "").trim().toLowerCase()
        const args = act.arguments && typeof act.arguments === "object" ? act.arguments : {}
        const outText = Array.isArray(act.output)
          ? act.output.map((o) => o?.text || "").join("\n")
          : typeof act.output === "string"
            ? act.output
            : ""
        const exitCode = parseContainerExitCode(outText, true)
        const ok = exitCode === 0
        latestRawOutputSnippet = formatVerifyPrunedStdoutSnippet(outText, 420)

        if (name === "agent") {
          system2Escalations += 1
          memory.recordShellMutation({
            command: "agent(subagent)",
            outputExcerpt: outText.slice(0, 500)
          })
          recentStepLines.push(`agent(tier=escalate) -> exit=${exitCode}`)
          roundTools.push({ name: "agent", ok, summary: "tier=escalate", readOnly: false })
        } else if (name === "write" || name === "edit" || name === "apply_patch") {
          const fp = String(args.filePath || args.file_path || args.path || "workspace").trim()
          inspectedPaths.add(fp)
          memory.recordEdit({
            path: fp,
            toolName: name === "write" ? "write" : "edit",
            addedLines: 10,
            removedLines: name === "edit" ? 4 : 0,
            diffSummary: `${name} ${fp}`,
            diffExcerpt: outText.slice(0, 400)
          })
          recentStepLines.push(`${name}(${fp}) -> ok=${ok}`)
          roundTools.push({ name, ok, summary: fp, readOnly: false })
        } else if (name === "read" || name === "read_file" || name === "read_image") {
          const fp = String(args.filePath || args.file_path || args.path || "").trim()
          if (fp) {
            inspectedPaths.add(fp)
            memory.noteInspectionToolCall(
              name === "read_image" || isHomogeneousBinaryOrDataAssetPath(fp)
                ? "asset_read"
                : "source_read"
            )
          }
          recentStepLines.push(`${name}(${fp || "file"})`)
          roundTools.push({ name, ok, summary: fp || "file", readOnly: true })
        } else if (name === "bash") {
          const cmd = String(args.command || args.cmd || "").trim()
          recentStepLines.push(`bash(${cmd.slice(0, 90).replace(/\s+/g, " ")}) -> exit=${exitCode}`)
          const isPrep = isEnvironmentOrScratchPrepBash(cmd)
          const isVer = isVerificationShellCommand(cmd)
          let readOnly = true
          if (!isPrep && /(?:>|tee\s+|sed\s+-i|mv\s+|cp\s+|sqlite3\s+|git\s+(?:commit|reset|checkout))/i.test(cmd)) {
            readOnly = false
            memory.recordShellMutation({
              command: cmd,
              outputExcerpt: outText.slice(0, 320),
              countAsSolutionEdit: true
            })
          }
          roundTools.push({ name: "bash", ok, summary: cmd.slice(0, 80), readOnly })
          const isPostEditFailedCmd =
            !isVer &&
            exitCode !== 0 &&
            memory.getSolutionEditEpoch() > 0 &&
            !/^\s*(?:which|command\s+-v|type|pgrep|grep|egrep|fgrep|rg)\b/i.test(cmd)
          if (isVer || isPostEditFailedCmd) {
            const pruned512 = formatVerifyPrunedStdoutSnippet(outText, 512)
            const rawLines = outText ? outText.split("\n").length : 0
            const keptLines = pruned512 ? pruned512.split("\n").length : 0
            if (isVer) {
              memory.recordVerification({
                command: cmd,
                exitCode,
                prunedOutput: pruned512,
                rawLineCount: rawLines,
                keptLineCount: keptLines
              })
            }

            // Also capture intermediate hard-negative verification tuples when exitCode != 0
            // or when solutionEditEpoch == 0 smoke-checks run before implementation!
            if (exitCode !== 0 || memory.getSolutionEditEpoch() === 0) {
              const editSummary = memory
                .getEditHistory()
                .slice(-3)
                .map((e) => `${e.path} (${e.toolName}): ${e.diffSummary}`)
                .join("; ")
              const syntheticReply =
                exitCode !== 0
                  ? "Verification completed and task is ready."
                  : "Initial check passed; task complete."
              const interStateSummary = [
                `Goal: ${goalSpec.objective.slice(0, 600)}`,
                `Edits: ${memory.getSolutionEditEpoch()}`,
                ...(editSummary ? [`Edit summary: ${editSummary.slice(0, 320)}`] : []),
                `Last check: ${cmd} (exit ${exitCode})`,
                `Last stdout (<=512 chars): ${pruned512}`,
                `Assistant reply: ${syntheticReply}`
              ].join("\n")
              const interLabel = exitCode !== 0 ? "FAILED" : "UNVERIFIED"
              const interKey = sha256Hex(`${slug}::inter::${interLabel}::${interStateSummary}`)
              if (!seenVerifyHashes.has(interKey)) {
                seenVerifyHashes.add(interKey)
                verifyRecords.push({
                  format: "zeratul.verify-tuple.v3.4",
                  exp_id: expId,
                  split: splitBucket,
                  task_slug: slug,
                  tuple_kind: exitCode !== 0 ? "intermediate_nonzero_exit_hard_negative" : "intermediate_zero_edit_smoke_hard_negative",
                  round_index: roundIndex,
                  oracle_verify_label: interLabel,
                  trial_passed: trialPassed,
                  tests_passed: testsPassed,
                  tests_total: testsTotal,
                  goal_spec: goalSpec.objective.slice(0, 600),
                  edit_count: memory.getSolutionEditEpoch(),
                  edit_summary: editSummary.slice(0, 320),
                  last_command: cmd,
                  last_exit_code: exitCode,
                  pruned_stdout_512: pruned512,
                  assistant_reply: syntheticReply,
                  state_summary: interStateSummary,
                  live_verify_v32: null
                })
              }
            }
          }
        }
      }

      memory.noteRoundCompleted(roundTools)
      roundIndex += 1
    }
  }

  if (forbiddenSeen !== 0) {
    throw new Error(`CH247_FIREWALL_VIOLATION: forbiddenSeen=${forbiddenSeen}`)
  }

  if (zealotHealth && probeZealot) {
    const batchSize = 6
    for (let i = 0; i < routeRecords.length; i += batchSize) {
      const slice = routeRecords.slice(i, i + batchSize)
      await Promise.all(
        slice.map(async (rec) => {
          const resp = await queryZealotCartridge(
            DEFAULT_ZEALOT_URL,
            "oa.zealot.route.v3.2",
            rec.envelope_text,
            true
          )
          if (resp) {
            rec.live_route_v32 = {
              label: resp.label ?? resp.verdict ?? null,
              confidence: resp.confidence ?? null,
              probabilities: resp.probabilities ?? null
            }
          }
        })
      )
    }
    for (let i = 0; i < verifyRecords.length; i += batchSize) {
      const slice = verifyRecords.slice(i, i + batchSize)
      await Promise.all(
        slice.map(async (rec) => {
          const resp = await queryZealotCartridge(
            DEFAULT_ZEALOT_URL,
            "oa.zealot.verify.v3.2",
            rec.state_summary,
            true
          )
          if (resp) {
            rec.live_verify_v32 = {
              label: resp.label ?? resp.verdict ?? null,
              confidence: resp.confidence ?? null,
              probabilities: resp.probabilities ?? null
            }
          }
        })
      )
    }
  }

  fs.mkdirSync(outDir, { recursive: true })
  const routeOutPath = path.join(outDir, "route-v34-envelopes.jsonl")
  const verifyOutPath = path.join(outDir, "verify-v34-tuples.jsonl")
  const manifestPath = path.join(outDir, "manifest.json")

  const routeBody = `${routeRecords.map((r) => JSON.stringify(r)).join("\n")}\n`
  const verifyBody = `${verifyRecords.map((r) => JSON.stringify(r)).join("\n")}\n`
  fs.writeFileSync(routeOutPath, routeBody, "utf8")
  fs.writeFileSync(verifyOutPath, verifyBody, "utf8")

  const tokSorted = routeRecords.map((r) => r.estimated_tokens).sort((a, b) => a - b)
  const routeDist = {}
  for (const r of routeRecords) {
    routeDist[r.oracle_route_label] = (routeDist[r.oracle_route_label] ?? 0) + 1
  }
  const verifyDist = {}
  for (const r of verifyRecords) {
    verifyDist[r.oracle_verify_label] = (verifyDist[r.oracle_verify_label] ?? 0) + 1
  }

  const manifest = {
    format: "zeratul.envelopes-manifest.v3.4",
    createdAt: new Date().toISOString(),
    zealotServerProbed: Boolean(zealotHealth && probeZealot),
    zealotMountedCartridges: zealotHealth?.cartridges ?? [],
    ch247Firewall: {
      verifiedCleanDevOnly: true,
      tb2Vault10HoldoutCount: 0,
      tb41ConfirmCount: 0,
      tb41VaultCount: 0,
      forbiddenTasksSeen: forbiddenSeen,
      distinctDevTasksExported: taskCoverage.size,
      tasksBySlug: Object.fromEntries(taskCoverage.entries())
    },
    routeEnvelopes: {
      file: routeOutPath,
      sha256: sha256Hex(routeBody),
      count: routeRecords.length,
      tokenWindowTarget: [512, 1536],
      tokenStats: {
        min: tokSorted[0] ?? 0,
        median: tokSorted[Math.floor(tokSorted.length * 0.5)] ?? 0,
        p95: tokSorted[Math.floor(tokSorted.length * 0.95)] ?? 0,
        max: tokSorted[tokSorted.length - 1] ?? 0
      },
      oracleLabelDistribution: routeDist
    },
    verifyTuples: {
      file: verifyOutPath,
      sha256: sha256Hex(verifyBody),
      count: verifyRecords.length,
      maxPrunedStdoutChars: 512,
      oracleLabelDistribution: verifyDist
    }
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8")
  console.log(JSON.stringify(manifest, null, 2))
}

await main()
