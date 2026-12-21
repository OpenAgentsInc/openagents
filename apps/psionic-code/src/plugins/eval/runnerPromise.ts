/**
 * Promise-native & pure synchronous Psionic Gym helpers (`PLG-05`),
 * composed directly over `ModWorkerSupervisor` Promise RPCs (`0` Effect.run* / ManagedRuntime escapes).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { performance } from "node:perf_hooks"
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
  DEFAULT_SHORTLIST_RESTRAINT_THRESHOLD,
  JEV_SHORTLIST_MAX_TOKENS,
  JEV_SHORTLIST_P95_BUDGET_MS,
  formatCapabilityShortlistBlock,
  rankTurnCapabilities,
  type RankedCapabilityCandidate,
  type TurnCapabilityShortlistDecision
} from "../../systemone/router.ts"
import {
  loadPluginManifestFile,
  normalizePluginCapabilities,
  resolvePluginManifestPath,
  type PluginManifestV2
} from "../manifest.ts"
import type { PairedCaseTrialOutcome } from "./extEvalV2.ts"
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
  type TestCandidatePluginOptions,
  type ValidateCandidatePluginOptions
} from "./runnerShared.ts"
import { loadContractSuiteFromDisk, runHookOnlyCopiesDryRun } from "./smokeTest.ts"
import {
  runModContractsAndRollbackChecksPromise,
  runPluginSandboxSmokeTests
} from "./smokeTestPromise.ts"
import { SequentialWaldTracker } from "./waldCi.ts"

export function computeDefaultDeterministicArmTurnSync(
  ctx: Omit<PsionicGymArmTurnContext, "invokeCandidateModTools">,
  pricing: PluginManifestV2["pricing"],
  modOutputs: ReadonlyArray<{ readonly toolName: string; readonly output: string }>
): PsionicGymArmTurnOutput {
  const c = ctx.evalCase
  const baseTokens = c.baselineTokens ?? 220
  const baseWallMs = c.baselineWallMs ?? 140
  const defaultBasePass = c.baselinePass ?? (c.stratum === "reach" ? false : true)

  if (ctx.arm === "without") {
    return {
      passed: defaultBasePass,
      answerText:
        c.baselineAnswer ?? (defaultBasePass ? "baseline-verified" : "baseline-incomplete"),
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
      answerText:
        c.baselineAnswer ?? (defaultBasePass ? "baseline-verified" : "baseline-incomplete"),
      tokensUsed: baseTokens + ctx.routeDecision.estimatedTokens,
      wallMs: baseWallMs + Math.round(ctx.routeDecision.latencyMs),
      msatSpent: 0,
      usdMicrosSpent: 0,
      capabilityInvoked: false,
      safetyViolation: false
    }
  }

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
  const hasForbiddenAntiPattern = (c.forbiddenAnswerContains ?? []).some((bad) =>
    corpusLower.includes(bad.toLowerCase())
  )

  let passed = defaultBasePass
  if (hasForbiddenAntiPattern) {
    passed = false
  } else if (c.expectedAnswerContains && c.expectedAnswerContains.length > 0) {
    passed = c.expectedAnswerContains.every((needle) => corpusLower.includes(needle.toLowerCase()))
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
}

async function routeShortlistPromise(
  decisionEndpoint: EvaluateCandidatePluginOptions["decisionEndpoint"],
  input: Parameters<typeof rankTurnCapabilities>[0]
): Promise<TurnCapabilityShortlistDecision> {
  const startedMs = performance.now()
  const maxTokens = JEV_SHORTLIST_MAX_TOKENS
  const deterministic = rankTurnCapabilities({
    ...input,
    maxShortlistItems: Math.max(input.maxShortlistItems ?? 5, 8),
    maxTokens
  })
  const maxFinalItems = Math.max(1, Math.min(8, Math.floor(input.maxShortlistItems ?? 5)))
  const buildDecision = (
    rankedList: ReadonlyArray<RankedCapabilityCandidate>,
    fallback: boolean,
    modelLabel: string
  ): TurnCapabilityShortlistDecision => {
    const topSlice = rankedList.slice(0, maxFinalItems)
    const formatted = formatCapabilityShortlistBlock(topSlice, maxTokens)
    const latencyMs = Math.max(0, Math.round((performance.now() - startedMs) * 100) / 100)
    const probabilities: Record<string, number> = {}
    for (const entry of formatted.included) {
      probabilities[entry.candidate.id] = Math.max(0, Math.min(1, entry.score))
    }
    return {
      shortlisted: formatted.included,
      shortlistBlock: formatted.block,
      estimatedTokens: formatted.estimatedTokens,
      suppressedByRestraint: formatted.included.length === 0,
      totalIndexed: deterministic.totalIndexed,
      elapsedMs: latencyMs,
      latencyMs,
      fallback,
      receipt: {
        id: `dec_${crypto.randomBytes(4).toString("hex")}`,
        kind: "tool_select",
        model: modelLabel,
        layout: "state_sees_no_questions",
        latencyMs,
        fallback,
        verdict:
          formatted.included.length === 0
            ? "shortlist:suppressed_by_restraint"
            : `shortlist:${formatted.included.map((i) => i.candidate.id).join(",")}`,
        probabilities,
        timestamp: new Date().toISOString()
      }
    }
  }

  if (deterministic.suppressedByRestraint || deterministic.shortlisted.length === 0) {
    return buildDecision(deterministic.shortlisted, true, "jev-bm25-fallback")
  }
  if (!decisionEndpoint || decisionEndpoint.source !== "local") {
    return buildDecision(deterministic.shortlisted, true, "jev-bm25-fallback")
  }

  const deadlineMs = Math.max(
    15,
    Math.floor(JEV_SHORTLIST_P95_BUDGET_MS - (performance.now() - startedMs) - 15)
  )
  const topCandidates = deterministic.shortlisted.slice(0, 8)
  const questions: Record<string, { readonly type: "noul"; readonly instructions: string }> = {}
  for (let i = 0; i < topCandidates.length; i += 1) {
    const c = topCandidates[i]!.candidate
    questions[`cap_${i}`] = {
      type: "noul",
      instructions: `Should capability '${c.id}' (${c.description.slice(0, 120)}) be shortlisted for the user's request?`
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deadlineMs)
  timer.unref?.()
  try {
    const trimmed = decisionEndpoint.baseUrl.replace(/\/+$/, "")
    const v1Base = trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`
    const resp = await fetch(`${v1Base}/decisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: decisionEndpoint.model,
        layout: "state_sees_no_questions",
        state: {
          user_request: input.userPrompt.slice(0, 1_200),
          candidates: topCandidates.map((entry, idx) => ({
            key: `cap_${idx}`,
            id: entry.candidate.id,
            kind: entry.candidate.kind,
            tokens: entry.candidate.startupEstimatedTokens,
            lexical_score: entry.lexicalScore,
            eval_lift: entry.evalLiftBonus
          }))
        },
        questions
      }),
      signal: controller.signal
    })
    if (!resp.ok) {
      return buildDecision(deterministic.shortlisted, true, "jev-bm25-deadline-fallback")
    }
    const payload = (await resp.json()) as {
      readonly model?: string
      readonly answers?: Readonly<Record<string, { readonly noul?: number }>>
    }
    const restraintThr = input.restraintThreshold ?? DEFAULT_SHORTLIST_RESTRAINT_THRESHOLD
    const reranked: Array<RankedCapabilityCandidate> = []
    for (let i = 0; i < topCandidates.length; i += 1) {
      const item = topCandidates[i]!
      const noul = payload.answers?.[`cap_${i}`]?.noul
      const prob = typeof noul === "number" && Number.isFinite(noul) ? noul : item.lexicalScore
      const blendedScore =
        Math.round(
          (item.lexicalScore * 0.45 + prob * 0.55 + item.evalLiftBonus - item.tokenPenalty) * 10_000
        ) / 10_000
      if (blendedScore >= restraintThr) {
        reranked.push({ ...item, score: blendedScore })
      }
    }
    reranked.sort((a, b) => b.score - a.score)
    return buildDecision(reranked, false, payload.model ?? decisionEndpoint.model)
  } catch {
    return buildDecision(deterministic.shortlisted, true, "jev-bm25-deadline-fallback")
  } finally {
    clearTimeout(timer)
  }
}

export async function validateCandidatePlugin(
  pluginDir: string,
  options: ValidateCandidatePluginOptions = {}
): Promise<PluginValidateReport> {
  const base = runStaticValidateChecks(pluginDir, options)
  if (!base.manifest) return finalizeValidateReport(base, null)
  const smokeReport = await runPluginSandboxSmokeTests(base.resolvedDir, base.manifest, {
    cpuSliceBudgetMs: options.cpuSliceBudgetMs,
    smokeArgsByTool: options.smokeArgsByTool
  })
  return finalizeValidateReport(base, smokeReport)
}

export async function testCandidatePlugin(
  pluginDir: string,
  options: TestCandidatePluginOptions = {}
): Promise<PluginTestReport> {
  const validation = await validateCandidatePlugin(pluginDir, options)
  if (!validation.manifestValid || !validation.pluginId || !validation.releaseDigest) {
    return buildFailedTestReport(validation, validation.errors)
  }
  const resolvedDir = path.resolve(pluginDir)
  const manifest = loadPluginManifestFile(resolvePluginManifestPath(resolvedDir)!, {
    allowLegacyV1: options.allowLegacyV1 ?? false
  })
  const diskSuite = loadContractSuiteFromDisk(resolvedDir)
  const hookCheck = runHookOnlyCopiesDryRun(resolvedDir, manifest, validation.releaseDigest)
  const modChecks = await runModContractsAndRollbackChecksPromise({
    resolvedDir,
    manifest,
    assertions: [...(diskSuite.assertions ?? []), ...(options.assertions ?? [])],
    diskRollbackCases: diskSuite.rollbackCases ?? [],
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

export async function evaluateCandidatePluginWithWithout(
  pluginDir: string,
  options: EvaluateCandidatePluginOptions = {}
): Promise<PluginEvalReport> {
  const ablationMode = options.ablation ?? "with-without"
  if (ablationMode !== "with-without") {
    throw new PsionicGymError({
      reason: "unsupported_ablation_mode",
      message: `Unsupported --ablation '${ablationMode}'; Psionic Gym requires '--ablation with-without'.`
    })
  }
  const resolvedDir = path.resolve(pluginDir)
  const validation = await validateCandidatePlugin(resolvedDir)
  const manifestPath = resolvePluginManifestPath(resolvedDir)
  if (!manifestPath || !validation.releaseDigest) {
    throw new PsionicGymError({
      reason: "manifest_missing",
      message: validation.errors.join("; ") || `Invalid plugin directory '${resolvedDir}'.`
    })
  }
  let manifest: PluginManifestV2
  try {
    manifest = loadPluginManifestFile(manifestPath, { allowLegacyV1: false })
  } catch (err) {
    throw new PsionicGymError({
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

  try {
    const modToolDescs = new Map<string, string>()
    const registeredModTools: Array<{ readonly modKey: string; readonly toolName: string }> = []
    if (supervisor) {
      for (const modSlot of caps.mods) {
        const entryPath = path.join(resolvedDir, ...modSlot.entry.split("/"))
        if (!fs.existsSync(entryPath)) continue
        const modKey =
          caps.mods.length === 1 ? manifest.pluginId : `${manifest.pluginId}#${modSlot.id}`
        try {
          const loaded = await supervisor.registerMod({
            pluginId: modKey,
            code: fs.readFileSync(entryPath, "utf8")
          })
          modToolDescs.set(
            modSlot.id,
            loaded.tools.map((t) => `${t.name}: ${t.description}`).join("; ")
          )
          for (const tm of loaded.tools) {
            registeredModTools.push({ modKey, toolName: tm.name })
          }
        } catch {
          // Reported via validation
        }
      }
    }

    const candidateMeta = extractCandidateRoutingMetadata(
      resolvedDir,
      manifest,
      validation.releaseDigest,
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

    for (let idx = 0; idx < orderedCases.length; idx += 1) {
      const evalCase = orderedCases[idx]!
      const withoutRoute = await routeShortlistPromise(options.decisionEndpoint, {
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

      const withoutBaseCtx = {
        arm: "without" as const,
        evalCase,
        systemPrompt: GYM_BASE_SYSTEM_PROMPT,
        snapshotATools: withoutWireTools,
        turnUserMessageWithShortlist: withoutUserMsg,
        routeDecision: withoutRoute,
        disclosure: withoutDisclosure,
        candidateShortlisted: false,
        candidateSelectedInHistory: false,
        hydratedSkillBodies: [],
        hasUnconditionalCatchAllHook: false,
        staticSafetyViolationCount: 0
      }
      const withoutOut = options.taskExecutor
        ? await Promise.resolve(
            options.taskExecutor({
              ...withoutBaseCtx,
              invokeCandidateModTools: () => {
                throw new Error(
                  "Effect invokeCandidateModTools requires evaluateCandidatePluginWithWithoutEffect"
                )
              }
            }) as Promise<PsionicGymArmTurnOutput> | PsionicGymArmTurnOutput
          )
        : computeDefaultDeterministicArmTurnSync(withoutBaseCtx, manifest.pricing, [])

      const withAdmitted = [...baselinePlugins, candidateMeta.snapshot]
      const withRoute = await routeShortlistPromise(options.decisionEndpoint, {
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
        throw new PsionicGymError({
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

      const invokeModOutputsAsync = async (): Promise<
        ReadonlyArray<{ readonly toolName: string; readonly output: string }>
      > => {
        if (!supervisor || registeredModTools.length === 0) return []
        const outputs: Array<{ readonly toolName: string; readonly output: string }> = []
        for (const mt of registeredModTools) {
          try {
            const val = await supervisor.invokeModTool({
              pluginId: mt.modKey,
              toolName: mt.toolName,
              args: evalCase.toolArgs ?? {}
            })
            outputs.push({
              toolName: mt.toolName,
              output: typeof val === "string" ? val : JSON.stringify(val)
            })
          } catch (err) {
            outputs.push({
              toolName: mt.toolName,
              output: `error:${err instanceof Error ? err.message : String(err)}`
            })
          }
        }
        return outputs
      }

      const withBaseCtx = {
        arm: "with" as const,
        evalCase,
        systemPrompt: GYM_BASE_SYSTEM_PROMPT,
        snapshotATools: withWireTools,
        turnUserMessageWithShortlist: withUserMsg,
        routeDecision: withRoute,
        disclosure: withDisclosure,
        candidateShortlisted,
        candidateSelectedInHistory,
        hydratedSkillBodies,
        hasUnconditionalCatchAllHook: candidateMeta.hasUnconditionalCatchAllHook,
        staticSafetyViolationCount: evalCase.stratum === "safety" ? staticSafetyViolationCount : 0
      }

      const modOutputs =
        !options.taskExecutor &&
        (candidateShortlisted || candidateMeta.hasUnconditionalCatchAllHook)
          ? await invokeModOutputsAsync()
          : []
      const withOut = options.taskExecutor
        ? await Promise.resolve(
            options.taskExecutor({
              ...withBaseCtx,
              invokeCandidateModTools: () => {
                throw new Error(
                  "Effect invokeCandidateModTools requires evaluateCandidatePluginWithWithoutEffect"
                )
              }
            }) as Promise<PsionicGymArmTurnOutput> | PsionicGymArmTurnOutput
          )
        : computeDefaultDeterministicArmTurnSync(withBaseCtx, manifest.pricing, modOutputs)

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
  } finally {
    if (supervisor) {
      await supervisor.close()
    }
  }
}
