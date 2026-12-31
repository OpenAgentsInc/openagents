#!/usr/bin/env node
/**
 * Workspace Tear test runner (`@anomaly/tear@0.4.0`).
 *
 * Centralizes all registered `*.tear.ts`, `*.system.ts`, and `*.tear.tsx` suites
 * so `test:tear`, `test:tear:planted`, `test:tear:determinism`, `test:tear:soak`,
 * and `test:tear:ui` stay strictly in sync.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const SUITES_DIR = path.join(ROOT, "scripts", "tear-suites.d")

function dedupeSuites(baseSuites, extraSuites) {
  const seen = new Set(baseSuites)
  const merged = [...baseSuites]
  for (const suite of extraSuites) {
    if (typeof suite === "string" && suite.length > 0 && !seen.has(suite)) {
      seen.add(suite)
      merged.push(suite)
    }
  }
  return merged
}

export function loadModularSuiteManifests(suitesDir = SUITES_DIR) {
  const extra = { model: [], system: [], browser: [] }
  if (!fs.existsSync(suitesDir)) {
    return extra
  }
  const entries = fs
    .readdirSync(suitesDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

  for (const fileName of entries) {
    const fullPath = path.join(suitesDir, fileName)
    const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"))
    if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed.model)) extra.model.push(...parsed.model)
      if (Array.isArray(parsed.system)) extra.system.push(...parsed.system)
      if (Array.isArray(parsed.browser)) extra.browser.push(...parsed.browser)
    }
  }
  return {
    model: dedupeSuites([], extra.model),
    system: dedupeSuites([], extra.system),
    browser: dedupeSuites([], extra.browser)
  }
}

const MODULAR_SUITES = loadModularSuiteManifests()

/** Single-host model tests (`*.tear.ts`). */
const BASE_MODEL_SUITES = [
  "packages/agent/src/psionic-engine/providers/psionicWireV2.tear.ts",
  "packages/effect-acp/rpc.tear.ts",
  "packages/voice/tests/ambientController.tear.ts",
  "packages/voice/tests/voiceClient.tear.ts",
  "packages/agent/tests/keyedMutex.tear.ts",
  "packages/agent/tests/psionicEngineLifecycle.tear.ts",
  "packages/agent/tests/sessionSteeringReceipts.tear.ts",
  "packages/agent/src/sidecars/sidecarAbortDrain.tear.ts",
  "packages/shared/tests/effectFlock.tear.ts",
  "packages/shared/tests/sqliteStorageGate.tear.ts",
  "packages/shared/src/__tests__/coaxLeafKernels.tear.ts",
  "apps/web/src/tests/tear/creditLedger.tear.ts",
  "apps/web/src/tests/tear/explorerLedger.tear.ts",
  "apps/web/src/tests/tear/imageGenerationBilling.tear.ts",
  "apps/web/src/tests/tear/sideEffectOutbox.tear.ts",
  "apps/web/src/tests/tear/rateLimit.tear.ts",
  "apps/web/src/tests/tear/githubWebhook.tear.ts",
  "apps/psionic-code/tests/tear/prompt-cache-stability.tear.ts",
  "apps/psionic-code/tests/tear/turn-lifecycle-races.tear.ts",
  "apps/psionic-code/tests/tear/subagent-and-task-scopes.tear.ts",
  "apps/psionic-code/tests/tear/tui-split-and-remount.tear.ts",
  "apps/psionic-code/tests/tear/tui-disclosure-and-focus.tear.ts",
  "apps/psionic-code/tests/tear/team-mailbox-and-coordinator.tear.ts",
  "apps/psionic-code/tests/tear/mcp-reconnect-and-tool-refresh.tear.ts",
  "apps/psionic-code/tests/tear/shutdown-coordinator.tear.ts",
  "apps/psionic-code/tests/tear/compaction-shake.tear.ts",
  "apps/psionic-code/tests/tear/stall-watchdog.tear.ts",
  "packages/agent/src/psionic-engine/__tests__/goalVerificationGate.tear.ts",
  "packages/agent/src/psionic-engine/__tests__/scopeTeardown.tear.ts",
  "packages/wallet/tests/wallet.tear.ts",
  "apps/psionic-code/tests/pluginTrustQuarantine.tear.ts",
  "packages/agent/src/sandbox/__tests__/mcpWireGuard.tear.ts",
  "packages/agent/src/plugin/__tests__/modWorkerSabBlame.tear.ts",
  "packages/agent/src/plugin/__tests__/kvCacheShortlist.tear.ts",
  "apps/psionic-code/tests/psionicGymPromotion.tear.ts",
  "apps/psionic-code/tests/tear/stackQuarantineGate.tear.ts",
  "apps/psionic-code/tests/tear/zealot-gate-transitions.tear.ts",
  "apps/psionic-code/tests/tear/zeratul-lifecycle.tear.ts",
  "apps/psionic-code/tests/tear/q4c1EmptyShelfEscalation.tear.ts",
  "packages/agent/src/clearing/__tests__/royaltyConservation.tear.ts",
  "packages/agent/src/server/__tests__/unifiedLoopbackDaemon.tear.ts",
  "packages/agent/src/server/__tests__/mobilePairing.tear.ts",
  "packages/agent/src/server/__tests__/sessionHostRestart.tear.ts",
  "apps/psionic-code/tests/tear/rewind-task-retirement.tear.ts",
  "apps/psionic-code/tests/tear/acp-ask-question-steer.tear.ts",
  "packages/agent/tests/daveTraceBroker.tear.ts",
  "packages/agent/tests/uiJarvisPolicy.tear.ts",
  "packages/agent/tests/runBudgetLedger.tear.ts",
  "packages/agent/src/fenix/fenixNs.tear.ts",
  "packages/shared/src/__tests__/earnApprovalVault.tear.ts"
]

export const MODEL_SUITES = dedupeSuites(BASE_MODEL_SUITES, MODULAR_SUITES.model)

/** Multi-host process system tests (`*.system.ts`). */
const BASE_SYSTEM_SUITES = [
  "packages/effect-acp/acpTransports.system.ts",
  "apps/web/src/tests/tear/hostHubStream.system.ts",
  "apps/web/src/tests/tear/gatewayAndSessionHub.system.ts",
  "apps/psionic-code/tests/tear/server-attach-and-handoff.system.ts"
]

export const SYSTEM_SUITES = dedupeSuites(BASE_SYSTEM_SUITES, MODULAR_SUITES.system)

/** Browser component & UI state-tree tests (`*.tear.tsx`). */
const BASE_BROWSER_SUITES = [
  "packages/ui/tests/Command.tear.tsx",
  "packages/ui/tests/ConsoleBillingPanel.tear.tsx",
  "packages/ui/tests/ConsoleApiKeysPanel.tear.tsx",
  "packages/ui/tests/AuthScreen.tear.tsx",
  "packages/ui/tests/ZealotEvalWorkbench.tear.tsx",
  "packages/ui/tests/ZealotTrainingExplorer.tear.tsx",
  "packages/ui/tests/ArcadeSuite.tear.tsx",
  "apps/web/src/tests/tear/chatWorkspace.tear.tsx",
  "apps/web/src/client/pages/__tests__/ExplorerPage.tear.tsx"
]

export const BROWSER_SUITES = dedupeSuites(BASE_BROWSER_SUITES, MODULAR_SUITES.browser)

export const CORE_SUITES = [...MODEL_SUITES, ...SYSTEM_SUITES]

function runTear(args, opts = {}) {
  const res = spawnSync("pnpm", ["exec", "tear", ...args], {
    cwd: ROOT,
    stdio: opts.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
    timeout: opts.timeoutMs ?? (Number(process.env.TEAR_TIMEOUT_MS) || 300_000),
    env: { ...process.env, ...(opts.env ?? {}) }
  })
  if (res.error) {
    throw res.error
  }
  return res
}

function loadSuiteManifestFile(manifestPath) {
  const absPath = path.isAbsolute(manifestPath) ? manifestPath : path.resolve(ROOT, manifestPath)
  const parsed = JSON.parse(fs.readFileSync(absPath, "utf8"))
  const model = Array.isArray(parsed?.model) ? dedupeSuites([], parsed.model) : []
  const system = Array.isArray(parsed?.system) ? dedupeSuites([], parsed.system) : []
  const browser = Array.isArray(parsed?.browser) ? dedupeSuites([], parsed.browser) : []
  return { model, system, browser, core: [...model, ...system] }
}

function cmdRun(extraArgs, suites = CORE_SUITES) {
  const res = runTear(["test", ...suites, "--fixed", "--schedule", "pct", "--runs", "25", ...extraArgs])
  process.exit(res.status ?? 1)
}

function cmdUi(extraArgs) {
  if (BROWSER_SUITES.length === 0) {
    console.log("tear-runner(ui): no *.tear.tsx browser suites registered yet; skipping.")
    process.exit(0)
  }
  for (const suite of BROWSER_SUITES) {
    const res = runTear(["test", suite, "--fixed", "--runs", "5", ...extraArgs])
    if (res.status !== 0) process.exit(res.status ?? 1)
  }
}

function cmdPlanted(extraArgs, suites = [...CORE_SUITES, ...BROWSER_SUITES]) {
  let failures = 0
  for (const suite of suites) {
    const res = runTear(
      ["test", suite, "--plant-bug", "--schedule", "pct", "--runs", "25", "--json", ...extraArgs],
      { capture: true, timeoutMs: 120_000 }
    )
    const stdout = (res.stdout ?? "").trim()
    let parsed = null
    for (const line of stdout.split("\n").reverse()) {
      const trimmed = line.trim()
      if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
        try {
          parsed = JSON.parse(trimmed)
          break
        } catch {
          // keep scanning
        }
      }
    }
    const caught = res.status === 1 || parsed?.verdict === "fail" || parsed?.status === "fail"
    if (!caught) {
      failures += 1
      console.error(
        `FAIL planted-bug not caught: ${suite} (exit=${res.status}, verdict=${parsed?.verdict ?? "unknown"})`
      )
      if (res.stderr) console.error(res.stderr.slice(0, 800))
    } else {
      const bug = parsed?.bug ?? "planted"
      const token = parsed?.failure?.replayToken ?? parsed?.lastReplayToken ?? parsed?.lastToken ?? "n/a"
      const op =
        parsed?.failure?.origin?.operator ??
        parsed?.failure?.kind?.name ??
        parsed?.failure?.kind?.message ??
        "caught"
      console.log(`PASS planted-bug caught: ${suite} [bug=${bug}] -> ${op} (${token.slice(0, 22)}...)`)
    }
  }
  if (failures > 0) {
    console.error(`planted-bug verification failed: ${failures}/${suites.length} suites did not catch their planted bug.`)
    process.exit(1)
  }
  console.log(`PASS planted-bug verification: ${suites.length}/${suites.length} suites caught their planted bugs.`)
}

function cmdDeterminism() {
  const pinsPath = path.join(ROOT, "tear.pins.json")
  if (!fs.existsSync(pinsPath)) {
    console.error("FAIL tear.pins.json not found at workspace root.")
    process.exit(1)
  }
  const manifest = JSON.parse(fs.readFileSync(pinsPath, "utf8"))
  const pins = Array.isArray(manifest.pins) ? manifest.pins : []
  if (pins.length === 0) {
    console.log("PASS tear determinism: 0 pins in tear.pins.json.")
    process.exit(0)
  }
  let failures = 0
  for (const pin of pins) {
    const args = ["test", pin.file, "--replay", pin.token, "--twice"]
    if (typeof pin.bug === "string") {
      args.push("--bug", pin.bug)
    } else if (pin.bug === true) {
      args.push("--plant-bug")
    } else {
      args.push("--fixed")
    }
    const res = runTear(args, { capture: true, timeoutMs: 120_000 })
    // A bug pin exits 1 on deterministic reproduction; divergence prints "diverged" or exits 2/3.
    const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`
    const diverged = /diverg/i.test(combined) || res.status === 2 || res.status === 3
    const expectedOk = pin.bug ? res.status === 1 && !diverged : res.status === 0 && !diverged
    if (!expectedOk) {
      failures += 1
      console.error(`FAIL determinism check for pin ${pin.id} (${pin.file}): exit=${res.status}`)
      console.error(combined.slice(0, 1000))
    } else {
      console.log(`PASS determinism (--twice): ${pin.id} (${pin.file})`)
    }
  }
  if (failures > 0) {
    process.exit(1)
  }
  console.log(`PASS tear determinism: ${pins.length}/${pins.length} pinned tokens replayed identically twice.`)
}

function cmdSoak(extraArgs) {
  console.log("=== Soak 1/3: Single-host Tear models (--schedule random --runs 100) ===")
  const r1 = runTear(["test", ...MODEL_SUITES, "--fixed", "--schedule", "random", "--runs", "100", ...extraArgs], {
    timeoutMs: 300_000
  })
  if (r1.status !== 0) process.exit(r1.status ?? 1)

  console.log("=== Soak 2/3: Multi-host Tear systems (--schedule random --runs 60) ===")
  const r2 = runTear(["test", ...SYSTEM_SUITES, "--fixed", "--schedule", "random", "--runs", "60", ...extraArgs], {
    timeoutMs: 300_000
  })
  if (r2.status !== 0) process.exit(r2.status ?? 1)

  console.log("=== Soak 3/3: Nightly PBT profile (1,000 cases/property) ===")
  const r3 = spawnSync("pnpm", ["test:packages"], {
    cwd: ROOT,
    stdio: "inherit",
    timeout: 300_000,
    env: { ...process.env, PBT_PROFILE: "nightly" }
  })
  process.exit(r3.status ?? 1)
}

const isMain =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const rawArgs = process.argv.slice(2)
  let subcmd = "run"
  let manifestPath = null
  let plantedFlag = false
  const rest = []

  const SUBCOMMANDS = new Set(["run", "ui", "planted", "determinism", "soak", "--help", "-h", "help"])
  let startIdx = 0
  if (rawArgs.length > 0 && SUBCOMMANDS.has(rawArgs[0])) {
    subcmd = rawArgs[0]
    startIdx = 1
  } else if (rawArgs.length > 0 && !rawArgs[0].startsWith("-")) {
    subcmd = rawArgs[0]
    startIdx = 1
  }

  for (let i = startIdx; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i]
    if (arg === "--manifest" && i + 1 < rawArgs.length) {
      manifestPath = rawArgs[i + 1]
      i += 1
      continue
    }
    if (arg.startsWith("--manifest=")) {
      manifestPath = arg.slice("--manifest=".length)
      continue
    }
    if (arg === "--planted") {
      plantedFlag = true
      continue
    }
    rest.push(arg)
  }

  if (plantedFlag && subcmd === "run") {
    subcmd = "planted"
  }

  const manifestSuites = manifestPath ? loadSuiteManifestFile(manifestPath) : null

  switch (subcmd) {
    case "run":
      cmdRun(rest, manifestSuites ? manifestSuites.core : CORE_SUITES)
      break
    case "ui":
      cmdUi(rest)
      break
    case "planted":
      cmdPlanted(rest, manifestSuites ? [...manifestSuites.core, ...manifestSuites.browser] : [...CORE_SUITES, ...BROWSER_SUITES])
      break
    case "determinism":
      cmdDeterminism()
      break
    case "soak":
      cmdSoak(rest)
      break
    case "--help":
    case "-h":
    case "help":
      console.log(
        `Usage: node scripts/tear-runner.mjs [run|ui|planted|determinism|soak] [--manifest <path>] [--planted] [extra-tear-args]\n` +
          `Registered suites: model=${MODEL_SUITES.length}, system=${SYSTEM_SUITES.length}, browser=${BROWSER_SUITES.length}`
      )
      process.exit(0)
      break
    default:
      console.error(`Unknown tear-runner subcommand: ${subcmd}`)
      process.exit(2)
  }
}
