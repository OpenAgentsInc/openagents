/**
 * Day-to-Day Zeratul `$0` `ReAnchor` Profile Loader & Neural `oa.zealot.route-agy` Gate
 * (`packages/agent/src/psionic-engine/zeratul/daytodayProfile.ts`).
 *
 * Evaluates 4-way neural probabilities from `oa.zealot.route-agy.v2` (`S1_LOCAL_FAST`,
 * `S1_SURVEY_THEN_S2_NEON`, `S2_CARBON_DEEP`, `S2_MULTI_WORKTREE_EPIC`) through a content-addressed
 * `DecisionSettingsArtifactV1` profile (`frugal`, `balanced`, `max-speed`), honoring
 * `RunBudgetLedger` `SOFT_85_CONSERVE` (`max-speed -> frugal`) and `HARD_100_STOP` bands.
 * Falls back deterministically to `classifyDayToDayEscalationTarget` when `:8094` is offline
 * or `oa.zealot.route-agy` is not mounted.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  applyDecisionBlock,
  type DecisionBlock
} from "@openagentsinc/shared/decision-settings.ts"
import { DecisionSettingsArtifactV1 } from "@openagentsinc/shared/reanchor.ts"
import {
  resolveEffectiveBudgetProfile,
  type RunBudgetBand,
  type RunBudgetProfile
} from "../../harness/runBudgetLedger.ts"

export type DayToDayProfileName = RunBudgetProfile

export const DAYTODAY_4WAY_LABELS = [
  "S1_LOCAL_FAST",
  "S1_SURVEY_THEN_S2_NEON",
  "S2_CARBON_DEEP",
  "S2_MULTI_WORKTREE_EPIC"
] as const
export type DayToDay4WayLabel = (typeof DAYTODAY_4WAY_LABELS)[number]

export interface DayToDayProfileSettings {
  readonly name: DayToDayProfileName
  readonly escalateS2Threshold: number
  readonly routeWeights: Readonly<Record<DayToDay4WayLabel, number>>
  readonly artifactDigest?: string | undefined
  readonly source: "artifact" | "builtin"
}

export interface PersistedDayToDayState {
  readonly profile: DayToDayProfileName
  readonly budgetUsd: number
  readonly updatedAtMs: number
}

const PersistedDayToDayStateSchema = Schema.Struct({
  profile: Schema.Literals(["frugal", "balanced", "max-speed"]),
  budgetUsd: Schema.Number,
  updatedAtMs: Schema.Number
})

export const BUILTIN_DAYTODAY_PROFILES: Readonly<
  Record<DayToDayProfileName, DayToDayProfileSettings>
> = {
  frugal: {
    name: "frugal",
    escalateS2Threshold: 0.78,
    routeWeights: {
      S1_LOCAL_FAST: 2.2,
      S1_SURVEY_THEN_S2_NEON: 0.9,
      S2_CARBON_DEEP: 0.55,
      S2_MULTI_WORKTREE_EPIC: 0.5
    },
    source: "builtin"
  },
  balanced: {
    name: "balanced",
    escalateS2Threshold: 0.42,
    routeWeights: {
      S1_LOCAL_FAST: 1.05,
      S1_SURVEY_THEN_S2_NEON: 1.15,
      S2_CARBON_DEEP: 1.0,
      S2_MULTI_WORKTREE_EPIC: 1.05
    },
    source: "builtin"
  },
  "max-speed": {
    name: "max-speed",
    escalateS2Threshold: 0.089436,
    routeWeights: {
      S1_LOCAL_FAST: 0.45,
      S1_SURVEY_THEN_S2_NEON: 1.35,
      S2_CARBON_DEEP: 1.45,
      S2_MULTI_WORKTREE_EPIC: 1.6
    },
    source: "builtin"
  }
}

export function normalizeDayToDayProfileName(
  raw: string | undefined | null
): DayToDayProfileName {
  const clean = (raw ?? "").trim().toLowerCase()
  if (clean === "frugal") return "frugal"
  if (clean === "max-speed" || clean === "max_speed" || clean === "maxspeed") return "max-speed"
  return "balanced"
}

export function resolveDayToDayStatePath(opts: {
  readonly homeDir?: string | undefined
  readonly pluginsRootDir?: string | undefined
} = {}): string {
  const pluginsDir =
    opts.pluginsRootDir?.trim() ||
    process.env["PSIONIC_PLUGINS_DIR"]?.trim() ||
    path.join(opts.homeDir ?? os.homedir(), ".openagents", "plugins")
  return path.join(pluginsDir, "daytoday-state.json")
}

export function loadPersistedDayToDayState(opts: {
  readonly homeDir?: string | undefined
  readonly pluginsRootDir?: string | undefined
} = {}): PersistedDayToDayState {
  const envProfile = process.env["OA_DAYTODAY_PROFILE"]?.trim()
  const envBudgetRaw = process.env["OA_DAYTODAY_BUDGET_USD"]?.trim()
  const envBudget =
    envBudgetRaw && Number.isFinite(Number(envBudgetRaw)) && Number(envBudgetRaw) >= 0
      ? Number(envBudgetRaw)
      : undefined
  const filePath = resolveDayToDayStatePath(opts)
  try {
    if (fs.existsSync(filePath)) {
      const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"))
      const decoded = Schema.decodeUnknownOption(PersistedDayToDayStateSchema)(parsed)
      if (Option.isSome(decoded)) {
        return {
          profile: envProfile ? normalizeDayToDayProfileName(envProfile) : decoded.value.profile,
          budgetUsd: envBudget ?? Math.max(0, decoded.value.budgetUsd),
          updatedAtMs: decoded.value.updatedAtMs
        }
      }
    }
  } catch {
    // ignore corrupt/missing state file
  }
  return {
    profile: normalizeDayToDayProfileName(envProfile),
    budgetUsd: envBudget ?? 25.0,
    updatedAtMs: 0
  }
}

export function savePersistedDayToDayState(
  next: { readonly profile?: DayToDayProfileName | undefined; readonly budgetUsd?: number | undefined },
  opts: { readonly homeDir?: string | undefined; readonly pluginsRootDir?: string | undefined } = {}
): PersistedDayToDayState {
  const current = loadPersistedDayToDayState(opts)
  const merged: PersistedDayToDayState = {
    profile: next.profile ? normalizeDayToDayProfileName(next.profile) : current.profile,
    budgetUsd:
      next.budgetUsd !== undefined && Number.isFinite(next.budgetUsd) && next.budgetUsd >= 0
        ? Number(next.budgetUsd.toFixed(2))
        : current.budgetUsd,
    updatedAtMs: Date.now()
  }
  const filePath = resolveDayToDayStatePath(opts)
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.tmp.${process.pid}`
  fs.writeFileSync(tmpPath, `${JSON.stringify(merged, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmpPath, filePath)
  return merged
}

export function extractSettingsFromDecisionArtifact(
  name: DayToDayProfileName,
  artifact: DecisionSettingsArtifactV1
): DayToDayProfileSettings {
  const base = BUILTIN_DAYTODAY_PROFILES[name]
  const binBlock = artifact.settings["daytoday.escalate_s2"]
  const routeBlock = artifact.settings["daytoday.route_4way"]
  const threshold =
    binBlock?.threshold !== undefined &&
    Number.isFinite(binBlock.threshold) &&
    binBlock.threshold >= 0 &&
    binBlock.threshold <= 1
      ? binBlock.threshold
      : base.escalateS2Threshold
  const weights: Record<DayToDay4WayLabel, number> = {
    S1_LOCAL_FAST: routeBlock?.weights?.["S1_LOCAL_FAST"] ?? base.routeWeights.S1_LOCAL_FAST,
    S1_SURVEY_THEN_S2_NEON:
      routeBlock?.weights?.["S1_SURVEY_THEN_S2_NEON"] ?? base.routeWeights.S1_SURVEY_THEN_S2_NEON,
    S2_CARBON_DEEP: routeBlock?.weights?.["S2_CARBON_DEEP"] ?? base.routeWeights.S2_CARBON_DEEP,
    S2_MULTI_WORKTREE_EPIC:
      routeBlock?.weights?.["S2_MULTI_WORKTREE_EPIC"] ?? base.routeWeights.S2_MULTI_WORKTREE_EPIC
  }
  return {
    name,
    escalateS2Threshold: threshold,
    routeWeights: weights,
    artifactDigest: artifact.artifactDigest,
    source: "artifact"
  }
}

export function loadDayToDayProfileSettings(
  profileName: DayToDayProfileName,
  opts: { readonly profilesDir?: string | undefined } = {}
): DayToDayProfileSettings {
  const normalized = normalizeDayToDayProfileName(profileName)
  const candidateDirs = [
    ...(opts.profilesDir ? [opts.profilesDir] : []),
    path.resolve(process.cwd(), "apps/psionic-code/plugins/first-party/oa-daytoday-dev/profiles"),
    path.resolve(process.cwd(), "plugins/first-party/oa-daytoday-dev/profiles"),
    ...(typeof import.meta.dirname === "string"
      ? [
          path.resolve(
            import.meta.dirname,
            "../../../../../apps/psionic-code/plugins/first-party/oa-daytoday-dev/profiles"
          )
        ]
      : [])
  ]
  for (const dir of candidateDirs) {
    const filePath = path.join(dir, `${normalized}.json`)
    try {
      if (!fs.existsSync(filePath)) continue
      const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"))
      const decoded = Schema.decodeUnknownOption(DecisionSettingsArtifactV1)(parsed)
      if (Option.isSome(decoded)) {
        return extractSettingsFromDecisionArtifact(normalized, decoded.value)
      }
    } catch {
      // fall through to builtin profile
    }
  }
  return BUILTIN_DAYTODAY_PROFILES[normalized]
}

export interface DayToDayNeuralGatingDecision {
  readonly effectiveProfile: DayToDayProfileName
  readonly autoConserved: boolean
  readonly escalationClass: "local_fast" | "neon_standard" | "carbon_deep"
  readonly label4Way: DayToDay4WayLabel
  readonly pS2: number
  readonly shouldEscalateS2: boolean
  readonly source: "zealot_neural" | "deterministic_fallback" | "budget_hard_stop"
}

/**
 * Evaluates 4-way neural probabilities from `oa.zealot.route-agy.v2` through the active
 * `DecisionSettingsArtifactV1` profile, respecting `RunBudgetLedger` `SOFT_85_CONSERVE`
 * (`max-speed -> frugal`) and `HARD_100_STOP`.
 */
export function evaluateDayToDayProfileGate(input: {
  readonly configuredProfile: DayToDayProfileName
  readonly budgetBand?: RunBudgetBand | undefined
  readonly neuralProbabilities?: Readonly<Record<string, number>> | undefined
  readonly fallbackClass: "local_fast" | "neon_standard" | "carbon_deep"
  readonly profilesDir?: string | undefined
}): DayToDayNeuralGatingDecision {
  const band = input.budgetBand ?? "OK"
  const { effectiveProfile, autoConservedFromMaxSpeed } = resolveEffectiveBudgetProfile(
    input.configuredProfile,
    band
  )
  if (band === "HARD_100_STOP") {
    return {
      effectiveProfile,
      autoConserved: autoConservedFromMaxSpeed,
      escalationClass: "local_fast",
      label4Way: "S1_LOCAL_FAST",
      pS2: 0,
      shouldEscalateS2: false,
      source: "budget_hard_stop"
    }
  }

  const profileSettings = loadDayToDayProfileSettings(effectiveProfile, {
    profilesDir: input.profilesDir
  })

  if (input.neuralProbabilities && Object.keys(input.neuralProbabilities).length > 0) {
    const pLocal = Math.max(0, Math.min(1, input.neuralProbabilities["S1_LOCAL_FAST"] ?? 0))
    const pNeon = Math.max(0, Math.min(1, input.neuralProbabilities["S1_SURVEY_THEN_S2_NEON"] ?? 0))
    const pCarbon = Math.max(0, Math.min(1, input.neuralProbabilities["S2_CARBON_DEEP"] ?? 0))
    const pEpic = Math.max(0, Math.min(1, input.neuralProbabilities["S2_MULTI_WORKTREE_EPIC"] ?? 0))
    const sum = pLocal + pNeon + pCarbon + pEpic
    if (sum > 0) {
      const normProbs: Record<DayToDay4WayLabel, number> = {
        S1_LOCAL_FAST: pLocal / sum,
        S1_SURVEY_THEN_S2_NEON: pNeon / sum,
        S2_CARBON_DEEP: pCarbon / sum,
        S2_MULTI_WORKTREE_EPIC: pEpic / sum
      }
      const pS2 = Math.max(0, Math.min(1, 1 - normProbs.S1_LOCAL_FAST))
      const boolBlock: DecisionBlock = { threshold: profileSettings.escalateS2Threshold }
      const shouldEscalateS2 =
        applyDecisionBlock({ kind: "bool", probability: pS2 }, boolBlock) === "true"
      const choiceBlock: DecisionBlock = { weights: { ...profileSettings.routeWeights } }
      const chosen = (applyDecisionBlock(
        { kind: "choice", choice: "S1_SURVEY_THEN_S2_NEON", probabilities: normProbs },
        choiceBlock
      ) ?? "S1_LOCAL_FAST") as DayToDay4WayLabel

      if (!shouldEscalateS2 || chosen === "S1_LOCAL_FAST") {
        return {
          effectiveProfile,
          autoConserved: autoConservedFromMaxSpeed,
          escalationClass: "local_fast",
          label4Way: "S1_LOCAL_FAST",
          pS2: Number(pS2.toFixed(4)),
          shouldEscalateS2: false,
          source: "zealot_neural"
        }
      }
      const escalationClass =
        chosen === "S2_CARBON_DEEP" || chosen === "S2_MULTI_WORKTREE_EPIC"
          ? "carbon_deep"
          : "neon_standard"
      return {
        effectiveProfile,
        autoConserved: autoConservedFromMaxSpeed,
        escalationClass,
        label4Way: chosen,
        pS2: Number(pS2.toFixed(4)),
        shouldEscalateS2: true,
        source: "zealot_neural"
      }
    }
  }

  // Deterministic fallback when `:8094` is offline or `oa.zealot.route-agy` is not mounted
  if (effectiveProfile === "frugal") {
    // Frugal stays local unless carbon_deep or stagnation triggers
    const esc = input.fallbackClass === "carbon_deep"
    return {
      effectiveProfile,
      autoConserved: autoConservedFromMaxSpeed,
      escalationClass: esc ? "neon_standard" : "local_fast",
      label4Way: esc ? "S1_SURVEY_THEN_S2_NEON" : "S1_LOCAL_FAST",
      pS2: esc ? 0.8 : 0.25,
      shouldEscalateS2: esc,
      source: "deterministic_fallback"
    }
  }

  const label4Way: DayToDay4WayLabel =
    input.fallbackClass === "carbon_deep"
      ? "S2_CARBON_DEEP"
      : input.fallbackClass === "neon_standard"
        ? "S1_SURVEY_THEN_S2_NEON"
        : "S1_LOCAL_FAST"
  return {
    effectiveProfile,
    autoConserved: autoConservedFromMaxSpeed,
    escalationClass: input.fallbackClass,
    label4Way,
    pS2: input.fallbackClass === "local_fast" ? 0.15 : 0.85,
    shouldEscalateS2: input.fallbackClass !== "local_fast",
    source: "deterministic_fallback"
  }
}
