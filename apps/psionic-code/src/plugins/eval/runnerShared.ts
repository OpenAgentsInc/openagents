/**
 * Shared pure types & deterministic helpers for Psionic Gym (`PLG-05`),
 * keeping `runner.ts`, `runnerPromise.ts`, and `smokeTest.ts` 100% acyclic and `< 1,500` LOC.
 */
import fs from "node:fs"
import path from "node:path"
import { parseGuardedMcpJson } from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import {
  type DynamicCapabilityDisclosureController,
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES,
  type WireToolSchemaLike
} from "@openagentsinc/agent/plugin/dynamicCapabilityDisclosure.ts"
import type { RollbackToolRegistration } from "@openagentsinc/agent/plugin/rollbackRegistry.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  EXT_EVAL_V2_PROFILE,
  isNonZeroLowerHex64,
  normalizePluginCapabilities,
  normalizePluginManifestToSnapshot,
  sha256HexJcs,
  type NipEvalBountySchedule,
  type NipEvalReceiptV2,
  type PluginManifestV2,
  type ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { parsePluginHooksJson } from "../../hooks/schema.ts"
import type { TurnCapabilityShortlistDecision } from "../../systemone/router.ts"
import { computeDirectoryReleaseDigest } from "../blobStore.ts"
import { verifyAndSyncBundleArtifactDigests } from "../bundleArtifactVerify.ts"
import { parseBoundedYamlFrontmatter } from "../foreignAdapters.ts"
import { loadPluginManifestFile, resolvePluginManifestPath, sha256HexUtf8 } from "../manifest.ts"
import { scanSkillMarkdown } from "../skillScan.ts"
import {
  buildNipEvalReceiptV2,
  scoreExtEvalV2,
  type EvalStratumName,
  type ExtEvalV2ScoreReport,
  type PairedCaseTrialOutcome
} from "./extEvalV2.ts"
import { runSkillsGuardV19OnPluginDir, type SkillsGuardV19Report } from "./skillsGuardV19.ts"
import type {
  HookOnlyCopiesDryRunSummary,
  PluginSmokeTestReport,
  RollbackRoundTripResult,
  ToolContractAssertionResult,
  ToolContractAssertionSpec
} from "./smokeTest.ts"
import type { SequentialWaldStep } from "./waldCi.ts"

export const DEFAULT_EVALUATOR_PUBKEY = "e5".repeat(32)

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
  readonly rollbackRegistrations?:
    | ReadonlyArray<{
        readonly registration: RollbackToolRegistration<any, any>
        readonly testArgs: unknown
        readonly initialFiles?: Readonly<Record<string, string>> | undefined
      }>
    | undefined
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
) =>
  | Effect.Effect<PsionicGymArmTurnOutput>
  | Promise<PsionicGymArmTurnOutput>
  | PsionicGymArmTurnOutput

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
  readonly sequentialStopping?:
    | {
        readonly enabled: boolean
        readonly minPairs?: number | undefined
        readonly maxPairs?: number | undefined
      }
    | undefined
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

export const EPOCH_CORE_TOOLS: ReadonlyArray<WireToolSchemaLike> =
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES.map((name) => ({
    name,
    description: `Core capability ${name}`,
    parameters: { type: "object", additionalProperties: true }
  }))

export const GYM_BASE_SYSTEM_PROMPT =
  "You are Psionic Code evaluating coding tasks with epoch-pinned Snapshot A tools."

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
      : {
          ok: false,
          errors: [`hooks.json in '${manifest.pluginId}' parsed 0 valid hook definitions.`]
        }
  } catch (err) {
    return {
      ok: false,
      errors: [
        `Invalid hooks.json in '${manifest.pluginId}': ${err instanceof Error ? err.message : String(err)}`
      ]
    }
  }
}

export function runStaticValidateChecks(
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

  try {
    verifyAndSyncBundleArtifactDigests(fs.realpathSync(resolvedDir), manifest, {
      isSignedBundle: Boolean(manifest.signerPubkey || manifest.signatureEd25519),
      requireAllDeclaredFiles: true
    })
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err))
  }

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

export function finalizeValidateReport(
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

const EMPTY_HOOK_CHECK: HookOnlyCopiesDryRunSummary = {
  passed: false,
  copiedManifestsCount: 0,
  copiedScriptsCount: 0,
  integrityVerified: false,
  protectedWriteViolations: [],
  tier2ClampVerified: false
}

export function buildFailedTestReport(
  validation: PluginValidateReport,
  errors: ReadonlyArray<string>
): PluginTestReport {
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

export function finalizePluginTestReport(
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
    ...hookCheck.protectedWriteViolations.map(
      (v) => `HookOnlyCopies protected-path write violation: ${v}`
    ),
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
    suiteId:
      typeof parsed["suiteId"] === "string" ? parsed["suiteId"] : path.basename(foundPath, ".json"),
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
        ...(typeof rawCase["baselinePass"] === "boolean"
          ? { baselinePass: rawCase["baselinePass"] }
          : {}),
        ...(typeof rawCase["baselineAnswer"] === "string"
          ? { baselineAnswer: rawCase["baselineAnswer"] }
          : {}),
        ...(typeof rawCase["baselineTokens"] === "number"
          ? { baselineTokens: rawCase["baselineTokens"] }
          : {}),
        ...(typeof rawCase["baselineWallMs"] === "number"
          ? { baselineWallMs: rawCase["baselineWallMs"] }
          : {})
      }
    })
  }
  return { suite, suiteDigest: sha256HexJcs(suite) }
}

export function extractCandidateRoutingMetadata(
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
      const combinedDesc = [
        fmDesc,
        manifest.description ?? "",
        scanned.normalizedText.slice(0, 280)
      ]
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

export function buildPairedTrialRecord(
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

export function finalizeEvalReport(input: {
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
