/**
 * Stage 5 (`PLG-05`, `#14932`) — Psionic Gym Core Runner Facade:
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
import {
  DynamicCapabilityDisclosureController,
  FakeModelContinuityLedger,
  appendCapabilityShortlistToUserSuffix,
  pinEpochToolCatalog
} from "@openagentsinc/agent/plugin/dynamicCapabilityDisclosure.ts"
import {
  createModWorkerSupervisor,
  type ModWorkerSupervisor
} from "@openagentsinc/agent/plugin/modWorker.ts"
import {
  normalizePluginCapabilities,
  type PluginManifestV2
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import {
  rankTurnCapabilities,
  routeTurnCapabilityShortlist,
  type TurnCapabilityShortlistDecision
} from "../../systemone/router.ts"
import { loadPluginManifestFile, resolvePluginManifestPath } from "../manifest.ts"
import type { PairedCaseTrialOutcome } from "./extEvalV2.ts"
import {
  computeDefaultDeterministicArmTurnSync,
  evaluateCandidatePluginWithWithout,
  testCandidatePlugin,
  validateCandidatePlugin
} from "./runnerPromise.ts"
import {
  EPOCH_CORE_TOOLS,
  GYM_BASE_SYSTEM_PROMPT,
  PsionicGymError,
  buildFailedTestReport,
  buildPairedTrialRecord,
  extractCandidateRoutingMetadata,
  finalizeEvalReport,
  finalizePluginTestReport,
  finalizeValidateReport,
  loadPsionicGymEvalSuite,
  runStaticValidateChecks,
  type EvaluateCandidatePluginOptions,
  type PluginEvalReport,
  type PluginTestReport,
  type PluginValidateReport,
  type PsionicGymArmTurnContext,
  type PsionicGymArmTurnOutput,
  type PsionicGymEvalCase,
  type PsionicGymEvalSuite,
  type PsionicGymTaskExecutor,
  type TestCandidatePluginOptions,
  type ValidateCandidatePluginOptions
} from "./runnerShared.ts"
import {
  createSyncModCompartmentExecutor,
  loadContractSuiteFromDisk,
  runHookOnlyCopiesDryRun,
  runModContractsAndRollbackChecksEffect,
  runModContractsAndRollbackChecksSync,
  runPluginSandboxSmokeTestsEffect,
  runPluginSandboxSmokeTestsSync,
  type HookOnlyCopiesDryRunSummary,
  type PluginContractSuiteFile,
  type PluginSmokeTestReport,
  type RollbackRoundTripCaseSpec,
  type RollbackRoundTripResult,
  type ToolContractAssertionResult,
  type ToolContractAssertionSpec
} from "./smokeTest.ts"
import {
  createMultiTrainerPromotionEffect,
  type MultiTrainerPromotionReport,
  type PromoteCandidatePluginOptions
} from "./multiTrainerPromotion.ts"
import type { PromotionGateRejectedError } from "./promotionGate.ts"
import { SequentialWaldTracker } from "./waldCi.ts"

export {
  PsionicGymError,
  evaluateCandidatePluginWithWithout,
  loadPsionicGymEvalSuite,
  testCandidatePlugin,
  validateCandidatePlugin,
  type EvaluateCandidatePluginOptions,
  type HookOnlyCopiesDryRunSummary,
  type MultiTrainerPromotionReport,
  type PluginContractSuiteFile,
  type PluginEvalReport,
  type PluginSmokeTestReport,
  type PluginTestReport,
  type PluginValidateReport,
  type PromoteCandidatePluginOptions,
  type PsionicGymArmTurnContext,
  type PsionicGymArmTurnOutput,
  type PsionicGymEvalCase,
  type PsionicGymEvalSuite,
  type PsionicGymTaskExecutor,
  type RollbackRoundTripCaseSpec,
  type RollbackRoundTripResult,
  type TestCandidatePluginOptions,
  type ToolContractAssertionResult,
  type ToolContractAssertionSpec,
  type ValidateCandidatePluginOptions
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
    return finalizePluginTestReport(
      manifest.pluginId,
      validation,
      hookCheck,
      modChecks,
      validation.errors
    )
  })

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
  return finalizePluginTestReport(
    manifest.pluginId,
    validation,
    hookCheck,
    modChecks,
    validation.errors
  )
}

function runDefaultDeterministicArmTurn(
  ctx: PsionicGymArmTurnContext,
  pricing: PluginManifestV2["pricing"]
): Effect.Effect<PsionicGymArmTurnOutput> {
  return Effect.gen(function* () {
    const capabilityInvoked =
      ctx.arm === "with" && (ctx.candidateShortlisted || ctx.hasUnconditionalCatchAllHook)
    const modOutputs = capabilityInvoked ? yield* ctx.invokeCandidateModTools() : []
    return computeDefaultDeterministicArmTurnSync(ctx, pricing, modOutputs)
  })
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
          staticSafetyViolationCount: evalCase.stratum === "safety" ? staticSafetyViolationCount : 0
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
    modDescs.set(
      tr.modId,
      [modDescs.get(tr.modId) ?? "", `${tr.name}: ${tr.description}`].filter(Boolean).join("; ")
    )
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
    const invokeSyncModOutputs = (): ReadonlyArray<{
      readonly toolName: string
      readonly output: string
    }> => {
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
    }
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
      disclosure
    }
    const withoutOut = computeDefaultDeterministicArmTurnSync(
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
      manifest.pricing,
      []
    )
    const modOutputs =
      candidateShortlisted || candidateMeta.hasUnconditionalCatchAllHook
        ? invokeSyncModOutputs()
        : []
    const withOut = computeDefaultDeterministicArmTurnSync(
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
      manifest.pricing,
      modOutputs
    )
    const cleanTrial = buildPairedTrialRecord(
      evalCase,
      withoutOut,
      withOut,
      candidateShortlisted,
      selected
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
    continuityTurn0Invalidations: 0,
    options
  })
}

export const promoteCandidatePluginToDefaultsEffect = createMultiTrainerPromotionEffect({
  validate: validateCandidatePluginEffect,
  evaluateWithWithout: evaluateCandidatePluginWithWithoutEffect
})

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
  readonly promoteToDefaults: (
    pluginDir: string,
    options?: PromoteCandidatePluginOptions
  ) => Effect.Effect<MultiTrainerPromotionReport, PsionicGymError | PromotionGateRejectedError>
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
      evaluateCandidatePluginWithWithoutEffect(pluginDir, options),
    promoteToDefaults: (pluginDir, options) =>
      promoteCandidatePluginToDefaultsEffect(pluginDir, options)
  })

export const PluginEvalRunnerLayer: Layer.Layer<PluginEvalRunnerService> = Layer.sync(
  PluginEvalRunnerService,
  makePluginEvalRunnerService
)
