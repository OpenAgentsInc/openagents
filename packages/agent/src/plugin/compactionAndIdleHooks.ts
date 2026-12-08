import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { evaluateGoalContinuation } from "@openagentsinc/shared/goal-verification.ts"
import { Plugin } from "@opencode/plugin/effect"
import { Effect } from "effect"
import {
  ConversationSearchIndex,
  parseOpenCodeContextToMirrorEntries,
  resolveOpenAgentsSearchDbPath,
  writeSanitizedTranscriptMirror
} from "../conversationSearch.ts"
import {
  buildCompactBenchSummary,
  estimateTextTokens,
  extractUserSecurityConstraints,
  defaultMaxSummaryCharsForWindow,
  evaluateFaithCheckReply,
  shouldDeferCompactionForCooldown
} from "../oaHarnessCore.ts"
import { AGENT_Q_PROVIDER_ID } from "../agentQProviderPlugin.ts"
import { PSIONIC_PROVIDER_ID } from "../psionicProviderPlugin.ts"
import {
  createLiveSymbolicSessionRuntime,
  syncSymbolicLedgerFromSession
} from "../q/liveSymbolicHarness.ts"
import { renderEpochCompiledLedgerPrompt } from "../q/symbolicLedger.ts"
import { resolveOpenAgentsSessionsRoot } from "../sessionArtifacts.ts"
import {
  evaluatePreIdleSemanticFaithCritic,
  validateWorkingSetCompactorDraftWithMemTrace
} from "../sidecars/olmicroLayer2Sidecars.ts"
import {
  convertSessionMessagesToCompactable,
  extractLastAssistantTextFromContext
} from "./contextAndSpillHelpers.ts"
import { asRecord, type HarnessPluginRuntime } from "./pluginTypes.ts"

export const registerHarnessCompactionAndIdleHooks = (
  rt: HarnessPluginRuntime,
  ctx: Plugin.Context
) =>
  Effect.gen(function* () {
  const providerHookFilter =
    rt.allowedProviders !== null && rt.allowedProviders.size === 1
      ? { providerID: [...rt.allowedProviders][0]! }
      : undefined
  const {
    options,
    cfg,
    diag,
    speculativeOrchestrator,
    forkChildSessions,
    boundChildSubagents,
    isProviderAllowed,
    resolveSessionProviderAndContext,
    ensureInitialDirtyPaths,
    getSessionState
  } = rt

        yield* ctx.session.hook(
          "compaction",
          (event) =>
            Effect.gen(function* () {
              if (!cfg.compactPreserve && !cfg.memTrace && !cfg.postCompactRestore) return
              const st = getSessionState(event.sessionID)
              const active = resolveSessionProviderAndContext(
                event.sessionID,
                st,
                String(event.model.providerID)
              )
              if (!isProviderAllowed(active.providerID)) return
              const initialDirtyPaths = ensureInitialDirtyPaths(st)
              st.lastProviderID = active.providerID
              st.lastContextTokens = active.contextTokens

              const isPsionic = active.providerID === PSIONIC_PROVIDER_ID
              const isManual = options.isManualCompactionInFlight?.(event.sessionID) ?? false
              const turnsSinceLast = st.contextTurnCount - st.lastCompactionTurn
              const cooldownGuarded =
                isPsionic &&
                shouldDeferCompactionForCooldown({
                  turnsSinceLastCompaction: turnsSinceLast,
                  estimatedPromptTokens: st.lastEstimatedPromptTokens,
                  contextWindowTokens: active.contextTokens,
                  isManual
                })
              if (cooldownGuarded) {
                diag.compactionCooldownGuards += 1
                yield* Effect.logWarning(
                  `[oa-harness] rapid re-compaction cooldown guard (${turnsSinceLast} turns since previous compaction, est=${st.lastEstimatedPromptTokens}/${active.contextTokens} tok); dropping retained tail and shrinking summary`
                )
              }

              const compactable = convertSessionMessagesToCompactable(event.messages)
              const mergedConstraints = extractUserSecurityConstraints(
                compactable,
                st.userSecurityConstraints
              )
              st.userSecurityConstraints.splice(0, st.userSecurityConstraints.length, ...mergedConstraints)
              const built = buildCompactBenchSummary({
                messages: compactable,
                cwd: st.cwd,
                trackedFiles: [...st.trackedFiles.values()],
                trackedCmds: st.trackedCmds,
                editEpoch: st.editEpoch,
                includeMemTrace: cfg.memTrace,
                includeWorkingSet: cfg.postCompactRestore && !cooldownGuarded,
                contextWindowTokens: active.contextTokens,
                ...(cooldownGuarded
                  ? {
                      maxSummaryChars: Math.min(
                        3_000,
                        Math.max(1_200, Math.floor(defaultMaxSummaryCharsForWindow(active.contextTokens) * 0.5))
                      )
                    }
                  : {}),
                pinnedUserGoal: st.latestUserTurnText || st.originalUserGoal || undefined,
                pinnedUserConstraints: st.userSecurityConstraints,
                initialDirtyPaths,
                isForkChild: st.isForkChild || forkChildSessions.has(String(event.sessionID))
              })
              speculativeOrchestrator?.clearSession(event.sessionID)
              speculativeOrchestrator?.recordCompactionCommitted(
                event.sessionID,
                1,
                estimateTextTokens(built.summary.length)
              )
              st.activeSpeculativeCutover = null
              st.maskedCallStubs.clear()
              st.lastObsMaskTurn = -100
              st.lastCompactionTurn = st.contextTurnCount
              st.justCompactedPendingCheck = true
              st.compactionEpoch += 1
              st.frozenPrefixBaseline = null
              st.lastEmittedContextState = null
              st.stickyContextDeltas.length = 0
              st.lastPrefixFingerprint = null
              diag.compactions += 1
              diag.memTraceDrifts += built.driftCount
              diag.workingSetRestores += built.restoredFiles
              if (rt.sidecarCoordinator.getMode() !== "off") {
                const compactorMode = rt.sidecarCoordinator.getRoleEffectiveMode("working_set_compactor")
                const validatedShadow = validateWorkingSetCompactorDraftWithMemTrace({
                  cwd: st.cwd,
                  immutableUserGoal: st.latestUserTurnText || st.originalUserGoal || "",
                  draft: {
                    verifiedFindings: [...st.trackedFiles.values()]
                      .slice(0, 8)
                      .map((f) => ({ path: f.relPath, note: f.edited ? "edited" : "viewed" })),
                    discardedPaths: [],
                    nextConcreteEdit: null
                  }
                })
                diag.sidecarShadowEvaluations += 1
                rt.sidecarCoordinator.recordObservation({
                  sessionId: String(event.sessionID),
                  role: "working_set_compactor",
                  mode: compactorMode,
                  stepOrTurn: st.compactionEpoch,
                  summary: `validated=${validatedShadow.verifiedFindings.length}, dropped=${validatedShadow.droppedHallucinatedPaths.length}`,
                  prediction: {
                    verifiedCount: validatedShadow.verifiedFindings.length,
                    droppedHallucinatedPaths: validatedShadow.droppedHallucinatedPaths,
                    estimatedTokens: validatedShadow.estimatedTokens
                  }
                })
              }
              let finalSummary = built.summary
              if (active.providerID === AGENT_Q_PROVIDER_ID) {
                const sessionsRootForQ = resolveOpenAgentsSessionsRoot(options.sessionsDir)
                if (st.qSymbolic === null) {
                  st.qSymbolic = createLiveSymbolicSessionRuntime({
                    sessionsRoot: sessionsRootForQ,
                    sessionID: String(event.sessionID),
                    cwd: st.cwd,
                    initialPromptText: st.originalUserGoal || st.latestUserTurnText,
                    userSecurityConstraints: st.userSecurityConstraints
                  })
                }
                const synced = syncSymbolicLedgerFromSession({
                  runtime: st.qSymbolic,
                  cwd: st.cwd,
                  sessionsRoot: sessionsRootForQ,
                  sessionID: String(event.sessionID),
                  originalUserGoal: st.originalUserGoal,
                  latestUserTurnText: st.latestUserTurnText,
                  userSecurityConstraints: st.userSecurityConstraints,
                  trackedFiles: [...st.trackedFiles.values()],
                  trackedCmds: st.trackedCmds,
                  seq: st.seq
                })
                st.qSymbolic.epochRecompiles += 1
                st.qSymbolic.pendingEpochBoundaryReason = null
                diag.qEpochRecompiles += 1
                finalSummary = `${renderEpochCompiledLedgerPrompt(synced)}\n\n${built.summary}`
              }
              event.result = {
                summary: finalSummary,
                ...(cooldownGuarded ? { metadata: { keepID: undefined, cooldownGuarded: true } } : {})
              }
              try {
                options.onCompactionCompleted?.(event.sessionID)
              } catch (err) {
                recordNonFatalError("compactionAndIdleHooks", err, "onCompactionCompleted")
              }
            }),
          providerHookFilter
        )

        // 7. Idle hook: FaithCheck End-of-Turn Receipt Grounding (`2611.25760` + `#14170`)
        //    + Atomic sanitized `.jsonl` transcript mirror & SQLite FTS5 incremental indexing (`#14256`)
        yield* ctx.session.hook("experimental.idle", (event) =>
          Effect.gen(function* () {
            const st = getSessionState(event.sessionID)
            if (st.turnAcknowledgedQuietly) {
              st.turnAcknowledgedQuietly = false
              return
            }

            const [items, sessionInfo] = yield* Effect.all([
              ctx.session
                .context({ sessionID: event.sessionID })
                .pipe(Effect.catch(() => Effect.succeed([]))),
              ctx.session
                .get({ sessionID: event.sessionID })
                .pipe(Effect.catch(() => Effect.succeed(null)))
            ])
            const contextList = Array.isArray(items) ? items : []
            const infoObj = sessionInfo
              ? asRecord((sessionInfo as unknown as Record<string, unknown>)["data"] ?? sessionInfo)
              : {}
            const idleParentId = typeof infoObj["parentID"] === "string" ? infoObj["parentID"].trim() : ""
            const idleAgentLower = String(
              infoObj["agent"] ?? boundChildSubagents.get(String(event.sessionID))?.agent ?? ""
            )
              .trim()
              .toLowerCase()
            const lastAssistantReply = extractLastAssistantTextFromContext(contextList)

            // Record clean-room `verify` subagent receipt onto the parent session when `verify` finishes (#14266).
            if (
              idleParentId.length > 0 &&
              idleAgentLower === "verify" &&
              event.background.length === 0 &&
              !lastAssistantReply.includes("[VERIFY_FAILED]") &&
              st.failStreak === 0
            ) {
              const parentSt = getSessionState(idleParentId)
              parentSt.cleanVerifyReceipts.push({
                childSessionID: String(event.sessionID),
                summary: lastAssistantReply.slice(0, 600),
                verifiedAtMs: Date.now()
              })
            }

            if (cfg.faithCheck && event.background.length === 0 && st.faithRetries < 1) {
              const active = resolveSessionProviderAndContext(event.sessionID, st)
              if (isProviderAllowed(active.providerID)) {
                const correction = evaluateFaithCheckReply(lastAssistantReply, st.receipts, {
                  cloudSandbox: process.env["OA_CLOUD_SANDBOX"] === "1"
                })
                if (rt.sidecarCoordinator.getMode() !== "off") {
                  const criticMode = rt.sidecarCoordinator.getRoleEffectiveMode("semantic_faith_critic")
                  const editedRelPaths = [...st.trackedFiles.values()]
                    .filter((f) => f.edited)
                    .map((f) => f.relPath)
                  const criticVerdict = evaluatePreIdleSemanticFaithCritic({
                    immutableUserGoal: st.latestUserTurnText || st.originalUserGoal || "",
                    editedRelPaths,
                    ranTestAndPassed: st.receipts.ranTest && st.receipts.lastTestOk,
                    draftReply: lastAssistantReply,
                    layer1DeterministicCorrection: correction,
                    priorSemanticRetries: st.sidecarSemanticFaithRetries
                  })
                  diag.sidecarShadowEvaluations += 1
                  rt.sidecarCoordinator.recordObservation({
                    sessionId: String(event.sessionID),
                    role: "semantic_faith_critic",
                    mode: criticMode,
                    stepOrTurn: st.contextTurnCount,
                    summary: `${criticVerdict.status} (conf=${criticVerdict.confidence})`,
                    prediction: {
                      status: criticVerdict.status,
                      confidence: criticVerdict.confidence,
                      shouldTriggerSelfCheck: criticVerdict.shouldTriggerSelfCheck
                    }
                  })
                  if (
                    !correction &&
                    criticMode === "active" &&
                    criticVerdict.shouldTriggerSelfCheck &&
                    criticVerdict.correctionPrompt
                  ) {
                    st.sidecarSemanticFaithRetries += 1
                    st.faithRetries += 1
                    diag.faithCheckRetries += 1
                    yield* ctx.session
                      .synthetic({
                        sessionID: event.sessionID,
                        text: criticVerdict.correctionPrompt,
                        resume: true
                      })
                      .pipe(Effect.ignore)
                    return
                  }
                }
                if (correction) {
                  st.faithRetries += 1
                  diag.faithCheckRetries += 1
                  if (rt.sidecarCoordinator.getMode() !== "off") {
                    rt.sidecarCoordinator.joinSessionOutcome(String(event.sessionID), "partial")
                  }
                  yield* ctx.session
                    .synthetic({
                      sessionID: event.sessionID,
                      text: correction,
                      resume: true
                    })
                    .pipe(Effect.ignore)
                  return
                }
              }
            }

            // Join final turn outcome onto recorded Layer-2 shadow observations (`Ch 224`, #14272).
            if (rt.sidecarCoordinator.getMode() !== "off" && event.background.length === 0) {
              rt.sidecarCoordinator.joinSessionOutcome(
                String(event.sessionID),
                st.failStreak > 0 ? "partial" : "success"
              )
            }

            // Enforce race-free `evaluateGoalContinuation` & independent `verify` receipt gate on `/goal` runs (#14266).
            if (idleParentId.length === 0 && st.goalModeStatus === "active") {
              const goalDecision = evaluateGoalContinuation({
                goalStatus: st.goalModeStatus,
                goalOwnerSessionId: String(event.sessionID),
                activeSessionId: String(event.sessionID),
                hasBlockingPendingToolCalls: false,
                hasPendingApprovals: Boolean(options.hasPendingSessionApproval?.(String(event.sessionID))),
                hasActiveBackgroundJobs: event.background.length > 0,
                assistantReply: lastAssistantReply,
                hasCleanVerifyReceipt: st.cleanVerifyReceipts.length > 0,
                requireVerifySubagentReceipt: true
              })
              if (goalDecision.action === "require_verify_subagent" && st.goalVerifyGateRetries < 2) {
                st.goalVerifyGateRetries += 1
                diag.goalVerifyGateBlocks += 1
                yield* ctx.session
                  .synthetic({
                    sessionID: event.sessionID,
                    text: goalDecision.prompt,
                    resume: true
                  })
                  .pipe(Effect.ignore)
                return
              }
              if (goalDecision.action === "complete_verified") {
                st.goalModeStatus = "complete"
                diag.goalVerifiedCompletions += 1
              }
            }

            // Persist atomic sanitized `.jsonl` transcript mirror & reconcile SQLite FTS5 conversation index (#14256).
            if (contextList.length > 0) {
              try {
                const infoRec = asRecord(sessionInfo)
                const parentId = typeof infoRec["parentID"] === "string" ? infoRec["parentID"].trim() : ""
                const rawTitle = typeof infoRec["title"] === "string" ? infoRec["title"].trim() : ""
                const convId =
                  options.resolveConversationId?.(String(event.sessionID)) ||
                  (parentId ? options.resolveConversationId?.(parentId) : null) ||
                  String(event.sessionID)
                const mirrorEntries = parseOpenCodeContextToMirrorEntries(contextList)
                if (mirrorEntries.length > 0) {
                  const mirror = writeSanitizedTranscriptMirror({
                    workspaceRoot: st.cwd,
                    conversationId: convId,
                    ...(parentId ? { subagentId: String(event.sessionID) } : {}),
                    entries: mirrorEntries,
                    projectsRoot: options.projectsDir,
                    ...(options.localTranscriptEncryptionKey !== undefined
                      ? { localEncryptionKey: options.localTranscriptEncryptionKey }
                      : {})
                  })
                  if (!parentId) {
                    const fallbackTitle =
                      rawTitle ||
                      st.originalUserGoal.slice(0, 96) ||
                      mirrorEntries.find((e) => e.role === "user")?.text?.slice(0, 96) ||
                      convId
                    const dbPath = resolveOpenAgentsSearchDbPath(options.searchDbPath)
                    const searchIdx = new ConversationSearchIndex(dbPath)
                    try {
                      searchIdx.upsertConversation({
                        id: convId,
                        source: "local",
                        workspaceRoot: st.cwd,
                        title: fallbackTitle,
                        body: mirror.bodyText,
                        transcriptPath: mirror.transcriptPath,
                        updatedAt: Date.now()
                      })
                    } finally {
                      searchIdx.close()
                    }
                  }
                }
              } catch (err) {
                recordNonFatalError("compactionAndIdleHooks", err, "idle-transcript-mirror-index")
              }
            }
          })
        )
  })
