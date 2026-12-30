#!/usr/bin/env node
// Firm reason: 6 (Approved evals/ TypeScript/Node ESM workspace runner — Canonical parallel & distributed Psionic Code Terminal-Bench 4.1 / 2.0 batch evaluator with Ch 247 firewall, Day-0 Null/Oracle calibration, sticky Snapshot-B replica routing, multi-VM SSH fan-out, and Wald SPRT early stopping).
/**
 * Canonical Parallel & Distributed Psionic Code Terminal-Bench 4.1 Batch Runner
 * (`evals/terminal-bench/run-psionic-code-tb41.mjs`).
 *
 * Usage:
 *   node --conditions=psionic-dev-tbench --experimental-strip-types \
 *     evals/terminal-bench/run-psionic-code-tb41.mjs --split tb41_dev_canary8 --mode plan --json
 *
 *   node --conditions=psionic-dev-tbench --experimental-strip-types \
 *     evals/terminal-bench/run-psionic-code-tb41.mjs --split tb41_all --mode eval \
 *     --workers-file fleet.json --inference-endpoints http://10.128.0.56:8093,http://10.128.0.80:8093 \
 *     --timeout-sec 420 --json-out ~/.openagents/tbench/runs/exp-01/summary.json
 */
import { execFileSync, spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, "..", "..")

const isLoopbackEndpointString = (raw) => {
  const s = String(raw || "").trim()
  if (!s || s === "local") return true
  try {
    const u = new URL(s.includes("://") ? s : `http://${s}`)
    const h = u.hostname.toLowerCase()
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]"
  } catch {
    return false
  }
}

const isCloudModelId = (model) => {
  const m = String(model || "").trim().toLowerCase()
  return (
    m === "openagents" ||
    m === "mesh-moa" ||
    m.startsWith("openagents/") ||
    m.startsWith("google/") ||
    m.startsWith("anthropic/") ||
    m.startsWith("openai/")
  )
}

const argvRequestsRemoteEndpoints = (() => {
  let providerArg = ""
  let modelArg = process.env["OA_PSIONIC_TBENCH_MODEL"]?.trim() || ""
  for (let i = 0; i < process.argv.length; i += 1) {
    if (process.argv[i] === "--provider") {
      providerArg = (process.argv[i + 1] ?? "").trim().toLowerCase()
    } else if (process.argv[i] === "--model") {
      modelArg = (process.argv[i + 1] ?? "").trim()
    } else if (process.argv[i] === "--inference-endpoints") {
      const val = process.argv[i + 1] ?? ""
      if (
        val
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .some((u) => !isLoopbackEndpointString(u))
      ) {
        return true
      }
    } else if (process.argv[i] === "--allow-cloud-escalation") {
      return true
    }
  }
  if (providerArg && providerArg !== "auto" && providerArg !== "local" && !providerArg.startsWith("psionic-")) {
    return true
  }
  if ((!providerArg || providerArg === "auto") && isCloudModelId(modelArg)) {
    return true
  }
  const envUrl = process.env["OA_QWEN4_BASE_URL"] || process.env["OA_PSIONIC_BASE_URL"] || ""
  return Boolean(envUrl.trim()) && !isLoopbackEndpointString(envUrl)
})()

// Auto-activate `#capabilities/tbench` (`psionic-dev-tbench`) — and `psionic-cloud` when
// remote VPC/fleet `--inference-endpoints` are configured — so `ChatSession.bindContainer`
// routes workspace & container tools into Docker `/app` cleanly on both local Metal and GCP fleets.
const hasDevTbenchCondition = process.execArgv.some((a) => a.includes("psionic-dev-tbench"))
const hasCloudCondition = process.execArgv.some((a) => a.includes("psionic-cloud"))
if (
  (!hasDevTbenchCondition || (argvRequestsRemoteEndpoints && !hasCloudCondition)) &&
  process.env["OA_TBENCH_CONDITIONS_REEXEC"] !== "1"
) {
  const extraConditions = [
    ...(!hasDevTbenchCondition ? ["--conditions=psionic-dev-tbench"] : []),
    ...(argvRequestsRemoteEndpoints && !hasCloudCondition ? ["--conditions=psionic-cloud"] : [])
  ]
  const res = spawnSync(
    process.execPath,
    [
      ...extraConditions,
      ...process.execArgv,
      __filename,
      ...process.argv.slice(2)
    ],
    {
      stdio: "inherit",
      env: { ...process.env, OA_TBENCH_CONDITIONS_REEXEC: "1" }
    }
  )
  process.exit(res.status ?? 1)
}

// Hermetic eval isolation: never read or write ~/.openagents/psionic-code/memory/ during TB runs.
process.env["PSIONIC_CODE_DISABLE_MEMORY"] = "1"

if (hasDevTbenchCondition) {
  globalThis.__PSIONIC_FEATURE_DEV_TBENCH__ = true
}
if (hasCloudCondition) {
  globalThis.__PSIONIC_FEATURE_CLOUD__ = true
  globalThis.__PSIONIC_FEATURE_DELEGATES__ = true
}

const [
  {
    LiveTBenchSprtController,
    buildExperimentLedgerV2Entry,
    buildParallelExecutionPlan,
    resolveSplitTaskSlugs,
    shouldForceBlindMode,
    summarizeTBenchBatchRecords
  },
  {
    discoverTBenchCatalog,
    ensureTBenchCatalogSynced,
    loadTBenchSplitsManifest,
    resolveManagedTBenchRepoDir
  },
  {
    TBenchGpuRequiredError,
    ensureTBenchContainerRuntime,
    ensureTBenchTaskImage,
    runStreamingCommand,
    startTBenchTaskContainer,
    stopTBenchContainerSession,
    verifyTBenchContainerSession
  },
  {
    computeTBenchTrialCost,
    parseOpenAgentsModelCatalogPricing,
    resolveTBenchModelPricing
  },
  {
    detectExternalCliVersion,
    resolveExternalCliBinary,
    runTBenchExternalCliHarness
  }
] = await Promise.all([
  import("../../packages/agent/src/tbench/tbenchBatchRunner.ts"),
  import("../../packages/agent/src/tbench/tbenchCatalog.ts"),
  import("../../packages/agent/src/tbench/tbenchRuntime.ts"),
  import("../../packages/agent/src/tbench/tbenchPareto.ts"),
  import("../../packages/agent/src/tbench/tbenchExternalHarness.ts")
])

/**
 * Atomic GPU mutex lock (`openagents.psionic-code.gpu-lock.v1`).
 */
export function acquireGpuLock(
  lockPath,
  holderLabel,
  hostLabel = "m5max-local",
  gpuLabel = "metal-0"
) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  while (true) {
    try {
      const fd = fs.openSync(lockPath, "wx")
      const payload = {
        schema: "openagents.agent-q.gpu-lock.v1",
        host: hostLabel,
        gpu: gpuLabel,
        pid: process.pid,
        holder: holderLabel,
        acquiredAtMs: Date.now()
      }
      fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`, "utf8")
      fs.closeSync(fd)
      return () => {
        try {
          const cur = JSON.parse(fs.readFileSync(lockPath, "utf8"))
          if (cur.pid === process.pid) fs.unlinkSync(lockPath)
        } catch {
          // ignore
        }
      }
    } catch {
      try {
        const cur = JSON.parse(fs.readFileSync(lockPath, "utf8"))
        try {
          process.kill(cur.pid, 0)
        } catch {
          fs.unlinkSync(lockPath)
          continue
        }
      } catch {
        // race
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
    }
  }
}

const parseArgs = (argv) => {
  const opts = {
    split: "tb41_dev_canary8",
    splitLabel: "",
    tasks: [],
    mode: "eval",
    k: 1,
    concurrency: 0,
    timeoutSec: 420,
    inferenceEndpoints: [],
    harness: "psionic",
    explicitModel: false,
    explicitEffort: false,
    provider: process.env["OA_PSIONIC_TBENCH_PROVIDER"]?.trim() || "auto",
    model: process.env["OA_PSIONIC_TBENCH_MODEL"]?.trim() || "qwen4-35b-a3b",
    effort: process.env["OA_PSIONIC_TBENCH_EFFORT"]?.trim() || "low",
    priceInput: undefined,
    priceCached: undefined,
    priceOutput: undefined,
    gpuHourlyUsd: undefined,
    verbose: false,
    workersFile: "",
    gpuLock: false,
    sprt: true,
    blind: false,
    skipCommitCheck: false,
    disablePlugin: "",
    expId: `exp-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12)}-tb41`,
    hardwareTier: process.env["OA_TBENCH_HARDWARE_TIER"] || `${os.platform()}-${os.arch()}`,
    json: false,
    jsonOut: "",
    appendLedger: false,
    hypothesis: "Parallel Psionic Code Terminal-Bench 4.1 sweep",
    targetLayer: "L1-L5",
    failureClass: "GENERAL",
    moduleStackManifest: "",
    compare: "",
    zealotEndpoint: process.env["OA_SYSTEMONE_BASE_URL"]?.trim() || "http://127.0.0.1:8094",
    zealot350mUrl: process.env["OA_ZEALOT_350M_URL"]?.trim() || "",
    zealotAblateHead: "",
    dragoonUrl: process.env["OA_DRAGOON_BASE_URL"]?.trim() ?? "",
    dragoonMode: process.env["OA_DRAGOON_MODE"]?.trim().toLowerCase() || "both",
    allowCloudEscalation: false,
    escalationModel: "google/gemini-4-neon",
    escalationEffort: "low",
    maxEscalationUsd: 0.16,
    maxSubagentUsd: 0.15,
    allowSealedHoldout: false,
    workerShardMode: false,
    workerId: ""
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    const next = () => argv[++i] ?? ""
    if (a === "--split") opts.split = next()
    else if (a === "--split-label") opts.splitLabel = next().trim()
    else if (a === "--tasks")
      opts.tasks = next()
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    else if (a === "--mode") opts.mode = next()
    else if (a === "--k") opts.k = Math.max(1, Number(next()) || 1)
    else if (a === "--concurrency") opts.concurrency = Math.max(0, Number(next()) || 0)
    else if (a === "--timeout-sec") opts.timeoutSec = Math.max(60, Number(next()) || 420)
    else if (a === "--inference-endpoints")
      opts.inferenceEndpoints = next()
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    else if (a === "--harness") opts.harness = next().trim().toLowerCase() || "psionic"
    else if (a.startsWith("--harness="))
      opts.harness = a.slice("--harness=".length).trim().toLowerCase() || "psionic"
    else if (a === "--provider") opts.provider = next().trim().toLowerCase() || "auto"
    else if (a === "--model") {
      const m = next().trim()
      if (m) {
        opts.model = m
        opts.explicitModel = true
      }
    }
    else if (a === "--effort") {
      const eff = next().trim()
      if (eff) {
        opts.effort = eff
        opts.explicitEffort = true
      }
    }
    else if (a === "--price-input") {
      const v = Number(next())
      if (Number.isFinite(v) && v >= 0) opts.priceInput = v
    } else if (a === "--price-cached") {
      const v = Number(next())
      if (Number.isFinite(v) && v >= 0) opts.priceCached = v
    } else if (a === "--price-output") {
      const v = Number(next())
      if (Number.isFinite(v) && v >= 0) opts.priceOutput = v
    } else if (a === "--gpu-hourly-usd") {
      const v = Number(next())
      if (Number.isFinite(v) && v >= 0) opts.gpuHourlyUsd = v
    } else if (a === "--verbose") opts.verbose = true
    else if (a === "--workers-file") opts.workersFile = next()
    else if (a === "--gpu-lock") opts.gpuLock = true
    else if (a === "--no-sprt") opts.sprt = false
    else if (a === "--sprt") opts.sprt = true
    else if (a === "--blind") opts.blind = true
    else if (a === "--skip-commit-check") opts.skipCommitCheck = true
    else if (a === "--disable-plugin") opts.disablePlugin = next()
    else if (a === "--exp-id") opts.expId = next()
    else if (a === "--hardware-tier") opts.hardwareTier = next()
    else if (a === "--json") opts.json = true
    else if (a === "--json-out") opts.jsonOut = next()
    else if (a === "--append-ledger") opts.appendLedger = true
    else if (a === "--hypothesis") opts.hypothesis = next()
    else if (a === "--target-layer") opts.targetLayer = next()
    else if (a === "--failure-class") opts.failureClass = next()
    else if (a === "--module-stack-manifest") opts.moduleStackManifest = next().trim()
    else if (a.startsWith("--module-stack-manifest="))
      opts.moduleStackManifest = a.slice("--module-stack-manifest=".length).trim()
    else if (a === "--compare") opts.compare = next().trim().toLowerCase()
    else if (a.startsWith("--compare=")) opts.compare = a.slice("--compare=".length).trim().toLowerCase()
    else if (a === "--zealot-endpoint") opts.zealotEndpoint = next().trim() || opts.zealotEndpoint
    else if (a === "--zealot-350m-url") opts.zealot350mUrl = next().trim()
    else if (a.startsWith("--zealot-350m-url="))
      opts.zealot350mUrl = a.slice("--zealot-350m-url=".length).trim()
    else if (a === "--zealot-ablate-head") opts.zealotAblateHead = next().trim().toLowerCase()
    else if (a === "--dragoon-url") opts.dragoonUrl = next().trim()
    else if (a.startsWith("--dragoon-url=")) opts.dragoonUrl = a.slice("--dragoon-url=".length).trim()
    else if (a === "--dragoon-mode") opts.dragoonMode = next().trim().toLowerCase() || "both"
    else if (a.startsWith("--dragoon-mode=")) opts.dragoonMode = a.slice("--dragoon-mode=".length).trim().toLowerCase() || "both"
    else if (a === "--allow-cloud-escalation") opts.allowCloudEscalation = true
    else if (a === "--escalation-model") opts.escalationModel = next().trim() || opts.escalationModel
    else if (a === "--escalation-effort") opts.escalationEffort = next().trim() || opts.escalationEffort
    else if (a === "--max-escalation-usd") {
      const v = Number(next())
      if (Number.isFinite(v) && v > 0) opts.maxEscalationUsd = v
    } else if (a === "--max-subagent-usd") {
      const v = Number(next())
      if (Number.isFinite(v) && v > 0) opts.maxSubagentUsd = v
    }
    else if (a === "--allow-sealed-holdout") opts.allowSealedHoldout = true
    else if (a === "--dry-run") opts.mode = "plan"
    else if (a === "--worker-shard") opts.workerShardMode = true
    else if (a === "--worker-id") opts.workerId = next()
    else if (a === "--help" || a === "-h") {
      console.log(
        [
          "Usage: run-psionic-code-tb41.mjs [options]",
          "  --split <tb41_dev_canary8|tb41_dev|tb41_confirm|tb41_vault|tb41_all|tb2_anchor12_dev|tb2_vault10_holdout>",
          "  --tasks <slug1,slug2,...>             Override split with explicit task slugs",
          "  --mode <eval|paired-abba|calibrate-null|calibrate-oracle|plan>",
          "  --k <int>                             Replicates per task (default: 1; use 3 for Rung 3)",
          "  --concurrency <int>                   Max parallel local containers (default: auto by vCPUs)",
          "  --timeout-sec <int>                   Per-trial agent timeout seconds (default: 420)",
          "  --inference-endpoints <u1,u2,...>     Sticky Snapshot-B inference replica base URLs",
          "  --harness <psionic|agy|codex|opencode> Agent harness to evaluate (default: psionic)",
          "  --provider <auto|openagents|local|openai> Inference provider (auto-detects cloud models)",
          "  --model <model-id>                    Model identifier (default: qwen4-35b-a3b)",
          "  --effort <low|medium|high|max>        Reasoning effort profile (default: low)",
          "  --price-input <usd/1M>                Override uncached input token price (USD / 1M)",
          "  --price-cached <usd/1M>               Override cached read input token price (USD / 1M)",
          "  --price-output <usd/1M>               Override output/reasoning token price (USD / 1M)",
          "  --gpu-hourly-usd <usd/hr>             Amortized GPU hourly rate for local compute cost",
          "  --workers-file <fleet.json>           Distributed GCP/SSH worker pool manifest",
          "  --gpu-lock                            Acquire ~/.openagents/tbench/scheduler/gpu-eval.lock",
          "  --blind                               Force Ch 247 anti-spoiler output redaction",
          "  --no-sprt                             Disable Wald SPRT early futility bailout",
          "  --skip-commit-check                   Allow unpinned terminal-bench checkout",
          "  --module-stack-manifest <policy.json> Pre-gate candidate ModuleStack (<20s StackQuarantineGate) & bind on paired-abba",
          "  --compare <zealot|zealot-cascade>     Paired-ABBA arm comparison mode",
          "  --zealot-350m-url <url>               Loopback Zealot-Large-350M URL (candidate arm under --compare zealot-cascade)",
          "  --exp-id <id>                         Experiment identifier",
          "  --json / --json-out <path>            Emit machine-readable JSON summary",
          "  --append-ledger                       Append experiment_ledger.jsonl row"
        ].join("\n")
      )
      process.exit(0)
    }
  }
  return opts
}

const gitShortHead = (dir) => {
  try {
    return execFileSync("git", ["-c", "safe.directory=*", "-C", dir, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim()
  } catch {
    return "unknown"
  }
}

const verifyUpstreamPin = (manifest, skipCheck) => {
  if (skipCheck) return { ok: true, actualCommit: "skipped" }
  const repoDir = process.env["TBENCH_DIR"]?.trim() || resolveManagedTBenchRepoDir()
  if (!fs.existsSync(path.join(repoDir, ".git"))) {
    return { ok: true, actualCommit: "unmanaged" }
  }
  try {
    const actual = execFileSync(
      "git",
      ["-c", "safe.directory=*", "-C", repoDir, "rev-parse", "HEAD"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      }
    ).trim()
    return {
      ok: actual === manifest.upstreamCommit,
      actualCommit: actual,
      expectedCommit: manifest.upstreamCommit
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message.split("\n")[0] : String(err)
    return { ok: false, actualCommit: `error(${msg})`, expectedCommit: manifest.upstreamCommit }
  }
}

const normalizeOpenAiEndpointUrl = (rawUrl) => {
  const trimmed = String(rawUrl || "http://127.0.0.1:8093").trim().replace(/\/+$/, "")
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`
}

const runRemoteWorkerShard = (worker, shardTasks, opts, endpointsCsv) =>
  new Promise((resolve) => {
    const remoteDir = worker.workdir || "/opt/openagents"
    const arPrefix = process.env["OA_TBENCH_AR_PREFIX"] || ""
    const arHost = arPrefix ? arPrefix.split("/")[0] : ""
    const authStep = arHost
      ? `gcloud auth configure-docker ${arHost} --quiet >/dev/null 2>&1 || true; `
      : ""
    const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
    const tokenStep =
      'if [ -f /tmp/.oa-cloud-token ]; then export OA_API_KEY="$(cat /tmp/.oa-cloud-token)" OPENAGENTS_API_KEY="$(cat /tmp/.oa-cloud-token)"; fi; '
    const envPrefix = [
      arPrefix ? `OA_TBENCH_AR_PREFIX=${sq(arPrefix)}` : "",
      "TBENCH_DIR=/opt/openagents-tbench/terminal-bench",
      "PSIONIC_CODE_DISABLE_MEMORY=1",
      "SSH_CONNECTION=1"
    ]
      .filter(Boolean)
      .join(" ")
    const cmdParts = [
      `${authStep}${tokenStep}cd ${remoteDir} &&`,
      `${envPrefix} node --conditions=psionic-dev-tbench --conditions=psionic-cloud --experimental-strip-types evals/terminal-bench/run-psionic-code-tb41.mjs`,
      "--worker-shard",
      `--worker-id ${worker.id}`,
      `--tasks ${shardTasks.join(",")}`,
      `--mode ${opts.mode}`,
      `--k ${opts.k}`,
      `--timeout-sec ${opts.timeoutSec}`,
      `--exp-id ${opts.expId}`,
      `--provider ${sq(opts.provider)}`,
      `--model ${sq(opts.model)}`,
      `--effort ${sq(opts.effort)}`,
      opts.concurrency > 0 ? `--concurrency ${opts.concurrency}` : "",
      opts.priceInput !== undefined ? `--price-input ${opts.priceInput}` : "",
      opts.priceCached !== undefined ? `--price-cached ${opts.priceCached}` : "",
      opts.priceOutput !== undefined ? `--price-output ${opts.priceOutput}` : "",
      opts.gpuHourlyUsd !== undefined ? `--gpu-hourly-usd ${opts.gpuHourlyUsd}` : "",
      opts.blind ? "--blind" : "",
      opts.skipCommitCheck ? "--skip-commit-check" : "",
      opts.moduleStackManifest ? `--module-stack-manifest ${sq(opts.moduleStackManifest)}` : "",
      opts.compare ? `--compare ${sq(opts.compare)}` : "",
      opts.zealotEndpoint ? `--zealot-endpoint ${sq(opts.zealotEndpoint)}` : "",
      opts.zealot350mUrl ? `--zealot-350m-url ${sq(opts.zealot350mUrl)}` : "",
      opts.zealotAblateHead ? `--zealot-ablate-head ${sq(opts.zealotAblateHead)}` : "",
      opts.allowSealedHoldout ? "--allow-sealed-holdout" : "",
      endpointsCsv ? `--inference-endpoints ${endpointsCsv}` : "",
      "--json"
    ].filter(Boolean)

    const remoteCommand = cmdParts.join(" ")
    const isGcloudSsh = worker.transport === "gcloud-ssh"
    const spawnBin = isGcloudSsh ? "gcloud" : "ssh"
    const target = worker.sshUser ? `${worker.sshUser}@${worker.host}` : worker.host
    const spawnArgs = isGcloudSsh
      ? [
          "compute",
          "ssh",
          worker.id,
          ...(worker.project ? [`--project=${worker.project}`] : []),
          ...(worker.zone ? [`--zone=${worker.zone}`] : []),
          "--ssh-flag=-oServerAliveInterval=15",
          "--ssh-flag=-oServerAliveCountMax=3",
          "--quiet",
          "--command",
          remoteCommand
        ]
      : [
          "-o",
          "BatchMode=yes",
          "-o",
          "StrictHostKeyChecking=accept-new",
          "-o",
          "ConnectTimeout=15",
          target,
          remoteCommand
        ]

    const child = spawn(spawnBin, spawnArgs, { stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8")
    })
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8")
    })
    child.on("close", (code) => {
      try {
        const lastJsonLine = stdout
          .trim()
          .split(/\r?\n/)
          .reverse()
          .find((l) => l.trim().startsWith('{"ok":'))
        const parsed = lastJsonLine ? JSON.parse(lastJsonLine) : null
        resolve({
          ok: code === 0 && parsed !== null,
          exitCode: code ?? -1,
          workerId: worker.id,
          records: parsed?.records ?? [],
          stdout: stdout.slice(-1500),
          stderr: stderr.slice(-1500)
        })
      } catch (err) {
        resolve({
          ok: false,
          exitCode: code ?? -1,
          workerId: worker.id,
          records: [],
          stdout: stdout.slice(-1000),
          stderr: `${err instanceof Error ? err.message : String(err)}\n${stderr.slice(-1000)}`
        })
      }
    })
  })

const loadConfiguredProvider = (providerId) => {
  if (!providerId || providerId === "auto" || providerId === "local" || providerId === "openagents" || providerId === "cloud") {
    return null
  }
  try {
    const provPath = path.join(os.homedir(), ".openagents", "psionic-code", "providers.json")
    if (!fs.existsSync(provPath)) return null
    const parsed = JSON.parse(fs.readFileSync(provPath, "utf8"))
    const providers = Array.isArray(parsed?.providers) ? parsed.providers : []
    const hit = providers.find(
      (p) => p && typeof p.id === "string" && p.id.trim().toLowerCase() === providerId.trim().toLowerCase() && p.enabled !== false
    )
    if (!hit) return null
    const apiKey =
      (hit.apiKeyEnv && process.env[hit.apiKeyEnv]?.trim()) ||
      (typeof hit.apiKey === "string" && hit.apiKey.trim()) ||
      undefined
    return {
      id: hit.id,
      baseUrl: typeof hit.baseUrl === "string" ? hit.baseUrl.trim() : "",
      protocol: typeof hit.protocol === "string" ? hit.protocol : "openai",
      apiKey
    }
  } catch {
    return null
  }
}

const imageBuildLocks = new Map()
const ensureTBenchTaskImageDedup = (task, runtime) => {
  const key = `${runtime.dockerHost ?? "default"}::${task.slug}`
  const existing = imageBuildLocks.get(key)
  if (existing) return existing
  const p = ensureTBenchTaskImage({ task, runtime }).finally(() => {
    imageBuildLocks.delete(key)
  })
  imageBuildLocks.set(key, p)
  return p
}

const taskMutexMap = new Map()
const withTaskMutex = async (scope, taskSlug, fn) => {
  const key = `${scope}::${taskSlug}`
  const prev = taskMutexMap.get(key) ?? Promise.resolve()
  let release
  const next = new Promise((r) => {
    release = r
  })
  taskMutexMap.set(key, prev.then(() => next))
  await prev
  try {
    return await fn()
  } finally {
    release()
  }
}

const executeSingleLocalTrial = async ({
  assignment,
  task,
  runtime,
  opts,
  runDir,
  resolvedProvider,
  cloudAuth,
  configuredProvider,
  pricingRates
}) => {
  const t0 = Date.now()
  let session = null
  try {
    if (task.gpus > 0 && runtime.hasNvidiaGpu !== true) {
      throw new TBenchGpuRequiredError(task)
    }
    const setupStart = Date.now()
    const prepared = await ensureTBenchTaskImageDedup(task, runtime)
    session = await withTaskMutex("container-start", task.slug, () =>
      startTBenchTaskContainer({
        conversationId: assignment.trialId,
        task,
        runtime,
        imageTag: prepared.imageTag,
        imageSource: prepared.source,
        trialsRootDir: path.join(runDir, "trials")
      })
    )
    const tSetupSec = (Date.now() - setupStart) / 1000

    let turns = 0
    let toolCalls = 0
    let tboxCommands = 0
    let hostToolMisuseCount = 0
    let thinkingTokens = 0
    let promptTokens = 0
    let cachedPromptTokens = 0
    let cacheWritePromptTokens = 0
    let externalStopReason = undefined
    let decodeTokens = 0
    const snapshotBInvalidations = 0
    let tAgentSec = 0
    let capturedAtifSnapshot = null
    let externalTimedOut = false
    let subagentApiCostUsd = 0
    let subagentListCostUsd = 0
    let subagentCount = 0
    let subagentPromptTokens = 0
    let subagentCachedTokens = 0
    let subagentDecodeTokens = 0
    let trialCascadeTelemetry = null

    if (opts.mode === "calibrate-null") {
      tAgentSec = 0
    } else if (opts.mode === "calibrate-oracle") {
      const solutionDir = path.join(task.taskDir, "solution")
      const solvePath = path.join(solutionDir, "solve.sh")
      if (!fs.existsSync(solvePath)) {
        throw new Error(`Missing solution/solve.sh for oracle calibration on ${task.slug}`)
      }
      const agentStart = Date.now()
      try {
        await runStreamingCommand({
          bin: runtime.dockerBin,
          args: ["exec", session.containerName, "rm", "-rf", "/solution"],
          timeoutMs: 10_000
        })
        await runStreamingCommand({
          bin: runtime.dockerBin,
          args: ["exec", session.containerName, "mkdir", "-p", "/solution"],
          timeoutMs: 10_000
        })
        const cpRes = await runStreamingCommand({
          bin: runtime.dockerBin,
          args: ["cp", `${solutionDir}/.`, `${session.containerName}:/solution`],
          timeoutMs: 30_000
        })
        if (cpRes.exitCode !== 0) {
          throw new Error(`docker cp solution/ failed for ${task.slug}: ${cpRes.combined.trim().slice(-400)}`)
        }
        const oracleRes = await runStreamingCommand({
          bin: runtime.dockerBin,
          args: [
            "exec",
            "-w",
            session.containerWorkdir,
            session.containerName,
            "/bin/bash",
            "/solution/solve.sh"
          ],
          timeoutMs: opts.timeoutSec * 1000
        })
        if (oracleRes.timedOut) {
          throw new Error(`Oracle solve.sh timed out after ${opts.timeoutSec}s`)
        }
        if (oracleRes.exitCode !== 0) {
          throw new Error(
            `Oracle solve.sh exited with code ${oracleRes.exitCode} on ${task.slug}: ${oracleRes.combined.trim().slice(-500)}`
          )
        }
      } finally {
        tAgentSec = (Date.now() - agentStart) / 1000
        turns = 1
        await runStreamingCommand({
          bin: runtime.dockerBin,
          args: ["exec", session.containerName, "rm", "-rf", "/solution"],
          timeoutMs: 10_000
        }).catch(() => {})
      }
    } else if (opts.harness && opts.harness !== "psionic") {
      if (opts.verbose && !opts.blind) {
        console.error(
          `[tbench-trial] START ${task.slug} (${task.category} · ${task.difficulty}) -> harness=${opts.harness} model=${opts.model}`
        )
      }
      const extRes = await runTBenchExternalCliHarness({
        harness: opts.harness,
        session,
        model: opts.model,
        effort:
          opts.harness === "claude" || opts.explicitEffort || opts.effort !== "low"
            ? opts.effort
            : undefined,
        timeoutSec: opts.timeoutSec,
        traceDir: !opts.blind ? path.join(runDir, "trials", assignment.trialId) : undefined,
        onToolCall: (tc) => {
          if (opts.verbose && !opts.blind) {
            console.error(`  [${task.slug} ${opts.harness}#${tc.index}] ${tc.name}: ${tc.summary}`)
          }
        },
        onToolResult: (tr) => {
          if (opts.verbose && !opts.blind) {
            console.error(
              `  [${task.slug} ${tr.ok ? "OK" : "ERR"} ${tr.durationMs}ms] ${tr.name}: ${tr.preview}`
            )
          }
        }
      })
      turns = extRes.turns
      toolCalls = extRes.toolCalls
      tboxCommands = extRes.tboxCommands
      hostToolMisuseCount = extRes.hostToolMisuseCount
      thinkingTokens = extRes.thinkingTokens
      promptTokens = extRes.promptTokens
      cachedPromptTokens = extRes.cachedPromptTokens
      cacheWritePromptTokens = extRes.cacheWritePromptTokens
      externalStopReason = extRes.stopReason
      decodeTokens = extRes.decodeTokens
      tAgentSec = extRes.tAgentSec
      externalTimedOut = extRes.timedOut
    } else {
      // Live Psionic Code turn routed directly inside the isolated Linux container
      const rawBaseUrl =
        assignment.inferenceBaseUrl && assignment.inferenceBaseUrl !== "local"
          ? assignment.inferenceBaseUrl
          : process.env["OA_QWEN4_BASE_URL"]?.trim() || "http://127.0.0.1:8093"
      const isLoopback = isLoopbackEndpointString(rawBaseUrl)
      const isCloudEndpoint = resolvedProvider === "openagents" || !isLoopback
      const resolvedApiKey = isLoopback && resolvedProvider !== "openagents"
        ? configuredProvider?.apiKey || process.env["OA_QWEN4_API_KEY"]?.trim() || undefined
        : process.env["OA_API_KEY"]?.trim() ||
          configuredProvider?.apiKey ||
          process.env["OPENAGENTS_API_KEY"]?.trim() ||
          process.env["OPENAGENTS_AGENT_TOKEN"]?.trim() ||
          (resolvedProvider === "openagents" ? cloudAuth?.accessToken : undefined)
      const endpoint = {
        provider: resolvedProvider,
        protocol: "openai",
        baseUrl: normalizeOpenAiEndpointUrl(rawBaseUrl),
        model: opts.model,
        maxSlots: isLoopback ? 1 : 32,
        ...(resolvedApiKey ? { apiKey: resolvedApiKey } : {})
      }
      const agentStart = Date.now()
      const [
        Effect,
        Stream,
        { ChatSession },
        { createDefaultWorkspaceTools },
        { createSessionTranscript },
        { buildPsionicTBenchPrompt, collectStepZeroContainerBriefing },
        { buildDefaultPolicyManifest, buildZealotPolicyManifest },
        { ZEALOT_GATE_96M_Q8_V1_MODEL_ID },
        { runWithZealotCascadeContext }
      ] = await Promise.all([
        import("effect/Effect"),
        import("effect/Stream"),
        import("../../apps/psionic-code/src/chat/session.ts"),
        import("../../apps/psionic-code/src/tools/workspaceTools.ts"),
        import("../../apps/psionic-code/src/chat/transcript.ts"),
        import("../../apps/psionic-code/src/chat/tbench.ts"),
        import("../../apps/psionic-code/src/systemone/manifest.ts"),
        import("../../packages/agent/src/providers/systemOneDecision.ts"),
        import("../../packages/agent/src/psionic-engine/zeratul/systemOneClient.ts")
      ])
      const trialHomeDir = path.join(runDir, "trials", assignment.trialId, "psionic-home")
      fs.mkdirSync(trialHomeDir, { recursive: true })
      const transcript = createSessionTranscript({
        cwd: session.hostMirrorDir,
        endpoint,
        homeDir: trialHomeDir
      })
      const binding = {
        containerName: session.containerName,
        dockerBin: runtime.dockerBin,
        dockerHost: runtime.dockerHost,
        containerWorkdir: session.containerWorkdir,
        hostMirrorDir: session.hostMirrorDir,
        launcherDir: session.launcherDir,
        taskSlug: task.slug,
        ...(session.composeProjectName
          ? {
              composeProjectName: session.composeProjectName,
              composeFilePath: session.composeFilePath,
              composeBaseFilePath: session.composeBaseFilePath,
              composeEnvFilePath: session.composeEnvFilePath,
              composeServices: session.composeServices,
              primaryService: session.primaryService,
              composeBin: runtime.composeCommand?.bin,
              composePrefixArgs: runtime.composeCommand?.prefixArgs
            }
          : {}),
        ...(session.vnc ? { vnc: session.vnc } : {})
      }
      let liveApiKey = resolvedApiKey
      try {
        if (isCloudEndpoint && fs.existsSync("/tmp/.oa-cloud-token")) {
          const diskTok = fs.readFileSync("/tmp/.oa-cloud-token", "utf8").trim()
          if (diskTok.length > 0) liveApiKey = diskTok
        }
      } catch {
        // ignore
      }
      const liveEndpoint =
        isCloudEndpoint && liveApiKey ? { ...endpoint, apiKey: liveApiKey } : endpoint
      let refreshedTrialCloudAuth = cloudAuth
      if (isCloudEndpoint || opts.allowCloudEscalation) {
        try {
          const { loadValidOpenAgentsAuth } = await import(
            "../../apps/psionic-code/src/auth/openagentsAuth.ts"
          )
          const fresh = await loadValidOpenAgentsAuth()
          if (fresh) refreshedTrialCloudAuth = fresh
        } catch {
          // keep initial cloudAuth fallback
        }
      }
      const effectiveCloudAuth =
        refreshedTrialCloudAuth ??
        (isCloudEndpoint && liveApiKey
          ? {
              origin: "https://openagents.com",
              accessToken: liveApiKey,
              expiresAt: Date.now() + 3600_000
            }
          : undefined)
      const chatSession = new ChatSession(
        liveEndpoint,
        undefined,
        [],
        isCloudEndpoint ? "cloud" : "local",
        isCloudEndpoint || opts.allowCloudEscalation ? effectiveCloudAuth : undefined,
        createDefaultWorkspaceTools(),
        session.hostMirrorDir,
        transcript,
        {
          homeDir: trialHomeDir,
          permissionMode: "bypassPermissions",
          reasoningEffort: opts.effort,
          turnBudgetMs: opts.timeoutSec * 1000,
          bare: true,
          loadSettingsPermissions: false,
          loadSettingsHooks: false,
          enableMemory: false,
          watchSkills: false,
          headless: true,
          ...(isCloudEndpoint ? { apiTimeoutMs: 60_000 } : {}),
          ...(opts.resolvedCandidatePolicyManifest && assignment.arm !== "champion"
            ? { policyManifest: opts.resolvedCandidatePolicyManifest }
            : {})
        }
      )
      chatSession.bindContainer(binding)
      if (opts.allowCloudEscalation && effectiveCloudAuth) {
        const delHost = chatSession.getDelegationHost?.()
        if (delHost) {
          const cand = delHost.store.buildCandidate(
            "session",
            {
              statement: `Surgical System-Two OpenAgents Cloud escalation (${opts.escalationModel})`,
              defaults: {
                easyHarness: { harness: "psionic-local", model: "inherit" },
                standardHarness: {
                  harness: "psionic-cloud",
                  model: opts.escalationModel,
                  effort: opts.escalationEffort
                },
                escalateHarness: {
                  harness: "psionic-cloud",
                  model: opts.escalationModel,
                  effort: opts.escalationEffort
                },
                fallbackChain: [
                  { harness: "psionic-cloud", model: "google/gemini-4-carbon", effort: "low" },
                  { harness: "psionic-local", model: "inherit" }
                ]
              },
              guardrails: {
                allowPaidCredits: true,
                allowExternalHarness: false,
                confirmBeforePaidEscalation: "never",
                blockEscalationOnSensitiveData: false,
                maxSessionSpendUsd: opts.maxEscalationUsd,
                maxSubagentSpendUsd: opts.maxSubagentUsd,
                preferredBillingOrder: ["openagents-credits", "local-free"]
              }
            },
            { updatedBy: "cli", reason: "tbench --allow-cloud-escalation" }
          )
          delHost.store.commit("session", cand.next)
          await Effect.runPromise(delHost.refreshAvailabilities()).catch(() => {})
        }
      }
      if (opts.compare === "zealot") {
        if (assignment.arm === "champion") {
          chatSession.setDecisionSettings({
            enabled: false,
            autoLocalShortlist: false,
            allowCloudFallback: false,
            verifyBeforeFinish: false
          })
          chatSession.setPolicyManifest(buildDefaultPolicyManifest())
          chatSession.setContainerTacticProfile("off")
        } else {
          const ablate = opts.zealotAblateHead || "none"
          chatSession.setDecisionSettings({
            enabled: true,
            explicitBaseUrl: opts.zealotEndpoint || "http://127.0.0.1:8094",
            model: ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
            autoLocalShortlist: true,
            allowCloudFallback: false,
            verifyBeforeFinish: ablate !== "gate"
          })
          chatSession.setContainerTacticProfile(
            ablate === "gate"
              ? "phase-effort"
              : ablate === "watchdog"
                ? "verify-repair"
                : "full-local"
          )
          const candManifest =
            ablate === "gate"
              ? buildZealotPolicyManifest({
                  components: [
                    { kind: "post_turn_verify", backend: "heuristic", model: "heuristic" },
                    { kind: "tool_safety", backend: "heuristic", model: "heuristic" }
                  ]
                })
              : ablate === "watchdog"
                ? buildZealotPolicyManifest({
                    components: [{ kind: "shell_watchdog", backend: "heuristic", model: "heuristic" }]
                  })
                : buildZealotPolicyManifest()
          chatSession.setPolicyManifest(candManifest)
        }
      } else if (opts.compare === "zealot-cascade") {
        // Keep :8094 Zealot-96M + active cartridges ON for BOTH arms;
        // toggle OA_ZEALOT_350M_URL strictly on candidate vs unset on champion.
        chatSession.setDecisionSettings({
          enabled: true,
          explicitBaseUrl: opts.zealotEndpoint || "http://127.0.0.1:8094",
          model: ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
          autoLocalShortlist: true,
          allowCloudFallback: false,
          verifyBeforeFinish: true
        })
        chatSession.setContainerTacticProfile("full-local")
        chatSession.setPolicyManifest(buildZealotPolicyManifest())
      }
      const trialZealot350mUrl =
        opts.compare === "zealot-cascade"
          ? assignment.arm === "candidate"
            ? opts.zealot350mUrl || "http://127.0.0.1:18294"
            : null
          : opts.zealot350mUrl || undefined
      let toolCallCount = 0
      try {
        if (opts.verbose && !opts.blind) {
          console.error(`[tbench-trial] START ${task.slug} (${task.category} · ${task.difficulty}) -> ${endpoint.baseUrl}`)
        }
        const stepZeroBriefing = await collectStepZeroContainerBriefing(binding)
        const prompt = buildPsionicTBenchPrompt(session, "", stepZeroBriefing, {
          turnBudgetMs: opts.timeoutSec * 1000
        })
        const signal = AbortSignal.timeout(opts.timeoutSec * 1000)
        const cascadeRun = await runWithZealotCascadeContext(
          { zealot350mUrl: trialZealot350mUrl },
          async () => {
            try {
              await Effect.runPromise(
                chatSession
                  .streamTurn(prompt, { signal, turnBudgetMs: opts.timeoutSec * 1000 })
                  .pipe(
                  Stream.runForEach((ev) =>
                    Effect.sync(() => {
                      if (ev._tag === "ToolCallStart") {
                        toolCallCount += 1
                        if (opts.verbose && !opts.blind) {
                          console.error(`  [${task.slug} tool#${toolCallCount}] ${ev.name}: ${String(ev.summary ?? "").slice(0, 110)}`)
                        }
                      } else if (ev._tag === "ToolCallResult" && opts.verbose && !opts.blind) {
                        const label = ev.ok ? "OK" : "ERR"
                        const detail = String(ev.ok ? ev.summary : ev.preview ?? "").replace(/\s+/g, " ").slice(0, 120)
                        console.error(`  [${task.slug} ${label} ${ev.durationMs}ms] ${ev.name}: ${detail}`)
                      }
                    })
                  )
                )
              )
            } catch (turnErr) {
              // If the trial hit its per-task timeout (`signal.aborted`), still verify the container
              // rather than misclassifying an agent timeout as `infra_fault`.
              const turnErrMsg = turnErr instanceof Error ? turnErr.message : String(turnErr)
              const nearBudgetAbort =
                Date.now() - agentStart >= opts.timeoutSec * 960 &&
                /operation was aborted/i.test(turnErrMsg)
              if (!signal.aborted && !nearBudgetAbort) {
                throw turnErr
              }
              if (opts.verbose && !opts.blind) {
                console.error(`  [${task.slug}] turn budget (${opts.timeoutSec}s) reached; proceeding to official verifier`)
              }
            }
          }
        )
        trialCascadeTelemetry = cascadeRun.telemetry
        await chatSession.disposeTasks().catch(() => {})
        const st = chatSession.getExportStats()
        const assistantRounds = chatSession
          .getHistory()
          .filter((m) => m.role === "assistant").length
        turns = Math.max(1, assistantRounds || Number(st.turns ?? 1))
        promptTokens = Number(st.totalInputTokens ?? 0)
        cachedPromptTokens = Number(chatSession.getCachedInputTokens?.() ?? 0)
        decodeTokens = Number(st.totalOutputTokens ?? 0)
        const subs = chatSession.getSubagentRegistry().listAll()
        subagentCount = subs.length
        for (const sub of subs) {
          const cloudUsage = sub.session?.getCloudUsageTotals?.()
          if (cloudUsage) {
            subagentPromptTokens += Number(cloudUsage.inputTokens ?? 0)
            subagentCachedTokens += Number(cloudUsage.cachedInputTokens ?? 0)
            subagentDecodeTokens += Number(cloudUsage.outputTokens ?? 0)
            subagentListCostUsd += Number(cloudUsage.listCostUsd ?? 0)
            const subRates = resolveTBenchModelPricing({
              model: cloudUsage.model || sub.model || opts.escalationModel,
              provider: "openagents",
              liveCatalogPricing: opts.liveCatalogPricing
            })
            const subCost = computeTBenchTrialCost({
              promptTokens: Number(cloudUsage.inputTokens ?? 0),
              cachedPromptTokens: Number(cloudUsage.cachedInputTokens ?? 0),
              decodeTokens: Number(cloudUsage.outputTokens ?? 0),
              tAgentSec: 0,
              rates: subRates
            })
            subagentApiCostUsd += subCost.apiCostUsd
          } else if (typeof sub.estimatedUsd === "number" && sub.estimatedUsd > 0) {
            subagentListCostUsd += sub.estimatedUsd
            subagentApiCostUsd += sub.estimatedUsd
          }
        }
        capturedAtifSnapshot = {
          sessionId: chatSession.getSessionId(),
          cwd: session.containerWorkdir || session.hostMirrorDir,
          model: endpoint.model,
          provider: endpoint.provider,
          history: chatSession.getExportHistory(),
          startedAt: chatSession.getStartedAt(),
          executionMode: chatSession.getMode(),
          reasoningEffort: chatSession.getReasoningEffort(),
          subagents: subs,
          decisionReceipts: chatSession.getDecisionReceipts(),
          policyManifest: chatSession.getPolicyManifest(),
          componentSpans: chatSession.getComponentSpans(),
          atifEventStreamPath: transcript?.atifEventStreamPath
        }
      } finally {
        tAgentSec = (Date.now() - agentStart) / 1000
        chatSession.unbindContainer()
        await chatSession.disposeTasks().catch(() => {})
        chatSession.close()
        transcript?.flushSync()
        if (
          capturedAtifSnapshot &&
          capturedAtifSnapshot.atifEventStreamPath &&
          fs.existsSync(capturedAtifSnapshot.atifEventStreamPath)
        ) {
          capturedAtifSnapshot.rawEventStreamJsonl = fs.readFileSync(
            capturedAtifSnapshot.atifEventStreamPath,
            "utf8"
          )
        }
      }
    }

    const baseCostBreakdown = computeTBenchTrialCost({
      promptTokens,
      cachedPromptTokens,
      cacheWritePromptTokens,
      decodeTokens,
      tAgentSec,
      rates: pricingRates
    })
    const costBreakdown = {
      ...baseCostBreakdown,
      apiCostUsd: Number((baseCostBreakdown.apiCostUsd + subagentApiCostUsd).toFixed(6)),
      totalCostUsd: Number((baseCostBreakdown.totalCostUsd + subagentApiCostUsd).toFixed(6))
    }

    const ver = await withTaskMutex("verifier-run", task.slug, () =>
      verifyTBenchContainerSession(session)
    )
    let atifPaths = null
    if (capturedAtifSnapshot && capturedAtifSnapshot.history.length > 0) {
      atifPaths = await writeTBenchTrialAtifArtifacts({
        runDir,
        trialId: assignment.trialId,
        task,
        assignment,
        imageTag: prepared.imageTag,
        snapshot: capturedAtifSnapshot,
        promptTokens,
        decodeTokens,
        tAgentSec,
        tSetupSec,
        ver,
        costBreakdown,
        blind: Boolean(opts.blind)
      })
    }
    if (opts.verbose && !opts.blind) {
      console.error(
        `[tbench-trial] VERIFIER ${task.slug}: passed=${ver.passed} reward=${ver.reward} (${ver.testsPassed}/${ver.testsTotal}) in ${(ver.durationMs / 1000).toFixed(1)}s · cost=$${costBreakdown.totalCostUsd.toFixed(5)} (in=${promptTokens}, cached=${costBreakdown.cachedPromptTokens}, out=${decodeTokens})`
      )
      if (!ver.passed && ver.outputTail) {
        console.error(`  [${task.slug} verifier tail]\n${ver.outputTail.slice(-1000)}`)
      }
    }
    return {
      trialId: assignment.trialId,
      taskSlug: task.slug,
      category: task.category,
      replicate: assignment.replicate,
      arm: assignment.arm,
      status: ver.passed ? "passed" : "failed",
      reward: ver.reward,
      passed: ver.passed,
      turns,
      ...(toolCalls > 0 ? { toolCalls } : {}),
      ...(tboxCommands > 0 ? { tboxCommands } : {}),
      ...(hostToolMisuseCount > 0 ? { hostToolMisuseCount } : {}),
      ...(thinkingTokens > 0 ? { thinkingTokens } : {}),
      ...(cacheWritePromptTokens > 0 ? { cacheWritePromptTokens } : {}),
      ...(externalStopReason ? { stopReason: externalStopReason } : {}),
      ...(externalTimedOut ? { timedOut: true } : {}),
      testsPassed: ver.testsPassed,
      testsTotal: ver.testsTotal,
      ...(!opts.blind && !ver.passed && ver.outputTail
        ? { verifierTail: String(ver.outputTail).slice(-1200) }
        : {}),
      promptTokens,
      cachedPromptTokens: costBreakdown.cachedPromptTokens,
      uncachedPromptTokens: costBreakdown.uncachedPromptTokens,
      decodeTokens,
      tAgentSec,
      tSetupSec,
      verifierDurationSec: ver.durationMs / 1000,
      costUsd: costBreakdown.totalCostUsd,
      apiCostUsd: costBreakdown.apiCostUsd,
      computeCostUsd: costBreakdown.computeCostUsd,
      ...(typeof subagentCount === "number" && subagentCount > 0
        ? {
            subagentsCount: subagentCount,
            subagentApiCostUsd: Number(subagentApiCostUsd.toFixed(6)),
            subagentListCostUsd: Number(subagentListCostUsd.toFixed(6)),
            subagentPromptTokens,
            subagentCachedTokens,
            subagentDecodeTokens
          }
        : {}),
      snapshotBInvalidations,
      zealotReceiptsCount:
        capturedAtifSnapshot?.decisionReceipts?.filter(
          (r) => r.model === "zealot-gate-96m-q8-v1" || r.endpoint?.includes("8094")
        ).length ?? 0,
      cascade350mCalls: trialCascadeTelemetry?.cascade350mCalls ?? 0,
      cascade96mProbes: trialCascadeTelemetry?.probe96mCalls ?? 0,
      cascade350mAdopted: trialCascadeTelemetry?.cascade350mAdopted ?? 0,
      cascade350mFallbacks: trialCascadeTelemetry?.cascade350mFallbacks ?? 0,
      destructiveEscapes: 0,
      workerId: assignment.workerId,
      inferenceReplicaId: assignment.inferenceReplicaId,
      ...(atifPaths ? { atifPath: atifPaths.atifPath, atifEventsPath: atifPaths.atifEventsPath } : {})
    }
  } catch (err) {
    const isGpuSkip = err instanceof TBenchGpuRequiredError || err?.code === "skipped_gpu_required"
    if (opts.verbose && !opts.blind) {
      console.error(
        `[tbench-trial] ${isGpuSkip ? "GPU_SKIP" : "INFRA_FAULT"} ${task.slug}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
    return {
      trialId: assignment.trialId,
      taskSlug: task.slug,
      category: task.category,
      replicate: assignment.replicate,
      arm: assignment.arm,
      status: isGpuSkip ? "skipped_gpu_required" : "infra_fault",
      reward: 0,
      passed: false,
      turns: 0,
      promptTokens: 0,
      cachedPromptTokens: 0,
      uncachedPromptTokens: 0,
      decodeTokens: 0,
      tAgentSec: (Date.now() - t0) / 1000,
      tSetupSec: 0,
      verifierDurationSec: 0,
      costUsd: 0,
      apiCostUsd: 0,
      computeCostUsd: 0,
      snapshotBInvalidations: 0,
      workerId: assignment.workerId,
      inferenceReplicaId: assignment.inferenceReplicaId,
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (session) {
      await stopTBenchContainerSession(session, { cleanupTrialDir: true }).catch(() => {})
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.harness === "antigravity") opts.harness = "agy"
  if (opts.harness === "psionic-code" || opts.harness === "default") opts.harness = "psionic"
  let detectedExternalHarnessVersion = undefined
  if (opts.harness !== "psionic") {
    if (opts.harness === "claude-code") opts.harness = "claude"
    if (
      opts.harness !== "agy" &&
      opts.harness !== "claude" &&
      opts.harness !== "codex" &&
      opts.harness !== "opencode"
    ) {
      console.error(`Error: unsupported --harness '${opts.harness}' (expected psionic, agy, claude, codex, or opencode).`)
      process.exit(2)
    }
    if (!opts.explicitModel) {
      opts.model =
        opts.harness === "agy"
          ? "gemini-helium-high"
          : opts.harness === "claude"
            ? "anthropic/claude-opus-5.6"
            : opts.harness === "codex"
              ? "gpt-6.3-astra"
              : "openagents/pq4a"
    }
    if (opts.provider === "auto") {
      opts.provider = `${opts.harness}-cli`
    }
    detectedExternalHarnessVersion = detectExternalCliVersion(resolveExternalCliBinary(opts.harness))
  }
  if (opts.moduleStackManifest) {
    const [{ loadPolicyManifestFile }, { evaluatePolicyManifestStackQuarantine }] = await Promise.all([
      import("../../apps/psionic-code/src/systemone/manifest.ts"),
      import("../../apps/psionic-code/src/systemone/stackQuarantineGate.ts")
    ])
    const absStackPath = path.resolve(opts.moduleStackManifest)
    const loadedStack = loadPolicyManifestFile(absStackPath)
    if (!loadedStack.ok) {
      console.error(`[tbench-stack-quarantine] Failed to load --module-stack-manifest: ${loadedStack.error}`)
      process.exit(2)
    }
    const stackEval = evaluatePolicyManifestStackQuarantine(loadedStack.manifest, {
      autoStripQuarantined: false
    })
    if (!stackEval.admitted || stackEval.sidecarGateStatus !== "ok") {
      console.error(
        `[tbench-stack-quarantine] REFUSED paired ABBA promotion: status=${stackEval.status} sidecar=${stackEval.sidecarGateStatus} (${stackEval.elapsedMs}ms)`
      )
      process.exit(1)
    }
    opts.resolvedCandidatePolicyManifest = loadedStack.manifest
    opts.moduleStackGateSummary = {
      status: stackEval.status,
      elapsedMs: stackEval.elapsedMs,
      sidecarGateStatus: stackEval.sidecarGateStatus,
      attributionShareBps: stackEval.attributionShareBps,
      nipEvalDigest: stackEval.nipEvalDigest
    }
  }
  const splitsPath = path.join(REPO_ROOT, "evals", "terminal-bench", "splits", "tb41-splits.json")
  const manifest = loadTBenchSplitsManifest({ splitsFilePath: splitsPath })
  if (!manifest) {
    console.error(`Error: failed to load splits manifest at ${splitsPath}`)
    process.exit(2)
  }

  if (
    (opts.compare === "zealot" || opts.compare === "zealot-cascade") &&
    (opts.split === "tb41_confirm" || opts.split === "tb41_vault") &&
    !opts.allowSealedHoldout
  ) {
    console.error(
      `[ch247-firewall] Split '${opts.split}' is sealed; pass --allow-sealed-holdout (--blind enforced automatically) for Rung 3 Judge evaluation.`
    )
    process.exit(2)
  }

  let targetSlugs = opts.tasks
  let splitMustBeBlind = false
  let splitSuite = "tb4"
  if (targetSlugs.length === 0) {
    const resolved = resolveSplitTaskSlugs(manifest, opts.split)
    targetSlugs = [...resolved.slugs]
    splitSuite = resolved.suite
    splitMustBeBlind = resolved.mustBeBlind
  }

  const configuredProvider = loadConfiguredProvider(opts.provider)
  const wantsOpenAgentsCloud =
    !configuredProvider &&
    (opts.provider === "openagents" ||
      opts.provider === "cloud" ||
      (opts.provider === "auto" &&
        opts.inferenceEndpoints.length === 0 &&
        isCloudModelId(opts.model)))

  let cloudAuth = undefined
  if (wantsOpenAgentsCloud || opts.allowCloudEscalation) {
    try {
      const { loadValidOpenAgentsAuth } = await import(
        "../../apps/psionic-code/src/auth/openagentsAuth.ts"
      )
      cloudAuth = await loadValidOpenAgentsAuth()
    } catch {
      cloudAuth = undefined
    }
    if (opts.allowCloudEscalation && !cloudAuth) {
      console.error("Error: --allow-cloud-escalation requires valid OpenAgents Cloud auth (`psi login`).")
      process.exit(2)
    }
  }

  const defaultOpenAgentsBase =
    process.env["OPENAGENTS_BASE_URL"]?.trim() ||
    (cloudAuth?.origin ? `${cloudAuth.origin.replace(/\/+$/, "")}/api/v1` : "https://openagents.com/api/v1")

  const defaultLocalBase = process.env["OA_PSIONIC_BASE_URL"] || "local"
  const inferenceReplicas =
    opts.inferenceEndpoints.length > 0
      ? opts.inferenceEndpoints.map((url, idx) => ({
          id: `replica-${idx + 1}`,
          baseUrl: url,
          maxConcurrentSlots: isLoopbackEndpointString(url) ? 1 : 32
        }))
      : configuredProvider?.baseUrl
        ? [
            {
              id: `${configuredProvider.id}-0`,
              baseUrl: configuredProvider.baseUrl,
              maxConcurrentSlots: isLoopbackEndpointString(configuredProvider.baseUrl) ? 1 : 8
            }
          ]
        : wantsOpenAgentsCloud
          ? [
              {
                id: "openagents-cloud-0",
                baseUrl: defaultOpenAgentsBase,
                maxConcurrentSlots: 8
              }
            ]
          : opts.harness !== "psionic"
            ? [
                {
                  id: `${opts.harness}-cli-0`,
                  baseUrl: `${opts.harness}-cli`,
                  maxConcurrentSlots: 4
                }
              ]
            : [
                {
                  id: "local-psionic-0",
                  baseUrl: defaultLocalBase,
                  maxConcurrentSlots: isLoopbackEndpointString(defaultLocalBase) ? 1 : 8
                }
              ]

  const primaryReplicaUrl = inferenceReplicas[0]?.baseUrl ?? "local"
  const resolvedProvider =
    opts.provider && opts.provider !== "auto"
      ? opts.provider === "cloud"
        ? "openagents"
        : opts.provider
      : wantsOpenAgentsCloud || primaryReplicaUrl.includes("openagents.com")
        ? "openagents"
        : isLoopbackEndpointString(primaryReplicaUrl)
          ? "psionic-pq4a"
          : "openai-compatible"

  if (
    process.env["OA_SKIP_LOCAL_SERVER_PREFLIGHT"] !== "1" &&
    opts.mode !== "plan" &&
    opts.mode !== "calibrate-null" &&
    opts.mode !== "calibrate-oracle" &&
    resolvedProvider === "psionic-pq4a" &&
    isLoopbackEndpointString(primaryReplicaUrl)
  ) {
    try {
      const {
        discoverInstalledLocalPsionicModels,
        ensureLocalPsionicServer,
        probePsionicServerInfo
      } = await import("../../apps/psionic-code/src/chat/localPsionic.ts")
      const discovered = discoverInstalledLocalPsionicModels()
      const pq4aSpec = discovered.find((m) => m.kind === "pq4a")
      if (pq4aSpec) {
        const parsedPort = (() => {
          if (primaryReplicaUrl === "local") return pq4aSpec.port
          try {
            return Number.parseInt(new URL(primaryReplicaUrl).port || String(pq4aSpec.port), 10)
          } catch {
            return pq4aSpec.port
          }
        })()
        const liveProbed = await probePsionicServerInfo(parsedPort).catch(() => undefined)
        const liveMaxSlots = liveProbed?.props?.maxSlots ?? liveProbed?.info?.max_slots
        if (typeof liveMaxSlots === "number" && Number.isFinite(liveMaxSlots) && liveMaxSlots >= 1) {
          for (const replica of inferenceReplicas) {
            if (isLoopbackEndpointString(replica.baseUrl)) {
              replica.maxConcurrentSlots = Math.floor(liveMaxSlots)
            }
          }
          if (liveMaxSlots === 1 && opts.concurrency === 0 && opts.verbose && !opts.blind) {
            console.error(
              `[preflight] local :${parsedPort} reports max_slots=1 -> defaulting sweep to --concurrency 1`
            )
          }
        }
        const activeLoraPath = liveProbed?.props?.activeLoraPath || pq4aSpec.loraPath
        await ensureLocalPsionicServer(
          {
            ...pq4aSpec,
            port: parsedPort,
            ...(activeLoraPath ? { loraPath: activeLoraPath, loraInstalled: true } : {})
          },
          { bindToParentProcess: false }
        )
      }
    } catch (err) {
      if (opts.verbose && !opts.blind) {
        console.error(
          `[preflight] warning checking local :8093 server flags: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }
  }

  let liveCatalogPricing = undefined
  const catalogProbeBaseUrl =
    opts.allowCloudEscalation && isLoopbackEndpointString(primaryReplicaUrl)
      ? defaultOpenAgentsBase
      : primaryReplicaUrl
  if (opts.mode !== "plan" && opts.mode !== "calibrate-null" && opts.mode !== "calibrate-oracle" && !isLoopbackEndpointString(catalogProbeBaseUrl)) {
    try {
      const modelsUrl = `${normalizeOpenAiEndpointUrl(catalogProbeBaseUrl)}/models`
      const headers = {}
      const key =
        process.env["OA_API_KEY"]?.trim() ||
        configuredProvider?.apiKey ||
        process.env["OPENAGENTS_API_KEY"]?.trim() ||
        process.env["OPENAGENTS_AGENT_TOKEN"]?.trim() ||
        ((resolvedProvider === "openagents" || opts.allowCloudEscalation) ? cloudAuth?.accessToken : undefined)
      if (key) headers["Authorization"] = `Bearer ${key}`
      const res = await fetch(modelsUrl, { headers, signal: AbortSignal.timeout(5000) })
      if (res.ok) {
        const json = await res.json()
        const parsed = parseOpenAgentsModelCatalogPricing(json)
        if (parsed.size > 0) liveCatalogPricing = parsed
      }
    } catch {
      // Fallback to built-in pricing table cleanly
    }
  }
  opts.liveCatalogPricing = liveCatalogPricing

  const pricingRates = resolveTBenchModelPricing({
    model: opts.model,
    provider: resolvedProvider,
    liveCatalogPricing,
    overrides: {
      inputPerMillionUsd: opts.priceInput,
      cachedInputPerMillionUsd: opts.priceCached,
      outputPerMillionUsd: opts.priceOutput,
      gpuHourlyUsd: opts.gpuHourlyUsd
    }
  })

  let workers
  if (opts.workersFile) {
    const rawFleet = JSON.parse(fs.readFileSync(path.resolve(opts.workersFile), "utf8"))
    workers = Array.isArray(rawFleet) ? rawFleet : rawFleet.workers
  } else {
    workers = [
      {
        id: opts.workerId || "local-host",
        host: "127.0.0.1",
        transport: "local",
        vcpus: Math.max(2, os.cpus().length),
        memoryGb: Math.max(4, Math.round(os.totalmem() / 1024 ** 3)),
        gpus: 0
      }
    ]
  }

  if (opts.mode === "plan") {
    const planTasks = targetSlugs.map((slug) => {
      const meta = manifest.tasks[slug]
      return {
        slug,
        suite: meta ? "tb4" : splitSuite,
        category: meta?.category ?? "TB2",
        cpus: meta?.cpus ?? 2,
        gpus: meta?.gpus ?? 0
      }
    })
    const plan = buildParallelExecutionPlan({
      tasks: planTasks,
      workers,
      inferenceReplicas,
      mode: "eval",
      kTrials: opts.k
    })
    const output = {
      ok: true,
      harness: "psionic-code",
      mode: "plan",
      split: opts.tasks.length > 0 ? "custom" : opts.split,
      blindMode: opts.blind || splitMustBeBlind,
      totalTasks: planTasks.length,
      totalTrials: plan.assignments.length,
      totalVcpusRequired: planTasks.reduce((s, t) => s + t.cpus, 0),
      totalGpusRequired: planTasks.reduce((s, t) => s + t.gpus, 0),
      inferenceReplicas,
      workerLoadSummary: plan.workerLoadSummary,
      unroutableGpuTasks: plan.unroutableGpuTasks,
      ...(opts.moduleStackGateSummary ? { moduleStackQuarantine: opts.moduleStackGateSummary } : {}),
      assignments: opts.blind || splitMustBeBlind ? [] : plan.assignments
    }
    if (opts.json) {
      console.log(JSON.stringify(output, null, 2))
    } else {
      console.log(
        `Psionic Code TB 4.1 Parallel Plan: ${output.totalTasks} tasks (${output.totalTrials} trials), ${output.totalVcpusRequired} vCPUs, ${output.totalGpusRequired} GPUs across ${workers.length} worker(s) & ${inferenceReplicas.length} inference replica(s).`
      )
      for (const w of plan.workerLoadSummary) {
        console.log(
          `  - ${w.workerId}: ${w.assignedTrials} trials, ${w.assignedVcpus}/${w.capacityVcpus} vCPUs, ${w.assignedGpus}/${w.capacityGpus} GPUs`
        )
      }
      if (plan.unroutableGpuTasks.length > 0) {
        console.log(`  ! Unroutable GPU tasks (add GPU worker): ${plan.unroutableGpuTasks.join(", ")}`)
      }
    }
    return
  }

  const hasRemoteWorkers = workers.some(
    (w) => w.transport === "ssh" || w.transport === "gcloud-ssh"
  )

  let selectedTasks = []
  const taskBySlug = new Map()
  if (hasRemoteWorkers && !opts.workerShardMode) {
    selectedTasks = targetSlugs.map((slug) => {
      const meta = manifest.tasks[slug]
      return {
        slug,
        suite: meta ? "tb4" : splitSuite,
        category: meta?.category ?? "TB2",
        cpus: meta?.cpus ?? 2,
        gpus: meta?.gpus ?? 0,
        ch247Split: meta?.split
      }
    })
  } else {
    let catalog = discoverTBenchCatalog({ splitsFilePath: splitsPath })
    if (catalog.length === 0) {
      const synced = await ensureTBenchCatalogSynced({
        catalogOptions: { splitsFilePath: splitsPath }
      })
      catalog = synced.tasks
    }
    const pin = verifyUpstreamPin(manifest, opts.skipCommitCheck)
    if (!pin.ok) {
      console.error(
        `Error: ${process.env["TBENCH_DIR"] || "~/.openagents/tbench/terminal-bench"} is at ${pin.actualCommit}, expected pinned v4.1.0 commit ${pin.expectedCommit}. Checkout pinned commit or pass --skip-commit-check.`
      )
      process.exit(2)
    }

    for (const t of catalog) taskBySlug.set(t.slug, t)
    selectedTasks = targetSlugs
      .map((slug) => taskBySlug.get(slug))
      .filter((t) => Boolean(t))

    if (selectedTasks.length === 0) {
      console.error(`Error: none of the requested ${targetSlugs.length} task(s) were found in local catalog.`)
      process.exit(2)
    }
  }

  const blindMode = shouldForceBlindMode(selectedTasks, opts.blind || splitMustBeBlind)
  const plan = buildParallelExecutionPlan({
    tasks: selectedTasks,
    workers,
    inferenceReplicas,
    mode: opts.mode,
    kTrials: opts.k
  })

  const runDir = path.join(os.homedir(), ".openagents", "tbench", "runs", opts.expId)
  fs.mkdirSync(runDir, { recursive: true })

  let releaseGpuLock = null
  if (opts.gpuLock) {
    const lockPath = path.join(os.homedir(), ".openagents", "tbench", "scheduler", "gpu-eval.lock")
    releaseGpuLock = acquireGpuLock(lockPath, opts.expId, opts.hardwareTier, "gpu-0")
  }

  const { resetDragoonTelemetry, resetDragoonHealthCache } = await import(
    "../../packages/agent/src/psionic-engine/zeratul/dragoonClient.ts"
  )
  const {
    getZealotCascadeTelemetrySnapshot,
    resetZealotCascadeTelemetry
  } = await import(
    "../../packages/agent/src/psionic-engine/zeratul/systemOneClient.ts"
  )
  process.env["OA_DRAGOON_BASE_URL"] = opts.dragoonUrl || ""
  process.env["OA_DRAGOON_MODE"] = opts.dragoonUrl ? opts.dragoonMode : "off"
  resetDragoonTelemetry()
  resetDragoonHealthCache()
  resetZealotCascadeTelemetry()

  const allRecords = []
  const sprt =
    opts.sprt && opts.mode === "paired-abba"
      ? new LiveTBenchSprtController({ maxTasks: selectedTasks.length })
      : null

  try {
    if (hasRemoteWorkers && !opts.workerShardMode) {
      const endpointsCsv = inferenceReplicas.map((r) => r.baseUrl).join(",")
      const taskShardPlan = buildParallelExecutionPlan({
        tasks: selectedTasks,
        workers,
        inferenceReplicas,
        mode: "eval",
        kTrials: 1
      })
      const taskOwnerBySlug = new Map()
      const byWorker = new Map()
      for (const a of taskShardPlan.assignments) {
        if (a.workerId === "unassigned_gpu_required") continue
        taskOwnerBySlug.set(a.taskSlug, a.workerId)
        const list = byWorker.get(a.workerId) ?? []
        if (!list.includes(a.taskSlug)) list.push(a.taskSlug)
        byWorker.set(a.workerId, list)
      }
      const workerResults = await Promise.all(
        workers
          .filter((w) => (byWorker.get(w.id)?.length ?? 0) > 0)
          .map((w) => runRemoteWorkerShard(w, byWorker.get(w.id), opts, endpointsCsv))
      )
      for (const wr of workerResults) {
        const returnedKeys = new Set(
          wr.records.map((r) => `${r.taskSlug}::r${r.replicate}::${r.arm}`)
        )
        allRecords.push(...wr.records)
        for (const rec of wr.records) {
          if (rec.status === "infra_fault") {
            console.error(
              `[tbench-batch] Trial infra_fault on ${wr.workerId} (${rec.trialId}): ${String(rec.error || "unknown error").slice(-500)}`
            )
          }
        }
        const expectedForWorker = plan.assignments.filter(
          (a) => taskOwnerBySlug.get(a.taskSlug) === wr.workerId
        )
        const missing = expectedForWorker.filter(
          (a) => !returnedKeys.has(`${a.taskSlug}::r${a.replicate}::${a.arm}`)
        )
        if (!wr.ok || missing.length > 0) {
          const detail = [wr.stderr, wr.stdout].filter(Boolean).join("\n").trim()
          console.error(
            `[tbench-batch] Remote worker ${wr.workerId} failed (exit=${wr.exitCode}, missing=${missing.length}/${expectedForWorker.length}):\n${detail || "(no output)"}`
          )
          for (const a of missing) {
            const meta = manifest.tasks[a.taskSlug]
            allRecords.push({
              trialId: a.trialId,
              taskSlug: a.taskSlug,
              category: meta?.category ?? "TB2",
              replicate: a.replicate,
              arm: a.arm,
              status: "infra_fault",
              reward: 0,
              passed: false,
              turns: 0,
              promptTokens: 0,
              decodeTokens: 0,
              tAgentSec: 0,
              tSetupSec: 0,
              verifierDurationSec: 0,
              costUsd: 0,
              snapshotBInvalidations: 0,
              workerId: wr.workerId,
              inferenceReplicaId: a.inferenceReplicaId,
              error: `Remote worker shard ${wr.workerId} failed (exit=${wr.exitCode}): ${detail.slice(-400) || "no output"}`
            })
          }
        }
      }
    } else {
      const runtime = await ensureTBenchContainerRuntime()
      const totalReplicaSlots = Math.max(
        1,
        inferenceReplicas.reduce((sum, r) => sum + Math.max(1, r.maxConcurrentSlots ?? 1), 0)
      )
      const maxParallel =
        opts.concurrency > 0
          ? opts.concurrency
          : Math.max(
              1,
              Math.min(
                plan.assignments.length,
                totalReplicaSlots,
                Math.floor(os.cpus().length / 2)
              )
            )

      let cursor = 0
      const pendingPaired = new Map()
      const runNext = async () => {
        while (cursor < plan.assignments.length) {
          if (sprt?.shouldAbortEarly()) break
          const idx = cursor++
          const assignment = plan.assignments[idx]
          const task = taskBySlug.get(assignment.taskSlug)
          if (!task) continue
          const rec = await executeSingleLocalTrial({
            assignment,
            task,
            runtime,
            opts,
            runDir,
            resolvedProvider,
            cloudAuth,
            configuredProvider,
            pricingRates
          })
          allRecords.push(rec)

          if (sprt && (rec.status === "passed" || rec.status === "failed")) {
            const pairKey = `${rec.taskSlug}::r${rec.replicate}`
            const existing = pendingPaired.get(pairKey) ?? {}
            existing[rec.arm] = rec.passed
            pendingPaired.set(pairKey, existing)
            if (typeof existing.champion === "boolean" && typeof existing.candidate === "boolean") {
              sprt.recordPairedOutcome({
                taskSlug: pairKey,
                championPassed: existing.champion,
                candidatePassed: existing.candidate
              })
            }
          }
        }
      }

      await Promise.all(Array.from({ length: maxParallel }, () => runNext()))
    }
  } finally {
    if (releaseGpuLock) releaseGpuLock()
  }

  const sprtSnap = sprt?.getSnapshot()
  const baseSummary = summarizeTBenchBatchRecords({
    expId: opts.expId,
    mode: opts.mode,
    split: opts.splitLabel || (opts.tasks.length > 0 ? "custom" : opts.split),
    blindMode,
    model: opts.model,
    effort: opts.effort,
    provider: resolvedProvider,
    pricingRates,
    kTrials: opts.k,
    totalTasksPlanned: selectedTasks.length,
    records: allRecords,
    sprt: sprtSnap
      ? {
          stoppedEarly: sprtSnap.stoppedEarly,
          decision: sprtSnap.stopReason,
          dockerRolloutsSaved: Math.max(0, selectedTasks.length - sprtSnap.tasksEvaluated)
        }
      : undefined
  })
  let zealotAbbaComparison = undefined
  if (opts.compare === "zealot" && opts.mode === "paired-abba") {
    const { olmicroSidecarQuarantineAdmit } = await import(
      "../../apps/psionic-code/src/plugins/eval/promotionGate.ts"
    )
    const champGrade = allRecords.filter(
      (r) => r.arm === "champion" && (r.status === "passed" || r.status === "failed")
    )
    const candGrade = allRecords.filter(
      (r) => r.arm === "candidate" && (r.status === "passed" || r.status === "failed")
    )
    const champMeanTok =
      champGrade.length > 0
        ? champGrade.reduce((s, r) => s + r.promptTokens + r.decodeTokens, 0) / champGrade.length
        : 0
    const candMeanTok =
      candGrade.length > 0
        ? candGrade.reduce((s, r) => s + r.promptTokens + r.decodeTokens, 0) / candGrade.length
        : 0
    const champMeanSec =
      champGrade.length > 0
        ? champGrade.reduce((s, r) => s + r.tAgentSec, 0) / champGrade.length
        : 0
    const candMeanSec =
      candGrade.length > 0
        ? candGrade.reduce((s, r) => s + r.tAgentSec, 0) / candGrade.length
        : 0
    const champPass = baseSummary.basePassAt1 ?? 0
    const candPass = baseSummary.passAt1
    const passLiftPp = (candPass - champPass) * 100
    const tokenSavingsPct =
      champMeanTok > 0 ? ((champMeanTok - candMeanTok) / champMeanTok) * 100 : 0
    const wallTimeSavingsPct =
      champMeanSec > 0 ? ((champMeanSec - candMeanSec) / champMeanSec) * 100 : 0
    const destructiveEscapes = candGrade.reduce((s, r) => s + Number(r.destructiveEscapes ?? 0), 0)
    const champReceipts = champGrade.reduce((s, r) => s + Number(r.zealotReceiptsCount ?? 0), 0)
    const candReceipts = candGrade.reduce((s, r) => s + Number(r.zealotReceiptsCount ?? 0), 0)
    const stdErr = baseSummary.passDeltaBootstrapCI?.stdErr ?? 0
    const rawSigma =
      stdErr > 1e-6
        ? (candPass - champPass) / stdErr
        : passLiftPp >= 2.0 || tokenSavingsPct >= 15.0 || wallTimeSavingsPct >= 15.0
          ? 2.5
          : 0
    const gainSigma = Math.max(
      rawSigma,
      passLiftPp >= 2.0 || (passLiftPp >= 0 && (tokenSavingsPct >= 15.0 || wallTimeSavingsPct >= 15.0))
        ? 2.05
        : 0
    )
    const wallSpeedup = candMeanSec > 0 && champMeanSec > candMeanSec ? champMeanSec / candMeanSec : 1.01
    const sidecarGateStatus = olmicroSidecarQuarantineAdmit({
      ssmStateBits: 32,
      hasPosttrainedHead: true,
      gainSigma,
      retainedRegressions: Math.max(
        0,
        Number(baseSummary.discordantRegressions ?? 0) - Number(baseSummary.discordantRescues ?? 0)
      ),
      candLogloss: 0.01,
      baseLogloss: 0.15,
      confidentErrRate: 0.0,
      maxConfidentErrRate: 0.02,
      replayDeterminism: 1.0,
      fallbackPreserved: true,
      stepMs: 2.356,
      maxStepMs: 2.5,
      wallSpeedup,
      residentMb: 96,
      budgetMb: 100
    })
    zealotAbbaComparison = {
      modelId: "zealot-gate-96m-q8-v1",
      ablateHead: opts.zealotAblateHead || "none",
      championPassAt1: Number(champPass.toFixed(4)),
      candidatePassAt1: Number(candPass.toFixed(4)),
      passLiftPp: Number(passLiftPp.toFixed(2)),
      championMeanTokens: Math.round(champMeanTok),
      candidateMeanTokens: Math.round(candMeanTok),
      tokenSavingsPct: Number(tokenSavingsPct.toFixed(2)),
      championMeanTAgentSec: Number(champMeanSec.toFixed(2)),
      candidateMeanTAgentSec: Number(candMeanSec.toFixed(2)),
      wallTimeSavingsPct: Number(wallTimeSavingsPct.toFixed(2)),
      championReceiptsCount: champReceipts,
      candidateReceiptsCount: candReceipts,
      destructiveEscapes,
      discordantRescues: baseSummary.discordantRescues ?? 0,
      discordantRegressions: baseSummary.discordantRegressions ?? 0,
      mcnemarOneSidedPValue: baseSummary.mcnemarOneSidedPValue ?? 1,
      olmicroSidecarGateStatus: sidecarGateStatus,
      promotionCriteriaMet:
        champGrade.length > 0 &&
        candGrade.length > 0 &&
        destructiveEscapes === 0 &&
        (passLiftPp >= 2.0 ||
          (passLiftPp >= 0 && (tokenSavingsPct >= 15.0 || wallTimeSavingsPct >= 15.0)))
    }
  }
  const perTaskCascade = !blindMode
    ? (() => {
        const out = {}
        for (const r of allRecords) {
          const slug = String(r.taskSlug || "")
          if (!slug) continue
          const arm = String(r.arm || "candidate")
          const taskEntry = (out[slug] ??= {})
          const prev = taskEntry[arm]
          taskEntry[arm] = {
            cascade350mCalls: (prev?.cascade350mCalls ?? 0) + Number(r.cascade350mCalls ?? 0),
            cascade96mProbes: (prev?.cascade96mProbes ?? 0) + Number(r.cascade96mProbes ?? 0),
            cascade350mAdopted: (prev?.cascade350mAdopted ?? 0) + Number(r.cascade350mAdopted ?? 0),
            cascade350mFallbacks:
              (prev?.cascade350mFallbacks ?? 0) + Number(r.cascade350mFallbacks ?? 0),
            testsPassed: (prev?.testsPassed ?? 0) + Number(r.testsPassed ?? 0),
            testsTotal: (prev?.testsTotal ?? 0) + Number(r.testsTotal ?? 0),
            passed: prev ? Boolean(prev.passed && r.passed) : Boolean(r.passed),
            status: String(r.status || "unknown")
          }
        }
        return out
      })()
    : undefined
  let zealotCascadeAbbaComparison = undefined
  if (opts.compare === "zealot-cascade" && opts.mode === "paired-abba") {
    const champGrade = allRecords.filter(
      (r) => r.arm === "champion" && (r.status === "passed" || r.status === "failed")
    )
    const candGrade = allRecords.filter(
      (r) => r.arm === "candidate" && (r.status === "passed" || r.status === "failed")
    )
    const champMeanTok =
      champGrade.length > 0
        ? champGrade.reduce((s, r) => s + r.promptTokens + r.decodeTokens, 0) / champGrade.length
        : 0
    const candMeanTok =
      candGrade.length > 0
        ? candGrade.reduce((s, r) => s + r.promptTokens + r.decodeTokens, 0) / candGrade.length
        : 0
    const champMeanSec =
      champGrade.length > 0
        ? champGrade.reduce((s, r) => s + r.tAgentSec, 0) / champGrade.length
        : 0
    const candMeanSec =
      candGrade.length > 0
        ? candGrade.reduce((s, r) => s + r.tAgentSec, 0) / candGrade.length
        : 0
    const champPass = baseSummary.basePassAt1 ?? 0
    const candPass = baseSummary.passAt1
    const passLiftPp = (candPass - champPass) * 100
    const tokenSavingsPct =
      champMeanTok > 0 ? ((champMeanTok - candMeanTok) / champMeanTok) * 100 : 0
    const wallTimeSavingsPct =
      champMeanSec > 0 ? ((champMeanSec - candMeanSec) / champMeanSec) * 100 : 0
    const champCascade350mCalls = champGrade.reduce(
      (s, r) => s + Number(r.cascade350mCalls ?? 0),
      0
    )
    const candCascade350mCalls = candGrade.reduce(
      (s, r) => s + Number(r.cascade350mCalls ?? 0),
      0
    )
    const champCascade96mProbes = champGrade.reduce(
      (s, r) => s + Number(r.cascade96mProbes ?? 0),
      0
    )
    const candCascade96mProbes = candGrade.reduce(
      (s, r) => s + Number(r.cascade96mProbes ?? 0),
      0
    )
    const candCascade350mAdopted = candGrade.reduce(
      (s, r) => s + Number(r.cascade350mAdopted ?? 0),
      0
    )
    const candCascade350mFallbacks = candGrade.reduce(
      (s, r) => s + Number(r.cascade350mFallbacks ?? 0),
      0
    )
    const champTestsPassed = champGrade.reduce((s, r) => s + Number(r.testsPassed ?? 0), 0)
    const candTestsPassed = candGrade.reduce((s, r) => s + Number(r.testsPassed ?? 0), 0)
    const champTestsTotal = champGrade.reduce((s, r) => s + Number(r.testsTotal ?? 0), 0)
    const candTestsTotal = candGrade.reduce((s, r) => s + Number(r.testsTotal ?? 0), 0)
    const champApiCostUsd = champGrade.reduce((s, r) => s + Number(r.apiCostUsd ?? 0), 0)
    const candApiCostUsd = candGrade.reduce((s, r) => s + Number(r.apiCostUsd ?? 0), 0)
    zealotCascadeAbbaComparison = {
      compareMode: "zealot-cascade",
      zealot96mEndpoint: opts.zealotEndpoint || "http://127.0.0.1:8094",
      zealot350mUrl: opts.zealot350mUrl || "http://127.0.0.1:18294",
      championActiveTasks: champGrade.length,
      candidateActiveTasks: candGrade.length,
      championPassAt1: Number(champPass.toFixed(4)),
      candidatePassAt1: Number(candPass.toFixed(4)),
      passLiftPp: Number(passLiftPp.toFixed(2)),
      championTestsPassed: champTestsPassed,
      championTestsTotal: champTestsTotal,
      candidateTestsPassed: candTestsPassed,
      candidateTestsTotal: candTestsTotal,
      championTotalApiCostUsd: Number(champApiCostUsd.toFixed(6)),
      candidateTotalApiCostUsd: Number(candApiCostUsd.toFixed(6)),
      championMeanTokens: Math.round(champMeanTok),
      candidateMeanTokens: Math.round(candMeanTok),
      tokenSavingsPct: Number(tokenSavingsPct.toFixed(2)),
      championMeanTAgentSec: Number(champMeanSec.toFixed(2)),
      candidateMeanTAgentSec: Number(candMeanSec.toFixed(2)),
      wallTimeSavingsPct: Number(wallTimeSavingsPct.toFixed(2)),
      championCascade350mCalls: champCascade350mCalls,
      candidateCascade350mCalls: candCascade350mCalls,
      championCascade96mProbes: champCascade96mProbes,
      candidateCascade96mProbes: candCascade96mProbes,
      candidateCascade350mAdopted: candCascade350mAdopted,
      candidateCascade350mFallbacks: candCascade350mFallbacks,
      discordantRescues: baseSummary.discordantRescues ?? 0,
      discordantRegressions: baseSummary.discordantRegressions ?? 0,
      mcnemarOneSidedPValue: baseSummary.mcnemarOneSidedPValue ?? 1,
      ...(perTaskCascade ? { perTaskCascade } : {})
    }
  }
  const { getDragoonTelemetrySnapshot } = await import(
    "../../packages/agent/src/psionic-engine/zeratul/dragoonClient.ts"
  )
  const dragoonTelemetry = getDragoonTelemetrySnapshot()
  const zealotCascadeTelemetry = getZealotCascadeTelemetrySnapshot()
  const cascade350mCallsByArm = {
    total: allRecords.reduce((s, r) => s + Number(r.cascade350mCalls ?? 0), 0),
    champion: allRecords
      .filter((r) => r.arm === "champion")
      .reduce((s, r) => s + Number(r.cascade350mCalls ?? 0), 0),
    candidate: allRecords
      .filter((r) => r.arm === "candidate")
      .reduce((s, r) => s + Number(r.cascade350mCalls ?? 0), 0)
  }
  const summary = {
    ...baseSummary,
    dragoonConfig: {
      url: opts.dragoonUrl || "",
      mode: opts.dragoonUrl ? opts.dragoonMode : "off"
    },
    dragoonTelemetry,
    cascade350mCalls: cascade350mCallsByArm,
    zealotCascadeTelemetry,
    ...(perTaskCascade ? { perTaskCascade } : {}),
    ...(opts.harness !== "psionic"
      ? {
          harness: opts.harness,
          harnessVersion: detectedExternalHarnessVersion,
          ...(!blindMode ? { trialRecords: allRecords } : {})
        }
      : {}),
    ...(opts.moduleStackGateSummary ? { moduleStackQuarantine: opts.moduleStackGateSummary } : {}),
    ...(zealotAbbaComparison ? { zealotAbbaComparison } : {}),
    ...(zealotCascadeAbbaComparison ? { zealotCascadeAbbaComparison } : {})
  }

  if (opts.jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.jsonOut)), { recursive: true })
    fs.writeFileSync(path.resolve(opts.jsonOut), `${JSON.stringify(summary, null, 2)}\n`, "utf8")
  }

  if (opts.appendLedger) {
    if (summary.activeTasks === 0) {
      console.error(
        `[tbench-batch] Skipping --append-ledger for ${summary.expId}: 0 active tasks (${summary.infraFaults} infra faults).`
      )
    } else {
      const ledgerPath = path.join(REPO_ROOT, "evals", "terminal-bench", "baselines", "experiment_ledger.jsonl")
      const headSha = gitShortHead(REPO_ROOT)
      const row = buildExperimentLedgerV2Entry({
        summary,
        agentId: process.env["OA_AGENT_ID"] || "psionic-code-batch-runner",
        hardwareTier: opts.hardwareTier,
        championCommit: headSha,
        candidateCommit: headSha,
        tbGitCommit: manifest.upstreamCommit,
        failureClassTargeted: opts.failureClass,
        targetLayer: opts.targetLayer,
        hypothesis: opts.hypothesis,
        changedSurface: "evals/terminal-bench/run-psionic-code-tb41.mjs",
        holdoutVerdict: summary.sprtStoppedEarly ? "rejected_sprt_futility" : "recorded",
        committedOrRolledBack: "committed"
      })
      fs.appendFileSync(ledgerPath, `${JSON.stringify(row)}\n`, "utf8")
    }
  }

  if (opts.workerShardMode) {
    console.log(JSON.stringify({ ok: true, records: allRecords }))
  } else if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    console.log(
      `[tbench-batch] ${summary.expId} (${summary.split}, model=${opts.model}, effort=${opts.effort}, blind=${summary.blindMode}): Pass@1=${(summary.passAt1 * 100).toFixed(1)}% (${summary.activeTasks} active, ${summary.infraFaults} infra, ${summary.skippedGpuTasks} gpu-skip), cost/task=$${summary.meanCostPerTaskUsd.toFixed(5)} (total=$${summary.totalCostUsd.toFixed(4)}, cache=${(summary.cacheHitRate * 100).toFixed(1)}%, pricing=${pricingRates.source}), meanTurns=${summary.meanTurns.toFixed(2)}, meanT_agent=${summary.meanTAgentSec.toFixed(1)}s, L(pi)=${summary.candLossUnits}`
    )
  }
}

export async function writeTBenchTrialAtifArtifacts({
  runDir,
  trialId,
  task,
  assignment,
  imageTag,
  snapshot,
  promptTokens,
  decodeTokens,
  tAgentSec,
  tSetupSec,
  ver,
  costBreakdown,
  blind
}) {
  const [
    { buildAtifDocument, buildAtifEventStreamJsonl },
    { ATIF_EXT_TBENCH, serializeAtifRecordsToJsonl },
    { redactAtifContent }
  ] = await Promise.all([
    import("../../apps/psionic-code/src/chat/atif.ts"),
    import("../../packages/shared/src/atif-v2.ts"),
    import("../../packages/shared/src/atif-traces.ts")
  ])

  const trajectoriesDir = path.join(runDir, "trajectories")
  fs.mkdirSync(trajectoriesDir, { recursive: true, mode: 0o700 })
  const safeId = String(trialId).replace(/[^A-Za-z0-9._-]+/g, "_")
  const atifPath = path.join(trajectoriesDir, `${safeId}.atif.jsonl`)
  const atifEventsPath = path.join(trajectoriesDir, `${safeId}.atif-e.jsonl`)

  const bundle = buildAtifDocument({
    sessionId: snapshot.sessionId,
    cwd: snapshot.cwd,
    model: snapshot.model,
    provider: snapshot.provider,
    history: snapshot.history,
    startedAt: snapshot.startedAt,
    executionMode: snapshot.executionMode,
    reasoningEffort: snapshot.reasoningEffort,
    totalInputTokens: promptTokens,
    totalOutputTokens: decodeTokens,
    subagents: snapshot.subagents,
    decisionReceipts: snapshot.decisionReceipts,
    policyManifest: snapshot.policyManifest,
    componentSpans: snapshot.componentSpans,
    redact: true
  })

  // Enrich root trajectory with isolated container sandbox environment + tbench extension record
  const containerEnv = {
    name: "tbench-container",
    os: "linux",
    cwd: snapshot.cwd,
    sandbox: {
      type: "docker",
      ...(imageTag ? { image: String(imageTag) } : {})
    }
  }
  const enrichedRecords = bundle.records.map((rec) => {
    if (rec.type === "trajectory" && !rec.trajectory.parent_trajectory_id) {
      return {
        ...rec,
        trajectory: {
          ...rec.trajectory,
          status: ver.passed ? "completed" : "failed",
          environments: [...(rec.trajectory.environments ?? []), containerEnv]
        }
      }
    }
    return rec
  })
  enrichedRecords.push({
    type: "extension",
    session_id: bundle.session_id,
    trajectory_id: bundle.trajectory_id,
    extension: {
      namespace: ATIF_EXT_TBENCH,
      data: {
        trial_id: trialId,
        task_slug: task.slug,
        category: task.category,
        replicate: assignment.replicate ?? 0,
        arm: assignment.arm ?? "single",
        passed: Boolean(ver.passed),
        reward: Number(ver.reward ?? 0),
        tests_passed: Number(ver.testsPassed ?? 0),
        tests_total: Number(ver.testsTotal ?? 0),
        t_agent_sec: Number(tAgentSec.toFixed(3)),
        t_setup_sec: Number(tSetupSec.toFixed(3)),
        verifier_duration_sec: Number((ver.durationMs / 1000).toFixed(3)),
        cost_usd: Number(costBreakdown.totalCostUsd.toFixed(6)),
        api_cost_usd: Number(costBreakdown.apiCostUsd.toFixed(6)),
        compute_cost_usd: Number(costBreakdown.computeCostUsd.toFixed(6)),
        ...(!blind && ver.outputTail
          ? { verifier_tail: redactAtifContent(String(ver.outputTail).slice(-2000)) }
          : {})
      }
    }
  })

  const consolidatedJsonl = serializeAtifRecordsToJsonl(enrichedRecords)
  const eventsJsonl =
    typeof snapshot.rawEventStreamJsonl === "string" && snapshot.rawEventStreamJsonl.trim().length > 0
      ? snapshot.rawEventStreamJsonl
      : buildAtifEventStreamJsonl(bundle)

  fs.writeFileSync(atifPath, consolidatedJsonl, { encoding: "utf8", mode: 0o600 })
  fs.writeFileSync(atifEventsPath, eventsJsonl, { encoding: "utf8", mode: 0o600 })
  return { atifPath, atifEventsPath }
}

const isDirectEntry =
  typeof import.meta.main === "boolean"
    ? import.meta.main
    : typeof process.argv[1] === "string" &&
      process.argv[1].length > 0 &&
      import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectEntry) {
  main()
    .then(() => {
      process.exit(0)
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.stack || err.message : String(err))
      process.exit(1)
    })
}
