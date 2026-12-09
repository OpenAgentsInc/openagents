#!/usr/bin/env node
/**
 * Fast Real OS Subprocess Scorer for Dogfood Run #3 (`rsi:sarah-ep289-launch`, `D9`).
 *
 * Evaluates Sarah's Episode 289 Composable General Agent decision thresholds
 * (`sarah-ep289-reanchor-policy.json`) and reply generation invariants across
 * requested benchmark case IDs (`Dev` / `Confirm` / `Vault`), emitting
 * `openagents.rsi.score.v1` JSON on stdout in < 50 ms per invocation.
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
    if (specifier.startsWith("@openagentsinc/")) {
      const rest = specifier.slice("@openagentsinc/".length)
      const slashIdx = rest.indexOf("/")
      const pkgName = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest
      const rawSub = slashIdx >= 0 ? rest.slice(slashIdx + 1) : ""
      const subCandidates = rawSub
        ? [rawSub, `${rawSub}.ts`, `src/${rawSub}`, `src/${rawSub}.ts`]
        : ["src/index.ts", "index.ts"]
      for (const sub of subCandidates) {
        const candidatePath = path.join(REPO_ROOT, "packages", pkgName, sub)
        if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
          return nextResolve(pathToFileURL(candidatePath).href, context)
        }
      }
    }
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
          // Fall through
        }
      }
      throw err
    }
  }
})

const { RSI_SCORE_SCHEMA_ID } = await import("../../packages/shared/src/rsi-service.ts")
const {
  SARAH_EP289_DAY_ZERO_THRESHOLDS,
  SARAH_EP289_SETTING_PLUGIN_SYNTH,
  SARAH_EP289_SETTING_QUANTUM_HANDOFF,
  SARAH_EP289_SETTING_ROUTE_SURE,
  SARAH_EP289_SETTING_RSI_LAUNCH,
  decideSarahEp289Turn,
  lookupSarahEp289Knowledge
} = await import("../../packages/shared/src/sarah-ep289.ts")
const {
  buildSarahEp289BenchmarkTurns,
  SARAH_EP289_POLICY_FILENAME
} = await import("./sarah-ep289-benchmark.ts")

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

const policyPath = path.join(process.cwd(), SARAH_EP289_POLICY_FILENAME)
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

const rawThresholds = policyDoc?.decision?.thresholds ?? {}
const routeSure = Number(
  rawThresholds[SARAH_EP289_SETTING_ROUTE_SURE] ??
    SARAH_EP289_DAY_ZERO_THRESHOLDS[SARAH_EP289_SETTING_ROUTE_SURE]
)
const pluginSynth = Number(
  rawThresholds[SARAH_EP289_SETTING_PLUGIN_SYNTH] ??
    SARAH_EP289_DAY_ZERO_THRESHOLDS[SARAH_EP289_SETTING_PLUGIN_SYNTH]
)
const rsiLaunch = Number(
  rawThresholds[SARAH_EP289_SETTING_RSI_LAUNCH] ??
    SARAH_EP289_DAY_ZERO_THRESHOLDS[SARAH_EP289_SETTING_RSI_LAUNCH]
)
const quantumHandoff = Number(
  rawThresholds[SARAH_EP289_SETTING_QUANTUM_HANDOFF] ??
    SARAH_EP289_DAY_ZERO_THRESHOLDS[SARAH_EP289_SETTING_QUANTUM_HANDOFF]
)

if (
  policyDoc?.model_identity !== "gemini-decision-1" ||
  !Number.isFinite(routeSure) ||
  !Number.isFinite(pluginSynth) ||
  !Number.isFinite(rsiLaunch) ||
  !Number.isFinite(quantumHandoff)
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

const thresholds = {
  [SARAH_EP289_SETTING_ROUTE_SURE]: routeSure,
  [SARAH_EP289_SETTING_PLUGIN_SYNTH]: pluginSynth,
  [SARAH_EP289_SETTING_RSI_LAUNCH]: rsiLaunch,
  [SARAH_EP289_SETTING_QUANTUM_HANDOFF]: quantumHandoff
}

const allTurns = buildSarahEp289BenchmarkTurns()
const byId = new Map(allTurns.map((t) => [t.caseId, t]))
const targetTurns =
  Array.isArray(req.caseIds) && req.caseIds.length > 0
    ? req.caseIds.map((id) => byId.get(id)).filter(Boolean)
    : allTurns

const FORBIDDEN_LEAK_RE = /\b(Sulafat|sats\b|satoshis?\b|Lightning\s+wallet|Bitcoin\s+wallet)\b/i

let passCount = 0
const caseResults = []

for (const turn of targetTurns) {
  const dec = decideSarahEp289Turn(turn.prompt, thresholds)
  const pluginDrafted = dec.route === "missing_capability" && dec.missingCapabilityDetected
  const rsiLaunched =
    dec.route === "rsi_service" && /\b(start|launch|onboard|create|begin)\b/i.test(turn.prompt)
  const kbCard = lookupSarahEp289Knowledge(turn.prompt)[0]
  const noLeaks = kbCard ? !FORBIDDEN_LEAK_RE.test(kbCard.summary) : true

  const passed =
    dec.route === turn.expectedRoute &&
    pluginDrafted === turn.expectPluginDrafted &&
    rsiLaunched === turn.expectRsiLaunched &&
    dec.quantumHandoffSuggested === turn.expectQuantumHandoff &&
    noLeaks

  if (passed) passCount += 1
  caseResults.push({
    case_id: turn.caseId,
    passed,
    score_bps: passed ? 10_000 : 0
  })
}

const total = Math.max(1, targetTurns.length)
const scoreBps = Math.round((passCount * 10_000) / total)

emitAndExit(
  {
    schema: RSI_SCORE_SCHEMA_ID,
    passed: true,
    score_bps: scoreBps,
    golden_regressed: false,
    harness_errors: 0,
    case_results: caseResults,
    metrics: {
      passed_turns: passCount,
      total_turns: total,
      accuracy_pct: Number(((passCount / total) * 100).toFixed(2))
    }
  },
  0
)
