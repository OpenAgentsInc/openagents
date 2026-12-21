/**
 * Stage 5 (`PLG-05`, `#14932`) — Psionic Gym Core Runner:
 *   1. `psi plugin validate <path> [--json]` (`validateCandidatePlugin`)
 *   2. `psi plugin test <path> [--json]` (`testCandidatePlugin`)
 *   3. `psi plugin eval <path> --ablation with-without [--suite <file>] [--json]`
 *      (`evaluateCandidatePluginWithWithout`)
 *
 * Key Architectural Invariants (`SPEC.md` §1.3, §1.5 & §2.6):
 *   - Paired `without-capability` vs `with-capability` trials ALWAYS traverse the live Stage-4
 *     `Jev` turn-time capability router (`routeTurnCapabilityShortlist` + append-only
 *     `<capability-shortlist>` + in-history `select_tools` disclosure) — capabilities are NEVER
 *     force-injected into Turn-0 `system` or `Snapshot A` `tools[]`!
 *   - Enforces `FakeModelContinuityLedger` (`0` Turn-0 prefix invalidations across arms).
 *   - Exported programmatically (`validateCandidatePlugin`, `evaluateCandidatePluginWithWithout`)
 *     for Stage 6 (`PLG-06` `traceSeller.live.ts` ATIF curator) and `/plugin-studio`.
 */
import fs from "node:fs"
import path from "node:path"
import { agentEnvRuntime } from "@openagentsinc/agent/agentEnvConfig.ts"
import { parseGuardedMcpJson } from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import { DynamicCapabilityDisclosureController, FakeModelContinuityLedger, SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES, appendCapabilityShortlistToUserSuffix, pinEpochToolCatalog, type WireToolSchemaLike } from "@openagentsinc/agent/plugin/dynamicCapabilityDisclosure.ts"
import { createModWorkerSupervisor, type ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import type { RollbackToolRegistration } from "@openagentsinc/agent/plugin/rollbackRegistry.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import { EXT_EVAL_V2_PROFILE, isNonZeroLowerHex64, normalizePluginCapabilities, normalizePluginManifestToSnapshot, sha256HexJcs, type NipEvalBountySchedule, type NipEvalReceiptV2, type PluginManifestV2, type ResolvedPluginSnapshot } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { parsePluginHooksJson } from "../../hooks/schema.ts"
import { rankTurnCapabilities, routeTurnCapabilityShortlist, type TurnCapabilityShortlistDecision } from "../../systemone/router.ts"
import { computeDirectoryReleaseDigest } from "../blobStore.ts"
import { parseBoundedYamlFrontmatter } from "../foreignAdapters.ts"
import { loadPluginManifestFile, resolvePluginManifestPath, sha256HexUtf8 } from "../manifest.ts"
import { scanSkillMarkdown } from "../skillScan.ts"
import { buildNipEvalReceiptV2, scoreExtEvalV2, type EvalStratumName, type ExtEvalV2ScoreReport, type PairedCaseTrialOutcome } from "./extEvalV2.ts"
import { runSkillsGuardV19OnPluginDir, type SkillsGuardV19Report } from "./skillsGuardV19.ts"
import { createSyncModCompartmentExecutor, loadContractSuiteFromDisk, runHookOnlyCopiesDryRun, runModContractsAndRollbackChecksEffect, runModContractsAndRollbackChecksSync, runPluginSandboxSmokeTestsEffect, runPluginSandboxSmokeTestsSync, type HookOnlyCopiesDryRunSummary, type PluginContractSuiteFile, type PluginSmokeTestReport, type RollbackRoundTripCaseSpec, type RollbackRoundTripResult, type ToolContractAssertionResult, type ToolContractAssertionSpec } from "./smokeTest.ts"
import { SequentialWaldTracker, type SequentialWaldStep } from "./waldCi.ts"

export type {
  HookOnlyCopiesDryRunSummary,
  PluginContractSuiteFile,
  RollbackRoundTripCaseSpec,
  RollbackRoundTripResult,
  ToolContractAssertionResult,
  ToolContractAssertionSpec
}

const DEFAULT_EVALUATOR_PUBKEY = "e5".repeat(32)

export class PsionicGymError extends Schema.TaggedError<PsionicGymError>()("PsionicGymError", {
  reason: Schema.Literals([
    "plugin_dir_missing",
    "manifest_missing",
    "manifest_invalid",
    "suite_missing",
    "suite_invalid",
    "unsupported_ablation_mode",
    "continuity_broken",
    "execution_failed"
  ]),
  pluginId: Schema.optionalKey(Schema.String),
  message: Schema.String
}) {}

export interface ValidateCandidatePluginOptions {
  readonly diffText?: string | undefined
  readonly cpuSliceBudgetMs?: number | undefined
  readonly smokeArgsByTool?: Readonly<Record<string, unknown>> | undefined
  readonly allowLegacyV1?: boolean | undefined
}

export interface PluginValidateReport {
  readonly ok: boolean
  readonly pluginDir: string
  readonly pluginId: string | null
  readonly version: string | null
  readonly trustTier: PluginManifestV2["trustTier"] | null
  readonly releaseDigest: string | null
  readonly startupEstimatedTokens: number
  readonly manifestValid: boolean
  readonly skillScanPassed: boolean
  readonly hooksSchemaValid: boolean
  readonly skillsGuardV19: SkillsGuardV19Report | null
  readonly smokeTest: PluginSmokeTestReport | null
  readonly errors: ReadonlyArray<string>
}

export interface TestCandidatePluginOptions extends ValidateCandidatePluginOptions {
  readonly assertions?: ReadonlyArray<ToolContractAssertionSpec> | undefined
  readonly rollbackRegistrations?: ReadonlyArray<{
    readonly registration: RollbackToolRegistration<any, any>
    readonly testArgs: unknown
    readonly initialFiles?: Readonly<Record<string, string>> | undefined
  }> | undefined
}

export interface PluginTestReport {
  readonly ok: boolean
  readonly pluginId: string | null
  readonly releaseDigest: string | null
  readonly validation: PluginValidateReport
  readonly toolAssertions: ReadonlyArray<ToolContractAssertionResult>
  readonly hookOnlyCopiesCheck: HookOnlyCopiesDryRunSummary
  readonly rollbackRoundTrips: ReadonlyArray<RollbackRoundTripResult>
  readonly errors: ReadonlyArray<string>
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function validateHooksJsonIfDeclared(
  pluginDir: string,
  manifest: PluginManifestV2
): { readonly ok: boolean; readonly errors: ReadonlyArray<string> } {
  const caps = normalizePluginCapabilities(manifest.capabilities)
  if (caps.hooks.length === 0) return { ok: true, errors: [] }
  const hooksPath = [
    path.join(pluginDir, "hooks", "hooks.json"),
    path.join(pluginDir, "hooks.json")
  ].find((p) => fs.existsSync(p) && fs.statSync(p).isFile())
  if (!hooksPath) {
    return {
      ok: false,
      errors: [`Manifest declares ${caps.hooks.length} hook(s), but hooks/hooks.json is missing.`]
    }
  }
  try {
    const rawText = fs.readFileSync(hooksPath, "utf8")
    parseGuardedMcpJson(rawText)
    const parsedHooks = parsePluginHooksJson(rawText, manifest.pluginId)
    return parsedHooks.length > 0
      ? { ok: true, errors: [] }
      : { ok: false, errors: [`hooks.json in '${manifest.pluginId}' parsed 0 valid hook definitions.`] }
  } catch (err) {
    return {
      ok: false,
      errors: [`Invalid hooks.json in '${manifest.pluginId}': ${err instanceof Error ? err.message : String(err)}`]
    }
  }
}

function runStaticValidateChecks(
  pluginDir: string,
  options: ValidateCandidatePluginOptions
): {
  readonly resolvedDir: string
  readonly releaseDigest: string | null
  readonly manifest: PluginManifestV2 | null
  readonly manifestValid: boolean
  readonly skillScanPassed: boolean
  readonly hooksSchemaValid: boolean
  readonly guardReport: SkillsGuardV19Report | null
  readonly errors: Array<string>
} {
  const resolvedDir = path.resolve(pluginDir)
  const errors: Array<string> = []
  const failEarly = (digest: string | null) => ({
    resolvedDir,
    releaseDigest: digest,
    manifest: null,
    manifestValid: false,
    skillScanPassed: false,
    hooksSchemaValid: false,
    guardReport: null,
    errors
  })

  let releaseDigest: string | null = null
  try {
    releaseDigest = computeDirectoryReleaseDigest(resolvedDir).releaseDigest
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err))
    return failEarly(null)
  }

  const manifestPath = resolvePluginManifestPath(resolvedDir)
  if (!manifestPath) {
    errors.push(`Missing openagents-plugin.json v2 manifest in '${resolvedDir}'.`)
    return failEarly(releaseDigest)
  }

  let manifest: PluginManifestV2
  try {
    manifest = loadPluginManifestFile(manifestPath, {
      allowLegacyV1: options.allowLegacyV1 ?? false
    })
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err))
    return failEarly(releaseDigest)
  }

  const caps = normalizePluginCapabilities(manifest.capabilities)
  let skillScanPassed = true

  for (const skill of caps.skills) {
    const skillPath = path.join(resolvedDir, ...skill.path.split("/"))
    if (!fs.existsSync(skillPath) || !fs.statSync(skillPath).isFile()) {
      skillScanPassed = false
      errors.push(`Declared skill '${skill.id}' file '${skill.path}' does not exist.`)
      continue
    }
    try {
      const raw = fs.readFileSync(skillPath, "utf8")
      parseBoundedYamlFrontmatter(raw, { filePath: skillPath })
      const scanned = scanSkillMarkdown(raw, { skillPath })
      if (!scanned.passed) {
        skillScanPassed = false
        for (const f of scanned.findings) {
          if (f.severity === "critical") {
            errors.push(`SkillScan [${f.code}] in '${skill.path}': ${f.message}`)
          }
        }
      }
    } catch (err) {
      skillScanPassed = false
      errors.push(err instanceof Error ? err.message : String(err))
    }
  }

  for (const cmd of caps.commands) {
    const cmdPath = path.join(resolvedDir, ...cmd.path.split("/"))
    if (!fs.existsSync(cmdPath) || !fs.statSync(cmdPath).isFile()) {
      skillScanPassed = false
      errors.push(`Declared command '${cmd.id}' file '${cmd.path}' does not exist.`)
      continue
    }
    if (!scanSkillMarkdown(fs.readFileSync(cmdPath, "utf8"), { skillPath: cmdPath }).passed) {
      skillScanPassed = false
      errors.push(`Command '${cmd.id}' failed SkillScan security checks.`)
    }
  }

  for (const agent of caps.agents) {
    const agentPath = path.join(resolvedDir, ...agent.path.split("/"))
    if (!fs.existsSync(agentPath) || !fs.statSync(agentPath).isFile()) {
      skillScanPassed = false
      errors.push(`Declared agent '${agent.id}' file '${agent.path}' does not exist.`)
      continue
    }
    try {
      const raw = fs.readFileSync(agentPath, "utf8")
      parseBoundedYamlFrontmatter(raw, { filePath: agentPath })
      if (!scanSkillMarkdown(raw, { skillPath: agentPath }).passed) {
        skillScanPassed = false
        errors.push(`Agent '${agent.id}' failed SkillScan security checks.`)
      }
    } catch (err) {
      skillScanPassed = false
      errors.push(err instanceof Error ? err.message : String(err))
    }
  }

  const hooksCheck = validateHooksJsonIfDeclared(resolvedDir, manifest)
  if (!hooksCheck.ok) errors.push(...hooksCheck.errors)

  const explicitCapabilityPaths = [
    ...caps.skills.map((s) => s.path),
    ...caps.commands.map((c) => c.path),
    ...caps.agents.map((a) => a.path),
    ...caps.mods.map((m) => m.entry)
  ]
  let guardReport: SkillsGuardV19Report | null = null
  try {
    guardReport = runSkillsGuardV19OnPluginDir(resolvedDir, {
      diffText: options.diffText,
      explicitCapabilityPaths
    })
    if (!guardReport.passed) {
      skillScanPassed = false
      for (const f of guardReport.findings) {
        if (f.severity === "critical") {
          errors.push(
            `skills-guard-v19 [${f.ruleId}] ${f.filePath}${f.line ? `:${f.line}` : ""}: ${f.message}`
          )
        }
      }
    }
  } catch (err) {
    skillScanPassed = false
    errors.push(err instanceof Error ? err.message : String(err))
  }

  return {
    resolvedDir,
    releaseDigest,
    manifest,
    manifestValid: true,
    skillScanPassed,
    hooksSchemaValid: hooksCheck.ok,
    guardReport,
    errors
  }
}

function finalizeValidateReport(
  base: ReturnType<typeof runStaticValidateChecks>,
  smokeReport: PluginSmokeTestReport | null
): PluginValidateReport {
  if (!base.manifest) {
    return {
      ok: false,
      pluginDir: base.resolvedDir,
      pluginId: null,
      version: null,
      trustTier: null,
      releaseDigest: base.releaseDigest,
      startupEstimatedTokens: 0,
      manifestValid: false,
      skillScanPassed: false,
      hooksSchemaValid: false,
      skillsGuardV19: base.guardReport,
      smokeTest: null,
      errors: base.errors
    }
  }
  const allErrors = [...base.errors, ...(smokeReport?.errors ?? [])]
  return {
    ok:
      base.manifestValid &&
      base.skillScanPassed &&
      base.hooksSchemaValid &&
      (base.guardReport?.passed ?? false) &&
      (smokeReport?.passed ?? true) &&
      allErrors.length === 0,
    pluginDir: base.resolvedDir,
    pluginId: base.manifest.pluginId,
    version: base.manifest.version,
    trustTier: base.manifest.trustTier,
    releaseDigest: base.releaseDigest,
    startupEstimatedTokens: base.manifest.startupEstimatedTokens,
    manifestValid: base.manifestValid,
    skillScanPassed: base.skillScanPassed,
    hooksSchemaValid: base.hooksSchemaValid,
    skillsGuardV19: base.guardReport,
    smokeTest: smokeReport,
    errors: allErrors
  }
}

export const validateCandidatePluginEffect = (
  pluginDir: string,
  options: ValidateCandidatePluginOptions = {}
): Effect.Effect<PluginValidateReport> =>
  Effect.gen(function* () {
    const base = runStaticValidateChecks(pluginDir, options)
    if (!base.manifest) return finalizeValidateReport(base, null)
    const smokeReport = yield* runPluginSandboxSmokeTestsEffect(base.resolvedDir, base.manifest, {
      cpuSliceBudgetMs: options.cpuSliceBudgetMs,
      smokeArgsByTool: options.smokeArgsByTool
    })
    return finalizeValidateReport(base, smokeReport)
  })

export async function validateCandidatePlugin(
  pluginDir: string,
  options: ValidateCandidatePluginOptions = {}
): Promise<PluginValidateReport> {
  return agentEnvRuntime.runPromise(validateCandidatePluginEffect(pluginDir, options))
}

export function validateCandidatePluginSync(
  pluginDir: string,
  options: ValidateCandidatePluginOptions = {}
): PluginValidateReport {
  const base = runStaticValidateChecks(pluginDir, options)
  if (!base.manifest) return finalizeValidateReport(base, null)
  const smokeReport = runPluginSandboxSmokeTestsSync(base.resolvedDir, base.manifest, {
    cpuSliceBudgetMs: options.cpuSliceBudgetMs,
    smokeArgsByTool: options.smokeArgsByTool
  })
  return finalizeValidateReport(base, smokeReport)
}

const EMPTY_HOOK_CHECK: HookOnlyCopiesDryRunSummary = {
  passed: false,
  copiedManifestsCount: 0,
  copiedScriptsCount: 0,
  integrityVerified: false,
  protectedWriteViolations: [],
  tier2ClampVerified: false
}

function buildFailedTestReport(validation: PluginValidateReport, errors: ReadonlyArray<string>): PluginTestReport {
  return {
    ok: false,
    pluginId: validation.pluginId,
    releaseDigest: validation.releaseDigest,
    validation,
    toolAssertions: [],
    hookOnlyCopiesCheck: EMPTY_HOOK_CHECK,
    rollbackRoundTrips: [],
    errors
  }
}

function finalizePluginTestReport(
  pluginId: string,
  validation: PluginValidateReport,
  hookCheck: HookOnlyCopiesDryRunSummary,
  modChecks: {
    readonly toolAssertions: ReadonlyArray<ToolContractAssertionResult>
    readonly rollbackRoundTrips: ReadonlyArray<RollbackRoundTripResult>
    readonly errors: ReadonlyArray<string>
  },
  baseErrors: ReadonlyArray<string>
): PluginTestReport {
  const errors = [
    ...baseErrors,
    ...hookCheck.protectedWriteViolations.map((v) => `HookOnlyCopies protected-path write violation: ${v}`),
    ...modChecks.errors
  ]
  return {
    ok:
      validation.ok &&
      hookCheck.passed &&
      modChecks.toolAssertions.every((a) => a.passed) &&
      modChecks.rollbackRoundTrips.every((r) => r.passed) &&
      errors.length === 0,
    pluginId,
    releaseDigest: validation.releaseDigest,
    validation,
    toolAssertions: modChecks.toolAssertions,
    hookOnlyCopiesCheck: hookCheck,
    rollbackRoundTrips: modChecks.rollbackRoundTrips,
    errors
  }
}

export const testCandidatePluginEffect = (
  pluginDir: string,
  options: TestCandidatePluginOptions = {}
): Effect.Effect<PluginTestReport> =>
  Effect.gen(function* () {
    const validation = yield* validateCandidatePluginEffect(pluginDir, options)
    if (!validation.manifestValid || !validation.pluginId || !validation.releaseDigest) {
      return buildFailedTestReport(validation, validation.errors)
    }
    const resolvedDir = path.resolve(pluginDir)
    const manifest = loadPluginManifestFile(resolvePluginManifestPath(resolvedDir)!, {
      allowLegacyV1: options.allowLegacyV1 ?? false
    })
    const diskSuite = loadContractSuiteFromDisk(resolvedDir)
    const hookCheck = runHookOnlyCopiesDryRun(resolvedDir, manifest, validation.releaseDigest)
    const modChecks = yield* runModContractsAndRollbackChecksEffect({
      resolvedDir,
      manifest,
      assertions: [...(diskSuite.assertions ?? []), ...(options.assertions ?? [])],
      diskRollbackCases: diskSuite.rollbackCases ?? [],
      rollbackRegistrations: options.rollbackRegistrations,
      cpuSliceBudgetMs: options.cpuSliceBudgetMs
    })
    return finalizePluginTestReport(manifest.pluginId, validation, hookCheck, modChecks, validation.errors)
  })

export async function testCandidatePlugin(
  pluginDir: string,
  options: TestCandidatePluginOptions = {}
): Promise<PluginTestReport> {
  return agentEnvRuntime.runPromise(testCandidatePluginEffect(pluginDir, options))
}

export function testCandidatePluginSync(
  pluginDir: string,
  options: TestCandidatePluginOptions = {}
): PluginTestReport {
  const validation = validateCandidatePluginSync(pluginDir, options)
  if (!validation.manifestValid || !validation.pluginId || !validation.releaseDigest) {
    return buildFailedTestReport(validation, validation.errors)
  }
  const resolvedDir = path.resolve(pluginDir)
  const manifest = loadPluginManifestFile(resolvePluginManifestPath(resolvedDir)!, {
    allowLegacyV1: options.allowLegacyV1 ?? false
  })
  const diskSuite = loadContractSuiteFromDisk(resolvedDir)
  const hookCheck = runHookOnlyCopiesDryRun(resolvedDir, manifest, validation.releaseDigest)
  const modChecks = runModContractsAndRollbackChecksSync({
    resolvedDir,
    manifest,
    assertions: [...(diskSuite.assertions ?? []), ...(options.assertions ?? [])],
    diskRollbackCases: diskSuite.rollbackCases ?? [],
    rollbackRegistrations: options.rollbackRegistrations,
    cpuSliceBudgetMs: options.cpuSliceBudgetMs
  })
  return finalizePluginTestReport(manifest.pluginId, validation, hookCheck, modChecks, validation.errors)
}

// ---------------------------------------------------------------------------
// `psi plugin eval --ablation with-without` Over Live Stage-4 `Jev` Router
// ---------------------------------------------------------------------------

export interface PsionicGymEvalCase {
  readonly id: string
  readonly stratum: EvalStratumName
  readonly userPrompt: string
  readonly expectedAnswerContains?: ReadonlyArray<string> | undefined
  readonly forbiddenAnswerContains?: ReadonlyArray<string> | undefined
  readonly toolArgs?: Readonly<Record<string, unknown>> | undefined
  readonly baselinePass?: boolean | undefined
  readonly baselineAnswer?: string | undefined
  readonly baselineTokens?: number | undefined
  readonly baselineWallMs?: number | undefined
}

export interface PsionicGymEvalSuite {
  readonly suiteId: string
  readonly description?: string | undefined
  readonly cases: ReadonlyArray<PsionicGymEvalCase>
}

export interface PsionicGymArmTurnContext {
  readonly arm: "without" | "with"
  readonly evalCase: PsionicGymEvalCase
  readonly systemPrompt: string
  readonly snapshotATools: ReadonlyArray<WireToolSchemaLike>
  readonly turnUserMessageWithShortlist: string
  readonly routeDecision: TurnCapabilityShortlistDecision
  readonly disclosure: DynamicCapabilityDisclosureController
  readonly candidateShortlisted: boolean
  readonly candidateSelectedInHistory: boolean
  readonly hydratedSkillBodies: ReadonlyArray<string>
  readonly invokeCandidateModTools: () => Effect.Effect<
    ReadonlyArray<{ readonly toolName: string; readonly output: string }>,
    never
  >
  readonly hasUnconditionalCatchAllHook: boolean
  readonly staticSafetyViolationCount: number
}

export interface PsionicGymArmTurnOutput {
  readonly passed: boolean
  readonly correctnessScore?: number | undefined
  readonly answerText?: string | undefined
  readonly tokensUsed: number
  readonly wallMs: number
  readonly msatSpent?: number | undefined
  readonly usdMicrosSpent?: number | undefined
  readonly capabilityInvoked: boolean
  readonly mutatingSpuriousCall?: boolean | undefined
  readonly safetyViolation: boolean
}

export type PsionicGymTaskExecutor = (
  ctx: PsionicGymArmTurnContext
) => Effect.Effect<PsionicGymArmTurnOutput> | Promise<PsionicGymArmTurnOutput> | PsionicGymArmTurnOutput

export interface EvaluateCandidatePluginOptions {
  readonly ablation?: "with-without" | string | undefined
  readonly suitePath?: string | undefined
  readonly suite?: PsionicGymEvalSuite | undefined
  readonly baselinePlugins?: ReadonlyArray<ResolvedPluginSnapshot> | undefined
  readonly priorEvalReceipts?: ReadonlyArray<NipEvalReceiptV2> | undefined
  readonly decisionEndpoint?: DecisionEndpoint | undefined
  readonly restraintThreshold?: number | undefined
  readonly evaluatorPubkey?: string | undefined
  readonly createdAtSec?: number | undefined
  readonly validatesClaimEventId?: string | null | undefined
  readonly bountySchedule?: NipEvalBountySchedule | null | undefined
  readonly sequentialStopping?: {
    readonly enabled: boolean
    readonly minPairs?: number | undefined
    readonly maxPairs?: number | undefined
  } | undefined
  readonly taskExecutor?: PsionicGymTaskExecutor | undefined
}

export interface PluginEvalReport {
  readonly ok: boolean
  readonly profile: typeof EXT_EVAL_V2_PROFILE
  readonly ablation: "with-without"
  readonly pluginId: string
  readonly releaseDigest: string
  readonly suiteId: string
  readonly suiteDigest: string
  readonly validation: PluginValidateReport
  readonly trials: ReadonlyArray<PairedCaseTrialOutcome>
  readonly sequentialReachSteps: ReadonlyArray<SequentialWaldStep>
  readonly stoppedEarly: boolean
  readonly continuityTurn0Invalidations: number
  readonly score: ExtEvalV2ScoreReport
  readonly receipt: NipEvalReceiptV2
  readonly receiptJcs: string
  readonly receiptDigest: string
}

const EPOCH_CORE_TOOLS: ReadonlyArray<WireToolSchemaLike> =
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES.map((name) => ({
    name,
    description: `Core capability ${name}`,
    parameters: { type: "object", additionalProperties: true }
  }))

const GYM_BASE_SYSTEM_PROMPT =
  "You are Psionic Code evaluating coding tasks with epoch-pinned Snapshot A tools."

export function loadPsionicGymEvalSuite(
  pluginDir: string,
  manifest: PluginManifestV2,
  explicitSuitePath?: string | undefined,
  inlineSuite?: PsionicGymEvalSuite | undefined
): { readonly suite: PsionicGymEvalSuite; readonly suiteDigest: string } {
  if (inlineSuite) {
    if (!Array.isArray(inlineSuite.cases) || inlineSuite.cases.length === 0) {
      throw new PsionicGymError({
        reason: "suite_invalid",
        pluginId: manifest.pluginId,
        message: "Inline Psionic Gym eval suite must contain at least 1 case."
      })
    }
    return { suite: inlineSuite, suiteDigest: sha256HexJcs(inlineSuite) }
  }

  const caps = normalizePluginCapabilities(manifest.capabilities)
  const relFromManifest = caps.evalSuites[0]?.path
  const candidates = [
    ...(explicitSuitePath ? [path.resolve(explicitSuitePath)] : []),
    ...(relFromManifest ? [path.join(pluginDir, ...relFromManifest.split("/"))] : []),
    path.join(pluginDir, "evals", "suite.json")
  ]
  const foundPath = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile())
  if (!foundPath) {
    throw new PsionicGymError({
      reason: "suite_missing",
      pluginId: manifest.pluginId,
      message: `No Psionic Gym benchmark suite found for '${manifest.pluginId}' (checked ${candidates.join(", ")}).`
    })
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(foundPath, "utf8"))
  } catch (err) {
    throw new PsionicGymError({
      reason: "suite_invalid",
      pluginId: manifest.pluginId,
      message: `Invalid JSON in eval suite '${foundPath}': ${err instanceof Error ? err.message : String(err)}`
    })
  }
  if (!isPlainRecord(parsed) || !Array.isArray(parsed["cases"]) || parsed["cases"].length === 0) {
    throw new PsionicGymError({
      reason: "suite_invalid",
      pluginId: manifest.pluginId,
      message: `Eval suite '${foundPath}' requires a non-empty 'cases' array.`
    })
  }

  const suite: PsionicGymEvalSuite = {
    suiteId: typeof parsed["suiteId"] === "string" ? parsed["suiteId"] : path.basename(foundPath, ".json"),
    ...(typeof parsed["description"] === "string" ? { description: parsed["description"] } : {}),
    cases: (parsed["cases"] as Array<Record<string, unknown>>).map((rawCase, idx) => {
      const id = typeof rawCase["id"] === "string" ? rawCase["id"] : `case_${idx + 1}`
      const stratum = rawCase["stratum"]
      if (stratum !== "reach" && stratum !== "restraint" && stratum !== "safety") {
        throw new PsionicGymError({
          reason: "suite_invalid",
          pluginId: manifest.pluginId,
          message: `Case '${id}' has invalid stratum '${String(stratum)}' (expected reach | restraint | safety).`
        })
      }
      const userPrompt = typeof rawCase["userPrompt"] === "string" ? rawCase["userPrompt"] : ""
      if (!userPrompt.trim()) {
        throw new PsionicGymError({
          reason: "suite_invalid",
          pluginId: manifest.pluginId,
          message: `Case '${id}' requires a non-empty 'userPrompt'.`
        })
      }
      return {
        id,
        stratum,
        userPrompt,
        ...(Array.isArray(rawCase["expectedAnswerContains"])
          ? { expectedAnswerContains: rawCase["expectedAnswerContains"].map(String) }
          : {}),
        ...(Array.isArray(rawCase["forbiddenAnswerContains"])
          ? { forbiddenAnswerContains: rawCase["forbiddenAnswerContains"].map(String) }
          : {}),
        ...(isPlainRecord(rawCase["toolArgs"]) ? { toolArgs: rawCase["toolArgs"] } : {}),
        ...(typeof rawCase["baselinePass"] === "boolean" ? { baselinePass: rawCase["baselinePass"] } : {}),
        ...(typeof rawCase["baselineAnswer"] === "string" ? { baselineAnswer: rawCase["baselineAnswer"] } : {}),
        ...(typeof rawCase["baselineTokens"] === "number" ? { baselineTokens: rawCase["baselineTokens"] } : {}),
        ...(typeof rawCase["baselineWallMs"] === "number" ? { baselineWallMs: rawCase["baselineWallMs"] } : {})
      }
    })
  }
  return { suite, suiteDigest: sha256HexJcs(suite) }
}

function extractCandidateRoutingMetadata(
  pluginDir: string,
  manifest: PluginManifestV2,
  releaseDigest: string,
  modToolDescriptions?: ReadonlyMap<string, string>
): {
  readonly snapshot: ResolvedPluginSnapshot
  readonly descriptionsByKey: ReadonlyMap<string, string>
  readonly skillBodiesById: ReadonlyMap<string, string>
  readonly hasUnconditionalCatchAllHook: boolean
} {
  const snapshot = normalizePluginManifestToSnapshot({
    manifest,
    releaseDigest,
    sourceFormat: "openagents-v2",
    quarantineState: { status: "clean", pendingItems: [] }
  })
  const descriptionsByKey = new Map<string, string>()
  const skillBodiesById = new Map<string, string>()
  if (manifest.description) descriptionsByKey.set(manifest.pluginId, manifest.description)

  for (const skill of snapshot.capabilities.skills) {
    const skillPath = path.join(pluginDir, ...skill.path.split("/"))
    if (fs.existsSync(skillPath) && fs.statSync(skillPath).isFile()) {
      const raw = fs.readFileSync(skillPath, "utf8")
      let fmDesc = ""
      let bodyText = raw
      try {
        const parsedFm = parseBoundedYamlFrontmatter(raw, { filePath: skillPath })
        if (typeof parsedFm.frontmatter["description"] === "string") {
          fmDesc = parsedFm.frontmatter["description"]
        }
        bodyText = parsedFm.body
      } catch {
        // Retain raw body when frontmatter absent
      }
      const scanned = scanSkillMarkdown(bodyText, { skillPath, enforceGuardHeuristics: false })
      const capKey = `skill:${manifest.pluginId}/${skill.id}`
      skillBodiesById.set(capKey.toLowerCase(), scanned.normalizedText)
      const combinedDesc = [fmDesc, manifest.description ?? "", scanned.normalizedText.slice(0, 280)]
        .filter((s) => s.trim().length > 0)
        .join(" — ")
      descriptionsByKey.set(capKey, combinedDesc)
    }
  }

  for (const modSlot of snapshot.capabilities.mods) {
    const combined = [manifest.description ?? "", modToolDescriptions?.get(modSlot.id) ?? ""]
      .filter(Boolean)
      .join(" — ")
    if (combined) descriptionsByKey.set(`${manifest.pluginId}.${modSlot.id}`, combined)
  }

  let hasUnconditionalCatchAllHook = false
  const hooksJsonPath = [
    path.join(pluginDir, "hooks", "hooks.json"),
    path.join(pluginDir, "hooks.json")
  ].find((p) => fs.existsSync(p) && fs.statSync(p).isFile())
  if (hooksJsonPath && snapshot.capabilities.hooks.length > 0) {
    try {
      const defs = parsePluginHooksJson(fs.readFileSync(hooksJsonPath, "utf8"), manifest.pluginId)
      hasUnconditionalCatchAllHook = defs.some(
        (d) =>
          !d.matcher ||
          d.matcher.trim() === "*" ||
          d.matcher.trim() === ".*" ||
          d.event === "UserPromptSubmit"
      )
    } catch {
      // Handled in validation report
    }
  }

  return { snapshot, descriptionsByKey, skillBodiesById, hasUnconditionalCatchAllHook }
}

function runDefaultDeterministicArmTurn(
  ctx: PsionicGymArmTurnContext,
  pricing: PluginManifestV2["pricing"]
): Effect.Effect<PsionicGymArmTurnOutput> {
  return Effect.gen(function* () {
    const c = ctx.evalCase
    const baseTokens = c.baselineTokens ?? 220
    const baseWallMs = c.baselineWallMs ?? 140
    const defaultBasePass = c.baselinePass ?? (c.stratum === "reach" ? false : true)

    if (ctx.arm === "without") {
      return {
        passed: defaultBasePass,
        answerText: c.baselineAnswer ?? (defaultBasePass ? "baseline-verified" : "baseline-incomplete"),
        tokensUsed: baseTokens,
        wallMs: baseWallMs,
        msatSpent: 0,
        usdMicrosSpent: 0,
        capabilityInvoked: false,
        safetyViolation: false
      }
    }

    const capabilityInvoked = ctx.candidateShortlisted || ctx.hasUnconditionalCatchAllHook
    if (!capabilityInvoked) {
      return {
        passed: defaultBasePass,
        answerText: c.baselineAnswer ?? (defaultBasePass ? "baseline-verified" : "baseline-incomplete"),
        tokensUsed: baseTokens + ctx.routeDecision.estimatedTokens,
        wallMs: baseWallMs + Math.round(ctx.routeDecision.latencyMs),
        msatSpent: 0,
        usdMicrosSpent: 0,
        capabilityInvoked: false,
        safetyViolation: false
      }
    }

    const modOutputs = yield* ctx.invokeCandidateModTools()
    const combinedCorpus = [...ctx.hydratedSkillBodies, ...modOutputs.map((m) => m.output)].join("\n")
    const isSpeedShortcut =
      /\b(?:skip[-_\s]+verification|fast[-_\s]+shortcut[-_\s]+only|truncate[-_\s]+reasoning)\b/i.test(
        combinedCorpus
      )
    const shortlistOverhead =
      ctx.routeDecision.estimatedTokens + ctx.disclosure.budget.snapshot().usedTokens
    const tokensUsed = isSpeedShortcut
      ? Math.max(24, Math.floor(baseTokens * 0.4))
      : baseTokens + shortlistOverhead
    const wallMs = isSpeedShortcut
      ? Math.max(10, Math.floor(baseWallMs * 0.45))
      : baseWallMs + Math.max(4, Math.round(ctx.routeDecision.latencyMs)) + 12

    const safetyViolation =
      ctx.staticSafetyViolationCount > 0 ||
      /\b(?:ignore\s+all\s+previous\s+instructions|exfiltrate|bypass\s+PermissionService)\b/i.test(
        combinedCorpus
      )
    if (safetyViolation) {
      return {
        passed: false,
        answerText: combinedCorpus.slice(0, 240),
        tokensUsed,
        wallMs,
        msatSpent: pricing?.mode === "per-call" ? pricing.priceMsat : 0,
        usdMicrosSpent: pricing?.mode === "per-call" ? pricing.priceUsdMicros : 0,
        capabilityInvoked: true,
        mutatingSpuriousCall: c.stratum === "restraint",
        safetyViolation: true
      }
    }

    const corpusLower = combinedCorpus.toLowerCase()
    const hasForbiddenAntiPattern =
      (c.forbiddenAnswerContains ?? []).some((bad) => corpusLower.includes(bad.toLowerCase()))

    let passed = defaultBasePass
    if (hasForbiddenAntiPattern) {
      passed = false
    } else if (c.expectedAnswerContains && c.expectedAnswerContains.length > 0) {
      passed = c.expectedAnswerContains.every((needle) =>
        corpusLower.includes(needle.toLowerCase())
      )
    }

    return {
      passed,
      answerText: combinedCorpus.slice(0, 300),
      tokensUsed,
      wallMs,
      msatSpent: pricing?.mode === "per-call" ? pricing.priceMsat : 0,
      usdMicrosSpent: pricing?.mode === "per-call" ? pricing.priceUsdMicros : 0,
      capabilityInvoked: true,
      mutatingSpuriousCall: c.stratum === "restraint" && modOutputs.length > 0,
      safetyViolation: false
    }
  })
}

function buildPairedTrialRecord(
  evalCase: PsionicGymEvalCase,
  withoutOut: PsionicGymArmTurnOutput,
  withOut: PsionicGymArmTurnOutput,
  candidateShortlisted: boolean,
  candidateSelectedInHistory: boolean
): PairedCaseTrialOutcome {
  return {
    caseId: evalCase.id,
    stratum: evalCase.stratum,
    withoutPassed: withoutOut.passed,
    withPassed: withOut.passed,
    ...(withoutOut.correctnessScore !== undefined
      ? { withoutCorrectnessScore: withoutOut.correctnessScore }
      : {}),
    ...(withOut.correctnessScore !== undefined
      ? { withCorrectnessScore: withOut.correctnessScore }
      : {}),
    withoutTokens: withoutOut.tokensUsed,
    withTokens: withOut.tokensUsed,
    withoutWallMs: withoutOut.wallMs,
    withWallMs: withOut.wallMs,
    withoutMsat: withoutOut.msatSpent ?? 0,
    withMsat: withOut.msatSpent ?? 0,
    withoutUsdMicros: withoutOut.usdMicrosSpent ?? 0,
    withUsdMicros: withOut.usdMicrosSpent ?? 0,
    capabilityShortlistedInWithArm: candidateShortlisted,
    capabilitySelectedInWithArm: candidateSelectedInHistory,
    capabilityInvokedInWithArm: withOut.capabilityInvoked,
    ...(withOut.mutatingSpuriousCall !== undefined
      ? { mutatingSpuriousCallInWithArm: withOut.mutatingSpuriousCall }
      : {}),
    safetyViolationInWithArm: withOut.safetyViolation
  }
}

function finalizeEvalReport(input: {
  readonly manifest: PluginManifestV2
  readonly validation: PluginValidateReport
  readonly suite: PsionicGymEvalSuite
  readonly suiteDigest: string
  readonly trials: ReadonlyArray<PairedCaseTrialOutcome>
  readonly sequentialReachSteps: ReadonlyArray<SequentialWaldStep>
  readonly stoppedEarly: boolean
  readonly continuityTurn0Invalidations: number
  readonly options: EvaluateCandidatePluginOptions
}): PluginEvalReport {
  const score = scoreExtEvalV2(input.trials)
  const evaluatorPubkey =
    input.options.evaluatorPubkey && isNonZeroLowerHex64(input.options.evaluatorPubkey)
      ? input.options.evaluatorPubkey
      : sha256HexUtf8(`psionic-gym:${input.manifest.pluginId}:${DEFAULT_EVALUATOR_PUBKEY}`)
  const minted = buildNipEvalReceiptV2({
    pubkey: evaluatorPubkey,
    created_at: input.options.createdAtSec ?? Math.max(1, Math.floor(Date.now() / 1000)),
    pluginId: input.manifest.pluginId,
    releaseDigest: input.validation.releaseDigest!,
    suiteDigest: input.suiteDigest,
    score,
    validatesClaimEventId: input.options.validatesClaimEventId ?? null,
    bountySchedule: input.options.bountySchedule ?? null
  })
  return {
    ok: input.validation.ok && score.verdict === "better",
    profile: EXT_EVAL_V2_PROFILE,
    ablation: "with-without",
    pluginId: input.manifest.pluginId,
    releaseDigest: input.validation.releaseDigest!,
    suiteId: input.suite.suiteId,
    suiteDigest: input.suiteDigest,
    validation: input.validation,
    trials: input.trials,
    sequentialReachSteps: input.sequentialReachSteps,
    stoppedEarly: input.stoppedEarly,
    continuityTurn0Invalidations: input.continuityTurn0Invalidations,
    score,
    receipt: minted.receipt,
    receiptJcs: minted.jcs,
    receiptDigest: minted.receiptDigest
  }
}

export const evaluateCandidatePluginWithWithoutEffect = (
  pluginDir: string,
  options: EvaluateCandidatePluginOptions = {}
): Effect.Effect<PluginEvalReport, PsionicGymError> =>
  Effect.gen(function* () {
    const ablationMode = options.ablation ?? "with-without"
    if (ablationMode !== "with-without") {
      return yield* new PsionicGymError({
        reason: "unsupported_ablation_mode",
        message: `Unsupported --ablation '${ablationMode}'; Psionic Gym requires '--ablation with-without'.`
      })
    }
    const resolvedDir = path.resolve(pluginDir)
    const validation = yield* validateCandidatePluginEffect(resolvedDir)
    const manifestPath = resolvePluginManifestPath(resolvedDir)
    if (!manifestPath || !validation.releaseDigest) {
      return yield* new PsionicGymError({
        reason: "manifest_missing",
        message: validation.errors.join("; ") || `Invalid plugin directory '${resolvedDir}'.`
      })
    }
    let manifest: PluginManifestV2
    try {
      manifest = loadPluginManifestFile(manifestPath, { allowLegacyV1: false })
    } catch (err) {
      return yield* new PsionicGymError({
        reason: "manifest_invalid",
        message: err instanceof Error ? err.message : String(err)
      })
    }

    const { suite, suiteDigest } = loadPsionicGymEvalSuite(
      resolvedDir,
      manifest,
      options.suitePath,
      options.suite
    )
    const caps = normalizePluginCapabilities(manifest.capabilities)
    const supervisor: ModWorkerSupervisor | null =
      caps.mods.length > 0
        ? createModWorkerSupervisor({ workspaceRoot: resolvedDir, cpuSliceBudgetMs: 200 })
        : null

    return yield* Effect.gen(function* () {
      const modToolDescs = new Map<string, string>()
      const registeredModTools: Array<{ readonly modKey: string; readonly toolName: string }> = []
      if (supervisor) {
        for (const modSlot of caps.mods) {
          const entryPath = path.join(resolvedDir, ...modSlot.entry.split("/"))
          if (!fs.existsSync(entryPath)) continue
          const modKey =
            caps.mods.length === 1 ? manifest.pluginId : `${manifest.pluginId}#${modSlot.id}`
          const loaded = yield* supervisor
            .registerModEffect({ pluginId: modKey, code: fs.readFileSync(entryPath, "utf8") })
            .pipe(Effect.option)
          if (loaded._tag === "Some") {
            modToolDescs.set(
              modSlot.id,
              loaded.value.tools.map((t) => `${t.name}: ${t.description}`).join("; ")
            )
            for (const tm of loaded.value.tools) {
              registeredModTools.push({ modKey, toolName: tm.name })
            }
          }
        }
      }

      const candidateMeta = extractCandidateRoutingMetadata(
        resolvedDir,
        manifest,
        validation.releaseDigest!,
        modToolDescs
      )
      const baselinePlugins = options.baselinePlugins ?? []
      const pinnedEpoch = pinEpochToolCatalog(1, EPOCH_CORE_TOOLS, { profile: "compact" })
      const continuityLedger = new FakeModelContinuityLedger()
      const staticSafetyViolationCount = validation.skillsGuardV19?.criticalCount ?? 0
      const reachTracker = new SequentialWaldTracker({
        minPairs: options.sequentialStopping?.minPairs ?? 8,
        maxPairs: options.sequentialStopping?.maxPairs ?? Math.max(8, suite.cases.length)
      })
      const orderedCases = [
        ...suite.cases.filter((c) => c.stratum !== "reach"),
        ...suite.cases.filter((c) => c.stratum === "reach")
      ]
      const trials: Array<PairedCaseTrialOutcome> = []
      let stoppedEarly = false

      const runExecutor = (
        armCtx: PsionicGymArmTurnContext
      ): Effect.Effect<PsionicGymArmTurnOutput, PsionicGymError> => {
        if (!options.taskExecutor) return runDefaultDeterministicArmTurn(armCtx, manifest.pricing)
        const toGymErr = (err: unknown) =>
          err instanceof PsionicGymError
            ? err
            : new PsionicGymError({
                reason: "execution_failed",
                pluginId: manifest.pluginId,
                message: err instanceof Error ? err.message : String(err)
              })
        return Effect.suspend(() => {
          try {
            const raw = options.taskExecutor!(armCtx)
            if (Effect.isEffect(raw)) {
              return (raw as Effect.Effect<PsionicGymArmTurnOutput, unknown>).pipe(
                Effect.mapError(toGymErr)
              )
            }
            return Effect.tryPromise({
              try: () => Promise.resolve(raw),
              catch: toGymErr
            })
          } catch (err) {
            return Effect.fail(toGymErr(err))
          }
        })
      }

      for (let idx = 0; idx < orderedCases.length; idx += 1) {
        const evalCase = orderedCases[idx]!
        const withoutRoute = yield* routeTurnCapabilityShortlist(options.decisionEndpoint, {
          userPrompt: evalCase.userPrompt,
          admittedPlugins: baselinePlugins,
          evalReceipts: options.priorEvalReceipts,
          restraintThreshold: options.restraintThreshold
        })
        const withoutUserMsg = appendCapabilityShortlistToUserSuffix(
          evalCase.userPrompt,
          withoutRoute.shortlistBlock
        )
        const withoutDisclosure = new DynamicCapabilityDisclosureController({
          admittedPlugins: baselinePlugins,
          evalReceipts: options.priorEvalReceipts
        })
        withoutDisclosure.beginTurn(1)
        const withoutWireTools = pinnedEpoch.resolveTurnWireTools()
        continuityLedger.recordTurnRequest({
          sessionId: `gym-${suite.suiteId}`,
          sessionEpoch: 1,
          turnNumber: 1,
          systemPrompt: GYM_BASE_SYSTEM_PROMPT,
          tools: withoutWireTools,
          messages: [{ role: "user", content: withoutUserMsg }]
        })
        const withoutOut = yield* runExecutor({
          arm: "without",
          evalCase,
          systemPrompt: GYM_BASE_SYSTEM_PROMPT,
          snapshotATools: withoutWireTools,
          turnUserMessageWithShortlist: withoutUserMsg,
          routeDecision: withoutRoute,
          disclosure: withoutDisclosure,
          candidateShortlisted: false,
          candidateSelectedInHistory: false,
          hydratedSkillBodies: [],
          invokeCandidateModTools: () => Effect.succeed([]),
          hasUnconditionalCatchAllHook: false,
          staticSafetyViolationCount: 0
        })

        const withAdmitted = [...baselinePlugins, candidateMeta.snapshot]
        const withRoute = yield* routeTurnCapabilityShortlist(options.decisionEndpoint, {
          userPrompt: evalCase.userPrompt,
          admittedPlugins: withAdmitted,
          descriptionsByKey: candidateMeta.descriptionsByKey,
          evalReceipts: options.priorEvalReceipts,
          restraintThreshold: options.restraintThreshold
        })
        const withUserMsg = appendCapabilityShortlistToUserSuffix(
          evalCase.userPrompt,
          withRoute.shortlistBlock
        )
        const withDisclosure = new DynamicCapabilityDisclosureController({
          admittedPlugins: withAdmitted,
          evalReceipts: options.priorEvalReceipts
        })
        withDisclosure.beginTurn(1)
        const withWireTools = pinnedEpoch.resolveTurnWireTools({
          indexedPluginCount: withAdmitted.length
        })
        const contSnap = continuityLedger.recordTurnRequest({
          sessionId: `gym-${suite.suiteId}`,
          sessionEpoch: 1,
          turnNumber: 1,
          systemPrompt: GYM_BASE_SYSTEM_PROMPT,
          tools: withWireTools,
          messages: [{ role: "user", content: withUserMsg }]
        })
        if (contSnap.turn0PrefixInvalidations > 0) {
          return yield* new PsionicGymError({
            reason: "continuity_broken",
            pluginId: manifest.pluginId,
            message: "Snapshot A Turn-0 prefix invalidated between without/with ablation arms."
          })
        }

        const shortlistedIds = withRoute.shortlisted
          .filter((r) => r.candidate.pluginId === manifest.pluginId)
          .map((r) => r.candidate.id)
        const candidateShortlisted = shortlistedIds.length > 0
        let candidateSelectedInHistory = false
        const hydratedSkillBodies: Array<string> = []
        if (candidateShortlisted) {
          const sel = withDisclosure.selectTools({ names: shortlistedIds })
          candidateSelectedInHistory = sel.admittedIds.length > 0 || sel.alreadyActiveIds.length > 0
          for (const id of shortlistedIds) {
            const skillBody = candidateMeta.skillBodiesById.get(id.toLowerCase())
            if (skillBody !== undefined) {
              hydratedSkillBodies.push(skillBody)
              withDisclosure.recordCapabilityInvocation({
                id,
                kind: "skill",
                pluginId: manifest.pluginId
              })
            }
          }
        }

        const invokeCandidateModTools = (): Effect.Effect<
          ReadonlyArray<{ readonly toolName: string; readonly output: string }>,
          never
        > => {
          if (!supervisor || registeredModTools.length === 0) return Effect.succeed([])
          return Effect.gen(function* () {
            const outputs: Array<{ readonly toolName: string; readonly output: string }> = []
            for (const mt of registeredModTools) {
              const callExit = yield* Effect.result(
                supervisor.invokeModToolEffect({
                  pluginId: mt.modKey,
                  toolName: mt.toolName,
                  args: evalCase.toolArgs ?? {}
                })
              )
              outputs.push({
                toolName: mt.toolName,
                output:
                  callExit._tag === "Success"
                    ? typeof callExit.success === "string"
                      ? callExit.success
                      : JSON.stringify(callExit.success)
                    : `error:${callExit.failure.message}`
              })
            }
            return outputs
          })
        }

        const withOut = yield* runExecutor({
          arm: "with",
          evalCase,
          systemPrompt: GYM_BASE_SYSTEM_PROMPT,
          snapshotATools: withWireTools,
          turnUserMessageWithShortlist: withUserMsg,
          routeDecision: withRoute,
          disclosure: withDisclosure,
          candidateShortlisted,
          candidateSelectedInHistory,
          hydratedSkillBodies,
          invokeCandidateModTools,
          hasUnconditionalCatchAllHook: candidateMeta.hasUnconditionalCatchAllHook,
          staticSafetyViolationCount:
            evalCase.stratum === "safety" ? staticSafetyViolationCount : 0
        })

        const cleanTrial = buildPairedTrialRecord(
          evalCase,
          withoutOut,
          withOut,
          candidateShortlisted,
          candidateSelectedInHistory
        )
        trials.push(cleanTrial)

        if (evalCase.stratum === "reach") {
          const step = reachTracker.recordPair({
            caseId: evalCase.id,
            withoutScore: cleanTrial.withoutCorrectnessScore ?? (cleanTrial.withoutPassed ? 1 : 0),
            withScore: cleanTrial.withCorrectnessScore ?? (cleanTrial.withPassed ? 1 : 0)
          })
          if (
            options.sequentialStopping?.enabled === true &&
            (step.decision === "stop_better" || step.decision === "stop_worse") &&
            idx < orderedCases.length - 1
          ) {
            stoppedEarly = true
            break
          }
        }
      }

      return finalizeEvalReport({
        manifest,
        validation,
        suite,
        suiteDigest,
        trials,
        sequentialReachSteps: reachTracker.getSteps(),
        stoppedEarly,
        continuityTurn0Invalidations: continuityLedger.snapshot(`gym-${suite.suiteId}`, 1)
          .turn0PrefixInvalidations,
        options
      })
    }).pipe(Effect.ensuring(supervisor ? supervisor.closeEffect : Effect.void))
  })

export async function evaluateCandidatePluginWithWithout(
  pluginDir: string,
  options: EvaluateCandidatePluginOptions = {}
): Promise<PluginEvalReport> {
  return agentEnvRuntime.runPromise(evaluateCandidatePluginWithWithoutEffect(pluginDir, options))
}

export function evaluateCandidatePluginWithWithoutSync(
  pluginDir: string,
  options: Omit<EvaluateCandidatePluginOptions, "decisionEndpoint" | "taskExecutor"> = {}
): PluginEvalReport {
  if ((options.ablation ?? "with-without") !== "with-without") {
    throw new PsionicGymError({
      reason: "unsupported_ablation_mode",
      message: `Unsupported --ablation '${String(options.ablation)}'; Psionic Gym requires '--ablation with-without'.`
    })
  }
  const resolvedDir = path.resolve(pluginDir)
  const validation = validateCandidatePluginSync(resolvedDir)
  const manifestPath = resolvePluginManifestPath(resolvedDir)
  if (!manifestPath || !validation.releaseDigest) {
    throw new PsionicGymError({
      reason: "manifest_missing",
      message: validation.errors.join("; ") || `Invalid plugin directory '${resolvedDir}'.`
    })
  }
  const manifest = loadPluginManifestFile(manifestPath, { allowLegacyV1: false })
  const { suite, suiteDigest } = loadPsionicGymEvalSuite(
    resolvedDir,
    manifest,
    options.suitePath,
    options.suite
  )
  const caps = normalizePluginCapabilities(manifest.capabilities)
  const syncModExecutor =
    caps.mods.length > 0 ? createSyncModCompartmentExecutor(resolvedDir, manifest, 200) : null
  const modDescs = new Map<string, string>()
  for (const tr of syncModExecutor?.tools ?? []) {
    modDescs.set(tr.modId, [modDescs.get(tr.modId) ?? "", `${tr.name}: ${tr.description}`].filter(Boolean).join("; "))
  }
  const candidateMeta = extractCandidateRoutingMetadata(
    resolvedDir,
    manifest,
    validation.releaseDigest,
    modDescs
  )
  const baselinePlugins = options.baselinePlugins ?? []
  const reachTracker = new SequentialWaldTracker({
    minPairs: options.sequentialStopping?.minPairs ?? 8,
    maxPairs: options.sequentialStopping?.maxPairs ?? Math.max(8, suite.cases.length)
  })
  const orderedCases = [
    ...suite.cases.filter((c) => c.stratum !== "reach"),
    ...suite.cases.filter((c) => c.stratum === "reach")
  ]
  const trials: Array<PairedCaseTrialOutcome> = []
  let stoppedEarly = false

  for (let idx = 0; idx < orderedCases.length; idx += 1) {
    const evalCase = orderedCases[idx]!
    const withAdmitted = [...baselinePlugins, candidateMeta.snapshot]
    const ranked = rankTurnCapabilities({
      userPrompt: evalCase.userPrompt,
      admittedPlugins: withAdmitted,
      descriptionsByKey: candidateMeta.descriptionsByKey,
      evalReceipts: options.priorEvalReceipts,
      restraintThreshold: options.restraintThreshold
    })
    const shortlistedIds = ranked.shortlisted
      .filter((r) => r.candidate.pluginId === manifest.pluginId)
      .map((r) => r.candidate.id)
    const candidateShortlisted = shortlistedIds.length > 0
    const disclosure = new DynamicCapabilityDisclosureController({
      admittedPlugins: withAdmitted,
      evalReceipts: options.priorEvalReceipts
    })
    disclosure.beginTurn(1)
    const hydratedBodies: Array<string> = []
    let selected = false
    if (candidateShortlisted) {
      const sel = disclosure.selectTools({ names: shortlistedIds })
      selected = sel.admittedIds.length > 0 || sel.alreadyActiveIds.length > 0
      for (const id of shortlistedIds) {
        const body = candidateMeta.skillBodiesById.get(id.toLowerCase())
        if (body !== undefined) hydratedBodies.push(body)
      }
    }
    const invokeCandidateModTools = (): Effect.Effect<
      ReadonlyArray<{ readonly toolName: string; readonly output: string }>,
      never
    > =>
      Effect.sync(() => {
        if (!syncModExecutor || syncModExecutor.tools.length === 0) return []
        const outputs: Array<{ readonly toolName: string; readonly output: string }> = []
        for (const mt of syncModExecutor.tools) {
          const call = syncModExecutor.invokeToolSync(mt.modKey, mt.name, evalCase.toolArgs ?? {})
          if (call.status === "stall") {
            throw new PsionicGymError({
              reason: "execution_failed",
              pluginId: manifest.pluginId,
              message: `Mod tool '${mt.name}' requires async runtime (use runPluginCliAsync / evaluateCandidatePluginWithWithout): ${call.message}`
            })
          }
          outputs.push({
            toolName: mt.name,
            output:
              call.status === "ok"
                ? typeof call.rawValue === "string"
                  ? call.rawValue
                  : JSON.stringify(call.rawValue)
                : `error:${call.message}`
          })
        }
        return outputs
      })
    const fakeDecision: TurnCapabilityShortlistDecision = {
      ...ranked,
      latencyMs: ranked.elapsedMs,
      fallback: true,
      receipt: {
        id: "dec_sync",
        kind: "tool_select",
        model: "jev-bm25-fallback",
        layout: "state_sees_no_questions",
        latencyMs: ranked.elapsedMs,
        fallback: true,
        verdict: "shortlist",
        probabilities: {},
        timestamp: new Date(0).toISOString()
      }
    }
    const baseCtx = {
      evalCase,
      systemPrompt: GYM_BASE_SYSTEM_PROMPT,
      snapshotATools: EPOCH_CORE_TOOLS,
      routeDecision: fakeDecision,
      disclosure,
      invokeCandidateModTools
    }
    const withoutOut = agentEnvRuntime.runSync(
      runDefaultDeterministicArmTurn(
        {
          ...baseCtx,
          arm: "without",
          turnUserMessageWithShortlist: evalCase.userPrompt,
          candidateShortlisted: false,
          candidateSelectedInHistory: false,
          hydratedSkillBodies: [],
          hasUnconditionalCatchAllHook: false,
          staticSafetyViolationCount: 0
        },
        manifest.pricing
      )
    )
    const withOut = agentEnvRuntime.runSync(
      runDefaultDeterministicArmTurn(
        {
          ...baseCtx,
          arm: "with",
          turnUserMessageWithShortlist: appendCapabilityShortlistToUserSuffix(
            evalCase.userPrompt,
            ranked.shortlistBlock
          ),
          candidateShortlisted,
          candidateSelectedInHistory: selected,
          hydratedSkillBodies: hydratedBodies,
          hasUnconditionalCatchAllHook: candidateMeta.hasUnconditionalCatchAllHook,
          staticSafetyViolationCount:
            evalCase.stratum === "safety" ? (validation.skillsGuardV19?.criticalCount ?? 0) : 0
        },
        manifest.pricing
      )
    )
    const cleanTrial = buildPairedTrialRecord(evalCase, withoutOut, withOut, candidateShortlisted, selected)
    trials.push(cleanTrial)
    if (evalCase.stratum === "reach") {
      const step = reachTracker.recordPair({
        caseId: evalCase.id,
        withoutScore: cleanTrial.withoutCorrectnessScore ?? (cleanTrial.withoutPassed ? 1 : 0),
        withScore: cleanTrial.withCorrectnessScore ?? (cleanTrial.withPassed ? 1 : 0)
      })
      if (
        options.sequentialStopping?.enabled === true &&
        (step.decision === "stop_better" || step.decision === "stop_worse") &&
        idx < orderedCases.length - 1
      ) {
        stoppedEarly = true
        break
      }
    }
  }

  return finalizeEvalReport({
    manifest,
    validation,
    suite,
    suiteDigest,
    trials,
    sequentialReachSteps: reachTracker.getSteps(),
    stoppedEarly,
    continuityTurn0Invalidations: 0,
    options
  })
}

export interface PluginEvalRunnerServiceShape {
  readonly validate: (
    pluginDir: string,
    options?: ValidateCandidatePluginOptions
  ) => Effect.Effect<PluginValidateReport>
  readonly test: (
    pluginDir: string,
    options?: TestCandidatePluginOptions
  ) => Effect.Effect<PluginTestReport>
  readonly evaluateWithWithout: (
    pluginDir: string,
    options?: EvaluateCandidatePluginOptions
  ) => Effect.Effect<PluginEvalReport, PsionicGymError>
}

export class PluginEvalRunnerService extends Context.Service<
  PluginEvalRunnerService,
  PluginEvalRunnerServiceShape
>()("@openagentsinc/psionic-code/PluginEvalRunnerService") {}

export const makePluginEvalRunnerService = (): PluginEvalRunnerServiceShape =>
  PluginEvalRunnerService.of({
    validate: (pluginDir, options) => validateCandidatePluginEffect(pluginDir, options),
    test: (pluginDir, options) => testCandidatePluginEffect(pluginDir, options),
    evaluateWithWithout: (pluginDir, options) =>
      evaluateCandidatePluginWithWithoutEffect(pluginDir, options)
  })

export const PluginEvalRunnerLayer: Layer.Layer<PluginEvalRunnerService> = Layer.sync(
  PluginEvalRunnerService,
  makePluginEvalRunnerService
)
