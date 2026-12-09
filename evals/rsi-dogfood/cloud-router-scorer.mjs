#!/usr/bin/env node
/**
 * Real OS Subprocess Scorer for Dogfood Run #2 Loop 1 (`rsi:cloud-router-reanchor`, `D2`).
 *
 * Reads RSI probe stdin JSON (`{ benchmarkId, slug, probeMode, trialIndex, caseIds }`),
 * loads candidate `cloud-router-reanchor-policy.json` from `process.cwd()`, executes the
 * real `makeOpenAgentsCloudRouter` (`OpenAgentsCloudRouter.ts`) + `classifyEpisode289CapabilityRoute`
 * (`test-time-capabilities.ts`) across the requested benchmark case IDs, and emits
 * `openagents.rsi.score.v1` JSON on stdout (`direction: "maximize"`, `Route Pass@1 (%)`).
 */
import fs from "node:fs"
import { registerHooks } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")
const WEB_PARENT_URL = pathToFileURL(path.join(REPO_ROOT, "apps/web/package.json")).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      const resolved = nextResolve(specifier, context)
      if (resolved.url.endsWith(".json") && resolved.importAttributes?.type !== "json") {
        return {
          ...resolved,
          importAttributes: { ...resolved.importAttributes, type: "json" }
        }
      }
      return resolved
    } catch (err) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL?.startsWith("file://") &&
        !/\.(?:[cm]?[jt]sx?|json|node)$/i.test(specifier)
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL))
        for (const candidate of [
          `${specifier}.ts`,
          `${specifier}.mts`,
          `${specifier}/index.ts`
        ]) {
          const fullPath = path.resolve(parentDir, candidate)
          if (fs.existsSync(fullPath)) {
            return nextResolve(pathToFileURL(fullPath).href, context)
          }
        }
      }
      if (!specifier.startsWith(".") && !specifier.startsWith("file:") && !specifier.startsWith("node:")) {
        try {
          return nextResolve(specifier, { ...context, parentURL: WEB_PARENT_URL })
        } catch {
          // Fall through to original resolution error
        }
      }
      throw err
    }
  }
})

const { Effect } = await import("effect")
const { RSI_SCORE_SCHEMA_ID } = await import("../../packages/shared/src/rsi-service.ts")
const {
  makeOpenAgentsCloudRouter,
  ROUTER_CAPABILITY_SURE_SETTING,
  ROUTER_ENGINE_SURE_SETTING,
  ROUTER_STATION_SURE_SETTING
} = await import("../../apps/web/src/server/OpenAgentsCloudRouter.ts")
const {
  buildCloudRouterBenchmarkTurns,
  buildVerifiedLinearPluginFixture,
  CLOUD_ROUTER_POLICY_FILENAME
} = await import("./cloud-router-benchmark.ts")

const emitAndExit = (payload, code) => {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
  process.exit(code)
}

const stdinRaw = fs.readFileSync(0, "utf8").trim()
let req = {}
if (stdinRaw.length > 0) {
  try {
    req = JSON.parse(stdinRaw)
  } catch {
    emitAndExit(
      {
        schema: RSI_SCORE_SCHEMA_ID,
        passed: false,
        score_bps: 0,
        golden_regressed: false,
        harness_errors: 1
      },
      2
    )
  }
}

if (req.probeMode === "null_probe" || req.probeMode === "broken_golden_probe") {
  emitAndExit(
    {
      schema: RSI_SCORE_SCHEMA_ID,
      passed: false,
      score_bps: 0,
      golden_regressed: req.probeMode === "broken_golden_probe",
      harness_errors: 0
    },
    1
  )
}

const policyPath = path.join(process.cwd(), CLOUD_ROUTER_POLICY_FILENAME)
if (!fs.existsSync(policyPath)) {
  emitAndExit(
    {
      schema: RSI_SCORE_SCHEMA_ID,
      passed: false,
      score_bps: 0,
      golden_regressed: true,
      harness_errors: 0
    },
    0
  )
}

let policyDoc
try {
  policyDoc = JSON.parse(fs.readFileSync(policyPath, "utf8"))
} catch {
  emitAndExit(
    {
      schema: RSI_SCORE_SCHEMA_ID,
      passed: false,
      score_bps: 0,
      golden_regressed: true,
      harness_errors: 0
    },
    0
  )
}

const thresholds = policyDoc?.decision?.thresholds ?? {}
const capSure = Number(thresholds[ROUTER_CAPABILITY_SURE_SETTING])
const stationSure = Number(thresholds[ROUTER_STATION_SURE_SETTING] ?? 0.5)
const engineSure = Number(thresholds[ROUTER_ENGINE_SURE_SETTING] ?? 0.5)

if (
  policyDoc?.model_identity !== "gemini-decision-1" ||
  !Number.isFinite(capSure) ||
  capSure < 0.05 ||
  capSure > 0.99
) {
  emitAndExit(
    {
      schema: RSI_SCORE_SCHEMA_ID,
      passed: false,
      score_bps: 0,
      golden_regressed: true,
      harness_errors: 0
    },
    0
  )
}

const allTurns = buildCloudRouterBenchmarkTurns()
const byId = new Map(allTurns.map((t) => [t.caseId, t]))
const requestedIds =
  Array.isArray(req.caseIds) && req.caseIds.length > 0 ? req.caseIds : allTurns.map((t) => t.caseId)
const targetTurns = requestedIds.map((id) => byId.get(String(id))).filter(Boolean)

if (targetTurns.length === 0) {
  emitAndExit(
    {
      schema: RSI_SCORE_SCHEMA_ID,
      passed: false,
      score_bps: 0,
      golden_regressed: false,
      harness_errors: 1
    },
    2
  )
}

const verifiedPlugin = buildVerifiedLinearPluginFixture()
let activeTurn = targetTurns[0]

const router = makeOpenAgentsCloudRouter({
  decisionThresholds: {
    [ROUTER_CAPABILITY_SURE_SETTING]: capSure,
    [ROUTER_STATION_SURE_SETTING]: stationSure,
    [ROUTER_ENGINE_SURE_SETTING]: engineSure
  },
  doorAdapter: (door) => {
    if (door !== "gemini-decision-1") {
      return Effect.fail({ reason: "unused_cascade_door" })
    }
    return Effect.succeed({
      modelIdentity: "gemini-decision-1",
      rawProbs: {
        capability: { [activeTurn.doorCapability]: activeTurn.doorCapabilityProb }
      },
      capability: activeTurn.doorCapability,
      capabilityProb: activeTurn.doorCapabilityProb,
      effort: "medium",
      latencyMs: 18
    })
  }
})

const NOW_MS = 1_796_800_000_000
const healthyMacStation = {
  stationId: "stn_mac_studio_01",
  displayName: "Mac Studio M4 Max",
  reportedAtMs: NOW_MS,
  disk_free_mb: 120_000,
  ram_free_mb: 48_000,
  cpu_load_pct: 12,
  active_agents: 0,
  os_kind: "macos",
  has_gpu: true,
  keep_clear: false,
  account_capacity_ok: true,
  apple_builds: true,
  agent_q_ready: true,
  gpu_label: "Apple M4 Max (64 GB)"
}

let passedTurns = 0
for (const turn of targetTurns) {
  activeTurn = turn
  const routed = await Effect.runPromise(
    router.routeTurn("acct_dogfood_router_bench", {
      prompt: turn.prompt,
      requestedModel: "openagents",
      stations: [healthyMacStation],
      registeredPlugins: [verifiedPlugin],
      nowMs: NOW_MS
    })
  )
  if (routed.capabilityRoute === turn.expectedRoute) {
    passedTurns += 1
  }
}

const scoreBps = Math.round((passedTurns / targetTurns.length) * 10_000)
emitAndExit(
  {
    schema: RSI_SCORE_SCHEMA_ID,
    passed: true,
    score_bps: scoreBps,
    golden_regressed: false,
    harness_errors: 0,
    metrics: {
      passed_turns: passedTurns,
      total_turns: targetTurns.length,
      route_accuracy_pct: Number(((passedTurns / targetTurns.length) * 100).toFixed(2)),
      capability_sure_prob: capSure
    }
  },
  0
)
