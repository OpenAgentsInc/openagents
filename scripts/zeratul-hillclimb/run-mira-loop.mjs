#!/usr/bin/env node
/**
 * Zeratul Mira-Only Autonomous Golden-Trace Hillclimber (`scripts/zeratul-hillclimb/run-mira-loop.mjs`).
 *
 * Canonical spec:
 *   `docs/psionic/2026-12-29-zeratul-golden-trace-contract-and-auto-hillclimb-spec.md` (Wave GTC-3, #15170).
 *
 * Hardware Isolation Law:
 *   - Fails closed if invoked for a live sweep on macOS (`process.platform === "darwin"`)
 *     unless `--dry-run`, `--remote-mira`, `--reanchor`, or `--export-hard-negatives` is passed.
 *   - `--remote-mira` syncs `origin/main` (or `--ref <ref>`) into a clean temp worktree on Thelio Mira
 *     (`100.118.76.123`), executes inside `oa-gpu-lease run-high` with hard per-task timeouts, pulls
 *     the verified JSON receipt back, and removes the remote temp worktree.
 *   - Prices all third-party cloud tokens strictly at published vendor GA On-Demand list rates
 *     (`Neon` $3.00/$0.15/$15.00, `Carbon` $4.00/$0.20/$20.00, `Helium` $1.50/$0.075/$7.50 per 1M).
 *   - Routes 100% Google/Gemini cloud inference strictly through `https://openagents.com/api/v1`.
 */
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import {
  MIRA_DEFAULT_HOST,
  MIRA_RECEIPT_SCHEMA_ID,
  NEGATIVE_LEDGER_SCHEMA_ID,
  OPENAGENTS_CLOUD_API_BASE,
  appendNegativeLedgerEntry,
  assertMiraHardwareAllowed,
  assertOpenAgentsApiUrl,
  computeCandidateKey,
  evaluatePairedAbbaPromotion,
  exportHardNegativesAtifV2,
  goldenEntryToTaskSpec,
  isCandidateRejected,
  loadDayToDaySlice,
  loadFuckedRunsCorpus,
  loadGoldenCorpus,
  loadJsonlFile,
  loadNegativeLedger,
  parseExecutionEventsToContract,
  runReAnchorThresholdSweep,
  summarizeClusterDiagnosis
} from "./hillclimbCore.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")

const HELP_TEXT = [
  "run-mira-loop.mjs — Zeratul Mira-Only Autonomous Golden-Trace Hillclimber (#15170)",
  "",
  "Usage:",
  "  node scripts/zeratul-hillclimb/run-mira-loop.mjs [options]",
  "",
  "Modes:",
  "  --dry-run                     Validate corpus, contract, ABBA gate, and ledger offline (macOS-safe)",
  "  --remote-mira                 Dispatch live sweep to Thelio Mira (100.118.76.123) inside oa-gpu-lease run-high",
  "  --reanchor                    Run $0 5-fold group-CV over trace decisions -> DecisionSettingsArtifactV1 JSON",
  "  --export-hard-negatives       Export clean-room secret-redacted ATIF-v2.0 hard negatives JSONL",
  "  --mode <baseline|abba>        Live Mira sweep mode (default: baseline)",
  "",
  "Options:",
  "  --corpus <path>               Golden trace corpus JSONL (default: evals/golden-traces/corpus.jsonl)",
  "  --fucked <path>               Fucked runs corpus JSONL (default: evals/fucked-runs/corpus.jsonl)",
  "  --include-daytoday            Include DayToDay-24 slice alongside golden corpus",
  "  --daytoday-track <A..F>       Filter DayToDay-24 track",
  "  --daytoday-limit <n>          Limit DayToDay-24 tasks (default: 4)",
  "  --only <id1,id2>              Comma-separated task ID filter",
  "  --executor <auto|z1|psionic-code>  Executor backend (default: auto)",
  "  --cloud-model <id>            S2 cloud model via OpenAgents API (default: google/gemini-4-neon)",
  "  --api-base <url>              OpenAgents API base (default: https://openagents.com/api/v1)",
  "  --timeout <sec>               Hard per-task timeout in seconds (default: 90)",
  "  --max-rounds <n>              Max local S1 rounds per turn (default: 8)",
  "  --out <path>                  Output receipt JSON path",
  "  --ledger <path>               Negative ledger JSONL path (default: evals/golden-traces/negative_ledger.jsonl)",
  "  --traces <path>               Input trace decisions JSONL for --reanchor",
  "  --reanchor-out <path>         Output DecisionSettingsArtifactV1 JSON path",
  "  --hard-neg-out <path>         Output ATIF-v2.0 hard-negatives JSONL path",
  "  --mira-host <ip|host>         Mira SSH target (default: 100.118.76.123)",
  "  --ref <git-ref>               Git ref to check out on Mira (default: origin/main)",
  "  --hypothesis <text>           Candidate hypothesis string for ABBA negative-ledger key",
  "  -h, --help                    Show help"
].join("\n")

function parseCliArgs(argv) {
  const opts = {
    help: false,
    dryRun: false,
    remoteMira: false,
    reanchor: false,
    exportHardNegatives: false,
    mode: "baseline",
    corpus: path.join(REPO_ROOT, "evals/golden-traces/corpus.jsonl"),
    fucked: path.join(REPO_ROOT, "evals/fucked-runs/corpus.jsonl"),
    ledger: path.join(REPO_ROOT, "evals/golden-traces/negative_ledger.jsonl"),
    includeDaytoday: false,
    daytodayTrack: undefined,
    daytodayLimit: 4,
    only: undefined,
    executor: "auto",
    cloudModel: "google/gemini-4-neon",
    apiBase: process.env.OPENAGENTS_API_BASE || OPENAGENTS_CLOUD_API_BASE,
    timeoutSec: 90,
    maxRounds: 8,
    out: undefined,
    traces: undefined,
    reanchorOut: undefined,
    hardNegOut: path.join(REPO_ROOT, "evals/zealot-gate/hard-negatives.atif.jsonl"),
    miraHost: process.env.OA_MIRA_HOST || MIRA_DEFAULT_HOST,
    ref: "origin/main",
    hypothesis: "candidate-patch",
    zealotUrl: process.env.Z1_ZEALOT_URL || "http://127.0.0.1:8094",
    dragoonUrl: process.env.Z1_DRAGOON_URL || "http://127.0.0.1:8095",
    fillerUrl: process.env.Z1_FILLER_URL || "http://127.0.0.1:8093"
  }

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "-h" || a === "--help") opts.help = true
    else if (a === "--dry-run") opts.dryRun = true
    else if (a === "--remote-mira") opts.remoteMira = true
    else if (a === "--reanchor") opts.reanchor = true
    else if (a === "--export-hard-negatives") opts.exportHardNegatives = true
    else if (a === "--include-daytoday") opts.includeDaytoday = true
    else if (a === "--mode" && argv[i + 1]) opts.mode = argv[++i]
    else if (a === "--corpus" && argv[i + 1]) opts.corpus = path.resolve(argv[++i])
    else if (a === "--fucked" && argv[i + 1]) opts.fucked = path.resolve(argv[++i])
    else if (a === "--ledger" && argv[i + 1]) opts.ledger = path.resolve(argv[++i])
    else if (a === "--daytoday-track" && argv[i + 1]) opts.daytodayTrack = argv[++i]
    else if (a === "--daytoday-limit" && argv[i + 1]) opts.daytodayLimit = Number.parseInt(argv[++i], 10) || 4
    else if (a === "--only" && argv[i + 1]) opts.only = argv[++i].split(",").map((s) => s.trim()).filter(Boolean)
    else if (a === "--executor" && argv[i + 1]) opts.executor = argv[++i]
    else if (a === "--cloud-model" && argv[i + 1]) opts.cloudModel = argv[++i]
    else if (a === "--api-base" && argv[i + 1]) opts.apiBase = argv[++i]
    else if (a === "--timeout" && argv[i + 1]) opts.timeoutSec = Math.max(10, Number.parseInt(argv[++i], 10) || 90)
    else if (a === "--max-rounds" && argv[i + 1]) opts.maxRounds = Math.max(1, Number.parseInt(argv[++i], 10) || 8)
    else if (a === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i])
    else if (a === "--traces" && argv[i + 1]) opts.traces = path.resolve(argv[++i])
    else if (a === "--reanchor-out" && argv[i + 1]) opts.reanchorOut = path.resolve(argv[++i])
    else if (a === "--hard-neg-out" && argv[i + 1]) opts.hardNegOut = path.resolve(argv[++i])
    else if (a === "--mira-host" && argv[i + 1]) opts.miraHost = argv[++i]
    else if (a === "--ref" && argv[i + 1]) opts.ref = argv[++i]
    else if (a === "--hypothesis" && argv[i + 1]) opts.hypothesis = argv[++i]
    else if (a === "--zealot-url" && argv[i + 1]) opts.zealotUrl = argv[++i]
    else if (a === "--dragoon-url" && argv[i + 1]) opts.dragoonUrl = argv[++i]
    else if (a === "--filler-url" && argv[i + 1]) opts.fillerUrl = argv[++i]
    else throw new Error(`Unknown CLI argument: ${a}`)
  }
  return opts
}

function getRepoCommitShort() {
  try {
    return execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim()
  } catch {
    return "unknown"
  }
}

async function probeServiceHealth(url, suffix = "/health") {
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}${suffix}`, {
      signal: AbortSignal.timeout(2_500)
    })
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      // non-json response
    }
    return { ok: res.ok, status: res.status, body: json ?? text.slice(0, 120) }
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) }
  }
}

function collectTasks(opts) {
  const golden = loadGoldenCorpus(opts.corpus).map(goldenEntryToTaskSpec)
  const daytoday = opts.includeDaytoday
    ? loadDayToDaySlice(path.join(REPO_ROOT, "evals/day-to-day/daytoday-24.json"), {
        track: opts.daytodayTrack,
        limit: opts.daytodayLimit
      })
    : []
  let tasks = [...golden, ...daytoday]
  if (opts.only && opts.only.length > 0) {
    const allow = new Set(opts.only)
    tasks = tasks.filter((t) => allow.has(t.id))
  }
  return tasks
}

function runSingleLiveTask(task, opts, envOverrides = {}) {
  const useZ1 =
    opts.executor === "z1" ||
    (opts.executor === "auto" && task.expectedMode === "local_s1")

  const taskCwd = path.resolve(REPO_ROOT, task.cwdRel || ".")
  const t0 = Date.now()
  let cmd = process.execPath
  let args
  let defaultModel

  if (useZ1) {
    const z1Bin = path.join(REPO_ROOT, "scripts/zeratul-s1-cli/bin/z1.mjs")
    args = [
      z1Bin,
      "--json",
      "--trace",
      "--max-rounds",
      String(opts.maxRounds),
      "--cwd",
      taskCwd,
      task.prompt
    ]
    defaultModel = "psionic/zeratul"
  } else {
    const cliPath = path.join(REPO_ROOT, "apps/psionic-code/src/cli.ts")
    const isS2 = task.expectedMode === "escalated_s2"
    defaultModel = "psionic/zeratul"
    const hasBun = spawnSync("which", ["bun"], { stdio: "ignore" }).status === 0
    if (isS2 && hasBun) {
      cmd = "bun"
      args = [
        "--conditions=psionic-cloud",
        "--define",
        "__PSIONIC_FEATURE_CLOUD__=true",
        cliPath,
        "--standalone",
        "-p",
        task.prompt,
        "--model",
        defaultModel,
        "--mode",
        "auto",
        "--cwd",
        taskCwd,
        "--json"
      ]
    } else {
      args = [
        ...(isS2
          ? [
              "--conditions=psionic-cloud",
              "--import",
              "data:text/javascript,globalThis.__PSIONIC_FEATURE_CLOUD__=true"
            ]
          : []),
        cliPath,
        "--standalone",
        "-p",
        task.prompt,
        "--model",
        defaultModel,
        "--mode",
        isS2 ? "auto" : "local",
        "--cwd",
        taskCwd,
        "--json"
      ]
    }
  }

  // Strip any direct Google API keys so inference strictly routes through OpenAgents API
  const cleanEnv = { ...process.env, ...envOverrides }
  delete cleanEnv.GEMINI_API_KEY
  delete cleanEnv.GOOGLE_API_KEY

  const res = spawnSync(cmd, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: opts.timeoutSec * 1000,
    maxBuffer: 16 * 1024 * 1024,
    env: {
      ...cleanEnv,
      SSH_CONNECTION: "1",
      PSIONIC_CODE_DISABLE_MEMORY: "1",
      OPENAGENTS_API_BASE: opts.apiBase,
      Z1_ZEALOT_URL: opts.zealotUrl,
      Z1_DRAGOON_URL: opts.dragoonUrl,
      Z1_FILLER_URL: opts.fillerUrl,
      OA_DRAGOON_BASE_URL: opts.dragoonUrl
    }
  })

  const wallMs = Date.now() - t0
  const timedOut = res.error?.code === "ETIMEDOUT" || res.signal === "SIGTERM"
  const exitCode = timedOut ? 124 : (res.status ?? 1)
  const parsed = parseExecutionEventsToContract({
    task,
    stdout: res.stdout || "",
    wallMs,
    repoRoot: REPO_ROOT,
    defaultModel: task.expectedMode === "escalated_s2" ? opts.cloudModel : defaultModel,
    exitCode
  })

  return {
    taskId: task.id,
    source: task.source,
    executor: useZ1 ? "z1" : "psionic-code",
    expectedMode: task.expectedMode,
    exitCode,
    timedOut,
    wallMs,
    verifierPassed: parsed.verifierPassed,
    missingSubstrings: parsed.missingSubstrings,
    missingExpectedFiles: parsed.missingExpectedFiles,
    wmPeakTokens: parsed.contractInput.wmPeakTokens ?? 0,
    localToolP95Ms: parsed.contractInput.localToolP95Ms ?? 0,
    s1LatencyMs: parsed.contractInput.s1LatencyMs ?? 0,
    rounds: parsed.contractInput.rounds ?? 1,
    zone12Coverage: parsed.contractInput.zone12Coverage ?? 0,
    gaCostUsd: parsed.contractInput.gaCostUsd ?? 0,
    falseAnswerStops: parsed.contractInput.falseAnswerStops ?? 0,
    contract: parsed.contract,
    actionRounds: parsed.actionRounds,
    blockedDuplicates: parsed.blockedDuplicates,
    stderrTail: (res.stderr || "").trim().slice(-300)
  }
}

function runDryRun(opts) {
  const tasks = collectTasks(opts)
  const fuckedRuns = loadFuckedRunsCorpus(opts.fucked, { openOnly: true })
  const ledger = loadNegativeLedger(opts.ledger)

  const simulatedTrials = tasks.map((task) => {
    const base = task.baselineContract
    const contractInput = {
      mode: task.expectedMode,
      wmPeakTokens: base?.wmPeakTokens ?? 2_400,
      rawToolDumpBytes: 0,
      s1LatencyMs: 65,
      localToolP95Ms: 40,
      ttftMs: task.expectedMode === "escalated_s2" ? 1_600 : 600,
      totalMs: base?.wallMs ?? 6_000,
      rounds: task.expectedMode === "escalated_s2" ? 4 : 3,
      cacheHitPct: task.expectedMode === "escalated_s2" ? 80 : 70,
      zone12Coverage: task.expectedMode === "local_s1" ? 0.65 : 0.5,
      verifyLabel: "VERIFIED",
      gaCostUsd: base?.gaCostUsd ?? 0,
      taskBudgetUsd: task.taskBudgetUsd,
      verifierPassed: true
    }
    const parsed = parseExecutionEventsToContract({
      task,
      stdout: `${JSON.stringify({
        type: "done",
        ok: true,
        rounds: contractInput.rounds,
        totalMs: contractInput.totalMs,
        s1Ms: contractInput.s1LatencyMs,
        wmTokens: contractInput.wmPeakTokens,
        answer: [...task.requiredSubstrings, ...task.expectedFiles].join(" ")
      })}\n`,
      wallMs: contractInput.totalMs,
      repoRoot: REPO_ROOT,
      defaultModel: task.expectedMode === "escalated_s2" ? opts.cloudModel : "psionic/zeratul",
      exitCode: 0
    })
    return {
      taskId: task.id,
      isGolden: task.source === "golden_trace",
      contract: parsed.contract,
      gaCostUsd: base?.gaCostUsd ?? 0,
      falseAnswerStops: 0,
      verifierPassed: parsed.verifierPassed
    }
  })

  const abbaCheck = evaluatePairedAbbaPromotion({
    ctl1: { label: "ctl_1", trials: simulatedTrials },
    cand: { label: "cand", trials: simulatedTrials },
    ctl2: { label: "ctl_2", trials: simulatedTrials }
  })
  const diagnosis = summarizeClusterDiagnosis(simulatedTrials)

  const summary = {
    schema: MIRA_RECEIPT_SCHEMA_ID,
    mode: "dry_run",
    platform: process.platform,
    hostname: os.hostname(),
    repoCommit: getRepoCommitShort(),
    apiBase: opts.apiBase,
    tasksLoaded: tasks.length,
    openFuckedRuns: fuckedRuns.length,
    negativeLedgerEntries: ledger.length,
    abbaNoOpPromoted: abbaCheck.promoted,
    diagnosis,
    trials: simulatedTrials.map((t) => ({
      taskId: t.taskId,
      gatesPassed: t.contract.gatesPassed,
      ceilingScore: t.contract.ceilingScore,
      inferredBucket: t.contract.inferredBucket ?? null
    }))
  }

  console.log(JSON.stringify(summary, null, 2))
}

function runReAnchorLane(opts) {
  if (!opts.traces) {
    throw new Error("--reanchor requires --traces <path.jsonl>")
  }
  const observations = loadJsonlFile(opts.traces)
  const result = runReAnchorThresholdSweep({ observations })
  if (opts.reanchorOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.reanchorOut)), { recursive: true })
    fs.writeFileSync(opts.reanchorOut, `${JSON.stringify(result.artifact, null, 2)}\n`, "utf8")
  }
  console.log(
    JSON.stringify(
      {
        mode: "reanchor",
        accepted: result.accepted,
        reason: result.reason,
        folds: result.folds,
        tasks: result.tasks,
        observations: result.observations,
        baselineThresholds: result.baselineThresholds,
        bestThresholds: result.bestThresholds,
        cvBefore: result.cvBefore,
        cvAfter: result.cvAfter,
        artifactDigest: result.artifact.artifactDigest,
        written: opts.reanchorOut ?? null
      },
      null,
      2
    )
  )
}

function runExportHardNegativesLane(opts) {
  const fuckedRuns = loadFuckedRunsCorpus(opts.fucked)
  const exported = exportHardNegativesAtifV2({ fuckedRuns })
  if (opts.hardNegOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.hardNegOut)), { recursive: true })
    fs.writeFileSync(opts.hardNegOut, exported.jsonl, "utf8")
  }
  console.log(
    JSON.stringify(
      {
        mode: "export_hard_negatives",
        exportedCount: exported.exportedCount,
        skippedNonTargetBucket: exported.skippedNonTargetBucket,
        skippedAnthropicProvenance: exported.skippedAnthropicProvenance,
        digestSha256: exported.digestSha256,
        written: opts.hardNegOut ?? null
      },
      null,
      2
    )
  )
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`
}

function dispatchRemoteMira(opts) {
  const ts = Date.now()
  const remoteWt = `/tmp/oa-hillclimb-mira-${ts}`
  const remoteReceipt = `/tmp/oa-hillclimb-receipt-${ts}.json`

  const remoteFlags = [
    "--mode",
    opts.mode,
    "--executor",
    opts.executor,
    "--timeout",
    String(opts.timeoutSec),
    "--max-rounds",
    String(opts.maxRounds),
    "--out",
    remoteReceipt
  ]
  if (opts.only && opts.only.length > 0) {
    remoteFlags.push("--only", opts.only.join(","))
  }
  if (opts.includeDaytoday) {
    remoteFlags.push("--include-daytoday", "--daytoday-limit", String(opts.daytodayLimit))
    if (opts.daytodayTrack) remoteFlags.push("--daytoday-track", opts.daytodayTrack)
  }

  // Sync clean temp worktree on Mira, serialize via flock, wrap in oa-gpu-lease run-high
  // while preserving any live sibling preempt lock, and always clean up worktree on EXIT.
  const remoteScript = [
    "set -euo pipefail",
    'export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin"',
    "export SSH_CONNECTION=1",
    "export PSIONIC_CODE_DISABLE_MEMORY=1",
    `REMOTE_WT=${shellQuote(remoteWt)}`,
    `REMOTE_RECEIPT=${shellQuote(remoteReceipt)}`,
    `REF=${shellQuote(opts.ref)}`,
    'BASE_REPO="$HOME/work/openagents"',
    'PREEMPT_BAK=""',
    'if [ -f /tmp/openagents-gpu-preempt.lock ]; then PREEMPT_BAK=$(cat /tmp/openagents-gpu-preempt.lock); fi',
    'cleanup() {',
    '  git -C "$BASE_REPO" worktree remove --force "$REMOTE_WT" >/dev/null 2>&1 || rm -rf "$REMOTE_WT"',
    '  if [ -n "$PREEMPT_BAK" ]; then',
    '    old_pid=$(printf "%s\n" "$PREEMPT_BAK" | awk -F= "/^pid=/{print \\$2}")',
    '    if [ -n "$old_pid" ] && [ "$old_pid" -gt 0 ] && kill -0 "$old_pid" 2>/dev/null; then',
    '      printf "%s\n" "$PREEMPT_BAK" > /tmp/openagents-gpu-preempt.lock',
    '    fi',
    '  fi',
    '}',
    "trap cleanup EXIT",
    'git -C "$BASE_REPO" fetch origin main --quiet',
    'git -C "$BASE_REPO" worktree add --detach "$REMOTE_WT" "$REF" >/dev/null',
    'for rel in node_modules packages/agent/node_modules packages/shared/node_modules apps/psionic-code/node_modules; do',
    '  if [ -d "$BASE_REPO/$rel" ] && [ ! -e "$REMOTE_WT/$rel" ]; then',
    '    mkdir -p "$(dirname "$REMOTE_WT/$rel")"',
    '    ln -s "$BASE_REPO/$rel" "$REMOTE_WT/$rel"',
    '  fi',
    'done',
    `cd "$REMOTE_WT"`,
    `flock -w 3600 /tmp/oa-zeratul-hillclimb.flock oa-gpu-lease run-high timeout ${opts.timeoutSec * 12} node scripts/zeratul-hillclimb/run-mira-loop.mjs ${remoteFlags.map(shellQuote).join(" ")}`,
    'echo "===MIRA_RECEIPT_BEGIN==="',
    'cat "$REMOTE_RECEIPT"',
    'echo "===MIRA_RECEIPT_END==="',
    'rm -f "$REMOTE_RECEIPT"'
  ].join("\n")

  const sshRes = spawnSync(
    "ssh",
    ["-o", "ConnectTimeout=10", "-o", "BatchMode=yes", opts.miraHost, "bash", "-s"],
    {
      input: remoteScript,
      encoding: "utf8",
      timeout: Math.max(180_000, opts.timeoutSec * 12 * 1000 + 30_000),
      maxBuffer: 32 * 1024 * 1024
    }
  )

  if (sshRes.status !== 0) {
    process.stderr.write(sshRes.stderr || "")
    process.stderr.write(sshRes.stdout || "")
    throw new Error(`Remote Mira dispatch failed (exit=${sshRes.status ?? "timeout"})`)
  }

  const outText = sshRes.stdout || ""
  const beginMarker = "===MIRA_RECEIPT_BEGIN==="
  const endMarker = "===MIRA_RECEIPT_END==="
  const bIdx = outText.indexOf(beginMarker)
  const eIdx = outText.indexOf(endMarker)
  if (bIdx < 0 || eIdx < 0 || eIdx <= bIdx) {
    process.stdout.write(outText)
    throw new Error("Remote Mira dispatch completed but receipt markers were missing")
  }
  const receiptJson = outText.slice(bIdx + beginMarker.length, eIdx).trim()
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true })
    fs.writeFileSync(opts.out, `${receiptJson}\n`, "utf8")
  }
  console.log(receiptJson)
}

async function runLiveMiraSweep(opts) {
  const [fillerHealth, zealotHealth, dragoonHealth] = await Promise.all([
    probeServiceHealth(opts.fillerUrl, "/health"),
    probeServiceHealth(opts.zealotUrl, "/health"),
    probeServiceHealth(opts.dragoonUrl, "/health")
  ])

  const tasks = collectTasks(opts)
  if (tasks.length === 0) {
    throw new Error("No tasks matched corpus/filter selection.")
  }

  const runPass = (label, envOverrides = {}) => {
    const trials = []
    for (const task of tasks) {
      const trial = runSingleLiveTask(task, opts, envOverrides)
      trials.push(trial)
    }
    return { label, trials }
  }

  const repoCommit = getRepoCommitShort()
  const startedAt = new Date().toISOString()

  if (opts.mode === "abba") {
    const ledger = loadNegativeLedger(opts.ledger)
    const candidateKey = computeCandidateKey({
      bucket: "reanchor_threshold",
      hypothesis: opts.hypothesis,
      targetFiles: []
    })
    if (isCandidateRejected(ledger, candidateKey)) {
      console.log(
        JSON.stringify(
          {
            schema: MIRA_RECEIPT_SCHEMA_ID,
            mode: "abba",
            skipped: true,
            reason: `Candidate ${candidateKey} already rejected in negative_ledger.jsonl`
          },
          null,
          2
        )
      )
      return
    }

    const ctl1 = runPass("ctl_1")
    const cand = runPass("cand")
    const ctl2 = runPass("ctl_2")

    const decision = evaluatePairedAbbaPromotion({
      ctl1: {
        label: "ctl_1",
        trials: ctl1.trials.map((t) => ({
          taskId: t.taskId,
          isGolden: t.source === "golden_trace",
          contract: t.contract,
          gaCostUsd: t.gaCostUsd,
          falseAnswerStops: t.falseAnswerStops,
          verifierPassed: t.verifierPassed,
          wallMs: t.wallMs
        }))
      },
      cand: {
        label: "cand",
        trials: cand.trials.map((t) => ({
          taskId: t.taskId,
          isGolden: t.source === "golden_trace",
          contract: t.contract,
          gaCostUsd: t.gaCostUsd,
          falseAnswerStops: t.falseAnswerStops,
          verifierPassed: t.verifierPassed,
          wallMs: t.wallMs
        }))
      },
      ctl2: {
        label: "ctl_2",
        trials: ctl2.trials.map((t) => ({
          taskId: t.taskId,
          isGolden: t.source === "golden_trace",
          contract: t.contract,
          gaCostUsd: t.gaCostUsd,
          falseAnswerStops: t.falseAnswerStops,
          verifierPassed: t.verifierPassed,
          wallMs: t.wallMs
        }))
      }
    })

    if (!decision.promoted) {
      const diag = summarizeClusterDiagnosis(cand.trials)
      appendNegativeLedgerEntry(opts.ledger, {
        schema: NEGATIVE_LEDGER_SCHEMA_ID,
        recordedAt: new Date().toISOString(),
        candidateKey,
        bucket: diag.topBucket ?? "harness_bug",
        hypothesis: opts.hypothesis,
        targetFiles: [],
        reasons: decision.reasons,
        abbaSummary: decision.metrics,
        host: os.hostname(),
        repoCommit
      })
    }

    const receipt = {
      schema: MIRA_RECEIPT_SCHEMA_ID,
      mode: "abba",
      recordedAt: new Date().toISOString(),
      startedAt,
      host: os.hostname(),
      platform: process.platform,
      arch: process.arch,
      repoCommit,
      pricingPolicy: "published_vendor_ga_on_demand_list_rates_only",
      apiBase: opts.apiBase,
      services: {
        filler8093: fillerHealth,
        zealot8094: zealotHealth,
        dragoon8095: dragoonHealth
      },
      candidateKey,
      abbaDecision: decision,
      passes: { ctl1: ctl1.trials, cand: cand.trials, ctl2: ctl2.trials }
    }
    const serialized = `${JSON.stringify(receipt, null, 2)}\n`
    if (opts.out) {
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true })
      fs.writeFileSync(opts.out, serialized, "utf8")
    }
    process.stdout.write(serialized)
    return
  }

  // Default: baseline sweep on Mira
  const baseline = runPass("ctl_1")
  const diagnosis = summarizeClusterDiagnosis(baseline.trials)
  const meanCeilingScore =
    baseline.trials.length > 0
      ? Number(
          (
            baseline.trials.reduce((a, t) => a + t.contract.ceilingScore, 0) / baseline.trials.length
          ).toFixed(2)
        )
      : 0
  const totalGaCostUsd = Number(
    baseline.trials.reduce((a, t) => a + t.gaCostUsd, 0).toFixed(6)
  )
  const allGatesPassedCount = baseline.trials.filter((t) => t.contract.passedAllGates).length

  const receipt = {
    schema: MIRA_RECEIPT_SCHEMA_ID,
    mode: "baseline",
    recordedAt: new Date().toISOString(),
    startedAt,
    host: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    repoCommit,
    pricingPolicy: "published_vendor_ga_on_demand_list_rates_only",
    apiBase: opts.apiBase,
    services: {
      filler8093: fillerHealth,
      zealot8094: zealotHealth,
      dragoon8095: dragoonHealth
    },
    summary: {
      tasksTotal: baseline.trials.length,
      allSixGatesPassed: allGatesPassedCount,
      meanCeilingScore,
      totalGaCostUsd,
      maxWmPeakTokens: Math.max(0, ...baseline.trials.map((t) => t.wmPeakTokens)),
      maxLocalToolP95Ms: Math.max(0, ...baseline.trials.map((t) => t.localToolP95Ms)),
      totalWallMs: baseline.trials.reduce((a, t) => a + t.wallMs, 0)
    },
    diagnosis,
    trials: baseline.trials
  }

  const serialized = `${JSON.stringify(receipt, null, 2)}\n`
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true })
    fs.writeFileSync(opts.out, serialized, "utf8")
  }
  process.stdout.write(serialized)
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(HELP_TEXT)
    return
  }

  assertOpenAgentsApiUrl(opts.apiBase)
  assertMiraHardwareAllowed({
    platform: process.platform,
    dryRun: opts.dryRun,
    remoteMira: opts.remoteMira,
    reanchor: opts.reanchor,
    exportHardNegatives: opts.exportHardNegatives
  })

  if (opts.dryRun) {
    runDryRun(opts)
    return
  }
  if (opts.reanchor) {
    runReAnchorLane(opts)
    return
  }
  if (opts.exportHardNegatives) {
    runExportHardNegativesLane(opts)
    return
  }
  if (opts.remoteMira) {
    dispatchRemoteMira(opts)
    return
  }

  await runLiveMiraSweep(opts)
}

main().catch((err) => {
  console.error(`[zeratul-hillclimb] ERROR: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
